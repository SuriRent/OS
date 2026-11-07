package expo.modules.ktpprinter

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/**
 * Kotlin copy of src/printer/receipt.ts (parseReceiptMessage / receiptLines / templateLines)
 * for the background print service. Keep both in sync when the receipt layout changes.
 */
internal object ReceiptFormat {
  private val F = mapOf(
    "bedrijfsnaam" to listOf("bedrijfsnaam", "company_name", "companyName", "company", "verhuurder", "landlord_name", "landlordName"),
    "adres" to listOf("adres", "address", "bedrijfsadres", "landlord_address", "landlordAddress", "company_address"),
    "telefoon" to listOf("telefoon", "tel", "phone", "telephone", "landlord_phone", "landlordPhone", "company_phone"),
    "kwitantie" to listOf("kwitantie", "kwitantienummer", "kwitantie_nummer", "kwitantieNummer", "receiptNumber", "receipt_number", "receiptNo", "nummer"),
    "datum" to listOf("datum", "date", "paymentDate", "payment_date", "paidAt", "paid_at"),
    "naam" to listOf("naam", "huurder", "name", "tenant", "tenantName", "tenant_name", "klant", "customer", "customerName"),
    "appartement" to listOf("appartement", "apartment", "apartmentName", "apartment_name", "unit", "unitName", "kamer"),
    "vestiging" to listOf("vestiging", "branch", "branchName", "branch_name", "locatie", "location"),
    "omschrijving" to listOf("omschrijving", "description", "beschrijving"),
    "bedrag" to listOf("bedrag", "amount", "betaald", "amountPaid", "amount_paid", "total", "totaal"),
    "methode" to listOf("methode", "betaalwijze", "betaalmethode", "method", "paymentMethod", "payment_method"),
    "openstaand" to listOf("openstaand", "outstanding", "remaining", "balance", "saldo", "open"),
    "opmerking" to listOf("opmerking", "note", "notes", "remark", "comment"),
    "openstaandPeriode" to listOf("openstaand_periode", "openstaandPeriode", "openstaande_maanden", "openstaandeMaanden", "openstaand_maanden", "openstaandMaanden", "openstaand_maand", "outstanding_months", "outstandingMonths", "outstanding_period", "outstandingPeriod", "open_maanden", "openMaanden", "achterstand_maanden"),
    "huurderTelefoon" to listOf("huurder_telefoon", "huurderTelefoon", "telefoon_huurder", "telefoonHuurder", "tenant_phone", "tenantPhone", "klant_telefoon", "customer_phone", "customerPhone", "huurder_tel", "mobiel"),
    "medewerker" to listOf("medewerker", "kiosk_medewerker", "kioskMedewerker", "medewerker_naam", "medewerkerNaam", "employee", "employee_name", "employeeName", "cashier", "kassier", "ontvangen_door", "ontvangenDoor", "user_name", "userName"),
  )

  private fun decode(v: Any?): Any? {
    var x = v
    repeat(3) {
      val s = x as? String ?: return x
      x = try { JSONTokener(s.trim()).nextValue() } catch (e: Exception) { return x }
    }
    return x
  }

  private fun isReceipt(o: JSONObject?) =
    o != null && (o.optString("type").ifEmpty { o.optString("action") }).uppercase() == "PRINT_RECEIPT"

  /** PRINT_RECEIPT from a WebSocket frame (plain JSON, nested, or Socket.IO 42["PRINT_RECEIPT",{...}]). */
  fun parse(raw: String): JSONObject? {
    if (!raw.contains("PRINT_RECEIPT")) return null
    var m: Any? = decode(raw.replaceFirst(Regex("^\\d+"), ""))
    if (m is JSONArray) {
      m = if (m.optString(0) == "PRINT_RECEIPT") {
        (decode(m.opt(1)) as? JSONObject ?: JSONObject()).put("type", "PRINT_RECEIPT")
      } else decode(m.opt(1))
    }
    var o = m as? JSONObject ?: return null
    if (!isReceipt(o)) {
      o = listOf("data", "payload", "message").map { decode(o.opt(it)) as? JSONObject }.firstOrNull { isReceipt(it) } ?: return null
    }
    // Receipt data may be nested (data / payload / receipt).
    val nested = listOf("data", "payload", "receipt").map { decode(o.opt(it)) as? JSONObject }.firstOrNull { it != null }
    nested?.keys()?.forEach { k -> o.put(k, nested.get(k)) }
    return o.put("type", "PRINT_RECEIPT")
  }

  private fun fieldText(v: Any?): String = when (v) {
    null, JSONObject.NULL -> ""
    is JSONArray -> (0 until v.length()).map { fieldText(v.opt(it)) }.filter { it.isNotEmpty() }.joinToString(", ")
    is JSONObject -> listOf("name", "naam", "number", "label").firstNotNullOfOrNull { k -> v.opt(k)?.takeIf { it != JSONObject.NULL }?.toString() } ?: ""
    else -> v.toString().trim()
  }

  private fun pick(r: JSONObject, key: String): String =
    F.getValue(key).firstNotNullOfOrNull { k -> fieldText(r.opt(k)).ifEmpty { null } } ?: ""

