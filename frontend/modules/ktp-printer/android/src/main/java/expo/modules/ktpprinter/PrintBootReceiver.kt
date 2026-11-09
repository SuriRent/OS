package expo.modules.ktpprinter

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock

internal const val ACTION_KEEPALIVE = "expo.modules.ktpprinter.KEEPALIVE"
internal const val KEEPALIVE_MS = 60_000L

/**
 * Starts the background print service after boot and keeps it alive: an alarm fires every
 * minute (also after the app is swiped away / the process was killed) and restarts the
 * service when it is not running. Only when "Printer altijd actief" is on.
 */
class PrintBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    if (action != Intent.ACTION_BOOT_COMPLETED && action != "android.intent.action.LOCKED_BOOT_COMPLETED" &&
      action != Intent.ACTION_MY_PACKAGE_REPLACED && action != ACTION_KEEPALIVE
    ) return
    if (!PrintServiceConfig(context).enabled) {
      PrintKeepAlive.cancel(context)
      return
    }
    if (action != ACTION_KEEPALIVE) {
      KtpLogs.add("PrintService", 'I', "[service] Start na $action")
      PrintService.start(context)
    } else if (!PrintService.running) {
      KtpLogs.add("PrintService", 'W', "[service] Waakhond: service draaide niet, opnieuw starten")
      PrintService.start(context)
    }
    PrintKeepAlive.schedule(context, KEEPALIVE_MS)
  }
}

/** Alarm that (re)starts the print service; survives the app process being killed. */
internal object PrintKeepAlive {
  fun schedule(context: Context, delayMs: Long) {
    val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val at = SystemClock.elapsedRealtime() + delayMs
    val pi = pending(context)
    try {
      when {
        Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms() ->
          am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi)
        Build.VERSION.SDK_INT >= 23 -> am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi)
        else -> am.setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi)
      }
    } catch (e: Exception) {
      KtpLogs.add("PrintService", 'E', "[service] Waakhond-alarm plannen mislukt", e)
    }
  }

  fun cancel(context: Context) {
    try {
      (context.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(pending(context))
    } catch (e: Exception) {}
  }

  private fun pending(context: Context): PendingIntent = PendingIntent.getBroadcast(
    context,
    5202,
    Intent(context, PrintBootReceiver::class.java).setAction(ACTION_KEEPALIVE),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )
}
