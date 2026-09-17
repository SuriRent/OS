package expo.modules.kiosk

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class KioskModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Kiosk")

    // Start Android screen pinning (lock task) for the current activity.
    // Without a device-owner setup this shows the system "Pin app?" prompt,
    // which matches the requested "light" kiosk lock the user can bypass.
    AsyncFunction("startPinning") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.resolve(false)
        return@AsyncFunction
      }
      activity.runOnUiThread {
        try {
          activity.startLockTask()
          promise.resolve(true)
        } catch (e: Exception) {
          promise.resolve(false)
        }
      }
    }

    AsyncFunction("stopPinning") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.resolve(false)
        return@AsyncFunction
      }
      activity.runOnUiThread {
        try {
          activity.stopLockTask()
          promise.resolve(true)
        } catch (e: Exception) {
          promise.resolve(false)
        }
      }
    }

    Function("isPinned") {
      val activity = appContext.currentActivity ?: return@Function false
      val am = activity.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
      } else {
        @Suppress("DEPRECATION")
        am.isInLockTaskMode
      }
    }
  }
}
