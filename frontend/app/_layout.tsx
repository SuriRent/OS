import { QueryClientProvider } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { Stack } from "expo-router";
import { useEffect } from "react";
import { LogBox, Platform } from "react-native";
import { KeyboardProvider } from "react-native-keyboard-controller";

import { ErrorBoundary } from "@/src/components/error-boundary";
import { nudgeIfBlocked, openPushUrl, registerForPush } from "@/src/push";
import { queryClient } from "@/src/query-client";

// Disable logbox errors etc so that users can see the app
// and agent works as expected.
LogBox.ignoreAllLogs(true)

// Push: foreground display + Android channel, at module scope (before any push arrives).
if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}
if (Platform.OS === "android") {
  // Same chime as the SuriRent webapp (assets/sounds/surirent_melding.wav).
  // New channel id: Android does not allow changing the sound of an existing channel.
  // "meldingen" is also the FCM default channel (app.json expo-notifications defaultChannel),
  // so background/closed-app notifications use this sound too.
  Notifications.setNotificationChannelAsync("meldingen", {
    name: "Meldingen",
    importance: Notifications.AndroidImportance.MAX,
    sound: "surirent_melding.wav",
    vibrationPattern: [0, 250, 150, 250],
  });
  Notifications.deleteNotificationChannelAsync("default").catch(() => {});
}

function openFromNotification(response: Notifications.NotificationResponse | null) {
  const data = (response?.notification.request.content.data || {}) as Record<string, unknown>;
  const url = data.deeplink || data.action_url;
  if (typeof url === "string" && url) openPushUrl(url);
}

export default function RootLayout() {
  useEffect(() => {
    if (Platform.OS === "web") return;
    // Warm tap (app open/background) + cold-start tap (app was closed).
    const tapSub = Notifications.addNotificationResponseReceivedListener(openFromNotification);
    Notifications.getLastNotificationResponseAsync().then(openFromNotification);
    registerForPush();
    nudgeIfBlocked();
    return () => tapSub.remove();
  }, []);

  // One app level ErrorBoundary; a render crash shows a reload screen
  // instead of a blank app.
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <KeyboardProvider>
          <Stack screenOptions={{ headerShown: false }} />
        </KeyboardProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
