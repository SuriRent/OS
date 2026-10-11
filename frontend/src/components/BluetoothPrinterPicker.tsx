import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Linking,
  PermissionsAndroid,
  Platform,
  Pressable,
  Text,
  View,
} from "react-native";

import { ktpModule } from "@/src/printer/receipt";
import { BtPrinter, getBtPrinter, saveBtPrinter } from "@/src/printer/settings";
import { makeStyles, useTheme } from "@/src/theme";

type Props = { onClose: () => void; bottomInset: number };

type PermState = "unknown" | "granted" | "denied" | "blocked";

/** Admin-only sheet: pick a paired Bluetooth ESC/POS printer (remembered). */
export default function BluetoothPrinterPicker({ onClose, bottomInset }: Props) {
  const { colors } = useTheme();
  const styles = useStyles();
  const needsRuntimePerm = Platform.OS === "android" && Number(Platform.Version) >= 31;
  const [perm, setPerm] = useState<PermState>(needsRuntimePerm ? "unknown" : "granted");
  const [devices, setDevices] = useState<BtPrinter[]>([]);
  const [selected, setSelected] = useState<BtPrinter | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");


  const loadDevices = useCallback(async () => {
    if (!ktpModule) {
      setError("Bluetooth-printen werkt alleen in de geïnstalleerde APK.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      setDevices(await ktpModule.getPairedPrinters());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // Check (not request) the permission first.
  useEffect(() => {
    getBtPrinter().then(setSelected);
    if (!needsRuntimePerm) return;
    PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT).then((ok) =>
      setPerm(ok ? "granted" : "unknown"),
    );
  }, [needsRuntimePerm]);

  useEffect(() => {
    if (perm !== "granted") return;
    const t = setTimeout(loadDevices, 0);
    return () => clearTimeout(t);
  }, [perm, loadDevices]);

  const requestPerm = useCallback(async () => {
    const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT);
    if (res === PermissionsAndroid.RESULTS.GRANTED) setPerm("granted");
    else if (res === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) setPerm("blocked");
    else setPerm("denied");
  }, []);

  const choose = useCallback(async (d: BtPrinter) => {
    await saveBtPrinter(d);
    setSelected(d);
  }, []);

  const forget = useCallback(async () => {
    await saveBtPrinter(null);
    setSelected(null);
  }, []);

  return (
    <View style={styles.backdrop} testID="bt-printer-picker">
      <View style={[styles.sheet, { paddingBottom: bottomInset + 16 }]}>
        <Text style={styles.title}>Bluetooth-printer</Text>
        <Text style={styles.subtitle}>
          {selected ? `Gekozen: ${selected.name}` : "Nog geen printer gekozen"}
        </Text>

        {perm !== "granted" ? (
          <View style={styles.permBox}>
            <Text style={styles.body}>
              Om bonnen via een Bluetooth-printer te printen heeft de kiosk toegang nodig tot
              &quot;Apparaten in de buurt&quot;. Alleen al gekoppelde printers worden getoond.
            </Text>
            {perm === "blocked" ? (
              <Pressable testID="bt-open-settings" style={styles.primary} onPress={() => Linking.openSettings()}>
                <Text style={styles.primaryText}>Open instellingen</Text>
              </Pressable>
            ) : (
              <Pressable testID="bt-allow" style={styles.primary} onPress={requestPerm}>
                <Text style={styles.primaryText}>{perm === "denied" ? "Opnieuw toestaan" : "Toegang geven"}</Text>
              </Pressable>
            )}
          </View>
        ) : loading ? (
          <ActivityIndicator color={colors.brandPrimary} style={styles.loader} />
        ) : (
          <FlatList
            data={devices}
            keyExtractor={(d) => d.address}
            style={styles.list}
            ListEmptyComponent={
              <Text style={styles.body}>
                {error || "Geen gekoppelde apparaten. Koppel de printer eerst in de Android Bluetooth-instellingen."}
              </Text>
            }
            renderItem={({ item }) => {
              const active = selected?.address === item.address;
              return (
                <Pressable
                  testID={`bt-device-${item.address}`}
                  onPress={() => choose(item)}
                  style={[styles.row, active && styles.rowActive]}
                >
                  <Text style={styles.rowName}>{item.name}</Text>
                  <Text style={styles.rowAddr}>{active ? "✓ gekozen" : item.address}</Text>
                </Pressable>
              );
            }}
          />
        )}

        {!!error && devices.length > 0 && <Text style={styles.error}>{error}</Text>}

        <View style={styles.actions}>
          {perm === "granted" && (
            <Pressable testID="bt-refresh" style={styles.secondary} onPress={loadDevices}>
              <Text style={styles.secondaryText}>Vernieuwen</Text>
            </Pressable>
          )}
          {selected && (
            <Pressable testID="bt-forget" style={styles.secondary} onPress={forget}>
              <Text style={styles.secondaryText}>Vergeten</Text>
            </Pressable>
          )}
          <Pressable testID="bt-close" style={styles.primary} onPress={onClose}>
            <Text style={styles.primaryText}>Klaar</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  backdrop: {
    position: "absolute" as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 24,
    maxHeight: "80%",
  },
  title: { color: colors.onSurface, fontSize: 20, fontWeight: "700" },
  subtitle: { color: colors.muted, fontSize: 14, marginTop: 4, marginBottom: 16 },
  body: { color: colors.onSurfaceSecondary, fontSize: 15, lineHeight: 21 },
  permBox: { gap: 16 },
  loader: { marginVertical: 24 },
  list: { flexGrow: 0 },
  row: {
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: colors.surfaceSecondary,
    marginBottom: 8,
    justifyContent: "center",
  },
  rowActive: { borderWidth: 2, borderColor: colors.brandPrimary },
  rowName: { color: colors.onSurface, fontSize: 16, fontWeight: "600" },
  rowAddr: { color: colors.muted, fontSize: 13, marginTop: 2 },
  error: { color: colors.error, fontSize: 14, marginTop: 8 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 16 },
  primary: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 12,
    backgroundColor: colors.brandPrimary,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryText: { color: colors.onBrandPrimary, fontSize: 16, fontWeight: "700" },
  secondary: {
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: colors.surfaceSecondary,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryText: { color: colors.onSurface, fontSize: 16, fontWeight: "600" },
}));
