import { Platform } from "react-native";

import { getDeviceId } from "@/src/push";
import { DEFAULT_WS_URL, getWsUrls } from "@/src/printer/printService";

const TIMEOUT_MS = 8000;
const KIOSK_URL = process.env.EXPO_PUBLIC_KIOSK_URL ?? "https://app.surirent.sr/login";

export type TestResult = { ok: boolean; label: string; detail: string };

/** Is the webapp (app.surirent.sr) reachable over HTTPS? */
export async function testWebapp(): Promise<TestResult> {
  const url = new URL(KIOSK_URL).origin + "/";
  const label = `Webapp (${url.replace(/\/$/, "")})`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const t = Date.now();
  try {
    // Web preview: no-cors (opaque answer still proves the server is reachable).
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store", ...(Platform.OS === "web" ? { mode: "no-cors" as const } : {}) });
    const ms = Date.now() - t;
    if (res.type === "opaque" || res.status < 500) return { ok: true, label, detail: `bereikbaar (${res.status || "OK"}, ${ms} ms)` };
    return { ok: false, label, detail: `serverfout HTTP ${res.status}` };
  } catch (e) {
    const aborted = e instanceof Error && e.name === "AbortError";
    return { ok: false, label, detail: aborted ? "time-out, server reageert niet" : "niet bereikbaar (geen internet of server onbekend)" };
  } finally {
    clearTimeout(timer);
  }
}

/** Does the kiosk WebSocket (same address as the print service, with ?device=KIOSK-ID) accept a connection? */
export async function testWebSocket(): Promise<TestResult> {
  let url = getWsUrls().manual || DEFAULT_WS_URL;
  const id = await getDeviceId();
  if (id && !url.includes("device=")) url += (url.includes("?") ? "&" : "?") + "device=" + encodeURIComponent(id);
  const label = `WebSocket (${url.split("?")[0]})`;
  const t = Date.now();
  return new Promise((resolve) => {
    let done = false;
    let ws: WebSocket | null = null;
    const finish = (r: TestResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, label, detail: "time-out, geen antwoord binnen 8 s" }), TIMEOUT_MS);
    try {
      ws = new WebSocket(url);
      ws.onopen = () => finish({ ok: true, label, detail: `verbonden (${Date.now() - t} ms)` });
      ws.onerror = () => finish({ ok: false, label, detail: "verbinding geweigerd of server niet bereikbaar" });
      ws.onclose = (e) => finish({ ok: false, label, detail: `gesloten door server (code ${e.code})` });
    } catch {
      finish({ ok: false, label, detail: "ongeldig WebSocket-adres" });
    }
  });
}
