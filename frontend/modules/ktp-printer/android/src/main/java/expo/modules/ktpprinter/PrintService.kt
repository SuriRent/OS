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
private const val DEDUPE_MS = 15000L
private const val KTP_PACKAGE = "com.kp.ktsdkservice"
private const val KTP_ACTION = "com.kp.ktsdkservice.service.DeviceService"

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

    fun start(context: Context) {
      val i = Intent(context, PrintService::class.java)
      try {
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i) else context.startService(i)
      } catch (e: Exception) {
        KtpLogs.add(TAG, 'E', "[service] Starten mislukt", e)
      }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, PrintService::class.java))
    }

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
    .pingInterval(25, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .build()
  private var ws: WebSocket? = null
  private var wsKey = ""
  private var backoffMs = 2000L
  private var stopped = false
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
    startInForeground("Verbinding maken...")
    log('I', "Gestart")
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    startInForeground(statusText.takeIf { running && it != "Uit" } ?: "Verbinding maken...")
    if (intent?.action == ACTION_RELOAD) log('I', "Instellingen gewijzigd")
    connect(force = intent?.action == ACTION_RELOAD)
    return START_STICKY
  }

  override fun onDestroy() {
    stopped = true
    running = false
    connected = false
    statusText = "Uit"
    main.removeCallbacksAndMessages(null)
    ws?.close(1000, "service gestopt")
    ws = null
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
    val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL_ID) else @Suppress("DEPRECATION") Notification.Builder(this)
    return b.setContentTitle("SuriRent printer actief")
      .setContentText(text)
      .setSmallIcon(applicationInfo.icon)
      .setOngoing(true)
      .setContentIntent(open)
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

  private fun setStatus(text: String) {
    if (stopped) return
    statusText = text
    (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIFICATION_ID, notification(text))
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

  private fun connect(force: Boolean = false) {
    if (stopped) return
    val url = targetUrl()
    if (!force && ws != null && url == wsKey) return
    ws?.close(1000, "opnieuw verbinden")
    ws = null
    connected = false
    if (url.isEmpty()) {
      setStatus("Geen WebSocket-adres ingesteld")
      log('W', "Geen WebSocket-adres; open de webapp één keer of vul het adres in")
      return
    }
    wsKey = url
    log('I', "Verbinden met $url")
    val socketIo = url.contains("/socket.io/")
    ws = http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (webSocket !== ws) return
        connected = true
        backoffMs = 2000L
        log('I', "Verbonden")
        setStatus("Verbonden, wacht op printopdrachten")
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (webSocket !== ws) return
        // Minimal Engine.IO / Socket.IO v4: open namespace + answer pings.
        if (socketIo) {
          if (text.startsWith("0{")) webSocket.send("40")
          if (text == "2") webSocket.send("3")
        }
        val r = ReceiptFormat.parse(text) ?: return
        log('I', "PRINT_RECEIPT ontvangen (template=${r.optString("template").ifEmpty { "betaling" }})")
        worker.execute { printReceipt(r) }
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = lost(webSocket, "gesloten ($code $reason)")

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
        lost(webSocket, "fout: ${t.message}${response?.let { " (HTTP ${it.code})" } ?: ""}")
    })
  }

  private fun lost(webSocket: WebSocket, why: String) {
    if (webSocket !== ws || stopped) return
    ws = null
    connected = false
    log('W', "Verbinding $why, opnieuw over ${backoffMs / 1000}s")
    setStatus("Geen verbinding, opnieuw proberen...")
    main.postDelayed({ connect() }, backoffMs)
    backoffMs = (backoffMs * 2).coerceAtMost(60000L)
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
      setStatus("Laatste bon geprint op KT-V520")
      return
    }
    if (c.btAddress.isNotEmpty()) {
      try {
        val lines = ReceiptFormat.wrap(ReceiptFormat.lines(r, 32), 32, 16)
        BtEscPos.print(this, c.btAddress, BtEscPos.bytes(lines, if (isLines(r)) (if (r.optString("size_mode") == "normal") 0 else 1) else if (c.textSizePx > 0) 1 else 0))
        log('I', "Bon geprint op Bluetooth printer")
        setStatus("Laatste bon geprint op Bluetooth printer")
        return
      } catch (e: Exception) {
        log('E', "Bluetooth print mislukt", e)
        setStatus("Printen mislukt: ${e.message}")
        return
      }
    }
    setStatus("Printen mislukt: $ktpErr")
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
