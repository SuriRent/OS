import { requireOptionalNativeModule } from "expo-modules-core";
import { PermissionsAndroid, Platform } from "react-native";

import { syncServiceConfig } from "@/src/printer/printService";
import { storage } from "@/src/utils/storage";

// Bluetooth thermal printers (modules/bt-printer): ESC/POS over SPP, 58mm.
export type BtDevice = { name: string; address: string; bonded: boolean; printer: boolean };
type BtLine = { text: string; size: number; bold: boolean; align: "left" | "center" | "right" };
type Sub = { remove(): void };
type BtNative = {
  isSupported(): boolean;
  isEnabled(): boolean;
  requestEnable(): void;
  getBondedDevices(): Promise<BtDevice[]>;
  startDiscovery(): Promise<boolean>;
  stopDiscovery(): Promise<void>;
  pair(address: string): Promise<boolean>;
  print(address: string, lines: BtLine[], scale: number): Promise<boolean>;
  getLogs(): Promise<string[]>;
  clearLogs(): Promise<void>;
  addListener(event: "onDeviceFound", cb: (d: BtDevice) => void): Sub;
  addListener(event: "onDiscoveryFinished", cb: () => void): Sub;
};
export const bt = Platform.OS === "android" ? requireOptionalNativeModule<BtNative>("BtPrinter") : null;

// ---- Selected printer (stored) ------------------------------------------
export type BtPrinter = { name: string; address: string };
const KEY = "bt_printer";
let selected: BtPrinter | null = null;
storage.getItem<string>(KEY, "").then((raw) => {
  try {
    const p = raw ? (JSON.parse(raw) as BtPrinter) : null;
    if (p && typeof p.address === "string") selected = p;
  } catch {
    // corrupt value → no printer
  }
  syncServiceConfig({ btAddress: selected?.address ?? "" });
});
export const getBtPrinter = () => selected;
export async function setBtPrinter(p: BtPrinter | null) {
  selected = p;
  syncServiceConfig({ btAddress: p?.address ?? "" });
  if (p) await storage.setItem(KEY, JSON.stringify(p));
  else await storage.removeItem(KEY);
}

// ---- Permissions ---------------------------------------------------------
// Android 12+: BLUETOOTH_SCAN + BLUETOOTH_CONNECT. Android ≤11: location (scan).
export type PermState = "granted" | "denied" | "blocked";
function btPermissions() {
  const P = PermissionsAndroid.PERMISSIONS;
  return Number(Platform.Version) >= 31
    ? [P.BLUETOOTH_SCAN, P.BLUETOOTH_CONNECT]
    : [P.ACCESS_FINE_LOCATION];
}
export async function checkBtPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  const res = await Promise.all(btPermissions().map((p) => PermissionsAndroid.check(p)));
  return res.every(Boolean);
}
export async function requestBtPermission(): Promise<PermState> {
  const res = await PermissionsAndroid.requestMultiple(btPermissions());
  const vals = Object.values(res);
  if (vals.every((v) => v === PermissionsAndroid.RESULTS.GRANTED)) return "granted";
  return vals.includes(PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) ? "blocked" : "denied";
}

/** Android 12+: ask for BLUETOOTH_CONNECT at the moment of printing (if not granted yet). */
async function ensureConnectPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  if (Number(Platform.Version) < 31) return true; // install-time BLUETOOTH permission
  const P = PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT;
  if (await PermissionsAndroid.check(P)) return true;
  return (await PermissionsAndroid.request(P)) === PermissionsAndroid.RESULTS.GRANTED;
}

// ---- Printing ------------------------------------------------------------
/** Word-wrap lines to the printer width (ESC/POS printers break mid-word). */
export function wrapLines(lines: BtLine[], cols: number, bigCols: number): BtLine[] {
  const out: BtLine[] = [];
  for (const l of lines) {
    const n = l.size === 16 ? bigCols : cols;
    let rest = l.text;
    while (rest.length > n) {
      let cut = rest.lastIndexOf(" ", n);
      if (cut <= 0) cut = n;
      out.push({ ...l, text: rest.slice(0, cut).trimEnd() });
      rest = rest.slice(cut).trimStart();
    }
    out.push({ ...l, text: rest });
  }
  return out;
}

/** Print lines on the selected Bluetooth printer. Returns "" on success, else the error. */
export async function printOnBt(lines: BtLine[], scale: number): Promise<string> {
  if (!bt) return "Bluetooth printermodule ontbreekt in deze app-build";
  if (!selected) return "Geen Bluetooth printer gekoppeld";
  if (!bt.isEnabled()) return "Bluetooth staat uit";
  if (!(await ensureConnectPermission())) return "Geen toestemming voor Bluetooth (sta 'Apparaten in de buurt' toe in Instellingen)";
  try {
    await bt.print(selected.address, lines, scale);
    return "";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
