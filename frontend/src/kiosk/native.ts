// Thin, crash-proof wrapper around the native "Kiosk" module.
//
// In Expo Go, on web, or in any build without the compiled native code the
// underlying module is null, so every method becomes a safe no-op. This lets
// the same screen run in the preview and behave as a real kiosk on a device
// build.
import KioskNative from "../../modules/kiosk";

export const kiosk = {
  /** True only in a real device build where the native module is linked. */
  isAvailable: KioskNative != null,

  async startPinning(): Promise<boolean> {
    try {
      return (await KioskNative?.startPinning()) ?? false;
    } catch {
      return false;
    }
  },

  async stopPinning(): Promise<boolean> {
    try {
      return (await KioskNative?.stopPinning()) ?? false;
    } catch {
      return false;
    }
  },

  isPinned(): boolean {
    try {
      return KioskNative?.isPinned() ?? false;
    } catch {
      return false;
    }
  },
};
