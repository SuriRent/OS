import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Share, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  PrintMethod,
  TEXT_SIZES,
  checkPaper,
  clearPrintLogs,
  diagnosePrinter,
  getPrintLogs,
  getPrintMethod,
  getTextSize,
  printSampleKasbon,
  printSampleReceipt,
  setPrintMethod,
  setTextSize,
} from "@/src/printer/receipt";
import { BluetoothSection } from "@/src/printer/BluetoothSection";
import { NfcSection } from "@/src/printer/NfcSection";
import { PrintServiceSection } from "@/src/printer/PrintServiceSection";
import { PushSection } from "@/src/printer/PushSection";
import { getDeviceId } from "@/src/push";
import { makeStyles } from "@/src/theme";

const PAPER_LABELS: Record<string, string> = {
  ok: "Papier aanwezig",
  low: "Papier bijna op",
  empty: "Papier op",
};

const METHODS: { key: PrintMethod; label: string }[] = [
  { key: "printer", label: "Direct (KT-V520 / Bluetooth)" },
  { key: "dialog", label: "Printvenster" },
];

type Tab = "bon" | "bt" | "push" | "nfc" | "log";
const TABS: { key: Tab; label: string }[] = [
  { key: "bon", label: "Bon" },
  { key: "bt", label: "Bluetooth" },
  { key: "push", label: "Pushmeldingen" },
  { key: "nfc", label: "NFC" },
  { key: "log", label: "Logboek" },
];

/** Admin settings, one tab per topic: receipt, Bluetooth printer, push, NFC, log. */
export function PrinterDiagnostics({ onClose }: { onClose: () => void }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [method, setMethod] = useState<PrintMethod>(getPrintMethod());
  const [size, setSize] = useState<number>(getTextSize());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [logs, setLogs] = useState("");
  const [tab, setTab] = useState<Tab>("bon");
  const [kioskId, setKioskId] = useState("");
  useEffect(() => {
    getDeviceId().then(setKioskId);
  }, []);

  const [paper, setPaper] = useState<string | null>(null);
  const refreshPaper = useCallback(async () => {
    setPaper(null);
    setPaper(await checkPaper());
  }, []);
  useEffect(() => {
    checkPaper().then(setPaper);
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

  const sizeChips = (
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
  );
  const methodChips = (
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
  );

  return (
    <View style={[styles.root, { paddingTop: insets.top + 12 }]} testID="printer-diagnostics">
      <View style={styles.header}>
        <Text style={styles.title}>Instellingen</Text>
        <Pressable onPress={onClose} style={styles.closeBtn} testID="diag-close">
          <Text style={styles.closeText}>Sluiten</Text>
        </Pressable>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabsScroll} contentContainerStyle={styles.tabs}>
        {TABS.map((t) => (
          <Pressable
            key={t.key}
            testID={`settings-tab-${t.key}`}
            onPress={() => {
              setTab(t.key);
              if (t.key === "log") refreshLogs();
            }}
            style={[styles.tab, tab === t.key && styles.tabActive]}
          >
            <Text style={[styles.tabText, tab === t.key && styles.tabTextActive]}>{t.label}</Text>
          </Pressable>
        ))}
      </ScrollView>

      <ScrollView
        style={styles.flex}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 16 }]}
        keyboardShouldPersistTaps="handled"
      >
        {tab === "bon" && (
          <>
            <PrintServiceSection />
            <Text style={styles.label}>Tekstgrootte van de bon</Text>
            {sizeChips}
            <Text style={styles.label}>Printmethode voor bonnen</Text>
            {methodChips}
            <Text style={styles.label}>Papierstatus KT-V520</Text>
            <View style={styles.row}>
              <View
                testID="diag-paper-status"
                style={[styles.paper, paper === "ok" ? styles.paperOk : paper === "empty" || paper === "low" ? styles.paperBad : null]}
              >
                <Text style={[styles.paperText, (paper === "ok" || paper === "empty" || paper === "low") && styles.paperTextOn]}>
                  {paper === null ? "Controleren..." : PAPER_LABELS[paper] ?? "Onbekend (geen KT-V520 gevonden)"}
                </Text>
              </View>
              <Btn label="Vernieuwen" testID="diag-paper-refresh" onPress={refreshPaper} />
            </View>
            <Text style={styles.label}>KT-V520 printer</Text>
            <View style={styles.row}>
              <Btn label="Voorbeeldbon printen" testID="diag-sample" onPress={() => run(printSampleReceipt)} />
              <Btn label="Voorbeeld-kasbon printen" testID="diag-sample-kasbon" onPress={() => run(printSampleKasbon)} />
              <Btn label="Printer controleren" testID="diag-run" onPress={() => run(diagnosePrinter)} />
              {busy && <ActivityIndicator />}
            </View>
            {!!result && <Text style={styles.result} testID="diag-result">{result}</Text>}
          </>
        )}
        {tab === "bt" && <BluetoothSection />}
        {tab === "push" && <PushSection kioskId={kioskId} onDone={refreshLogs} />}
        {tab === "nfc" && <NfcSection />}
        {tab === "log" && (
          <>
            <View style={styles.row}>
              <Btn label="Vernieuwen" testID="diag-refresh" onPress={refreshLogs} />
              <Btn label="Delen" testID="diag-share" onPress={() => Share.share({ message: logs })} />
              <Btn label="Wissen" testID="diag-clear" onPress={async () => { await clearPrintLogs(); refreshLogs(); }} />
            </View>
            <View style={styles.logBox}>
              <Text style={styles.logText} selectable testID="diag-logs">{logs}</Text>
            </View>
          </>
        )}
      </ScrollView>
    </View>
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
  content: { paddingHorizontal: 16, paddingTop: 16, gap: 12 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16 },
  tabsScroll: { flexGrow: 0, marginTop: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  tabs: { paddingHorizontal: 12, gap: 4 },
  tab: { minHeight: 48, justifyContent: "center", paddingHorizontal: 14, borderBottomWidth: 3, borderBottomColor: "transparent" },
  tabActive: { borderBottomColor: colors.brandPrimary },
  tabText: { color: colors.muted, fontWeight: "600", fontSize: 15 },
  tabTextActive: { color: colors.onSurface, fontWeight: "800" },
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
  paper: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceSecondary },
  paperOk: { backgroundColor: colors.success, borderColor: colors.success },
  paperBad: { backgroundColor: colors.error, borderColor: colors.error },
  paperText: { color: colors.onSurface, fontWeight: "700", fontSize: 14 },
  paperTextOn: { color: colors.onSuccess },
  logBox: { padding: 10, backgroundColor: colors.surfaceSecondary, borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  logText: { color: colors.onSurfaceSecondary, fontSize: 11, fontFamily: "monospace" },
}));
