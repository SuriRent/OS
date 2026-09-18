import { requireOptionalNativeModule } from "expo-modules-core";

// Optional native "Kiosk" module. It is null in Expo Go, on web, and in the
// current production build (no custom native code is bundled), so every method
// below becomes a safe no-op. Screen pinning can still be enabled manually via
// Android's built-in Screen Pinning; the launcher, wake lock, admin-PIN exit
// and WebView all work without this module.
type KioskNative = {
  startPinning(): Promise<boolean>;
  stopPinning(): Promise<boolean>;
  isPinned(): boolean;
};

const mod = requireOptionalNativeModule<KioskNative>("Kiosk");

export const kiosk = {
  isAvailable: mod != null,

  async startPinning(): Promise<boolean> {
    try {
      return (await mod?.startPinning()) ?? false;
    } catch {
      return false;
    }
  },

  async stopPinning(): Promise<boolean> {
    try {
      return (await mod?.stopPinning()) ?? false;
    } catch {
      return false;
    }
  },

  isPinned(): boolean {
    try {
      return mod?.isPinned() ?? false;
    } catch {
      return false;
    }
  },
};
