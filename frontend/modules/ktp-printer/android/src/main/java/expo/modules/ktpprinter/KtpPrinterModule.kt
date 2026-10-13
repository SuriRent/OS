package expo.modules.ktpprinter

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import com.kp.ktsdkservice.data.AidlErrorCode
import com.kp.ktsdkservice.data.PrinterConstant
import com.kp.ktsdkservice.printer.AidlPrinter
import com.kp.ktsdkservice.printer.AidlPrinterListener
import com.kp.ktsdkservice.printer.PrintItemObj
import com.kp.ktsdkservice.service.AidlDeviceService
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private const val TAG = "KtpPrinter"
private const val SERVICE_PACKAGE = "com.kp.ktsdkservice"
private const val DEVICE_DESCRIPTOR = "com.kp.ktsdkservice.service.AidlDeviceService"
private const val PRINTER_DESCRIPTOR = "com.kp.ktsdkservice.printer.AidlPrinter"
private val SERVICE_ACTIONS = listOf(
  "com.kp.ktsdkservice.service.DeviceService",
  "com.kp.ktsdkservice.DeviceService",
  "com.kp.ktsdkservice.service",
  "com.kp.ktsdkservice",
)
private const val BIND_TIMEOUT_MS = 4000L
private const val MAX_LOGS = 400

/** KingTop KT-V520 built-in printer (KTPsdk.aar, AIDL print service). */
class KtpPrinterModule : Module() {
  private var printer: AidlPrinter? = null
  private var connection: ServiceConnection? = null
  private var boundTo: String? = null
  private val main = Handler(Looper.getMainLooper())
  private val logs = ArrayDeque<String>()
  private val time = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context lost")

  // Logcat (tag KtpPrinter) + in-app buffer, readable via getLogs().
  private fun log(level: Char, msg: String, e: Throwable? = null) {
    when (level) {
      'E' -> Log.e(TAG, msg, e)
      'W' -> Log.w(TAG, msg, e)
      else -> Log.i(TAG, msg, e)
    }
    val line = "${time.format(Date())} $level $msg" + (e?.let { " | ${it.javaClass.simpleName}: ${it.message}" } ?: "")
    synchronized(logs) {
      logs.addLast(line)
      while (logs.size > MAX_LOGS) logs.removeFirst()
    }
  }

  override fun definition() = ModuleDefinition {
    Name("KtpPrinter")

    Constants(
      "FONT_SMALL" to PrinterConstant.FontSize.SMALL,
      "FONT_NORMAL" to PrinterConstant.FontSize.NORMAL,
      "FONT_LARGE" to PrinterConstant.FontSize.LARGE,
      "FONT_XLARGE" to PrinterConstant.FontSize.XLARGE,
    )

    OnCreate {
      log('I', "Module geladen (Android ${Build.VERSION.RELEASE}, SDK ${Build.VERSION.SDK_INT}, ${Build.MANUFACTURER} ${Build.MODEL})")
    }

    AsyncFunction("bindServer") { promise: Promise -> bindServer(promise) }

    // lines: [{ text, size, bold, align }], method: "text" (printText) | "label" (prnStr/prnStart)
    // fontPx > 0 (label only): lines rendered as a bitmap at that text height.
    AsyncFunction("printReceipt") { lines: List<Map<String, Any?>>, gray: Int, method: String, fontPx: Int, promise: Promise ->
      if (method == "label") printLabel(lines, gray, fontPx, promise) else printReceipt(lines, gray, promise)
    }

    AsyncFunction("diagnose") { diagnose() }
    AsyncFunction("getLogs") { synchronized(logs) { logs.toList() } }
    AsyncFunction("clearLogs") { synchronized(logs) { logs.clear() } }

    OnDestroy { unbind() }
  }

  // ---- Diagnose ------------------------------------------------------------

  private fun diagnose(): Map<String, Any?> {
    val out = mutableMapOf<String, Any?>()
    out["device"] = "${Build.MANUFACTURER} ${Build.MODEL} (Android ${Build.VERSION.RELEASE}, SDK ${Build.VERSION.SDK_INT})"
    out["bound"] = printer != null
    out["boundTo"] = boundTo
    try {
      @Suppress("DEPRECATION")
      val info = context.packageManager.getPackageInfo(
        SERVICE_PACKAGE, PackageManager.GET_SERVICES or PackageManager.GET_PERMISSIONS,
      )
      out["serviceInstalled"] = true
      out["serviceVersion"] = info.versionName
      out["services"] = info.services?.map {
        val perm = it.permission
        val granted = perm == null ||
          context.packageManager.checkPermission(perm, context.packageName) == PackageManager.PERMISSION_GRANTED
        "${it.name} exported=${it.exported} enabled=${it.enabled} permission=${perm ?: "-"} granted=$granted"
      } ?: emptyList<String>()
      out["declaredPermissions"] = info.permissions?.map { it.name } ?: emptyList<String>()
    } catch (e: PackageManager.NameNotFoundException) {
      out["serviceInstalled"] = false
    } catch (e: Exception) {
      out["serviceError"] = e.toString()
    }
    printer?.let { p ->
      try {
        out["printerState"] = stateName(p.printerState)
      } catch (e: Exception) {
        out["printerState"] = "fout: $e"
      }
      try {
        out["spVersion"] = p.spVersion
      } catch (e: Exception) {
        out["spVersion"] = "fout: $e"
      }
    }
    log('I', "Diagnose: $out")
    return out
  }

