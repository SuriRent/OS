package expo.modules.ktpprinter

import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Base64
import android.util.Log
import java.io.IOException
import java.util.UUID
import com.kp.ktsdkservice.data.AidlErrorCode
import com.kp.ktsdkservice.data.PrinterConstant
import com.kp.ktsdkservice.printer.AidlPrinter
import com.kp.ktsdkservice.printer.AidlPrinterListener
import com.kp.ktsdkservice.printer.PrintItemObj
import com.kp.ktsdkservice.service.AidlDeviceService
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val TAG = "KtpPrinter"
private const val SERVICE_PACKAGE = "com.kp.ktsdkservice"
private val SERVICE_ACTIONS = listOf(
  "com.kp.ktsdkservice.service.DeviceService",
  "com.kp.ktsdkservice.DeviceService",
  "com.kp.ktsdkservice.service",
  "com.kp.ktsdkservice",
)
private const val BIND_TIMEOUT_MS = 4000L

class KtpPrinterModule : Module() {
  private var printer: AidlPrinter? = null
  private var connection: ServiceConnection? = null
  private val main = Handler(Looper.getMainLooper())

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context lost")

  override fun definition() = ModuleDefinition {
    Name("KtpPrinter")

    Constants(
      "FONT_SMALL" to PrinterConstant.FontSize.SMALL,
      "FONT_NORMAL" to PrinterConstant.FontSize.NORMAL,
      "FONT_LARGE" to PrinterConstant.FontSize.LARGE,
      "FONT_XLARGE" to PrinterConstant.FontSize.XLARGE,
    )

    AsyncFunction("bindServer") { promise: Promise -> bindServer(promise) }

    AsyncFunction("getPrinterState") { ->
      printer?.printerState ?: PrinterConstant.PrinterState.PRINTER_STATE_NOT_OPEN
    }

    // lines: [{ text, size, bold, align: "left"|"center"|"right" }]
    AsyncFunction("printReceipt") { lines: List<Map<String, Any?>>, gray: Int, baseFont: Int, promise: Promise ->
      printReceipt(lines, gray, baseFont, promise)
    }

    OnDestroy { unbind() }

    // ---- Bluetooth ESC/POS ----
    AsyncFunction("getPairedPrinters") { ->
      val adapter = bluetoothAdapter() ?: throw IllegalStateException("Geen Bluetooth op dit apparaat")
      if (!adapter.isEnabled) throw IllegalStateException("Bluetooth staat uit")
      try {
        adapter.bondedDevices.map { mapOf("name" to (it.name ?: it.address), "address" to it.address) }
      } catch (e: SecurityException) {
        throw IllegalStateException("Geen toestemming voor Bluetooth (Apparaten in de buurt)")
      }
    }

    AsyncFunction("btPrint") { address: String, base64: String ->
      btPrint(address, Base64.decode(base64, Base64.DEFAULT))
      true
    }
  }

  private fun bluetoothAdapter(): BluetoothAdapter? =
    (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

  private fun btPrint(address: String, bytes: ByteArray) {
    val adapter = bluetoothAdapter() ?: throw IllegalStateException("Geen Bluetooth op dit apparaat")
    if (!adapter.isEnabled) throw IllegalStateException("Bluetooth staat uit")
    val spp = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    try {
      val device = adapter.getRemoteDevice(address)
      try { adapter.cancelDiscovery() } catch (e: SecurityException) { Log.w(TAG, "cancelDiscovery: ${e.message}") }
      var socket: BluetoothSocket = device.createRfcommSocketToServiceRecord(spp)
      try {
        socket.connect()
      } catch (e: IOException) {
        Log.w(TAG, "BT secure connect failed, trying insecure", e)
        try { socket.close() } catch (c: IOException) { Log.w(TAG, "close: ${c.message}") }
        socket = device.createInsecureRfcommSocketToServiceRecord(spp)
        socket.connect()
      }
      socket.use {
        it.outputStream.write(bytes)
        it.outputStream.flush()
        Thread.sleep(600) // let the printer drain its buffer before closing
      }
      Log.i(TAG, "BT print ok: ${bytes.size} bytes naar $address")
    } catch (e: SecurityException) {
      Log.e(TAG, "BT permission", e)
      throw IllegalStateException("Geen toestemming voor Bluetooth (Apparaten in de buurt)")
    } catch (e: IOException) {
      Log.e(TAG, "BT print failed", e)
      throw IllegalStateException("Bluetooth-printer niet bereikbaar: ${e.message}")
    }
  }

  // ---- Binding -------------------------------------------------------------

  private fun candidateIntents(): List<Intent> {
    val pm = context.packageManager
    val intents = mutableListOf<Intent>()
    try {
      @Suppress("DEPRECATION")
      val info = pm.getPackageInfo(SERVICE_PACKAGE, PackageManager.GET_SERVICES)
      info.services?.forEach { s ->
        intents.add(Intent().setComponent(ComponentName(s.packageName, s.name)))
      }
      Log.i(TAG, "Services in $SERVICE_PACKAGE: ${info.services?.joinToString { it.name }}")
    } catch (e: PackageManager.NameNotFoundException) {
      Log.e(TAG, "Print server package $SERVICE_PACKAGE not installed")
    }
    SERVICE_ACTIONS.forEach { intents.add(Intent(it).setPackage(SERVICE_PACKAGE)) }
    return intents
  }

  private fun bindServer(promise: Promise) {
    if (printer != null) {
      promise.resolve(true)
      return
    }
    main.post { tryBind(candidateIntents(), 0, promise) }
  }

  private fun tryBind(intents: List<Intent>, index: Int, promise: Promise) {
    if (index >= intents.size) {
      Log.e(TAG, "bindServer failed: no KTP print server found")
      promise.resolve(false)
      return
    }
    val intent = intents[index]
    var settled = false
    val conn = object : ServiceConnection {
      override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
        if (settled) return
        try {
          val device = AidlDeviceService.Stub.asInterface(binder)
          val p = device?.printer?.let { AidlPrinter.Stub.asInterface(it) }
          if (p != null) {
            settled = true
            printer = p
            connection = this
            Log.i(TAG, "Bound to print server: $name")
            promise.resolve(true)
            return
          }
          Log.w(TAG, "Service $name returned no printer")
        } catch (e: Exception) {
          Log.e(TAG, "getPrinter failed on $name", e)
        }
        settled = true
        safeUnbind(this)
        tryBind(intents, index + 1, promise)
      }

      override fun onServiceDisconnected(name: ComponentName?) {
        Log.w(TAG, "Print server disconnected: $name")
        printer = null
        connection = null
      }
    }
    val ok = try {
      context.bindService(intent, conn, Context.BIND_AUTO_CREATE)
    } catch (e: Exception) {
      Log.e(TAG, "bindService threw for $intent", e)
      false
    }
    if (!ok) {
      safeUnbind(conn)
      tryBind(intents, index + 1, promise)
      return
    }
    main.postDelayed({
      if (!settled) {
        settled = true
        Log.w(TAG, "bindService timeout for $intent")
        safeUnbind(conn)
        tryBind(intents, index + 1, promise)
      }
    }, BIND_TIMEOUT_MS)
  }

