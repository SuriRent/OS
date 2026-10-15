import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Linking, Platform, Pressable, Text, View } from "react-native";

import {
  BtDevice,
  BtPrinter,
  bt,
  checkBtPermission,
  getBtPrinter,
  requestBtPermission,
  setBtPrinter,
} from "@/src/printer/bluetooth";
import { testBtPrint } from "@/src/printer/receipt";
import { makeStyles } from "@/src/theme";

/** Settings: search, pair and select a Bluetooth thermal printer. */
export function BluetoothSection() {
  const styles = useStyles();
  const [printer, setPrinter] = useState<BtPrinter | null>(getBtPrinter());
  const [devices, setDevices] = useState<BtDevice[]>([]);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [blocked, setBlocked] = useState(false);
  const subs = useRef<{ remove(): void }[]>([]);

  const stop = useCallback(() => {
    subs.current.forEach((s) => s.remove());
    subs.current = [];
    bt?.stopDiscovery().catch(() => {});
    setScanning(false);
  }, []);
  useEffect(() => stop, [stop]);

  const add = (d: BtDevice) =>
    setDevices((list) => {
      const rest = list.filter((x) => x.address !== d.address);
      // Printers and named devices first.
      return [...rest, d].sort((a, b) => Number(b.printer) - Number(a.printer) || Number(!!b.name) - Number(!!a.name));
    });

  const scan = useCallback(async () => {
    setMsg("");
    if (!bt || !bt.isSupported()) return setMsg("Bluetooth is niet beschikbaar op dit apparaat of in deze preview.");
    if (!bt.isEnabled()) {
      bt.requestEnable();
      return setMsg("Zet Bluetooth aan en tik daarna opnieuw op Zoeken.");
    }
    const state = (await checkBtPermission()) ? "granted" : await requestBtPermission();
    setBlocked(state === "blocked");
    if (state !== "granted") return setMsg("Zonder Bluetooth-toestemming kan de app geen printers vinden.");
    stop();
    setDevices([]);
    (await bt.getBondedDevices().catch(() => [])).forEach(add);
    subs.current = [
      bt.addListener("onDeviceFound", add),
      bt.addListener("onDiscoveryFinished", () => setScanning(false)),
    ];
    setScanning(true);
    const ok = await bt.startDiscovery().catch((e) => {
      setMsg(String(e?.message ?? e));
      return false;
    });
    if (!ok) setScanning(false);
  }, [stop]);

  const onSearch = useCallback(async () => {
    if (bt && !(await checkBtPermission())) {
      Alert.alert(
        "Bluetooth printers zoeken",
        Number(Platform.Version) >= 31
          ? "De app vraagt toestemming voor 'Apparaten in de buurt' om Bluetooth bonprinters te vinden en ermee te verbinden."
          : "Android vraagt toestemming voor locatie om Bluetooth bonprinters in de buurt te vinden. De app gebruikt je locatie niet.",
        [
          { text: "Annuleren", style: "cancel" },
          { text: "Doorgaan", onPress: scan },
        ],
      );
      return;
    }
    scan();
  }, [scan]);

  const choose = useCallback(
    async (d: BtDevice) => {
      if (!bt) return;
      stop();
      setBusy(d.address);
      setMsg(d.bonded ? "" : "Koppelen... bevestig eventueel de code op het scherm (vaak 0000 of 1234).");
      const ok = await bt.pair(d.address).catch(() => false);
      setBusy("");
      if (!ok) return setMsg(`Koppelen met ${d.name || d.address} is mislukt.`);
      const p = { name: d.name || d.address, address: d.address };
      await setBtPrinter(p);
      setPrinter(p);
      setMsg(`${p.name} is gekoppeld. Bonnen gaan hierheen als er geen KT-V520 is.`);
    },
    [stop],
  );

  const test = useCallback(async () => {
    setBusy("test");
    const err = await testBtPrint();
    setBusy("");
    setMsg(err ? `Testbon mislukt: ${err}` : "Testbon verzonden.");
  }, []);

  return (
    <View style={styles.box} testID="bt-section">
      <Text style={styles.label}>Wordt gebruikt als er geen KT-V520 printer is</Text>
      <Text style={styles.value} testID="bt-selected">
        {printer ? `Gekoppeld: ${printer.name} (${printer.address})` : "Geen Bluetooth printer gekoppeld"}
      </Text>
      <View style={styles.row}>
        <Pressable style={styles.btn} onPress={scanning ? stop : onSearch} testID="bt-search">
          <Text style={styles.btnText}>{scanning ? "Stop zoeken" : "Zoeken"}</Text>
        </Pressable>
        {printer && (
          <>
            <Pressable style={styles.btn} onPress={test} disabled={!!busy} testID="bt-test">
              <Text style={styles.btnText}>Testbon</Text>
            </Pressable>
            <Pressable
              style={styles.btn}
              testID="bt-forget"
              onPress={async () => {
                await setBtPrinter(null);
                setPrinter(null);
              }}
            >
              <Text style={styles.btnText}>Ontkoppelen</Text>
            </Pressable>
          </>
        )}
        {(scanning || !!busy) && <ActivityIndicator />}
      </View>
      {!!msg && <Text style={styles.msg} testID="bt-msg">{msg}</Text>}
      {blocked && (
        <Pressable style={styles.btn} onPress={() => Linking.openSettings()} testID="bt-open-settings">
          <Text style={styles.btnText}>Open Instellingen</Text>
        </Pressable>
      )}
      {scanning && Number(Platform.Version) < 31 && (
        <Text style={styles.hint}>Geen printers gevonden? Zet Locatie aan en zet de printer aan.</Text>
      )}
      {devices.map((d) => (
        <Pressable
          key={d.address}
          style={[styles.device, printer?.address === d.address && styles.deviceActive]}
          onPress={() => choose(d)}
          disabled={!!busy}
          testID={`bt-device-${d.address}`}
        >
          <Text style={styles.deviceName}>{d.name || "Onbekend apparaat"}</Text>
          <Text style={styles.deviceSub}>
            {d.address}
            {d.bonded ? " · gekoppeld" : ""}
            {d.printer ? " · printer" : ""}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  box: { gap: 8 },
  label: { color: colors.muted, fontSize: 13, fontWeight: "600" },
  value: { color: colors.onSurface, fontSize: 14 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  btn: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: 14, borderRadius: 10, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border },
  btnText: { color: colors.onSurface, fontWeight: "600", fontSize: 14 },
  msg: { color: colors.onSurface, fontSize: 13, backgroundColor: colors.surfaceSecondary, padding: 10, borderRadius: 10 },
  hint: { color: colors.muted, fontSize: 12 },
  device: { minHeight: 52, justifyContent: "center", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceTertiary },
  deviceActive: { borderColor: colors.brandPrimary },
  deviceName: { color: colors.onSurface, fontSize: 15, fontWeight: "600" },
  deviceSub: { color: colors.muted, fontSize: 12 },
}));
