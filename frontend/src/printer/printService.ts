import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

import { storage } from "@/src/utils/storage";

// "Printer altijd actief": Android foreground service in modules/ktp-printer (PrintService.kt)
// that keeps its own WebSocket open and prints also when the app is closed.
export type ServiceState = {
  enabled: boolean;
  running: boolean;
  connected: boolean;
  status: string;
  lastPrint?: string;
  batteryOk?: boolean; // app is exempt from battery optimisation (service can restart after swipe)
};
type ServiceConfig = {
  wsUrl?: string;
  deviceId?: string;
  btAddress?: string | null;
  textSizePx?: number;
  method?: string;
};
type ServiceNative = {
  setServiceConfig(cfg: ServiceConfig): Promise<void>;
  setServiceEnabled(on: boolean): Promise<boolean>;
  getServiceState(): ServiceState;
  requestBatteryExemption?(): void;
};
const native =
  Platform.OS === "android" ? requireOptionalNativeModule<ServiceNative & { getServiceState?: unknown }>("KtpPrinter") : null;
const svc = native && typeof native.getServiceState === "function" ? native : null;

export const serviceSupported = !!svc;

export function getServiceState(): ServiceState {
  return svc ? svc.getServiceState() : { enabled: false, running: false, connected: false, status: "Niet beschikbaar" };
}

export async function setServiceEnabled(on: boolean): Promise<void> {
  await svc?.setServiceEnabled(on);
}

/** Opens the Android "no battery limits" prompt (no-op when already allowed). */
export function requestBatteryExemption() {
  svc?.requestBatteryExemption?.();
}

/** True when the service is connected and prints WebSocket receipts (the webapp route then skips them). */
export function serviceHandlesWebSocket(): boolean {
  if (!svc) return false;
  const s = svc.getServiceState();
  // Not connected (reconnecting / error) → the webapp route keeps printing, nothing gets lost.
  return s.enabled && s.running && s.connected;
}

/** Push (part of) the print settings to the service. */
export function syncServiceConfig(cfg: ServiceConfig) {
  svc?.setServiceConfig(cfg).catch(() => {});
}

// ---- WebSocket address -----------------------------------------------------
// Default: the SuriRent kiosk WebSocket. A hand-entered address in the settings takes priority.
// The socket the webapp uses is still noted (shown in the settings for reference).
export const DEFAULT_WS_URL = "wss://app.surirent.sr/api/kiosk/ws";
const LEARNED_KEY = "print_ws_url";
const MANUAL_KEY = "print_ws_url_manual";
let learned = "";
let learnedConfirmed = false;
let manual = "";

const isLocal = (u: string) => /^wss?:\/\/(localhost|127\.|10\.0\.2\.2)/i.test(u) || u.includes("/_expo/");

function pushUrl() {
  syncServiceConfig({ wsUrl: manual || DEFAULT_WS_URL });
}

Promise.all([storage.getItem<string>(LEARNED_KEY, ""), storage.getItem<string>(MANUAL_KEY, "")]).then(([l, m]) => {
  learned = l || "";
  manual = m || "";
  pushUrl();
  // Switched on before (e.g. app updated / service killed): make sure it runs.
  const s = getServiceState();
  if (s.enabled && !s.running) setServiceEnabled(true);
});

export function learnWsUrl(url: string, confirmed: boolean) {
  if (!/^wss?:\/\//i.test(url) || isLocal(url)) return;
  if (url === learned || (learnedConfirmed && !confirmed)) return;
  if (learned && !confirmed && !learnedConfirmed) return; // keep the first socket until one prints
  learned = url;
  learnedConfirmed = confirmed;
  storage.setItem(LEARNED_KEY, url);
  pushUrl();
}

export const getWsUrls = () => ({ learned, manual });

export async function setManualWsUrl(url: string) {
  manual = url.trim();
  if (manual) await storage.setItem(MANUAL_KEY, manual);
  else await storage.removeItem(MANUAL_KEY);
  pushUrl();
}
