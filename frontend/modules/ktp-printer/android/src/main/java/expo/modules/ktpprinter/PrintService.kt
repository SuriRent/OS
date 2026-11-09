package expo.modules.ktpprinter

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import com.kp.ktsdkservice.data.PrinterConstant
import com.kp.ktsdkservice.printer.AidlPrinter
import com.kp.ktsdkservice.service.AidlDeviceService
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private const val TAG = "PrintService"
private const val CHANNEL_ID = "surirent_printer"
private const val NOTIFICATION_ID = 5201
private const val ACTION_RELOAD = "expo.modules.ktpprinter.RELOAD"
private const val ACTION_REPOST = "expo.modules.ktpprinter.REPOST"
private const val DEDUPE_MS = 15000L
private const val KTP_PACKAGE = "com.kp.ktsdkservice"
private const val KTP_ACTION = "com.kp.ktsdkservice.service.DeviceService"
private const val RETRY_MS = 5000L // reconnect every 5 s until it works
private const val S_CONNECTED = "Verbonden - wacht op printopdracht"
private const val S_RECONNECTING = "Verbinding verbroken - herverbinden..."

/**
 * "Printer altijd actief": foreground service that keeps a WebSocket open to the SuriRent
 * server and prints every PRINT_RECEIPT on the KT-V520 (KTPsdk) or the paired Bluetooth
 * printer (ESC/POS), also when the app is closed.
 */
class PrintService : Service() {
  companion object {
    @Volatile var running = false
      private set
    @Volatile var connected = false
      private set
    @Volatile var statusText = "Uit"
      private set
    @Volatile var lastPrint = ""
      private set

    fun start(context: Context) {
      val i = Intent(context, PrintService::class.java)
      try {
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i) else context.startService(i)
      } catch (e: Exception) {
        KtpLogs.add(TAG, 'E', "[service] Starten mislukt", e)
      }
    }

    fun stop(context: Context) {
      PrintKeepAlive.cancel(context)
      context.stopService(Intent(context, PrintService::class.java))
    }

    fun ignoresBatteryOptimizations(context: Context): Boolean =
      Build.VERSION.SDK_INT < 23 ||
        (context.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager).isIgnoringBatteryOptimizations(context.packageName)

    fun reload(context: Context) {
      try {
        context.startService(Intent(context, PrintService::class.java).setAction(ACTION_RELOAD))
      } catch (e: Exception) {
        KtpLogs.add(TAG, 'E', "[service] Herladen mislukt", e)
      }
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()
  private val http = OkHttpClient.Builder()
    .pingInterval(15, TimeUnit.SECONDS) // dead connection → onFailure within ~15-30 s
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .build()
  // All connection state is only touched on the main thread (listener events are posted there).
  private var ws: WebSocket? = null
  @Volatile private var gen = 0 // id of the current attempt; events from older sockets are ignored
  private var droppedAt = 0L // when an open connection was last lost
  private var connecting = false
  private var attemptAt = 0L
  private var stopped = false
  private var wakeLock: android.os.PowerManager.WakeLock? = null
  private var wifiLock: android.net.wifi.WifiManager.WifiLock? = null
  private var netCallback: android.net.ConnectivityManager.NetworkCallback? = null
  private var retryPending = false
  private val retry = Runnable {
    retryPending = false
    connect(force = true)
  }
  private val watchdog = object : Runnable {
    override fun run() {
      if (stopped) return
      val now = System.currentTimeMillis()
      // Never hang: not connected and no attempt running (or an attempt stuck > 20 s) → reconnect.
      if (!connected && (!connecting || now - attemptAt > 20000L) && !retryPending) {
        log('W', "Waakhond: geen verbinding, opnieuw verbinden")
        connect(force = true)
      }
      main.postDelayed(this, RETRY_MS)
    }
  }
  private var lastKey = ""
  private var lastPrintAt = 0L
  private var printer: AidlPrinter? = null
  private var ktpConn: ServiceConnection? = null

  private fun log(level: Char, msg: String, e: Throwable? = null) = KtpLogs.add(TAG, level, "[service] $msg", e)
  private val cfg get() = PrintServiceConfig(this)

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    running = true
    stopped = false
    connected = false
    startInForeground(S_RECONNECTING)
    acquireLocks()
    watchNetwork()
    main.postDelayed(watchdog, RETRY_MS)
    // Alarm every minute: brings the service back if Android / the user kills the app process.
    PrintKeepAlive.schedule(this, KEEPALIVE_MS)
    log('I', "Gestart")
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    startInForeground(statusText.takeIf { it != "Uit" } ?: S_RECONNECTING)
    if (intent == null) log('I', "Door Android opnieuw gestart")
    if (intent?.action == ACTION_REPOST) return START_STICKY // notification swiped away → shown again
    val reload = intent?.action == ACTION_RELOAD
    if (reload) log('I', "Instellingen gewijzigd")
    if (reload || (!connected && !connecting)) connect(force = true)
    return START_STICKY
  }

