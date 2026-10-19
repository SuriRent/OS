package expo.modules.ktpprinter

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.util.Log
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

internal const val FONT_NORMAL = 8
internal const val FONT_SUB = 10 // address, phone, KWITANTIE: a bit larger than normal
internal const val FONT_MEDIUM = 12 // bold, slightly larger lines (Betaald / Nog openstaand)
internal const val FONT_LARGE = 16 // company name (= PrinterConstant.FontSize.LARGE)
internal const val NORMAL_PX = 24 // "Normaal": small text height in the bitmap (a bit larger than the printer font)

/** Log buffer shared by the module and the background print service (readable via getLogs()). */
internal object KtpLogs {
  private const val MAX = 500
  private val lines = ArrayDeque<String>()
  private val time = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)

  fun add(tag: String, level: Char, msg: String, e: Throwable? = null) {
    when (level) {
      'E' -> Log.e(tag, msg, e)
      'W' -> Log.w(tag, msg, e)
      else -> Log.i(tag, msg, e)
    }
    val line = "${time.format(Date())} $level $msg" + (e?.let { " | ${it.javaClass.simpleName}: ${it.message}" } ?: "")
    synchronized(lines) {
      lines.addLast(line)
      while (lines.size > MAX) lines.removeFirst()
    }
  }

  fun list(): List<String> = synchronized(lines) { lines.toList() }
  fun clear() = synchronized(lines) { lines.clear() }
}

/** Settings of the background print service (written from JS, read by the service). */
internal class PrintServiceConfig(context: Context) {
  private val prefs = context.applicationContext.getSharedPreferences("surirent_print_service", Context.MODE_PRIVATE)

  var enabled: Boolean
    get() = prefs.getBoolean("enabled", false)
    set(v) = prefs.edit().putBoolean("enabled", v).apply()

  val wsUrl: String get() = prefs.getString("wsUrl", "") ?: ""
  val deviceId: String get() = prefs.getString("deviceId", "") ?: ""
  val btAddress: String get() = prefs.getString("btAddress", "") ?: ""
  val textSizePx: Int get() = prefs.getInt("textSizePx", 0)
  val gray: Int get() = prefs.getInt("gray", 500)
  val method: String get() = prefs.getString("method", "printer") ?: "printer"

  fun update(m: Map<String, Any?>) {
    val e = prefs.edit()
    (m["wsUrl"] as? String)?.let { e.putString("wsUrl", it.trim()) }
    (m["deviceId"] as? String)?.let { e.putString("deviceId", it) }
    if (m.containsKey("btAddress")) e.putString("btAddress", (m["btAddress"] as? String) ?: "")
    (m["textSizePx"] as? Number)?.let { e.putInt("textSizePx", it.toInt()) }
    (m["gray"] as? Number)?.let { e.putInt("gray", it.toInt()) }
    (m["method"] as? String)?.let { e.putString("method", it) }
    e.apply()
  }
}

/**
 * Draw the receipt lines (monospace, black on white) at 384 dots (58mm),
 * split into parts so each bitmap stays well below the binder limit.
 */
internal fun renderBitmaps(lines: List<Map<String, Any?>>, fontPx: Int, mediumScale: Float, subScale: Float): List<Bitmap> {
  val width = 384
  val rows = mutableListOf<Triple<String, Paint, String>>()
  lines.forEach { l ->
    val size = (l["size"] as? Number)?.toInt()
    val big = size == FONT_LARGE
    val medium = size == FONT_MEDIUM
    val sub = size == FONT_SUB
    val paint = Paint().apply {
      color = Color.BLACK
      isAntiAlias = false
      typeface = Typeface.create(Typeface.MONOSPACE, if (l["bold"] == true || big || medium) Typeface.BOLD else Typeface.NORMAL)
      textSize = when {
        big -> fontPx * 1.4f
        medium -> fontPx * mediumScale
        sub -> fontPx * subScale
        else -> fontPx.toFloat()
      }
    }
    val align = l["align"]?.toString() ?: "left"
    var text = l["text"]?.toString() ?: ""
    // Wrap on whole words when a line is wider than the paper.
    while (text.isNotEmpty()) {
      var n = paint.breakText(text, true, width.toFloat(), null).coerceAtLeast(1)
      if (n < text.length) {
        val space = text.lastIndexOf(' ', n)
        if (space > 0) n = space
      }
      rows.add(Triple(text.substring(0, n).trimEnd(), paint, align))
      text = text.substring(n).trimStart()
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

/** Bitmaps for the KT-V520 at the chosen text size (0 = Normaal). */
internal fun ktpBitmaps(lines: List<Map<String, Any?>>, fontPx: Int): List<Bitmap> =
  if (fontPx > 0) renderBitmaps(lines, fontPx, 1.3f, 1.15f)
  else renderBitmaps(lines, NORMAL_PX, 26f / NORMAL_PX, 26f / NORMAL_PX)
