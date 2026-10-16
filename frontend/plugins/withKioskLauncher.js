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
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require("expo/config-plugins");
const fs = require("fs");
const path = require("path");

// expo-print renders receipts in its own WebView. Patch its settings at
// prebuild: no wide viewport / overview mode, initial scale 100%.
// (textZoom 200 is passed per print via the expo-print `textZoom` option.)
function withPrintWebViewSettings(config) {
  return withDangerousMod(config, [
    "android",
    (cfg) => {
      try {
        const pkgDir = path.dirname(
          require.resolve("expo-print/package.json", { paths: [cfg.modRequest.projectRoot] }),
        );
        const file = path.join(pkgDir, "android/src/main/java/expo/modules/print/PrintPDFRenderTask.kt");
        const src = fs.readFileSync(file, "utf8");
        const anchor = 'settings.defaultTextEncodingName = "UTF-8"';
        const block = `
    // KIOSK_PRINT_SETTINGS_V2
    settings.useWideViewPort = false
    settings.loadWithOverviewMode = false
    settings.cacheMode = android.webkit.WebSettings.LOAD_NO_CACHE
    webView.setInitialScale(100)
    // KIOSK_PRINT_SETTINGS_END`;
        // Drop an older patch version (if any) before applying the current one.
        const clean = src
          .replace(/\n {4}\/\/ KIOSK_PRINT_SETTINGS_V2[\s\S]*?\/\/ KIOSK_PRINT_SETTINGS_END/, "")
          .replace(
            /\n {4}\/\/ KIOSK_PRINT_SETTINGS\n {4}settings\.useWideViewPort = false\n {4}settings\.loadWithOverviewMode = false\n {4}webView\.setInitialScale\(100\)/,
            "",
          );
        if (clean.includes(anchor)) {
          const patched = clean.replace(anchor, anchor + block);
          if (patched !== src) fs.writeFileSync(file, patched);
        } else {
          console.warn("[withKioskLauncher] expo-print anchor not found, WebView settings not patched");
        }
      } catch (e) {
        console.warn("[withKioskLauncher] expo-print patch skipped:", e.message);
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

// NFC: the APK handles every tag (any page, also when reader mode was lost),
// so Android never shows "no supported app for this NFC tag".
// Tags arrive via onNewIntent (singleTask) in modules/kiosk-nfc.
const NFC_ACTIONS = [
  "android.nfc.action.NDEF_DISCOVERED",
  "android.nfc.action.TECH_DISCOVERED",
  "android.nfc.action.TAG_DISCOVERED",
];

function addNfcIntents(mainActivity) {
  const filters = (mainActivity["intent-filter"] = mainActivity["intent-filter"] || []);
  for (const action of NFC_ACTIONS) {
    const exists = filters.some((f) => (f.action || []).some((a) => a.$ && a.$["android:name"] === action));
    if (exists) continue;
    const filter = {
      action: [{ $: { "android:name": action } }],
      category: [{ $: { "android:name": "android.intent.category.DEFAULT" } }],
    };
    // NDEF tags with any content: one filter for mime types (text etc.), one for URLs.
    if (action.endsWith("NDEF_DISCOVERED")) {
      filter.data = [{ $: { "android:mimeType": "*/*" } }];
      filters.push({
        action: filter.action,
        category: filter.category,
        data: ["http", "https"].map((s) => ({ $: { "android:scheme": s } })),
      });
    }
    filters.push(filter);
  }
  mainActivity["meta-data"] = mainActivity["meta-data"] || [];
  if (!mainActivity["meta-data"].some((m) => m.$["android:name"] === "android.nfc.action.TECH_DISCOVERED")) {
    mainActivity["meta-data"].push({
      $: { "android:name": "android.nfc.action.TECH_DISCOVERED", "android:resource": "@xml/nfc_tech_filter" },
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
    // Bluetooth printers (BLUETOOTH_CONNECT is also requested at runtime on Android 12+).
    "android.permission.BLUETOOTH",
    "android.permission.BLUETOOTH_ADMIN",
    "android.permission.BLUETOOTH_CONNECT",
    "android.permission.BLUETOOTH_SCAN",
  ]);

  // 2. Turn MainActivity into a HOME launcher.
  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults;
    const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);

    addHomeLauncherIntent(mainActivity);
    addNfcIntents(mainActivity);

    // Keep a single kiosk task; Home button re-focuses the running instance.
    mainActivity.$["android:launchMode"] = "singleTask";
    mainActivity.$["android:stateNotNeeded"] = "true";
    mainActivity.$["android:excludeFromRecents"] = "false";

    return cfg;
  });

  config = withPrintWebViewSettings(config);

  return config;
};

module.exports = withKioskLauncher;