  // App swiped away from recents: the service keeps running (stopWithTask=false). Some devices
  // still kill the process; the alarm then restarts the service within a few seconds.
  override fun onTaskRemoved(rootIntent: Intent?) {
    log('I', "App weggeveegd, service blijft actief")
    if (cfg.enabled) PrintKeepAlive.schedule(this, 3000L)
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    // Not switched off by the user (Android stopped us) → come back in a few seconds.
    if (cfg.enabled) {
      log('W', "Onverwacht gestopt, herstart over 3 s")
      PrintKeepAlive.schedule(this, 3000L)
    }
    stopped = true
    running = false
    connected = false
    connecting = false
    statusText = "Uit"
    main.removeCallbacksAndMessages(null)
    gen++
    ws?.close(1000, "service gestopt")
    ws = null
    netCallback?.let {
      try {
        (getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager).unregisterNetworkCallback(it)
      } catch (e: Exception) {}
    }
    try { wakeLock?.takeIf { it.isHeld }?.release() } catch (e: Exception) {}
    try { wifiLock?.takeIf { it.isHeld }?.release() } catch (e: Exception) {}
    ktpConn?.let { try { unbindService(it) } catch (e: Exception) {} }
    worker.shutdown()
    log('I', "Gestopt")
    super.onDestroy()
  }

  // ---- Notification ---------------------------------------------------------

