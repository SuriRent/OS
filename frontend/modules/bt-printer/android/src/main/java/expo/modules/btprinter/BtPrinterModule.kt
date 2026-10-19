package expo.modules.btprinter

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.charset.Charset
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

private const val TAG = "BtPrinter"
private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
private const val PAIR_TIMEOUT_MS = 60000L
private const val MAX_LOGS = 300

/** Bluetooth thermal printers: discovery, pairing and ESC/POS printing (58mm). */
@SuppressLint("MissingPermission") // runtime permissions are requested in JS
class BtPrinterModule : Module() {
  private var discoveryReceiver: BroadcastReceiver? = null
  private val main = Handler(Looper.getMainLooper())
  private val logs = ArrayDeque<String>()
  private val time = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context lost")

  private val adapter: BluetoothAdapter?
    get() = (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

  private fun log(level: Char, msg: String, e: Throwable? = null) {
    if (level == 'E') Log.e(TAG, msg, e) else Log.i(TAG, msg, e)
    val line = "${time.format(Date())} $level $msg" + (e?.let { " | ${it.javaClass.simpleName}: ${it.message}" } ?: "")
    synchronized(logs) {
      logs.addLast(line)
      while (logs.size > MAX_LOGS) logs.removeFirst()
    }
  }

  private fun requireAdapter(): BluetoothAdapter {
    val a = adapter ?: throw IllegalStateException("Dit apparaat heeft geen Bluetooth")
    if (!a.isEnabled) throw IllegalStateException("Bluetooth staat uit")
    return a
  }

  private fun deviceMap(d: BluetoothDevice): Map<String, Any?> {
    val major = try { d.bluetoothClass?.majorDeviceClass } catch (e: Exception) { null }
    return mapOf(
      "name" to (try { d.name } catch (e: Exception) { null } ?: ""),
      "address" to d.address,
      "bonded" to (d.bondState == BluetoothDevice.BOND_BONDED),
      // Most thermal printers report "imaging" (or nothing at all).
      "printer" to (major == BluetoothClass.Device.Major.IMAGING),
    )
  }

  override fun definition() = ModuleDefinition {
    Name("BtPrinter")

    Events("onDeviceFound", "onDiscoveryFinished")

    Function("isSupported") { adapter != null }
    Function("isEnabled") { adapter?.isEnabled == true }
    Function("requestEnable") {
      val intent = Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      (appContext.currentActivity ?: context).startActivity(intent)
    }

    AsyncFunction("getBondedDevices") {
      requireAdapter().bondedDevices.map { deviceMap(it) }
    }

    AsyncFunction("startDiscovery") {
      val a = requireAdapter()
      stopDiscovery()
      val receiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context?, intent: Intent?) {
          when (intent?.action) {
            BluetoothDevice.ACTION_FOUND -> {
              @Suppress("DEPRECATION")
              val d: BluetoothDevice? = if (Build.VERSION.SDK_INT >= 33) {
                intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
              } else {
                intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
              }
              d?.let {
                val m = deviceMap(it)
                log('I', "Gevonden: ${m["name"]} ${m["address"]}")
                sendEvent("onDeviceFound", m)
              }
            }
            BluetoothAdapter.ACTION_DISCOVERY_FINISHED -> {
              log('I', "Zoeken klaar")
              sendEvent("onDiscoveryFinished", mapOf<String, Any?>())
            }
          }
        }
      }
      val filter = IntentFilter().apply {
        addAction(BluetoothDevice.ACTION_FOUND)
        addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED)
      }
      if (Build.VERSION.SDK_INT >= 33) {
        context.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
      } else {
        context.registerReceiver(receiver, filter)
      }
      discoveryReceiver = receiver
      val ok = a.startDiscovery()
      log('I', "startDiscovery = $ok")
      ok
    }

    AsyncFunction("stopDiscovery") { stopDiscovery() }

    AsyncFunction("pair") { address: String, promise: Promise -> pair(address, promise) }

    // lines: [{ text, size (16 = large), bold, align }]; scale 0 normal, 1 double height, 2 double size.
    AsyncFunction("print") { address: String, lines: List<Map<String, Any?>>, scale: Int ->
      print(address, escPos(lines, scale))
      true
    }

    AsyncFunction("getLogs") { synchronized(logs) { logs.toList() } }
    AsyncFunction("clearLogs") { synchronized(logs) { logs.clear() } }

    OnDestroy { stopDiscovery() }
  }

  private fun stopDiscovery() {
    try {
      adapter?.cancelDiscovery()
    } catch (e: Exception) {
      // no permission / adapter off
    }
    discoveryReceiver?.let {
      try {
        context.unregisterReceiver(it)
      } catch (e: Exception) {
        // not registered
      }
    }
    discoveryReceiver = null
  }

  private fun pair(address: String, promise: Promise) {
    val device = try {
      requireAdapter().getRemoteDevice(address)
    } catch (e: Exception) {
      promise.reject("E_BT", e.message ?: e.toString(), e)
      return
    }
    if (device.bondState == BluetoothDevice.BOND_BONDED) {
      promise.resolve(true)
      return
    }
    stopDiscovery()
    var settled = false
    lateinit var receiver: BroadcastReceiver
    fun settle(ok: Boolean) {
      if (settled) return
      settled = true
      try {
        context.unregisterReceiver(receiver)
      } catch (e: Exception) {
        // already unregistered
      }
      log('I', "Koppelen $address: ${if (ok) "gelukt" else "mislukt"}")
      promise.resolve(ok)
    }
    receiver = object : BroadcastReceiver() {
      override fun onReceive(c: Context?, intent: Intent?) {
        val i = intent ?: return
        @Suppress("DEPRECATION")
        val d: BluetoothDevice? = i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
        if (d?.address != address) return
        when (i.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.ERROR)) {
          BluetoothDevice.BOND_BONDED -> settle(true)
          BluetoothDevice.BOND_NONE -> settle(false)
        }
      }
    }
    val filter = IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED)
    if (Build.VERSION.SDK_INT >= 33) {
      context.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
    } else {
      context.registerReceiver(receiver, filter)
    }
    log('I', "Koppelen met $address...")
    if (!device.createBond()) {
      settle(false)
      return
    }
    main.postDelayed({ settle(device.bondState == BluetoothDevice.BOND_BONDED) }, PAIR_TIMEOUT_MS)
  }

  // ---- ESC/POS ---------------------------------------------------------------

  private fun escPos(lines: List<Map<String, Any?>>, scale: Int): ByteArray {
    val out = ByteArrayOutputStream()
    val cs = Charset.forName("windows-1252")
    out.write(byteArrayOf(0x1B, 0x40)) // ESC @ init
    out.write(byteArrayOf(0x1B, 0x74, 16)) // ESC t 16: code page WPC1252
    val base = when (scale) {
      1 -> 0x01 // double height
      2 -> 0x11 // double width + height
      else -> 0x00
    }
    lines.forEach { l ->
      val size = (l["size"] as? Number)?.toInt()
      val big = size == 16
      val medium = size == 12 // bold + double height (Betaald / Nog openstaand)
      val sub = size == 10 // address, phone, KWITANTIE: double height, not bold
      val align = when (l["align"]) {
        "center" -> 1
        "right" -> 2
        else -> 0
      }
      out.write(byteArrayOf(0x1B, 0x61, align.toByte())) // ESC a n
      out.write(byteArrayOf(0x1B, 0x45, (if (l["bold"] == true || big || medium) 1 else 0).toByte())) // ESC E n
      val mode = when {
        big -> 0x11
        medium || sub -> base or 0x01 // at least double height
        else -> base
      }
      out.write(byteArrayOf(0x1D, 0x21, mode.toByte())) // GS ! n
      out.write((l["text"]?.toString() ?: "").toByteArray(cs))
      out.write(0x0A)
    }
    out.write(byteArrayOf(0x1B, 0x61, 0, 0x1B, 0x45, 0, 0x1D, 0x21, 0)) // reset style
    out.write(byteArrayOf(0x1B, 0x64, 4)) // ESC d 4: feed 4 lines
    out.write(byteArrayOf(0x1D, 0x56, 66, 0)) // GS V: cut (ignored without cutter)
    return out.toByteArray()
  }

  private fun connect(device: BluetoothDevice): BluetoothSocket {
    val attempts = listOf<Pair<String, () -> BluetoothSocket>>(
      "secure" to { device.createRfcommSocketToServiceRecord(SPP_UUID) },
      "insecure" to { device.createInsecureRfcommSocketToServiceRecord(SPP_UUID) },
      "kanaal 1" to {
        device.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType).invoke(device, 1) as BluetoothSocket
      },
    )
    var last: Exception? = null
    for ((name, create) in attempts) {
      try {
        val s = create()
        s.connect()
        log('I', "Verbonden met ${device.address} ($name)")
        return s
      } catch (e: Exception) {
        log('E', "Verbinden ($name) mislukt", e)
        last = e
      }
    }
    throw IOException("Kan geen verbinding maken met de Bluetooth printer: ${last?.message}", last)
  }

  private fun print(address: String, data: ByteArray) {
    val a = requireAdapter()
    a.cancelDiscovery()
    val device = a.getRemoteDevice(address)
    log('I', "Print ${data.size} bytes naar $address")
    val socket = connect(device)
    try {
      socket.outputStream.write(data)
      socket.outputStream.flush()
      // Let the printer drain its buffer before the link closes.
      Thread.sleep((500L + data.size / 2).coerceAtMost(4000L))
      log('I', "Print verzonden")
    } finally {
      try {
        socket.close()
      } catch (e: IOException) {
        // ignore
      }
    }
  }
}
