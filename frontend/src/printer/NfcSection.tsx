import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { NfcState, getLastTag, nfc, nfcState, subscribeNfc } from "@/src/nfc";
import { makeStyles } from "@/src/theme";

const LABEL: Record<NfcState, string> = {
  on: "NFC staat aan – de kiosk luistert naar tags",
  off: "NFC staat UIT – tags worden niet gelezen",
  unsupported: "NFC niet beschikbaar op dit apparaat of in deze preview",
};

/** Settings: NFC state, shortcut to switch it on, last scanned tag. */
export function NfcSection() {
  const styles = useStyles();
  const [state, setState] = useState<NfcState>(nfcState());
  const [tag, setTag] = useState(getLastTag());
  useEffect(() => subscribeNfc({ state: setState, tag: setTag }), []);

  return (
    <View style={styles.box} testID="nfc-section">
      <Text style={styles.label}>NFC</Text>
      <Text style={[styles.value, state === "on" ? styles.ok : styles.err]} testID="nfc-state">
        {LABEL[state]}
      </Text>
      {state === "off" && (
        <Pressable style={styles.btn} onPress={() => nfc?.openSettings()} testID="nfc-enable">
          <Text style={styles.btnText}>NFC aanzetten</Text>
        </Pressable>
      )}
      {tag && (
        <Text style={styles.value} selectable testID="nfc-last-tag">
          Laatste tag: {tag.id} {tag.mifare ? `(${tag.mifare})` : ""}
          {tag.records?.length ? `\n${tag.records.map((r) => `${r.type}: ${r.value}`).join("\n")}` : ""}
        </Text>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  box: { gap: 8 },
  label: { color: colors.muted, fontSize: 13, fontWeight: "600" },
  value: { color: colors.onSurface, fontSize: 13 },
  ok: { color: colors.success },
  err: { color: colors.error },
  btn: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: 14, borderRadius: 10, backgroundColor: colors.brandPrimary },
  btnText: { color: colors.onBrandPrimary, fontWeight: "700", fontSize: 14 },
}));
