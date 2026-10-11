import AsyncStorage from "@react-native-async-storage/async-storage";

/** Bluetooth printer chosen once in admin mode. */
export type BtPrinter = { name: string; address: string };

const KEY = "kiosk.bluetoothPrinter";

export async function getBtPrinter(): Promise<BtPrinter | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as BtPrinter) : null;
  } catch {
    return null;
  }
}

export async function saveBtPrinter(p: BtPrinter | null): Promise<void> {
  if (p) await AsyncStorage.setItem(KEY, JSON.stringify(p));
  else await AsyncStorage.removeItem(KEY);
}
