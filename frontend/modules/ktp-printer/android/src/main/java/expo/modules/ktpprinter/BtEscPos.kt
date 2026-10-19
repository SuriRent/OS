package expo.modules.ktpprinter

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.charset.Charset
import java.util.UUID

/** ESC/POS printing on the paired Bluetooth printer (same output as modules/bt-printer). */
@SuppressLint("MissingPermission") // BLUETOOTH_CONNECT is requested in the app
internal object BtEscPos {
  private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")

  fun bytes(lines: List<Map<String, Any?>>, scale: Int): ByteArray {
    val out = ByteArrayOutputStream()
    val cs = Charset.forName("windows-1252")
    out.write(byteArrayOf(0x1B, 0x40)) // ESC @ init
    out.write(byteArrayOf(0x1B, 0x74, 16)) // ESC t 16: code page WPC1252
    val base = if (scale >= 1) 0x01 else 0x00
    lines.forEach { l ->
      val size = (l["size"] as? Number)?.toInt()
      val big = size == FONT_LARGE
      val medium = size == FONT_MEDIUM
      val sub = size == FONT_SUB
      val align = when (l["align"]) {
        "center" -> 1
        "right" -> 2
        else -> 0
      }
      out.write(byteArrayOf(0x1B, 0x61, align.toByte()))
      out.write(byteArrayOf(0x1B, 0x45, (if (l["bold"] == true || big || medium) 1 else 0).toByte()))
      val mode = when {
        big -> 0x11
        medium || sub -> base or 0x01
        else -> base
      }
      out.write(byteArrayOf(0x1D, 0x21, mode.toByte()))
      out.write((l["text"]?.toString() ?: "").toByteArray(cs))
      out.write(0x0A)
    }
    out.write(byteArrayOf(0x1B, 0x61, 0, 0x1B, 0x45, 0, 0x1D, 0x21, 0)) // reset style
    out.write(byteArrayOf(0x1B, 0x64, 4)) // feed 4 lines
    out.write(byteArrayOf(0x1D, 0x56, 66, 0)) // cut (ignored without cutter)
    return out.toByteArray()
  }

  private fun connect(device: BluetoothDevice): BluetoothSocket {
    val attempts = listOf<() -> BluetoothSocket>(
      { device.createRfcommSocketToServiceRecord(SPP_UUID) },
      { device.createInsecureRfcommSocketToServiceRecord(SPP_UUID) },
      { device.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType).invoke(device, 1) as BluetoothSocket },
    )
    var last: Exception? = null
    for (create in attempts) {
      try {
        return create().also { it.connect() }
      } catch (e: Exception) {
        last = e
      }
    }
    throw IOException("Kan geen verbinding maken met de Bluetooth printer: ${last?.message}", last)
  }

  fun print(context: Context, address: String, data: ByteArray) {
    val a = (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
      ?: throw IllegalStateException("Dit apparaat heeft geen Bluetooth")
    if (!a.isEnabled) throw IllegalStateException("Bluetooth staat uit")
    a.cancelDiscovery()
    val socket = connect(a.getRemoteDevice(address))
    try {
      socket.outputStream.write(data)
      socket.outputStream.flush()
      Thread.sleep((500L + data.size / 2).coerceAtMost(4000L))
    } finally {
      try {
        socket.close()
      } catch (e: IOException) {
        // ignore
      }
    }
  }
}
