import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Switch, Text, TextInput, View } from "react-native";

import { TestResult, testWebSocket, testWebapp } from "@/src/printer/connectionTest";
import {
  DEFAULT_WS_URL,
  ServiceState,
  getServiceState,
  getWsUrls,
  requestBatteryExemption,
  serviceSupported,
  setManualWsUrl,
  setServiceEnabled,
} from "@/src/printer/printService";
import { makeStyles, useTheme } from "@/src/theme";

/** Settings: "Printer altijd actief" (background print service) + WebSocket address. */
export function PrintServiceSection() {
  const styles = useStyles();
  const { colors } = useTheme();
  const [state, setState] = useState<ServiceState>(getServiceState());
  const [manual, setManual] = useState(getWsUrls().manual);
  const learned = getWsUrls().learned;
  const lastRestart = useRef(0);
  const refresh = useCallback(() => {
    const s = getServiceState();
    // Switched on but not running (killed by Android) → start it again, at most every 10 s.
    if (s.enabled && !s.running && Date.now() - lastRestart.current > 10000) {
      lastRestart.current = Date.now();
      setServiceEnabled(true);
    }
    setState(s);
  }, []);

  useEffect(() => {
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [refresh]);

  const toggle = async (on: boolean) => {
    await setServiceEnabled(on);
    // Without this Android may not restart the service after the app is swiped away.
    if (on && getServiceState().batteryOk === false) requestBatteryExemption();
    setTimeout(refresh, 500);
  };

  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<TestResult[]>([]);
  const runTest = async () => {
    setTesting(true);
    setResults([]);
    // Save a typed (unsaved) address first so the test uses what is on screen.
    if (manual !== getWsUrls().manual) await setManualWsUrl(manual);
    const r = await Promise.all([testWebapp(), testWebSocket()]);
    setResults(r);
    setTesting(false);
  };

  const statusLine = !serviceSupported
    ? "Niet beschikbaar in deze preview"
    : !state.enabled
      ? "Status: Uit"
      : !state.running
        ? "Status: Fout: service draait niet - herstarten..."
        : `Status: ${state.status}`;

  return (
    <View style={styles.box} testID="print-service-section">
      <View style={styles.switchRow}>
        <View style={styles.flex}>
          <Text style={styles.title}>Printer altijd actief</Text>
          <Text style={styles.hint}>Print bonnen ook als de app gesloten is (melding in de statusbalk).</Text>
        </View>
        <Switch
          testID="print-service-switch"
          value={state.enabled}
          disabled={!serviceSupported}
          onValueChange={toggle}
          trackColor={{ true: colors.brandPrimary, false: colors.border }}
        />
      </View>
      <Text
        style={[styles.value, state.enabled && state.running && state.connected ? styles.ok : state.enabled ? styles.err : null]}
        testID="print-service-status"
      >
        {statusLine}
      </Text>
      {!!state.enabled && !!state.lastPrint && (
        <Text style={styles.hint} testID="print-service-last-print">
          Laatste print: {state.lastPrint}
        </Text>
      )}
      {state.enabled && state.batteryOk === false && (
        <View style={styles.box} testID="print-service-battery">
          <Text style={[styles.hint, styles.err]}>
            Batterijbeperking staat aan: Android kan de service stoppen als de app wordt weggeveegd.
          </Text>
          <Pressable style={styles.btn} onPress={requestBatteryExemption} testID="print-service-battery-button">
            <Text style={styles.btnText}>Batterijbeperking uitzetten</Text>
          </Pressable>
        </View>
      )}
      <Text style={styles.label}>WebSocket-adres</Text>
      <Text style={styles.value} selectable testID="print-service-default">
        Standaard: {DEFAULT_WS_URL}
      </Text>
      {!!learned && learned !== DEFAULT_WS_URL && (
        <Text style={styles.hint} selectable testID="print-service-learned">
          Gezien in de webapp: {learned}
        </Text>
      )}
      <TextInput
        testID="print-service-url"
        style={styles.input}
        value={manual}
        onChangeText={setManual}
        placeholder="Ander adres (optioneel), leeg = standaard"
        placeholderTextColor={colors.muted}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
      />
      <Pressable style={styles.btn} onPress={() => setManualWsUrl(manual)} testID="print-service-save">
        <Text style={styles.btnText}>Adres opslaan</Text>
      </Pressable>
      <Text style={styles.label}>Verbindingstest</Text>
      <Pressable
        style={[styles.btn, testing && styles.btnBusy]}
        onPress={runTest}
        disabled={testing}
        testID="connection-test-button"
      >
        <Text style={styles.btnText}>{testing ? "Bezig met testen..." : "Verbinding testen"}</Text>
      </Pressable>
      {results.map((r) => (
        <Text key={r.label} style={[styles.value, r.ok ? styles.ok : styles.err]} testID="connection-test-result">
          {r.ok ? "✓" : "✗"} {r.label}: {r.detail}
        </Text>
      ))}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  box: { gap: 8 },
  flex: { flex: 1, gap: 2 },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
  title: { color: colors.onSurface, fontSize: 15, fontWeight: "700" },
  hint: { color: colors.muted, fontSize: 12 },
  label: { color: colors.muted, fontSize: 13, fontWeight: "600" },
  value: { color: colors.onSurface, fontSize: 13 },
  ok: { color: colors.success },
  err: { color: colors.error },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    color: colors.onSurface,
    backgroundColor: colors.surfaceSecondary,
  },
  btn: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: 14, borderRadius: 10, backgroundColor: colors.brandPrimary },
  btnText: { color: colors.onBrandPrimary, fontWeight: "700", fontSize: 14 },
  btnBusy: { opacity: 0.6 },
}));
