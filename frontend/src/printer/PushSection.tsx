import { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";

import { getPushStatus, registerForPush, sendTestPush } from "@/src/push";
import { makeStyles } from "@/src/theme";

/** Settings: push registration status, re-register and test notification. */
export function PushSection({ kioskId, onDone }: { kioskId: string; onDone: () => void }) {
  const styles = useStyles();
  const [status, setStatus] = useState(getPushStatus());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const run = useCallback(
    async (fn: () => Promise<string>) => {
      setBusy(true);
      setMsg(await fn());
      setStatus(getPushStatus());
      setBusy(false);
      onDone();
    },
    [onDone],
  );

  return (
    <View style={styles.box} testID="push-section">
      <Text style={styles.label}>Pushmeldingen</Text>
      <Text style={styles.value} selectable testID="diag-kiosk-id">
        Kiosk-ID: {kioskId || "-"}
      </Text>
      <Text style={[styles.value, status.ok ? styles.ok : styles.err]} testID="push-status">
        {status.at ? `${status.at} ` : ""}
        {status.step}
        {status.token ? `\nToken: ${status.token}` : ""}
      </Text>
      <View style={styles.row}>
        <Pressable
          style={styles.btn}
          disabled={busy}
          testID="push-register"
          onPress={() => run(async () => ((await registerForPush()) ? "Registratie gelukt" : "Registratie mislukt, zie status"))}
        >
          <Text style={styles.btnText}>Opnieuw registreren</Text>
        </Pressable>
        <Pressable style={styles.btn} disabled={busy} testID="push-test" onPress={() => run(sendTestPush)}>
          <Text style={styles.btnText}>Testmelding</Text>
        </Pressable>
        {busy && <ActivityIndicator />}
      </View>
      {!!msg && <Text style={styles.msg} testID="push-msg">{msg}</Text>}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  box: { gap: 8 },
  label: { color: colors.muted, fontSize: 13, fontWeight: "600" },
  value: { color: colors.onSurface, fontSize: 13 },
  ok: { color: colors.success },
  err: { color: colors.error },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  btn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderRadius: 10, backgroundColor: colors.surfaceSecondary, borderWidth: 1, borderColor: colors.border },
  btnText: { color: colors.onSurface, fontWeight: "600", fontSize: 14 },
  msg: { color: colors.onSurface, fontSize: 13, backgroundColor: colors.surfaceSecondary, padding: 10, borderRadius: 10 },
}));