  private fun safeUnbind(conn: ServiceConnection) {
    try { context.unbindService(conn) } catch (e: Exception) { Log.w(TAG, "unbindService: ${e.message}") }
  }

  private fun unbind() {
    connection?.let { safeUnbind(it) }
    connection = null
    printer = null
  }

  // ---- Printing ------------------------------------------------------------

  private fun stateName(state: Int): String = when (state) {
    PrinterConstant.PrinterState.PRINTER_STATE_NORMAL -> "NORMAL"
    PrinterConstant.PrinterState.PRINTER_STATE_NOPAPER -> "NOPAPER"
    PrinterConstant.PrinterState.PRINTER_STATE_HIGHTEMP -> "HIGHTEMP"
    PrinterConstant.PrinterState.PRINTER_STATE_NOT_OPEN -> "NOT_OPEN"
    PrinterConstant.PrinterState.PRINTER_STATE_DEV_ERROR -> "DEV_ERROR"
    else -> "UNKNOWN($state)"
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

  private fun toItem(line: Map<String, Any?>): PrintItemObj {
    val text = line["text"]?.toString() ?: ""
    val size = (line["size"] as? Number)?.toInt() ?: PrinterConstant.FontSize.NORMAL
    val bold = line["bold"] == true
    val align = when (line["align"]) {
      "center" -> PrintItemObj.ALIGN.CENTER
      "right" -> PrintItemObj.ALIGN.RIGHT
      else -> PrintItemObj.ALIGN.LEFT
    }
    return PrintItemObj(text, size, bold, align)
  }

  private fun printReceipt(lines: List<Map<String, Any?>>, gray: Int, baseFont: Int, promise: Promise) {
    val p = printer
    if (p == null) {
      promise.reject("E_NOT_BOUND", "KTP print server niet verbonden (bindServer)", null)
      return
    }
    try {
      // 1. Printer status (open the printer once if it reports NOT_OPEN)
      var state = p.printerState
      Log.i(TAG, "getPrinterState = ${stateName(state)}")
      if (state == PrinterConstant.PrinterState.PRINTER_STATE_NOT_OPEN) {
        try { p.prnInit() } catch (e: Exception) { Log.w(TAG, "prnInit failed", e) }
        state = p.printerState
        Log.i(TAG, "getPrinterState na prnInit = ${stateName(state)}")
      }
      if (state != PrinterConstant.PrinterState.PRINTER_STATE_NORMAL) {
        promise.reject("E_STATE", "Printer niet beschikbaar: ${stateName(state)}", null)
        return
      }
      // 2. Density, 3. thermal mode, base font
      p.setPrinterGray(gray)
      val mode = p.setPrintMode(0)
      Log.i(TAG, "setPrinterGray($gray), setPrintMode(0) = $mode")
      p.prnFontSet(baseFont, baseFont)

      // 4. Text lines + listener
      val items = lines.map { toItem(it) }
      Log.i(TAG, "printText: ${items.size} regels")
      p.printText(items, object : AidlPrinterListener.Stub() {
        private var settled = false

        override fun onPrintFinish() {
          Log.i(TAG, "onPrintFinish")
          if (settled) return
          settled = true
          close(p)
          promise.resolve(true)
        }

        override fun onError(code: Int) {
          val msg = errorName(code)
          Log.e(TAG, "AidlPrinterListener.onError($code): $msg")
          if (settled) return
          settled = true
          close(p)
          promise.reject("E_PRINT_$code", msg, null)
        }
      })
    } catch (e: Exception) {
      Log.e(TAG, "printReceipt failed", e)
      close(p)
      promise.reject("E_PRINT", e.message ?: e.toString(), e)
    }
  }

  // 5. Always close the printer after printing.
  private fun close(p: AidlPrinter) {
    try {
      p.printClose()
      Log.i(TAG, "printClose")
    } catch (e: Exception) {
      Log.e(TAG, "printClose failed", e)
    }
  }
}
