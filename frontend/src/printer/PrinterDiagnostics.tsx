import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Share, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  PrintMethod,
  TEXT_SIZES,
  clearPrintLogs,
  diagnosePrinter,
  getPrintLogs,
  getPrintMethod,
  getTextSize,
  setPrintMethod,
  setTextSize,
} from "@/src/printer/receipt";
import { BluetoothSection } from "@/src/printer/BluetoothSection";
import { NfcSection } from "@/src/printer/NfcSection";
import { PushSection } from "@/src/printer/PushSection";
import { getDeviceId } from "@/src/push";
import { makeStyles } from "@/src/theme";

const METHODS: { key: PrintMethod; label: string }[] = [
  { key: "printer", label: "Direct (KT-V520 / Bluetooth)" },
  { key: "dialog", label: "Printvenster" },
];

/** Admin panel: receipt text size, print method, diagnose and logs. */
export function PrinterDiagnostics({ onClose }: { onClose: () => void }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [method, setMethod] = useState<PrintMethod>(getPrintMethod());
  const [size, setSize] = useState<number>(getTextSize());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [logs, setLogs] = useState("");
  const [kioskId, setKioskId] = useState("");
  useEffect(() => {
    getDeviceId().then(setKioskId);
  }, []);

  const refreshLogs = useCallback(async () => setLogs(await getPrintLogs()), []);
  useEffect(() => {
    getPrintLogs().then(setLogs);
  }, []);

  const run = useCallback(
    async (fn: () => Promise<string>) => {
      setBusy(true);
      setResult("");
      try {
        setResult(await fn());
      } catch (e) {
        setResult(`Fout: ${String(e)}`);
      }
      setBusy(false);
      refreshLogs();
    },
    [refreshLogs],
  );

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }]}
      testID="printer-diagnostics"
    >
      <View style={styles.header}>
        <Text style={styles.title}>Bon-instellingen</Text>
        <Pressable onPress={onClose} style={styles.closeBtn} testID="diag-close">
          <Text style={styles.closeText}>Sluiten</Text>
        </Pressable>
      </View>

      <Text style={styles.label}>Tekstgrootte van de bon</Text>
      <View style={styles.row}>
        {TEXT_SIZES.map((s) => (
          <Pressable
            key={s.px}
            testID={`diag-size-${s.px}`}
            onPress={() => {
              setSize(s.px);
              setTextSize(s.px);
            }}
            style={[styles.chip, size === s.px && styles.chipActive]}
          >
            <Text style={[styles.chipText, size === s.px && styles.chipTextActive]}>{s.label}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.label}>Printmethode voor bonnen</Text>
      <View style={styles.row}>
        {METHODS.map((m) => (
          <Pressable
            key={m.key}
            testID={`diag-method-${m.key}`}
            onPress={() => {
              setMethod(m.key);
              setPrintMethod(m.key);
            }}
            style={[styles.chip, method === m.key && styles.chipActive]}
          >
            <Text style={[styles.chipText, method === m.key && styles.chipTextActive]}>{m.label}</Text>
          </Pressable>
        ))}
      </View>

      <BluetoothSection />

      <PushSection kioskId={kioskId} onDone={refreshLogs} />

      <NfcSection />

      <View style={styles.row}>
        <Btn label="Diagnose" testID="diag-run" onPress={() => run(diagnosePrinter)} />
      </View>

      {busy ? <ActivityIndicator style={styles.result} /> : !!result && <Text style={styles.result} testID="diag-result">{result}</Text>}

      <View style={styles.row}>
        <Text style={[styles.label, styles.flex]}>Logboek</Text>
        <Btn label="Vernieuwen" testID="diag-refresh" onPress={refreshLogs} />
        <Btn label="Delen" testID="diag-share" onPress={() => Share.share({ message: logs })} />
        <Btn label="Wissen" testID="diag-clear" onPress={async () => { await clearPrintLogs(); refreshLogs(); }} />
      </View>
      <ScrollView style={styles.logBox} contentContainerStyle={styles.logContent} nestedScrollEnabled>
        <Text style={styles.logText} selectable testID="diag-logs">{logs}</Text>
      </ScrollView>
    </ScrollView>
  );
}

function Btn({ label, onPress, testID }: { label: string; onPress: () => void; testID: string }) {
  const styles = useStyles();
  return (
    <Pressable onPress={onPress} style={styles.btn} testID={testID}>
      <Text style={styles.btnText}>{label}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  root: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.surface },
  content: { paddingHorizontal: 16, gap: 12 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { color: colors.onSurface, fontSize: 22, fontWeight: "800" },
  closeBtn: { paddingVertical: 10, paddingHorizontal: 16, borderRadius: 10, backgroundColor: colors.brandPrimary },
  closeText: { color: colors.onBrandPrimary, fontWeight: "700", fontSize: 15 },
  label: { color: colors.muted, fontSize: 13, fontWeight: "600" },
  flex: { flex: 1 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  chip: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceTertiary },
  chipActive: { backgroundColor: colors.brandPrimary, borderColor: colors.brandPrimary },
  chipText: { color: colors.onSurfaceTertiary, fontWeight: "600", fontSize: 14 },
  chipTextActive: { color: colors.onBrandPrimary },
  btn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderRadius: 10, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border },
  btnText: { color: colors.onSurface, fontWeight: "600", fontSize: 14 },
  result: { color: colors.onSurface, fontSize: 14, backgroundColor: colors.surfaceSecondary, padding: 12, borderRadius: 10 },
  logBox: { height: 320, backgroundColor: colors.surfaceSecondary, borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  logContent: { padding: 10 },
  logText: { color: colors.onSurfaceSecondary, fontSize: 11, fontFamily: "monospace" },
}));
