import { useKeepAwake } from "expo-keep-awake";
import { NavigationBar } from "expo-navigation-bar";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  AppState,
  AppStateStatus,
  BackHandler,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { kiosk } from "@/src/kiosk/native";
import {
  PRINT_HOOK_JS,
  handleReceipt,
  parseReceiptMessage,
  resendPaperStatus,
  setPrintStatusListener,
  setWebInjector,
} from "@/src/printer/receipt";
import { DEVICE_NAME, fcmTokenJs, getDeviceId, onFcmToken, onPushUrl } from "@/src/push";
import { NfcState, nfc, nfcState, nfcTagJs, subscribeNfc } from "@/src/nfc";
import { PrinterDiagnostics } from "@/src/printer/PrinterDiagnostics";
import { PageColors, STATUSBAR_HOOK_JS, isLightColor, parseStatusBarMessage } from "@/src/kiosk/statusBarColor";
import { syncServiceConfig } from "@/src/printer/printService";
import { makeStyles, useTheme } from "@/src/theme";
import { storage } from "@/src/utils/storage";

// The kiosk target URL. Configurable via the EXPO_PUBLIC_KIOSK_URL env var
// (editable in Emergent deploy secrets without a rebuild); falls back to the
// SuriRent kiosk endpoint so the device always has something to display.
const KIOSK_URL =
  process.env.EXPO_PUBLIC_KIOSK_URL ?? "https://surirent.sr/login";
const PIN_KEY = "kiosk_admin_pin";
const DEFAULT_PIN = "1234";
const TAP_TARGET = 5; // taps needed on the hidden corner
const TAP_WINDOW_MS = 3000;

