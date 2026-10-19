package expo.modules.ktpprinter

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Starts the background print service after boot (only when "Printer altijd actief" is on). */
class PrintBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    if (action != Intent.ACTION_BOOT_COMPLETED && action != "android.intent.action.LOCKED_BOOT_COMPLETED" &&
      action != Intent.ACTION_MY_PACKAGE_REPLACED
    ) return
    if (PrintServiceConfig(context).enabled) {
      KtpLogs.add("PrintService", 'I', "[service] Start na $action")
      PrintService.start(context)
    }
  }
}