  // ---- bindServer ----------------------------------------------------------

  private fun candidateIntents(): List<Intent> {
    val intents = mutableListOf<Intent>()
    // Documented action first.
    intents.add(Intent(SERVICE_ACTIONS[0]).setPackage(SERVICE_PACKAGE))
    try {
      @Suppress("DEPRECATION")
      val info = context.packageManager.getPackageInfo(SERVICE_PACKAGE, PackageManager.GET_SERVICES)
      log('I', "Printserver $SERVICE_PACKAGE gevonden, versie ${info.versionName}")
      info.services?.forEach {
        log('I', "  service ${it.name} exported=${it.exported} permission=${it.permission ?: "-"}")
        intents.add(Intent().setComponent(ComponentName(it.packageName, it.name)))
      }
    } catch (e: PackageManager.NameNotFoundException) {
      log('E', "Printserver-app $SERVICE_PACKAGE is NIET geïnstalleerd (of niet zichtbaar)")
    }
    SERVICE_ACTIONS.drop(1).forEach { intents.add(Intent(it).setPackage(SERVICE_PACKAGE)) }
    return intents
  }

  private fun bindServer(promise: Promise) {
    if (printer?.asBinder()?.isBinderAlive == true) {
      promise.resolve(true)
      return
    }
    printer = null
    log('I', "bindServer gestart")
    main.post { tryBind(candidateIntents(), 0, promise) }
  }

  private fun describe(i: Intent) = i.component?.flattenToShortString() ?: "action=${i.action}"

