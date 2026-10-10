/**
 * Config plugin for SuriRent Kiosk.
 *
 * Makes the app behave like an Android kiosk launcher:
 *  - Declares the runtime permissions the kiosk needs (camera, mic, wake lock,
 *    boot, network).
 *  - Registers MainActivity as a HOME launcher so pressing the Home button
 *    keeps the user on the kiosk and the app auto-starts on boot.
 *
 * These native changes only take effect in a real Android build (APK/AAB),
 * never in Expo Go.
 */
const {
  withAndroidManifest,
  withDangerousMod,
  AndroidConfig,
} = require("expo/config-plugins");
const fs = require("fs");
const path = require("path");

// sunmi-printer-expo shrinks images to 200px; Sunmi V3 paper is 384 dots wide.
// Patched at prebuild time so receipts print at full width.
function patchSunmiImageWidth(config) {
  return withDangerousMod(config, [
    "android",
    (cfg) => {
      try {
        const pkgDir = path.dirname(
          require.resolve("sunmi-printer-expo/package.json", {
            paths: [cfg.modRequest.projectRoot],
          }),
        );
        const file = path.join(
          pkgDir,
          "android/src/main/java/expo/modules/sunmiprinter/SunmiPrinterModule.kt",
        );
        const src = fs.readFileSync(file, "utf8");
        const patched = src.replace(/val maxWidth = 200/g, "val maxWidth = 384");
        if (patched !== src) fs.writeFileSync(file, patched);
      } catch (e) {
        console.warn("[withKioskLauncher] Sunmi patch skipped:", e.message);
      }
      return cfg;
    },
  ]);
}

const { withPermissions } = AndroidConfig.Permissions;

const HOME_INTENT_CATEGORIES = [
  "android.intent.category.HOME",
  "android.intent.category.DEFAULT",
];

function addHomeLauncherIntent(mainActivity) {
  mainActivity["intent-filter"] = mainActivity["intent-filter"] || [];

  const alreadyHome = mainActivity["intent-filter"].some((filter) =>
    (filter.category || []).some(
      (category) =>
        category.$ &&
        category.$["android:name"] === "android.intent.category.HOME",
    ),
  );

  if (!alreadyHome) {
    mainActivity["intent-filter"].push({
      action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
      category: HOME_INTENT_CATEGORIES.map((name) => ({
        $: { "android:name": name },
      })),
    });
  }
}

const withKioskLauncher = (config) => {
  // 1. Runtime + install permissions the kiosk relies on.
  config = withPermissions(config, [
    "android.permission.INTERNET",
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.WAKE_LOCK",
    "android.permission.CAMERA",
    "android.permission.RECORD_AUDIO",
    "android.permission.MODIFY_AUDIO_SETTINGS",
    "android.permission.RECEIVE_BOOT_COMPLETED",
  ]);

  // 2. Turn MainActivity into a HOME launcher.
  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults;
    const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);

    addHomeLauncherIntent(mainActivity);

    // Android 11+ package visibility: allow binding to the Sunmi printer service.
    manifest.manifest.queries = manifest.manifest.queries || [];
    const sunmiPackages = ["woyou.aidlservice.jiuiv5", "com.sunmi.peripheral.printer"];
    const hasSunmiQuery = manifest.manifest.queries.some((q) =>
      (q.package || []).some((p) => sunmiPackages.includes(p.$["android:name"])),
    );
    if (!hasSunmiQuery) {
      manifest.manifest.queries.push({
        package: sunmiPackages.map((name) => ({ $: { "android:name": name } })),
        intent: [
          { action: [{ $: { "android:name": "woyou.aidlservice.jiuiv5.IWoyouService" } }] },
        ],
      });
    }

    // Keep a single kiosk task; Home button re-focuses the running instance.
    mainActivity.$["android:launchMode"] = "singleTask";
    mainActivity.$["android:stateNotNeeded"] = "true";
    mainActivity.$["android:excludeFromRecents"] = "false";

    return cfg;
  });

  config = patchSunmiImageWidth(config);

  return config;
};

module.exports = withKioskLauncher;