  private fun notification(text: String): Notification {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL_ID) == null) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, "SuriRent printer", NotificationManager.IMPORTANCE_LOW).apply {
          description = "Printer altijd actief"
          setShowBadge(false)
        },
      )
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    // Android 14+ lets the user swipe the notification away: show it again right away.
    val repost = PendingIntent.getService(
      this, 1, Intent(this, PrintService::class.java).setAction(ACTION_REPOST),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL_ID) else @Suppress("DEPRECATION") Notification.Builder(this)
    if (lastPrint.isNotEmpty()) b.setSubText(lastPrint)
    if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    return b.setContentTitle(if (connected) "SuriRent printer: verbonden" else "SuriRent printer: herverbinden")
      .setContentText(text)
      .setSmallIcon(applicationInfo.icon)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setContentIntent(open)
      .setDeleteIntent(repost)
      .build()
  }

  private fun startInForeground(text: String) {
    statusText = text
    val n = notification(text)
    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    } else {
      startForeground(NOTIFICATION_ID, n)
    }
  }

  /** Connection status (shown in the settings and the notification). */
  private fun setStatus(text: String) {
    if (stopped) return
    statusText = text
    refreshNotification()
  }

  /** Result of the last print: shown next to (never instead of) the connection status. */
  private fun setLastPrint(text: String) {
    val t = java.text.SimpleDateFormat("HH:mm", java.util.Locale.US).format(java.util.Date())
    lastPrint = "$t $text"
    main.post { if (!stopped) refreshNotification() }
  }

  private fun refreshNotification() {
    (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIFICATION_ID, notification(statusText))
  }

  // Keep CPU + Wi-Fi awake so the socket survives screen-off / idle (kiosk is on power).
  private fun acquireLocks() {
    try {
      wakeLock = (getSystemService(Context.POWER_SERVICE) as android.os.PowerManager)
        .newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "SuriRent:PrintService").apply { setReferenceCounted(false); acquire() }
    } catch (e: Exception) {
      log('W', "WakeLock niet beschikbaar", e)
    }
    try {
      @Suppress("DEPRECATION")
      wifiLock = (applicationContext.getSystemService(Context.WIFI_SERVICE) as android.net.wifi.WifiManager)
        .createWifiLock(android.net.wifi.WifiManager.WIFI_MODE_FULL_HIGH_PERF, "SuriRent:PrintService").apply { setReferenceCounted(false); acquire() }
    } catch (e: Exception) {
      log('W', "WifiLock niet beschikbaar", e)
    }
  }

  // Network back → reconnect immediately instead of waiting for the next retry.
  private fun watchNetwork() {
    if (Build.VERSION.SDK_INT < 24) return
    try {
      val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
      var currentNet: android.net.Network? = null
      val cb = object : android.net.ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: android.net.Network) {
          main.post {
            val switched = currentNet != null && currentNet != network
            currentNet = network
            if (stopped) return@post
            if (!connected) {
              log('I', "Netwerk beschikbaar, opnieuw verbinden")
              connect(force = true)
            } else if (switched) {
              // e.g. Wi-Fi → mobile data: the old socket is dead, reconnect right away.
              log('I', "Ander netwerk, opnieuw verbinden")
              droppedAt = System.currentTimeMillis()
              connect(force = true)
            }
          }
        }

        // Current network gone: don't wait for the ping timeout, mark as dropped right away.
        override fun onLost(network: android.net.Network) {
          main.post {
            if (network != currentNet) return@post // late signal for an old network
            currentNet = null
            if (!stopped && connected) {
              log('W', "Netwerk weggevallen")
              droppedAt = System.currentTimeMillis()
              gen++
              ws?.cancel()
              lost(gen, S_RECONNECTING)
            }
          }
        }
      }
      cm.registerDefaultNetworkCallback(cb)
      netCallback = cb
    } catch (e: Exception) {
      log('W', "Netwerk volgen niet mogelijk", e)
    }
  }

  // ---- WebSocket ------------------------------------------------------------

  private fun targetUrl(): String {
    var url = cfg.wsUrl
    if (url.isEmpty()) return ""
    val id = cfg.deviceId
    if (id.isNotEmpty() && !url.contains("device=")) {
      url += (if (url.contains("?")) "&" else "?") + "device=" + java.net.URLEncoder.encode(id, "UTF-8")
    }
    return url
  }

  /** New connection attempt (main thread). Any older socket is closed and ignored from now on. */
  private fun connect(force: Boolean = false) {
    if (stopped) return
    if (!force && (connected || connecting)) return
    main.removeCallbacks(retry)
    retryPending = false
    val myGen = ++gen
    ws?.cancel()
    ws = null
    connected = false
    val url = targetUrl()
    if (url.isEmpty()) {
      connecting = false
      fail(myGen, "geen WebSocket-adres ingesteld")
      return
    }
    connecting = true
    attemptAt = System.currentTimeMillis()
    // Keep an error visible while retrying; otherwise show "reconnecting".
    if (!statusText.startsWith("Fout:")) setStatus(S_RECONNECTING)
    log('I', "Verbinden met $url")
    val socketIo = url.contains("/socket.io/")
    val listener = object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        main.post {
          if (myGen != gen || stopped) return@post
          connecting = false
          connected = true
          log('I', "Verbonden")
          setStatus(S_CONNECTED)
        }
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (myGen != gen) return
        // Minimal Engine.IO / Socket.IO v4: open namespace + answer pings.
        if (socketIo) {
          if (text.startsWith("0{")) webSocket.send("40")
          if (text == "2") webSocket.send("3")
        }
        val r = ReceiptFormat.parse(text) ?: return
        log('I', "PRINT_RECEIPT ontvangen (template=${r.optString("template").ifEmpty { "betaling" }})")
        worker.execute { printReceipt(r) }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(1000, null)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        main.post {
          if (myGen != gen || stopped) return@post
          log('W', "Verbinding gesloten door server ($code ${reason.ifEmpty { "-" }}), opnieuw over 5 s")
          droppedAt = System.currentTimeMillis()
          lost(myGen, S_RECONNECTING)
        }
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        main.post {
          if (myGen != gen || stopped) return@post
          val why = when {
            response != null -> "server weigert verbinding (HTTP ${response.code})"
            t is java.net.UnknownHostException -> "geen internet of server onbekend"
            t is java.net.SocketTimeoutException -> "time-out, server reageert niet"
            t is java.net.ConnectException -> "server niet bereikbaar"
            t is javax.net.ssl.SSLException -> "beveiligde verbinding mislukt"
            t is java.io.IOException -> "netwerkfout (${t.message?.takeIf { it.isNotBlank() } ?: t.javaClass.simpleName})"
            else -> t.message?.takeIf { it.isNotBlank() } ?: t.javaClass.simpleName
          }
          log('W', "Verbinding mislukt: $why, opnieuw over 5 s", t)
          // Dropped (or dropped < 30 s ago and still retrying) = "verbroken"; otherwise an error.
          if (connected) droppedAt = System.currentTimeMillis()
          if (System.currentTimeMillis() - droppedAt < 30000L) lost(myGen, S_RECONNECTING) else fail(myGen, why)
        }
      }
    }
    ws = http.newWebSocket(Request.Builder().url(url).build(), listener)
  }

  private fun lost(myGen: Int, status: String) {
    if (myGen != gen) return
    ws = null
    connected = false
    connecting = false
    setStatus(status)
    scheduleRetry()
  }

  private fun scheduleRetry() {
    main.removeCallbacks(retry)
    retryPending = true
    main.postDelayed(retry, RETRY_MS)
  }

  private fun fail(myGen: Int, why: String) {
    if (myGen != gen) return
    ws = null
    connected = false
    connecting = false
    setStatus("Fout: $why")
    scheduleRetry()
  }

  // ---- Printing (worker thread) --------------------------------------------

  private fun printReceipt(r: org.json.JSONObject) {
    val c = cfg
    if (c.method == "dialog") {
      log('W', "Printmethode is 'altijd printvenster': overgeslagen (printvenster kan niet zonder app)")
      return
    }
    if (!ReceiptFormat.hasFields(r)) {
      log('W', "PRINT_RECEIPT zonder bonvelden (alleen url/html): kan niet op de achtergrond")
      return
    }
    val key = r.toString()
    if (key == lastKey && System.currentTimeMillis() - lastPrintAt < DEDUPE_MS) {
      log('I', "Dubbele PRINT_RECEIPT binnen 15s, overgeslagen")
      return
    }
    lastKey = key
    lastPrintAt = System.currentTimeMillis()
    val ktpErr = printOnKtp(r, c)
    if (ktpErr == null) {
      setLastPrint("Bon geprint op KT-V520")
      return
    }
    if (c.btAddress.isNotEmpty()) {
      try {
        val lines = ReceiptFormat.wrap(ReceiptFormat.lines(r, 32), 32, 16)
        BtEscPos.print(this, c.btAddress, BtEscPos.bytes(lines, if (isLines(r)) (if (r.optString("size_mode") == "normal") 0 else 1) else if (c.textSizePx > 0) 1 else 0))
        log('I', "Bon geprint op Bluetooth printer")
        setLastPrint("Bon geprint op Bluetooth printer")
        return
      } catch (e: Exception) {
        log('E', "Bluetooth print mislukt", e)
        setLastPrint("Printen mislukt: ${e.message}")
        return
      }
    }
    setLastPrint("Printen mislukt: $ktpErr")
  }

  private fun isLines(r: org.json.JSONObject) = r.optString("template") == "lines"

  /** null on success, else the error. */
  private fun printOnKtp(r: org.json.JSONObject, c: PrintServiceConfig): String? {
    val p = bindKtp() ?: return "KT-V520 printserver niet gevonden"
    return try {
      // Kasbon (template "lines") always at "Groot" (30px); payment receipt at the chosen size.
      // size_mode "normal" → Normaal (0); other template "lines" → Groot (30px).
      val px = if (isLines(r)) (if (r.optString("size_mode") == "normal") 0 else 30) else c.textSizePx
      val base = if (px > 0) px else NORMAL_PX
      val cols = (384 / (base * 0.6)).toInt()
      val medCols = (384 / (base * (if (px > 0) 1.3 else 26.0 / NORMAL_PX) * 0.6)).toInt()
      val lines = ReceiptFormat.lines(r, cols, medCols)
      p.prnInit()
      val state = p.printerState
      if (state != PrinterConstant.PrinterState.PRINTER_STATE_NORMAL) {
        p.printClose()
        val msg = if (state == PrinterConstant.PrinterState.PRINTER_STATE_NOPAPER) "Geen papier" else "Printerstatus $state"
        log('E', "KT-V520 niet klaar: $msg")
        return msg
      }
      p.setPrinterGray(c.gray)
      ktpBitmaps(lines, px).forEach { p.prnBitmap(it) }
      p.prnStart()
      p.printClose()
      log('I', "Bon geprint op KT-V520 (${lines.size} regels)")
      null
    } catch (e: Exception) {
      log('E', "KT-V520 print mislukt", e)
      printer = null
      e.message ?: e.toString()
    }
  }

  /** Bind to the KingTop print server (blocking, max ~5s per candidate). */
  private fun bindKtp(): AidlPrinter? {
    printer?.takeIf { it.asBinder().isBinderAlive }?.let { return it }
    printer = null
    val intents = mutableListOf(Intent(KTP_ACTION).setPackage(KTP_PACKAGE))
    try {
      @Suppress("DEPRECATION")
      packageManager.getPackageInfo(KTP_PACKAGE, PackageManager.GET_SERVICES).services?.forEach {
        intents.add(Intent().setComponent(ComponentName(it.packageName, it.name)))
      }
    } catch (e: PackageManager.NameNotFoundException) {
      return null // not a KT-V520
    }
    for (intent in intents) {
      val latch = CountDownLatch(1)
      var result: AidlPrinter? = null
      val conn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
          try {
            AidlDeviceService.Stub.asInterface(binder)?.printer?.let { result = AidlPrinter.Stub.asInterface(it) }
          } catch (e: Exception) {
            log('E', "getPrinter mislukt", e)
          }
          latch.countDown()
        }

        override fun onServiceDisconnected(name: ComponentName?) {
          printer = null
        }
      }
      val ok = try {
        bindService(intent, conn, Context.BIND_AUTO_CREATE)
      } catch (e: Exception) {
        false
      }
      if (ok) latch.await(5, TimeUnit.SECONDS)
      if (result != null) {
        ktpConn = conn
        printer = result
        log('I', "KT-V520 verbonden")
        return result
      }
      try { unbindService(conn) } catch (e: Exception) {}
    }
    log('E', "KT-V520 printserver niet bereikbaar")
    return null
  }
}
