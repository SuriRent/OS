import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

import { plog } from "@/src/printer/receipt";

// NFC (modules/kiosk-nfc): reader mode while the app is in the foreground.
export type NfcRecord = { type: string; value: string };
export type NfcTag = { id: string; techs: string[]; mifare?: string; records?: NfcRecord[] };
type Sub = { remove(): void };
type NfcNative = {
  isSupported(): boolean;
  beep(): void;
  isEnabled(): boolean;
  openSettings(): void;
  start(): void;
  stop(): void;
  addListener(event: "onTag", cb: (t: NfcTag) => void): Sub;
  addListener(event: "onStateChange", cb: (s: { enabled: boolean }) => void): Sub;
};
export const nfc = Platform.OS === "android" ? requireOptionalNativeModule<NfcNative>("KioskNfc") : null;

export type NfcState = "unsupported" | "off" | "on";
export const nfcState = (): NfcState => (!nfc || !nfc.isSupported() ? "unsupported" : nfc.isEnabled() ? "on" : "off");

let lastTag: NfcTag | null = null;
export const getLastTag = () => lastTag;

type Listener = { tag?: (t: NfcTag) => void; state?: (s: NfcState) => void };
const listeners = new Set<Listener>();
export function subscribeNfc(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

// Start listening once at app start; the native module follows foreground/background.
if (nfc) {
  nfc.addListener("onTag", (t) => {
    lastTag = t;
    nfc.beep();
    plog(`NFC: tag ${t.id} ${t.mifare ?? ""} ${t.techs.join(",")} records=${t.records?.length ?? 0}`);
    listeners.forEach((l) => l.tag?.(t));
  });
  nfc.addListener("onStateChange", ({ enabled }) => {
    plog(`NFC: ${enabled ? "aan" : "uit"}`);
    listeners.forEach((l) => l.state?.(enabled ? "on" : "off"));
  });
  nfc.start();
  plog(`NFC: ${nfcState()}`);
}

/** JS injected into the WebView for a scanned tag: global + "surirent-nfc" event. */
export function nfcTagJs(t: NfcTag): string {
  const detail = JSON.stringify({ ...t, text: t.records?.find((r) => r.type === "text")?.value ?? null, scannedAt: Date.now() });
  // window.onNfcTag('04EC8542CA2290'): hex ID, same for every tag type (NfcA, MifareUltralight, ...).
  const onTag = `try{if(typeof window.onNfcTag==="function"){window.onNfcTag(${JSON.stringify(t.id)});}}catch(e){}`;
  return `window.SURIRENT_NFC_LAST=${detail};${onTag}try{window.dispatchEvent(new CustomEvent("surirent-nfc",{detail:window.SURIRENT_NFC_LAST}));}catch(e){}true;`;
}