export default function KioskScreen() {
  // Keep the screen awake for the whole time the kiosk is on screen.
  useKeepAwake();

  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useStyles();

  const webRef = useRef<WebView<object>>(null);
  const tapCount = useRef(0);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fade = useRef(new Animated.Value(1)).current;
  const overlayHidden = useRef(false);

  const [overlayMounted, setOverlayMounted] = useState(true);
  const [pinVisible, setPinVisible] = useState(false);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [diagVisible, setDiagVisible] = useState(false);
  // Kiosk id + FCM token for push, exposed to the webapp as window.SURIRENT_DEVICE_ID /
  // window.SURIRENT_FCM_TOKEN, plus a "surirent-native-ready" event when they are known.
  const [kioskId, setKioskId] = useState("");
  const [fcm, setFcm] = useState("");
  const idJs = `window.SURIRENT_DEVICE_ID=${JSON.stringify(kioskId)};window.SURIRENT_FCM_TOKEN=${JSON.stringify(fcm)};`;
  const pushInfoJs = `${idJs}try{window.dispatchEvent(new CustomEvent("surirent-native-ready",{detail:{deviceId:window.SURIRENT_DEVICE_ID,fcmToken:window.SURIRENT_FCM_TOKEN,ktp:true}}));}catch(e){}${fcm ? fcmTokenJs(fcm, DEVICE_NAME) : ""}true;`;
  useEffect(() => {
    getDeviceId().then((id) => {
      setKioskId(id);
      syncServiceConfig({ deviceId: id }); // background print service: ?device=KIOSK-ID
    });
    const offToken = onFcmToken(setFcm);
    // Tapped push notification link → open inside the kiosk WebView.
    const offUrl = onPushUrl((url) => {
      const target = new URL(url, KIOSK_URL).toString();
      webRef.current?.injectJavaScript(`window.location.href=${JSON.stringify(target)};true;`);
    });
    return () => {
      offToken();
      offUrl();
    };
  }, []);
  useEffect(() => {
    if (kioskId) webRef.current?.injectJavaScript(pushInfoJs);
  }, [kioskId, fcm, pushInfoJs]);
  // NFC: scanned tags → webapp ("surirent-nfc" event); state for the admin bar.
  const [nfcOn, setNfcOn] = useState<NfcState>(nfcState());
  const [scanToast, setScanToast] = useState("");
  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () =>
      subscribeNfc({
        tag: (t) => {
          webRef.current?.injectJavaScript(nfcTagJs(t));
          setScanToast(`Kaart gescand: ${t.id}`);
          if (scanTimer.current) clearTimeout(scanTimer.current);
          scanTimer.current = setTimeout(() => setScanToast(""), 3000);
        },
        state: setNfcOn,
      }),
    [],
  );

  // Fade the splash out as soon as the page is mostly rendered, so a slow
  // remote site never leaves the user staring at a spinner.
  const hideOverlay = useCallback(() => {
    if (overlayHidden.current) return;
    overlayHidden.current = true;
    Animated.timing(fade, {
      toValue: 0,
      duration: 350,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setOverlayMounted(false);
    });
  }, [fade]);


  // ---- Receipt printing (PRINT_RECEIPT messages from the web kiosk) -----
  const [printStatus, setPrintStatus] = useState<{ msg: string; kind: "info" | "ok" | "error" } | null>(null);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setPrintStatus(null);
    setWebInjector((js) => webRef.current?.injectJavaScript(js));
    setPrintStatusListener((msg, kind) => {
      setPrintStatus({ msg, kind });
      if (statusTimer.current) clearTimeout(statusTimer.current);
      statusTimer.current = setTimeout(() => setPrintStatus(null), kind === "error" ? 12000 : 5000);
    });
    return () => setPrintStatusListener(() => {});
  }, []);

  const [pageColor, setPageColor] = useState<PageColors | null>(null);

  const onWebMessage = useCallback(async (data: string) => {
    const barColor = parseStatusBarMessage(data);
    if (barColor) {
      setPageColor(barColor);
      return;
    }
    const payload = parseReceiptMessage(data);
    if (!payload) return;
    await handleReceipt(payload);
  }, []);

  // ---- Kiosk lock lifecycle ---------------------------------------------
  const enterKiosk = useCallback(async () => {
    setUnlocked(false);
    await kiosk.startPinning();
  }, []);

  useEffect(() => {
    enterKiosk();
  }, [enterKiosk]);

  // Re-assert screen pinning whenever the kiosk returns to the foreground.
  useEffect(() => {
    const sub = AppState.addEventListener(
      "change",
      (state: AppStateStatus) => {
        if (state === "active" && !unlocked && !kiosk.isPinned()) {
          kiosk.startPinning();
        }
      },
    );
    return () => sub.remove();
  }, [unlocked]);

  // Trap the hardware back button – it must never leave the kiosk page.
  useEffect(() => {
    const onBack = () => {
      if (pinVisible) {
        closePin();
        return true;
      }
      if (webRef.current) {
        webRef.current.goBack();
      }
      return true; // always consume the event
    };
    const sub = BackHandler.addEventListener("hardwareBackPress", onBack);
    return () => sub.remove();
  }, [pinVisible]);

  // ---- Hidden admin escape hatch ----------------------------------------
  const registerTap = useCallback(() => {
    tapCount.current += 1;
    if (tapTimer.current) clearTimeout(tapTimer.current);
    tapTimer.current = setTimeout(() => {
      tapCount.current = 0;
    }, TAP_WINDOW_MS);

    if (tapCount.current >= TAP_TARGET) {
      tapCount.current = 0;
      if (tapTimer.current) clearTimeout(tapTimer.current);
      setPin("");
      setPinError(false);
      setPinVisible(true);
    }
  }, []);

  const closePin = useCallback(() => {
    setPinVisible(false);
    setPin("");
    setPinError(false);
  }, []);

  const submitPin = useCallback(async () => {
    const stored = await storage.getItem<string>(PIN_KEY, DEFAULT_PIN);
    if (pin === stored) {
      // Correct PIN → release the lock so an admin can use the device.
      await kiosk.stopPinning();
      setUnlocked(true);
      closePin();
    } else {
      setPinError(true);
      setPin("");
    }
  }, [pin, closePin]);

  const resumeKiosk = useCallback(async () => {
    setDiagVisible(false);
    await enterKiosk();
  }, [enterKiosk]);

  // Use the page colour only when the web page itself is on screen.
  const page = !overlayMounted && !diagVisible ? pageColor : null;

  // -----------------------------------------------------------------------
  return (
    <View
      style={[
        styles.root,
        { paddingTop: insets.top },
        page && { backgroundColor: page.top },
      ]}
      testID="kiosk-root"
    >
      {/* Status bar always visible; its background follows the web page's top colour. */}
      <StatusBar style={page && isLightColor(page.top) ? "dark" : "light"} />
      {/* The page runs behind the transparent navigation bar (the webapp pads its own menu bar);
          button colour follows the page's bottom colour. */}
      <NavigationBar style={page && isLightColor(page.bottom) ? "dark" : "light"} />

      <WebView<object>
        ref={webRef}
        testID="kiosk-webview"
        source={{ uri: KIOSK_URL }}
        // Never cache: always load the newest version of the web app
        // (Android WebSettings.LOAD_NO_CACHE).
        cacheEnabled={false}
        cacheMode="LOAD_NO_CACHE"
        style={styles.webview}
        originWhitelist={["*"]}
        javaScriptEnabled
        domStorageEnabled
        thirdPartyCookiesEnabled
        // Media (camera / microphone) support for the web app.
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grant"
        // File upload / download support.
        allowFileAccess
        allowFileAccessFromFileURLs
        allowUniversalAccessFromFileURLs
        // Standard WebView error page on network failure (per requirement).
        onLoadProgress={({ nativeEvent }) => {
          if (nativeEvent.progress >= 0.65) hideOverlay();
        }}
        injectedJavaScriptBeforeContentLoaded={idJs + PRINT_HOOK_JS}
        injectedJavaScript={idJs + PRINT_HOOK_JS + STATUSBAR_HOOK_JS}
        onLoadEnd={() => {
          hideOverlay();
          if (kioskId) webRef.current?.injectJavaScript(pushInfoJs);
          resendPaperStatus();
          // Re-assert NFC reader mode on every page (kiosk, /huurder, ...).
          nfc?.start();
        }}
        onMessage={({ nativeEvent }) => onWebMessage(nativeEvent.data)}
        // SPA route changes (e.g. /huurder) don't fire onLoadEnd: re-assert NFC there too.
        onNavigationStateChange={() => nfc?.start()}
        pullToRefreshEnabled={false}
        bounces={false}
        overScrollMode="never"
      />

      {overlayMounted && (
        <Animated.View
          style={[styles.loadingOverlay, { opacity: fade }]}
          testID="kiosk-loading"
        >
          <View style={styles.loadingLogo}>
            <Text style={styles.loadingLogoText}>SR</Text>
          </View>
          <View style={styles.loadingTextWrap}>
            <Text style={styles.brandTitle}>SuriRent Kiosk</Text>
            <Text style={styles.loadingSubtitle}>Bezig met laden…</Text>
          </View>
          <ActivityIndicator size="small" color={colors.brandPrimary} />
        </Animated.View>
      )}

      {/* Invisible admin tap zone in the top-left corner. */}
      <Pressable
        testID="admin-tap-zone"
        onPress={registerTap}
        style={[styles.tapZone, { top: insets.top }]}
      />

      {/* Print status toast, so printer problems are visible on the kiosk. */}
      {printStatus && (
        <View
          testID="print-status-toast"
          pointerEvents="none"
          style={[
            styles.printToast,
            { top: insets.top + 12 },
            printStatus.kind === "error" && { backgroundColor: colors.error },
            printStatus.kind === "ok" && { backgroundColor: colors.success },
          ]}
        >
          <Text style={styles.printToastText}>🖨  {printStatus.msg}</Text>
        </View>
      )}

      {/* Green confirmation after a successful NFC scan. */}
      {!!scanToast && (
        <View
          testID="nfc-scan-toast"
          pointerEvents="none"
          style={[styles.printToast, { top: insets.top + 12, backgroundColor: colors.success }]}
        >
          <Text style={styles.printToastText}>✓  {scanToast}</Text>
        </View>
      )}

      {/* Small banner shown after an admin unlocks the kiosk. */}
      {unlocked && !pinVisible && (
        <View style={[styles.unlockedBar, { bottom: insets.bottom + 16 }]} testID="kiosk-unlocked-bar">
          {nfcOn === "off" && (
            <Pressable
              testID="nfc-off-warning"
              onPress={() => nfc?.openSettings()}
              style={[styles.resumeButton, { backgroundColor: colors.error }]}
            >
              <Text style={[styles.resumeButtonText, { color: colors.onBrandPrimary }]}>NFC uit – aanzetten</Text>
            </Pressable>
          )}
          <Pressable
            testID="printer-diag-button"
            onPress={() => setDiagVisible(true)}
            style={[styles.resumeButton, { backgroundColor: colors.surfaceTertiary }]}
          >
            <Text style={[styles.resumeButtonText, { color: colors.onSurface }]}>Instellingen</Text>
          </Pressable>
          <Pressable
            testID="resume-kiosk-button"
            onPress={resumeKiosk}
            style={styles.resumeButton}
          >
            <Text style={styles.resumeButtonText}>Kiosk hervatten</Text>
          </Pressable>
        </View>
      )}

      {/* PIN entry sheet. */}
      {diagVisible && unlocked && <PrinterDiagnostics onClose={() => setDiagVisible(false)} />}

      {pinVisible && (
        <View style={styles.pinBackdrop} testID="admin-pin-modal">
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={styles.pinCenter}
          >
            <View style={styles.pinCard}>
              <Text style={styles.pinTitle}>Beheerderstoegang</Text>
              <Text style={styles.pinSubtitle}>
                Voer de pincode in om de kiosk te ontgrendelen
              </Text>

              <TextInput
                testID="admin-pin-input"
                style={[styles.pinInput, pinError && styles.pinInputError]}
                value={pin}
                onChangeText={(t) => {
                  setPin(t);
                  setPinError(false);
                }}
                keyboardType="number-pad"
                secureTextEntry
                maxLength={8}
                placeholder="••••"
                placeholderTextColor={colors.muted}
                autoFocus
                onSubmitEditing={submitPin}
              />

              {pinError && (
                <Text style={styles.pinErrorText} testID="admin-pin-error">
                  Onjuiste pincode
                </Text>
              )}

              <Pressable
                testID="admin-pin-submit"
                onPress={submitPin}
                style={styles.primaryButton}
              >
                <Text style={styles.primaryButtonText}>Ontgrendelen</Text>
              </Pressable>

              <Pressable
                testID="admin-pin-cancel"
                onPress={closePin}
                style={styles.secondaryButton}
              >
                <Text style={styles.secondaryButtonText}>Annuleren</Text>
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  root: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  webview: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  loadingOverlay: {
    ...StyleAbsoluteFill,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
    gap: 20,
    pointerEvents: "none",
  },
  loadingLogo: {
    width: 96,
    height: 96,
    borderRadius: 28,
    backgroundColor: colors.surfaceSecondary,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: colors.brandPrimary,
  },
  loadingLogoText: {
    color: colors.brandPrimary,
    fontSize: 40,
    fontWeight: "900",
    letterSpacing: 1,
  },
  loadingTextWrap: {
    alignItems: "center",
    gap: 4,
  },
  loadingSubtitle: {
    color: colors.muted,
    fontSize: 14,
    fontWeight: "500",
  },
  brandTitle: {
    color: colors.onSurface,
    fontSize: 24,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  tapZone: {
    position: "absolute",
    left: 0,
    width: 64,
    height: 64,
  },
  printToast: {
    position: "absolute",
    left: 16,
    right: 16,
    backgroundColor: colors.surfaceInverse,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  printToastText: {
    color: colors.onSurfaceInverse,
    fontSize: 15,
    fontWeight: "600",
  },
  unlockedBar: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceSecondary,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: colors.border,
  },
  resumeButton: {
    backgroundColor: colors.brandPrimary,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 16,
    marginLeft: 12,
  },
  resumeButtonText: {
    color: colors.onBrandPrimary,
    fontSize: 14,
    fontWeight: "700",
  },
  pinBackdrop: {
    ...StyleAbsoluteFill,
    backgroundColor: "rgba(0,0,0,0.7)",
  },
  pinCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  pinCard: {
    width: "100%",
    maxWidth: 380,
    backgroundColor: colors.surfaceSecondary,
    borderRadius: 20,
    padding: 24,
    gap: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  pinTitle: {
    color: colors.onSurface,
    fontSize: 22,
    fontWeight: "800",
  },
  pinSubtitle: {
    color: colors.muted,
    fontSize: 14,
    marginBottom: 4,
  },
  pinInput: {
    backgroundColor: colors.surfaceTertiary,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.onSurface,
    fontSize: 24,
    letterSpacing: 8,
    textAlign: "center",
    paddingVertical: 14,
  },
  pinInputError: {
    borderColor: colors.error,
  },
  pinErrorText: {
    color: colors.error,
    fontSize: 13,
    fontWeight: "600",
    textAlign: "center",
  },
  primaryButton: {
    backgroundColor: colors.brandPrimary,
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: "center",
    marginTop: 4,
  },
  primaryButtonText: {
    color: colors.onBrandPrimary,
    fontSize: 16,
    fontWeight: "700",
  },
  secondaryButton: {
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
  },
  secondaryButtonText: {
    color: colors.muted,
    fontSize: 15,
    fontWeight: "600",
  },
}));

const StyleAbsoluteFill = {
  position: "absolute" as const,
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
};
