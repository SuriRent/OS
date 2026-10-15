import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import { Alert, Linking, Platform } from "react-native";

import { plog } from "@/src/printer/receipt";
import { storage } from "@/src/utils/storage";

// Push notifications (FCM via the Emergent push relay). Every kiosk has its own
// device id; the SuriRent server sends to it via POST /api/push/send.
const BACKEND = process.env.EXPO_PUBLIC_BACKEND_URL;
const ID_KEY = "kiosk_device_id";

let deviceId: Promise<string> | null = null;
/** Stable kiosk id (e.g. "kiosk-3f9a1c2b"), also exposed to the webapp. */
export function getDeviceId(): Promise<string> {
  if (!deviceId) {
    deviceId = storage.getItem<string>(ID_KEY, "").then(async (id) => {
      if (id) return id;
      const fresh = `kiosk-${Math.random().toString(16).slice(2, 10)}${Date.now().toString(16).slice(-4)}`;
      await storage.setItem(ID_KEY, fresh);
      return fresh;
    });
  }
  return deviceId;
}

/** Ask permission, get the native FCM token and register it. Runs on every app open. */
export async function registerForPush(): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const { status } = await Notifications.requestPermissionsAsync();
    if (status !== "granted") {
      plog(`Push: geen toestemming (${status})`);
      return;
    }
    const token = await Notifications.getDevicePushTokenAsync();
    const id = await getDeviceId();
    const res = await fetch(`${BACKEND}/api/register-push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: id, platform: Platform.OS, device_token: token.data }),
    });
    plog(`Push: geregistreerd als ${id} (HTTP ${res.status})`);
  } catch (e) {
    plog(`Push: registratie mislukt: ${e}`);
  }
}

/** Weekly reminder when notifications are blocked, with a settings shortcut. */
export async function nudgeIfBlocked(): Promise<void> {
  if (Platform.OS === "web") return;
  const { status, canAskAgain } = await Notifications.getPermissionsAsync();
  if (status !== "denied" || canAskAgain) return;
  const last = await AsyncStorage.getItem("pushNudgeAt");
  if (last && Date.now() - Number(last) <= 7 * 24 * 60 * 60 * 1000) return;
  const stamp = () => AsyncStorage.setItem("pushNudgeAt", String(Date.now()));
  Alert.alert("Meldingen staan uit", "Zet meldingen aan om berichten van SuriRent te ontvangen op deze kiosk.", [
    { text: "Later", style: "cancel", onPress: stamp },
    {
      text: "Open Instellingen",
      onPress: async () => {
        await stamp();
        Linking.openSettings();
      },
    },
  ]);
}

// Tapped notification links are opened inside the kiosk WebView (never leave the kiosk).
type UrlListener = (url: string) => void;
let urlListener: UrlListener | null = null;
let pendingUrl: string | null = null;
export function openPushUrl(url: string) {
  plog(`Push: link geopend ${url}`);
  if (urlListener) urlListener(url);
  else pendingUrl = url;
}
export function onPushUrl(fn: UrlListener): () => void {
  urlListener = fn;
  if (pendingUrl) {
    fn(pendingUrl);
    pendingUrl = null;
  }
  return () => {
    if (urlListener === fn) urlListener = null;
  };
}