  private fun tryBind(intents: List<Intent>, index: Int, promise: Promise) {
    if (index >= intents.size) {
      log('E', "bindServer mislukt: geen werkende KingTop printservice gevonden")
      promise.resolve(false)
      return
    }
    val intent = intents[index]
    var settled = false
    val next = { conn: ServiceConnection ->
      safeUnbind(conn)
      tryBind(intents, index + 1, promise)
    }
    val conn = object : ServiceConnection {
      override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
        if (settled) return
        settled = true
        try {
          val desc = binder?.interfaceDescriptor
          log('I', "Verbonden met ${name?.flattenToShortString()}, interface=$desc")
          if (desc != null && desc != DEVICE_DESCRIPTOR) {
            log('W', "Verkeerde interface (verwacht $DEVICE_DESCRIPTOR), volgende proberen")
            next(this)
            return
          }
          val pb = AidlDeviceService.Stub.asInterface(binder)?.printer
          val pdesc = pb?.interfaceDescriptor
          log('I', "getPrinter() → ${if (pb == null) "null" else "binder, interface=$pdesc"}")
          if (pb != null && (pdesc == null || pdesc == PRINTER_DESCRIPTOR)) {
            printer = AidlPrinter.Stub.asInterface(pb)
            connection = this
            boundTo = name?.flattenToShortString()
            log('I', "Printer klaar via $boundTo")
            promise.resolve(true)
            return
          }
          log('W', "Service ${name?.flattenToShortString()} gaf geen geldige printer")
        } catch (e: Exception) {
          log('E', "getPrinter mislukt op ${name?.flattenToShortString()}", e)
        }
        next(this)
      }

      override fun onServiceDisconnected(name: ComponentName?) {
        log('W', "Printserver verbinding verbroken: ${name?.flattenToShortString()}")
        printer = null
        connection = null
        boundTo = null
      }

      override fun onNullBinding(name: ComponentName?) {
        log('W', "onNullBinding: ${name?.flattenToShortString()} geeft geen binder")
      }

      override fun onBindingDied(name: ComponentName?) {
        log('W', "onBindingDied: ${name?.flattenToShortString()}")
      }
    }
    log('I', "bindService(${describe(intent)})")
    val ok = try {
      context.bindService(intent, conn, Context.BIND_AUTO_CREATE)
    } catch (e: SecurityException) {
      log('E', "Geen toestemming om te verbinden met ${describe(intent)} (permissie ontbreekt)", e)
      false
    } catch (e: Exception) {
      log('E', "bindService fout voor ${describe(intent)}", e)
      false
    }
    if (!ok) {
      log('W', "bindService(${describe(intent)}) = false")
      settled = true
      next(conn)
      return
    }
    main.postDelayed({
      if (!settled) {
        settled = true
        log('W', "bindService timeout (${BIND_TIMEOUT_MS}ms) voor ${describe(intent)}")
        next(conn)
      }
    }, BIND_TIMEOUT_MS)
  }

  private fun safeUnbind(conn: ServiceConnection) {
    try {
      context.unbindService(conn)
    } catch (e: Exception) {
      // not bound
    }
  }

  private fun unbind() {
    connection?.let { safeUnbind(it) }
    connection = null
    printer = null
    boundTo = null
  }

  // ---- Printing ------------------------------------------------------------

  private fun stateName(state: Int): String = when (state) {
    PrinterConstant.PrinterState.PRINTER_STATE_NORMAL -> "NORMAL($state)"
    PrinterConstant.PrinterState.PRINTER_STATE_NOPAPER -> "Geen papier($state)"
    PrinterConstant.PrinterState.PRINTER_STATE_HIGHTEMP -> "Printer te heet($state)"
    PrinterConstant.PrinterState.PRINTER_STATE_NOT_OPEN -> "Printer niet geopend($state)"
    PrinterConstant.PrinterState.PRINTER_STATE_DEV_ERROR -> "Printerfout($state)"
    PrinterConstant.PrinterState.PRINTER_STATE_UNKNOWN -> "Onbekend($state)"
    else -> "Onbekende status $state"
  }

  private fun errorName(code: Int): String = when (code) {
    AidlErrorCode.Printer.ERROR_PRINT_NOPAPER -> "Geen papier"
    AidlErrorCode.Printer.ERROR_PRINT_HOT -> "Printer te heet"
    AidlErrorCode.Printer.ERROR_DEV_NOT_OPEN -> "Printer niet geopend"
    AidlErrorCode.Printer.ERROR_DEV_IS_BUSY -> "Printer bezet"
    AidlErrorCode.Printer.ERROR_PRINT_ILLIGALARGUMENT -> "Ongeldige printdata"
    AidlErrorCode.Printer.ERROR_PRINT_TEXT_OTHER -> "Tekstprintfout"
    AidlErrorCode.Printer.ERROR_PRINT_UNKNOWN -> "Onbekende printerfout"
    else -> "Printerfout $code"
  }

  private fun toItem(line: Map<String, Any?>, gray: Int): PrintItemObj {
    val text = line["text"]?.toString() ?: ""
    val size = (line["size"] as? Number)?.toInt() ?: PrinterConstant.FontSize.NORMAL
    val bold = line["bold"] == true
    val align = when (line["align"]) {
      "center" -> PrintItemObj.ALIGN.CENTER
      "right" -> PrintItemObj.ALIGN.RIGHT
      else -> PrintItemObj.ALIGN.LEFT
    }
    // Per-line density defaults to 50 (lightest) → use the requested gray.
    return PrintItemObj(text, size, bold, align).apply { setGrayscale(gray) }
  }

  /** True when the printer is ready; otherwise rejects the promise. */
  private fun readyState(p: AidlPrinter, promise: Promise): Boolean {
    var state = p.printerState
    log('I', "getPrinterState = ${stateName(state)}")
    if (state == PrinterConstant.PrinterState.PRINTER_STATE_NOT_OPEN) {
      try {
        log('I', "prnInit() (printer niet geopend)")
        p.prnInit()
      } catch (e: Exception) {
        log('W', "prnInit mislukt", e)
      }
      state = p.printerState
      log('I', "getPrinterState na prnInit = ${stateName(state)}")
    }
    if (state != PrinterConstant.PrinterState.PRINTER_STATE_NORMAL) {
      log('E', "Printer niet klaar: ${stateName(state)}")
      promise.reject("E_STATE", stateName(state), null)
      return false
    }
    return true
  }

  // Thermal paper: printText + listener (no printClose: that is the label API
  // and can cancel the job still in the printer buffer).
  private fun printReceipt(lines: List<Map<String, Any?>>, gray: Int, promise: Promise) {
    val p = printer
    if (p == null) {
      log('E', "printReceipt: printer niet verbonden")
      promise.reject("E_NOT_BOUND", "KT-V520 printer niet verbonden", null)
      return
    }
    try {
      if (!readyState(p, promise)) return
      p.setPrinterGray(gray)
      log('I', "setPrinterGray($gray)")
      val mode = p.setPrintMode(0)
      log('I', "setPrintMode(0) = $mode")
      val items = lines.map { toItem(it, gray) }
      log('I', "printText: ${items.size} regels, eerste regel '${items.firstOrNull()?.text}'")
      val start = System.currentTimeMillis()
      p.printText(items, object : AidlPrinterListener.Stub() {
        private var settled = false

        override fun onPrintFinish() {
          val ms = System.currentTimeMillis() - start
          log('I', "onPrintFinish na ${ms}ms")
          if (ms < 300) log('W', "onPrintFinish erg snel – mogelijk is er niets geprint")
          try {
            log('I', "getPrinterState na print = ${stateName(p.printerState)}")
          } catch (e: Exception) {
            log('W', "getPrinterState na print mislukt", e)
          }
          if (settled) return
          settled = true
          promise.resolve(true)
        }

        override fun onError(code: Int) {
          val msg = errorName(code)
          log('E', "onError($code): $msg na ${System.currentTimeMillis() - start}ms")
          if (settled) return
          settled = true
          promise.reject("E_PRINT_$code", msg, null)
        }
      })
      log('I', "printText aangeroepen, wacht op listener...")
    } catch (e: Exception) {
      log('E', "printReceipt mislukt", e)
      promise.reject("E_PRINT", e.message ?: e.toString(), e)
    }
  }

  // Alternative: "label" interface (prnInit → prnStr/prnBitmap → prnStart → printClose).
  private fun printLabel(lines: List<Map<String, Any?>>, gray: Int, fontPx: Int, promise: Promise) {
    val p = printer
    if (p == null) {
      log('E', "printLabel: printer niet verbonden")
      promise.reject("E_NOT_BOUND", "KT-V520 printer niet verbonden", null)
      return
    }
    try {
      log('I', "printLabel: prnInit()")
      p.prnInit()
      log('I', "printLabel: getPrinterState = ${stateName(p.printerState)}")
      p.setPrinterGray(gray)
      if (fontPx > 0) {
        val parts = renderBitmaps(lines, fontPx)
        parts.forEach { p.prnBitmap(it) }
        log('I', "printLabel: ${lines.size} regels als bitmap (tekst ${fontPx}px, ${parts.size} delen), prnStart()")
      } else {
        lines.forEach { p.prnStr((it["text"]?.toString() ?: "") + "\n") }
        log('I', "printLabel: ${lines.size} regels via prnStr, prnStart()")
      }
      val start = System.currentTimeMillis()
      p.prnStart()
      log('I', "printLabel: prnStart klaar na ${System.currentTimeMillis() - start}ms, state = ${stateName(p.printerState)}")
      p.printClose()
      log('I', "printLabel: printClose()")
      promise.resolve(true)
    } catch (e: Exception) {
      log('E', "printLabel mislukt", e)
      promise.reject("E_PRINT", e.message ?: e.toString(), e)
    }
  }

  // Draw the receipt lines (monospace, black on white) at 384 dots (58mm),
  // split into parts so each bitmap stays well below the binder limit.
  private fun renderBitmaps(lines: List<Map<String, Any?>>, fontPx: Int): List<Bitmap> {
    val width = 384
    val rows = mutableListOf<Triple<String, Paint, String>>()
    lines.forEach { l ->
      val big = (l["size"] as? Number)?.toInt() == PrinterConstant.FontSize.LARGE
      val paint = Paint().apply {
        color = Color.BLACK
        isAntiAlias = false
        typeface = Typeface.create(Typeface.MONOSPACE, if (l["bold"] == true || big) Typeface.BOLD else Typeface.NORMAL)
        textSize = if (big) fontPx * 1.4f else fontPx.toFloat()
      }
      val align = l["align"]?.toString() ?: "left"
      var text = l["text"]?.toString() ?: ""
      // Safety wrap if a line is still wider than the paper.
      while (text.isNotEmpty()) {
        val n = paint.breakText(text, true, width.toFloat(), null).coerceAtLeast(1)
        rows.add(Triple(text.substring(0, n), paint, align))
        text = text.substring(n)
      }
      if ((l["text"]?.toString() ?: "").isEmpty()) rows.add(Triple(" ", paint, align))
    }
    val parts = mutableListOf<Bitmap>()
    var i = 0
    while (i < rows.size) {
      val chunk = mutableListOf<Triple<String, Paint, String>>()
      var h = 0
      while (i < rows.size && (h < 240 || chunk.isEmpty())) {
        chunk.add(rows[i])
        h += (rows[i].second.textSize * 1.25f).toInt()
        i++
      }
      val bmp = Bitmap.createBitmap(width, h, Bitmap.Config.ARGB_8888)
      val c = Canvas(bmp)
      c.drawColor(Color.WHITE)
      var y = 0f
      chunk.forEach { (t, paint, align) ->
        val lh = (paint.textSize * 1.25f).toInt()
        val w = paint.measureText(t)
        val x = when (align) {
          "center" -> (width - w) / 2f
          "right" -> width - w
          else -> 0f
        }.coerceAtLeast(0f)
        c.drawText(t, x, y + paint.textSize, paint)
        y += lh
      }
      parts.add(bmp)
    }
    return parts
  }
}
