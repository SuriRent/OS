import { useKeepAwake } from "expo-keep-awake";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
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
import { makeStyles, useTheme } from "@/src/theme";
import { storage } from "@/src/utils/storage";

const KIOSK_URL = "https://app.surirent.sr/kewalbansing/kiosk";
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

  const webRef = useRef<WebView>(null);
  const tapCount = useRef(0);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [loading, setLoading] = useState(true);
  const [pinVisible, setPinVisible] = useState(false);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState(false);
  const [unlocked, setUnlocked] = useState(false);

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
    await enterKiosk();
  }, [enterKiosk]);

  // -----------------------------------------------------------------------
  return (
    <View style={styles.root} testID="kiosk-root">
      <StatusBar hidden />

      <WebView
        ref={webRef}
        testID="kiosk-webview"
        source={{ uri: KIOSK_URL }}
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
        onLoadStart={() => setLoading(true)}
        onLoadEnd={() => setLoading(false)}
        pullToRefreshEnabled={false}
        bounces={false}
        overScrollMode="never"
      />

      {loading && (
        <View style={styles.loadingOverlay} testID="kiosk-loading">
          <Text style={styles.brandTitle}>SuriRent Kiosk</Text>
          <ActivityIndicator size="large" color={colors.brandPrimary} />
        </View>
      )}

      {/* Invisible admin tap zone in the top-left corner. */}
      <Pressable
        testID="admin-tap-zone"
        onPress={registerTap}
        style={[styles.tapZone, { top: insets.top }]}
      />

      {/* Small banner shown after an admin unlocks the kiosk. */}
      {unlocked && !pinVisible && (
        <View style={[styles.unlockedBar, { bottom: insets.bottom + 16 }]} testID="kiosk-unlocked-bar">
          <Text style={styles.unlockedText}>Beheermodus – kiosk ontgrendeld</Text>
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
    gap: 24,
    pointerEvents: "none",
  },
  brandTitle: {
    color: colors.onSurface,
    fontSize: 26,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  tapZone: {
    position: "absolute",
    left: 0,
    width: 64,
    height: 64,
  },
  unlockedBar: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: colors.surfaceSecondary,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: colors.border,
  },
  unlockedText: {
    color: colors.onSurfaceSecondary,
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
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