  fun hasFields(r: JSONObject) =
    r.optString("template") == "lines" || pick(r, "kwitantie").isNotEmpty() || pick(r, "naam").isNotEmpty() || pick(r, "bedrag").isNotEmpty()

  private fun line(text: String, align: String = "left", bold: Boolean = false, size: Int = FONT_NORMAL): Map<String, Any?> =
    mapOf("text" to text, "align" to align, "bold" to bold, "size" to size)

  private val FEED = List(3) { line(" ") }

  /** template: "lines" → the webapp's own lines; null for the payment template. */
  private fun templateLines(r: JSONObject): List<Map<String, Any?>>? {
    if (r.optString("template") != "lines") return null
    val normalMode = r.optString("size_mode") == "normal"
    val arr = decode(r.opt("lines")) as? JSONArray ?: return FEED
    return (0 until arr.length()).map { i ->
      val o = arr.opt(i) as? JSONObject ?: JSONObject().put("text", arr.opt(i)?.toString() ?: "")
      val align = o.optString("align").let { if (it == "center" || it == "right") it else "left" }
      val text = if (o.has("text") && !o.isNull("text")) o.get("text").toString() else ""
      // size_mode "normal": large → L, medium → M, small → S. Without size_mode only "large" counts.
      val size = when {
        o.optString("size") == "large" -> FONT_LARGE
        normalMode && o.optString("size") == "medium" -> FONT_MEDIUM
        normalMode && o.optString("size") == "small" -> FONT_SUB
        else -> FONT_NORMAL
      }
      line(text, align, o.optBoolean("bold") || size == FONT_MEDIUM, size)
    } + FEED
  }

  private fun splitName(name: String): List<String> {
    val t = name.trim()
    val i = t.indexOf(' ')
    return if (i > 0) listOf(t.substring(0, i), t.substring(i + 1).trim()) else listOf(t)
  }

  /** Receipt lines for a printer with `cols` characters (medCols for BETAALD / Nog openstaand). */
  fun lines(r: JSONObject, cols: Int, medCols: Int = cols): List<Map<String, Any?>> {
    templateLines(r)?.let { return it }
    fun v(k: String) = pick(r, k).ifEmpty { "-" }
    // Appartement and address (vestiging) each on their own line.
    val unit = listOf(pick(r, "appartement"), pick(r, "vestiging")).filter { it.isNotEmpty() }.ifEmpty { listOf("-") }
    val periode = pick(r, "openstaandPeriode")
    val dash = line("-".repeat(cols))
    fun lr(label: String, value: String): List<Map<String, Any?>> {
      val gap = cols - label.length - value.length
      return if (gap >= 1) listOf(line(label + " ".repeat(gap) + value)) else listOf(line(label), line(value, "right"))
    }
    fun llMed(label: String, value: String): List<Map<String, Any?>> =
      if (label.length + 1 + value.length <= medCols) listOf(line("$label $value", "left", true, FONT_MEDIUM))
      else listOf(line(label, "left", true, FONT_MEDIUM), line(value, "left", true, FONT_MEDIUM))
    val nr = v("kwitantie")
    return splitName(v("bedrijfsnaam")).map { line(it, "center", true, FONT_LARGE) } +
      listOf(
        line(v("adres"), "center", false, FONT_SUB),
        line("TEL: ${v("telefoon")}", "center", false, FONT_SUB),
        dash,
        line("KWITANTIE", "center", false, FONT_SUB),
        dash,
      ) + lr("NR.", nr) + lr("DATUM", v("datum")) +
      listOf(dash, line("HUURDER:"), line(v("naam"))) + unit.map { line(it) } + listOf(line("TEL: ${v("huurderTelefoon")}"), dash, line("OMSCHRIJVING:"), line(v("omschrijving")), dash) +
      llMed("BETAALD:", v("bedrag")) + lr("BETAALWIJZE", v("methode")) +
      listOf(line("Ontvangen door:"), line(v("medewerker")), dash) +
      llMed("Nog openstaand:", v("openstaand")) +
      (if (periode.isNotEmpty()) listOf(line("Maand(en): $periode")) else emptyList()) +
      listOf(dash, line("OPMERKING:"), line(v("opmerking")), dash, line("Bedankt voor uw betaling", "center"), line("- $nr -", "center")) +
      FEED
  }

  /** Word-wrap for ESC/POS printers (they break mid-word). */
  fun wrap(lines: List<Map<String, Any?>>, cols: Int, bigCols: Int): List<Map<String, Any?>> {
    val out = mutableListOf<Map<String, Any?>>()
    lines.forEach { l ->
      val n = if ((l["size"] as? Int) == FONT_LARGE) bigCols else cols
      var rest = l["text"]?.toString() ?: ""
      while (rest.length > n) {
        var cut = rest.lastIndexOf(' ', n)
        if (cut <= 0) cut = n
        out.add(l + ("text" to rest.substring(0, cut).trimEnd()))
        rest = rest.substring(cut).trimStart()
      }
      out.add(l + ("text" to rest))
    }
    return out
  }
}
