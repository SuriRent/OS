package expo.modules.kiosknfc

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.media.ToneGenerator
import android.nfc.NdefMessage
import android.nfc.NdefRecord
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.MifareClassic
import android.nfc.tech.MifareUltralight
import android.nfc.tech.Ndef
import android.os.Build
import android.provider.Settings
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.charset.Charset

private const val TAG = "KioskNfc"
private val NFC_INTENT_ACTIONS = setOf(
  NfcAdapter.ACTION_NDEF_DISCOVERED,
  NfcAdapter.ACTION_TECH_DISCOVERED,
  NfcAdapter.ACTION_TAG_DISCOVERED,
)

/**
 * NFC for the kiosk: reader mode while the app is in the foreground (all tag
 * types, no other app opens), NFC on/off state and a shortcut to NFC settings.
 * Android does not allow normal apps to switch NFC on themselves.
 */
class KioskNfcModule : Module() {
  private var listening = false
  private var foreground = true
  private var stateReceiver: BroadcastReceiver? = null

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context lost")

  private val adapter: NfcAdapter?
    get() = NfcAdapter.getDefaultAdapter(context)

  override fun definition() = ModuleDefinition {
    Name("KioskNfc")

    Events("onTag", "onStateChange")

    Function("isSupported") { adapter != null }
    // Short, clear confirmation beep (no audio asset needed).
    Function("beep") {
      try {
        val tg = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 100)
        tg.startTone(ToneGenerator.TONE_PROP_BEEP2, 250)
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ tg.release() }, 400)
      } catch (e: Exception) {
        Log.w(TAG, "beep mislukt", e)
      }
    }
    Function("isEnabled") { adapter?.isEnabled == true }
    Function("openSettings") {
      val action = if (Build.VERSION.SDK_INT >= 16) Settings.ACTION_NFC_SETTINGS else Settings.ACTION_WIRELESS_SETTINGS
      val intent = Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      (appContext.currentActivity ?: context).startActivity(intent)
    }

    // Called by JS at start; afterwards follows the activity lifecycle.
    Function("start") {
      listening = true
      registerStateReceiver()
      enableReader()
    }
    Function("stop") {
      listening = false
      disableReader()
    }

    // Fallback when reader mode is not active: the tag reaches MainActivity
    // via its NFC intent filters (singleTask → onNewIntent).
    OnNewIntent { intent -> handleNfcIntent(intent) }

    OnActivityEntersForeground {
      foreground = true
      sendEvent("onStateChange", mapOf("enabled" to (adapter?.isEnabled == true)))
      enableReader()
    }
    OnActivityEntersBackground {
      foreground = false
      disableReader()
    }
    OnDestroy {
      disableReader()
      stateReceiver?.let { r -> try { context.unregisterReceiver(r) } catch (e: Exception) {} }
      stateReceiver = null
    }
  }

  private fun registerStateReceiver() {
    if (stateReceiver != null) return
    val r = object : BroadcastReceiver() {
      override fun onReceive(c: Context?, intent: Intent?) {
        val s = intent?.getIntExtra(NfcAdapter.EXTRA_ADAPTER_STATE, NfcAdapter.STATE_OFF)
        if (s == NfcAdapter.STATE_ON || s == NfcAdapter.STATE_OFF) {
          Log.i(TAG, "NFC ${if (s == NfcAdapter.STATE_ON) "aan" else "uit"}")
          sendEvent("onStateChange", mapOf("enabled" to (s == NfcAdapter.STATE_ON)))
          if (s == NfcAdapter.STATE_ON) enableReader()
        }
      }
    }
    val filter = IntentFilter(NfcAdapter.ACTION_ADAPTER_STATE_CHANGED)
    if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(r, filter, Context.RECEIVER_EXPORTED)
    else context.registerReceiver(r, filter)
    stateReceiver = r
  }

  private fun enableReader() {
    val a = adapter ?: return
    val activity: Activity = appContext.currentActivity ?: return
    if (!listening || !foreground || !a.isEnabled) return
    activity.runOnUiThread {
      try {
        val flags = NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or
          NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V or
          (if (Build.VERSION.SDK_INT >= 24) NfcAdapter.FLAG_READER_NFC_BARCODE else 0)
        a.enableReaderMode(activity, { tag -> onTag(tag) }, flags, null)
        Log.i(TAG, "Reader mode aan")
      } catch (e: Exception) {
        Log.e(TAG, "enableReaderMode mislukt", e)
      }
    }
  }

  private fun disableReader() {
    val a = adapter ?: return
    val activity = appContext.currentActivity ?: return
    activity.runOnUiThread {
      try {
        a.disableReaderMode(activity)
      } catch (e: Exception) {
        // activity not resumed
      }
    }
  }

  private fun handleNfcIntent(intent: Intent) {
    if (intent.action !in NFC_INTENT_ACTIONS) return
    val tag: Tag? = if (Build.VERSION.SDK_INT >= 33) {
      intent.getParcelableExtra(NfcAdapter.EXTRA_TAG, Tag::class.java)
    } else {
      @Suppress("DEPRECATION") intent.getParcelableExtra(NfcAdapter.EXTRA_TAG)
    }
    Log.i(TAG, "NFC via intent ${intent.action}")
    tag?.let { onTag(it) }
    // Reader mode was apparently off: switch it back on.
    enableReader()
  }

  private fun onTag(tag: Tag) {
    val id = tag.id?.joinToString("") { "%02X".format(it) } ?: ""
    val techs = tag.techList.map { it.substringAfterLast('.') }
    val out = mutableMapOf<String, Any?>("id" to id, "techs" to techs)
    try {
      MifareClassic.get(tag)?.let {
        out["mifare"] = when (it.type) {
          MifareClassic.TYPE_CLASSIC -> "Classic"
          MifareClassic.TYPE_PLUS -> "Plus"
          MifareClassic.TYPE_PRO -> "Pro"
          else -> "Classic?"
        } + " ${it.size}B"
      }
      MifareUltralight.get(tag)?.let {
        out["mifare"] = if (it.type == MifareUltralight.TYPE_ULTRALIGHT_C) "Ultralight C" else "Ultralight"
      }
    } catch (e: Exception) {
      // Some devices don't support Mifare Classic.
    }
    try {
      Ndef.get(tag)?.let { ndef ->
        val msg: NdefMessage? = ndef.cachedNdefMessage ?: run {
          ndef.connect()
          try { ndef.ndefMessage } finally { ndef.close() }
        }
        out["records"] = msg?.records?.mapNotNull { recordText(it) } ?: emptyList<Map<String, String>>()
      }
    } catch (e: Exception) {
      Log.w(TAG, "NDEF lezen mislukt", e)
    }
    Log.i(TAG, "Tag $id $techs")
    sendEvent("onTag", out)
  }

  private fun recordText(r: NdefRecord): Map<String, String>? {
    return try {
      when {
        r.tnf == NdefRecord.TNF_WELL_KNOWN && r.type.contentEquals(NdefRecord.RTD_TEXT) -> {
          val p = r.payload
          val utf16 = (p[0].toInt() and 0x80) != 0
          val langLen = p[0].toInt() and 0x3F
          val text = String(p, 1 + langLen, p.size - 1 - langLen, Charset.forName(if (utf16) "UTF-16" else "UTF-8"))
          mapOf("type" to "text", "value" to text)
        }
        r.toUri() != null -> mapOf("type" to "uri", "value" to r.toUri().toString())
        r.tnf == NdefRecord.TNF_MIME_MEDIA -> mapOf("type" to String(r.type), "value" to String(r.payload, Charsets.UTF_8))
        else -> null
      }
    } catch (e: Exception) {
      null
    }
  }
}
