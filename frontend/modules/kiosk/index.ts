import { requireOptionalNativeModule } from "expo-modules-core";

export type KioskNativeModule = {
  startPinning(): Promise<boolean>;
  stopPinning(): Promise<boolean>;
  isPinned(): boolean;
};

// Returns null in Expo Go / web / any build where the native code is absent.
export default requireOptionalNativeModule<KioskNativeModule>("Kiosk");
