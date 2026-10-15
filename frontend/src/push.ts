import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Device from "expo-device";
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

// Last registration state, shown in Bon-instellingen.
export type PushStatus = { step: string; ok: boolean; at: string; token?: string };
let pushStatus: PushStatus = { step: "Nog niet gestart", ok: false, at: "" };
export const getPushStatus = () => pushStatus;
function setStatus(step: string, ok: boolean, token?: string) {
  pushStatus = { step, ok, at: new Date().toTimeString().slice(0, 8), token: token ?? pushStatus.token };
  plog(`Push: ${step}`);
}

let retryTimer: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;

// Full FCM token, also exposed to the webapp (window.SURIRENT_FCM_TOKEN) for
// servers that send via Firebase directly.
let fcmToken = "";
let tokenListener: ((t: string) => void) | null = null;
export const getFcmToken = () => fcmToken;

// Device name for the webapp, e.g. "KT-V520 Balie" (Android device name) or "KingTop V520".
export const DEVICE_NAME =
  Device.deviceName || [Device.manufacturer, Device.modelName].filter(Boolean).join(" ") || "Kiosk";

/**
 * Calls window.onFcmToken('TOKEN','Toestelnaam') in the webapp. Retries for ~10s
 * if the page has not defined onFcmToken yet (scripts still loading).
 */
export function fcmTokenJs(token: string, name: string): string {
  const args = `${JSON.stringify(token)},${JSON.stringify(name)}`;
  return `(function(){var n=0;function go(){if(typeof window.onFcmToken==="function"){try{window.onFcmToken(${args});window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:"KIOSK_LOG",message:"onFcmToken aangeroepen"}));}catch(e){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:"KIOSK_LOG",message:"onFcmToken fout: "+e}));}}else if(n++<20){setTimeout(go,500);}else{window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:"KIOSK_LOG",message:"window.onFcmToken ontbreekt in de webapp"}));}}go();})();`;
}
export function onFcmToken(fn: (t: string) => void): () => void {
  tokenListener = fn;
  if (fcmToken) fn(fcmToken);
  return () => {
    if (tokenListener === fn) tokenListener = null;
  };
}

/** Ask permission, get the native FCM token and register it. Runs on every app open. */
export async function registerForPush(): Promise<boolean> {
  if (Platform.OS === "web") return false;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  const ok = await doRegister();
  // Retry on failure (network not up yet at boot etc.): 30s, 2m, 5m, then every 15m.
  if (!ok) {
    const delays = [30, 120, 300, 900];
    const s = delays[Math.min(attempt, delays.length - 1)];
    attempt++;
    plog(`Push: nieuwe poging over ${s}s`);
    retryTimer = setTimeout(registerForPush, s * 1000);
  } else {
    attempt = 0;
  }
  return ok;
}

async function doRegister(): Promise<boolean> {
  try {
    setStatus(`Backend: ${BACKEND || "ONTBREEKT (EXPO_PUBLIC_BACKEND_URL leeg)"}`, !!BACKEND);
    if (!BACKEND) return false;
    const perm = await Notifications.getPermissionsAsync();
    plog(`Push: toestemming nu=${perm.status} canAskAgain=${perm.canAskAgain}`);
    const { status } = perm.status === "granted" ? perm : await Notifications.requestPermissionsAsync();
    if (status !== "granted") {
      setStatus(`Geen toestemming voor meldingen (${status})`, false);
      return false;
    }
    let token: string;
    try {
      token = (await Notifications.getDevicePushTokenAsync()).data as string;
    } catch (e) {
      // Usually: google-services.json missing in the build / no Google Play services.
      setStatus(`FCM-token ophalen mislukt: ${e instanceof Error ? e.message : e}`, false);
      return false;
    }
    const short = `${String(token).slice(0, 12)}…(${String(token).length})`;
    plog(`Push: FCM-token ${short}`);
    fcmToken = String(token);
    tokenListener?.(fcmToken);
    const id = await getDeviceId();
    const res = await fetch(`${BACKEND}/api/register-push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: id, platform: Platform.OS, device_token: token }),
    });
    const text = await res.text();
    if (!res.ok) {
      setStatus(`Registratie bij backend mislukt: HTTP ${res.status} ${text.slice(0, 200)}`, false, short);
      return false;
    }
    setStatus(`Geregistreerd als ${id} (HTTP ${res.status})`, true, short);
    return true;
  } catch (e) {
    setStatus(`Registratie mislukt: ${e instanceof Error ? e.message : e}`, false);
    return false;
  }
}

/** Ask the backend to send a test notification to this kiosk. Returns a result text. */
export async function sendTestPush(): Promise<string> {
  if (!BACKEND) return "EXPO_PUBLIC_BACKEND_URL ontbreekt in deze build";
  try {
    const res = await fetch(`${BACKEND}/api/push/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: await getDeviceId() }),
    });
    const text = await res.text();
    plog(`Push: testmelding HTTP ${res.status} ${text.slice(0, 200)}`);
    return res.ok ? "Testmelding verstuurd. Binnen enkele seconden zou hij moeten verschijnen." : `Fout: HTTP ${res.status} ${text.slice(0, 200)}`;
  } catch (e) {
    plog(`Push: testmelding mislukt: ${e}`);
    return `Fout: ${e instanceof Error ? e.message : e}`;
  }
}

// Log incoming notifications (foreground) so the log shows they arrived.
if (Platform.OS !== "web") {
  Notifications.addNotificationReceivedListener((n) => plog(`Push: ontvangen "${n.request.content.title}"`));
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
