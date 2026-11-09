# SuriRent Kiosk — PRD

## Original problem statement
Android kiosk-launcher app in React Native (Expo). Requirements:
- Auto-start when the device powers on.
- Open `https://app.surirent.sr/kewalbansing/kiosk` directly in a fullscreen WebView with no address bar or browser chrome.
- Locked in kiosk mode (no home/back/app switching) via Android task locking.
- Set as the default launcher so Home button keeps the kiosk on screen.
- Keep the screen always on (wake lock).
- App name: SuriRent Kiosk.

## User choices
- Kiosk lock level: **Screen Pinning** (light lock, user-bypassable) via `startLockTask()` (system "Pin app?" prompt, no device-owner provisioning required).
- Admin escape: hidden **5-tap top-left corner + PIN** (default `1234`).
- WebView needs: basic view + **camera/microphone** + **file upload/download**.
- Offline: show the **standard WebView error page**.
- User acknowledged native kiosk features do NOT work in Expo Go — only in a real Android build.

## Architecture
- Expo Router single screen: `app/index.tsx` = fullscreen `react-native-webview` + admin PIN overlay.
- `expo-keep-awake` `useKeepAwake()` → screen stays on.
- Local Expo native module `modules/kiosk` (Kotlin): `startPinning()`, `stopPinning()`, `isPinned()` around Android lock task. Accessed via crash-proof wrapper `src/kiosk/native.ts` using `requireOptionalNativeModule` (no-op in Expo Go/web).
- Config plugin `plugins/withKioskLauncher.js`: adds permissions (INTERNET, CAMERA, RECORD_AUDIO, WAKE_LOCK, RECEIVE_BOOT_COMPLETED, etc.) and registers MainActivity as HOME launcher (`android.intent.category.HOME`), `launchMode=singleTask`.
- Boot auto-start: primary mechanism = being the default HOME launcher (Android launches it at boot); redundancy = `KioskBootReceiver` in the module manifest.
- Theme: dark navy kiosk chrome + SuriRent orange accent in `src/theme.ts`.

## Implemented (2026-06)
- [x] Fullscreen chromeless WebView to the kiosk URL.
- [x] Wake lock.
- [x] Screen pinning start/stop native module + foreground re-assert.
- [x] Hardware back button trapped.
- [x] Hidden 5-tap + PIN admin exit; "Kiosk hervatten" re-lock.
- [x] HOME launcher + boot receiver config for auto-start.
- [x] Camera/mic auto-grant + file upload/download WebView flags.
- [x] App renamed to "SuriRent Kiosk".

## Deployment / device setup (required for kiosk to work)
1. Publish (top-right) → generate an Android build (APK/AAB).
2. Install on the device; open once and confirm the screen-pinning prompt.
3. Set SuriRent Kiosk as the **default Home app** (Settings → Home app) so Home button stays in kiosk and it auto-starts on boot.
4. For a fully un-bypassable lock (no pin-exit gesture), provision the app as **device owner** via ADB/QR — future enhancement, not in current "light lock" scope.

## Backlog
- P1: Configurable kiosk URL + PIN from a hidden admin settings screen.
- P2: Optional device-owner (DPC) mode for hard lock task without the pin-exit gesture.
- P2: Auto-reload/heartbeat when the page crashes or loses connection.

## Sunmi V3 bonprinting (juni 2026)
- Library: `sunmi-printer-expo` (Expo module, Sunmi printerx SDK) – geladen via requireOptionalNativeModule in `src/printer/receipt.ts`
- WebView `onMessage`: JSON `{type:"PRINT_RECEIPT", lines|text|image|qr|barcode, cut, feed}` → stil printen op Sunmi; fallback: Android printdialoog (expo-print)
- Resultaat terug naar web: `window` event `PRINT_RESULT` (detail: {ok, method, error})
- Manifest `<queries>` voor Sunmi printerservice + Proguard keep-rules voor com.sunmi.**
- window.print() wordt NIET opgevangen (keuze gebruiker)
- Fix: PRINT_RECEIPT parsing logt ruwe data ([Kiosk] in console), accepteert dubbel-geëncodeerde JSON en geneste data/payload/receipt; velden naam, appartement, bedrag(+currency), methode, datum, kwitantienummer (met NL/EN aliassen) worden als kwitantie geprint; extra velden ook.
- Identieke bon: als PRINT_RECEIPT `paymentId` bevat, haalt de APK `https://app.surirent.sr/api/payments/{id}/image?format=thermal` op en print die afbeelding (zelfde serverbon als browser). Fallback: tekstopmaak uit velden.
- patch-package (postinstall) patcht sunmi-printer-expo: max afbeeldingsbreedte 200 → 384 dots (patches/sunmi-printer-expo+1.0.0.patch)
- Deploy-fix: patch-package verwijderd (faalde in eas-update yarn install). Sunmi afbeeldingsbreedte (200→384) wordt nu gepatcht via withDangerousMod in plugins/withKioskLauncher.js tijdens prebuild. Plugin importeert uit "expo/config-plugins". METRO_CACHE_ROOT gequote in frontend/.env.
- Echte bon: geïnjecteerd script (PRINT_HOOK_JS) vangt het web-verzoek /api/payments/{id}/print.html af en stuurt paymentId naar de APK → APK print serverbon (/image). Dedupe 15s; PRINT_RECEIPT zonder id wacht 6s op serverbon, anders tekst-fallback. Webapp hoeft niet aangepast te worden.
- 58mm bon: /image is A4 (fout). Hook haalt nu print.html?format=thermal op, rendert off-screen in iframe (58mm) met html2canvas (CDN) naar PNG 384px breed, stuurt {type:PRINT_RECEIPT,data:{paymentId,image}} → Sunmi printImageBase64. Tekst-fallback na 15s als render faalt. Getest in browser met nagebootste thermische HTML (384x267).
- Nieuw 58mm bonontwerp (zwart-wit, Jinja2 placeholders) in /app/docs/surirent_bon_58mm.html — door gebruiker te plaatsen in server print.html?format=thermal. Preview via html2canvas-pijplijn: 384x1123.
- Bon multi-tenant: company_name, company_logo_url, company_tagline, company_slogan placeholders (geen vaste SuriRent meer).
- KTP Print SDK (vervangt Sunmi): lokale Expo-module modules/ktp-printer (build.gradle zelfde stijl als gepubliceerde Expo-modules, GEEN 'expo-module-gradle-plugin' id). libs/KTPsdk.aar + libs/ktpsdk-classes.jar (classes uit de aar; lokale .aar mag niet in library module). Flow: bindServer (com.kp.ktsdkservice, services auto-detect + action-gokken) → getPrinterState → setPrinterGray(300) → setPrintMode(0) → prnFontSet → printText(List<PrintItemObj>, AidlPrinterListener) → printClose. Listener logt fouten (logcat tag KtpPrinter).
- Hook leest nu de tekstregels (font-size/bold/align) uit de thermische server-HTML i.p.v. html2canvas; bedrijfsnaam XLARGE, bedragen LARGE.
- sunmi-printer-expo verwijderd.
- Fix "print niks": zichtbare print-statusmelding bovenaan (print-status-toast), time-outs (bindServer 25s, printText 30s), bij elke KTP-fout fallback naar Android-printvenster; native: prnInit als state NOT_OPEN, listener dubbele resolve-guard. Web stuurt PRINT_RECEIPT {naam,appartement,bedrag,methode,datum,kwitantie} + autoprint via print.html na ~2.95s (hook).
- Printerkeuze: PRINT_RECEIPT `printer` (ktp/sunmi/bluetooth; ook printerType…) + `paper` (58mm/80mm; ook paperSize, 58/80). Laatste waarden onthouden (ook voor hook-bonnen). Zonder printer: auto KTP → Sunmi → Bluetooth → Android-printvenster. Kolombreedtes per printer/papier.
- Sunmi opnieuw toegevoegd (sunmi-printer-expo, tekst). Bluetooth ESC/POS: native btPrint/getPairedPrinters in modules/ktp-printer (SPP RFCOMM), ESC/POS encoder src/printer/escpos.ts (CP1252), printerkeuze in Beheermodus → "Bluetooth-printer" (src/components/BluetoothPrinterPicker.tsx, AsyncStorage). BLUETOOTH_CONNECT runtime-permissie met Open instellingen.
- VERWIJDERD (juni 2026, op verzoek): KTP SDK-module, Sunmi, Bluetooth ESC/POS en de printerinstellingen in beheermodus.
- Nu: APK opent bij elk PRINT_RECEIPT het Android-systeemprintvenster (expo-print printAsync). HTML-bron: hook op /api/payments/{id}/print.html (exacte serverbon), of window.print()-override (paginahtml met @media print), anders een simpele bon op basis van de velden. Eén venster per bon (dedupe 15s). Webapp-instructies: /app/docs/webapp_print_instructies.md (window.print + @media print); template /app/docs/surirent_bon_58mm.html heeft @media print.
- Fix piepkleine bon: expo-print rendert HTML standaard op US Letter (612x792pt). Nu: hook window.__kioskRender({url|html, paper}) rendert de bon off-screen op papierbreedte (58mm=219px / 80mm=302px), meet hoogte, stuurt PRINT_READY → Print.printAsync({html, width: px*0.75, height: h*0.75+6}) = pagina exact papierformaat. PRINT_RECEIPT `url` (echte thermische kioskbon) wordt nu gebruikt i.p.v. als tekst geprint. Eigen fetch gebruikt origFetch (geen dubbele bon).
- 26-regel bon (receiptHtml in src/printer/receipt.ts): PRINT_RECEIPT met velden (bedrijfsnaam, adres, telefoon, kwitantie, datum, naam, appartement, vestiging, omschrijving, bedrag, methode, openstaand, opmerking + aliassen) → direct deze bon (8pt, links, zwart, BETAALD groot/vet rechts), voorrang op url. Leeg = "-". Veldnamen voor webapp: /app/docs/print_receipt_velden.md. Nog steeds via systeemprintvenster op exacte papiermaat.
- Viewport: gerenderde bon-HTML krijgt <meta viewport width=220 (58mm) / 302 (80mm), initial-scale=1.0> + script dat na laden alle viewport-metas zet of er een aanmaakt.
- Print-WebView (expo-print PrintPDFRenderTask) gepatcht via withDangerousMod in plugins/withKioskLauncher.js: useWideViewPort=false, loadWithOverviewMode=false, setInitialScale(100); textZoom 150 via printAsync-optie; paginahoogte x1.6 voor tekstzoom.
- Update: textZoom 200, vaste printbreedte 380px (58mm) / 524px (80mm) incl. viewport width; hoogtefactor 2.1.
- textZoom uit PRINT_RECEIPT (textZoom/text_zoom, 50-500), standaard 200; paginahoogte = h*0.75*zoom/100*1.05.
- Geen cache: kiosk-WebView cacheEnabled={false} + cacheMode=LOAD_NO_CACHE; print-WebView patch V2 voegt settings.cacheMode=LOAD_NO_CACHE toe (oude patch wordt vervangen); bon-fetch met cache:no-store.
- KingTop KT-V520 (KTPsdk.aar) opnieuw toegevoegd: modules/ktp-printer (bindServer auto-detect in com.kp.ktsdkservice; handleiding geeft geen bind-details). PRINT_RECEIPT met velden → 26 regels direct via printText (FontSize NORMAL=8, bedrag LARGE=16 vet, setPrinterGray(500), setPrintMode(0), printClose). Fout → Android-printvenster (receiptHtml). FontSize: SMALL 4, NORMAL 8, LARGE 16, XLARGE 24. Proguard keep com.kp/om.kp.

## Update (KT-V520 print fix + diagnostics)
- KtpPrinterModule.kt: removed printClose()/label calls after thermal printText (could cancel job), per-line grayscale set (SDK default 50 = lightest), descriptor-verified AIDL binding, onNullBinding/onBindingDied logging, in-app native log buffer (getLogs/clearLogs), diagnose() (service installed, services+permissions, state, spVersion), alternative "label" method (prnInit→prnStr→prnStart→printClose).
- receipt.ts: JS print log, selectable print method (text | label | dialog, stored), testPrint().
- New admin panel src/printer/PrinterDiagnostics.tsx (after PIN 1234 → "Printer" button): method choice, Diagnose, Test A/B/venster, log view + share.
- User test: method A (printText) prints nothing, method B (label: prnInit→prnStr→prnStart→printClose) works → B is default (storage key ktp_print_method_v2).
- Text size setting (Normaal=prnStr, Groot 30px, Extra groot 36px, Maximaal 42px): larger sizes are rendered natively as 384-dot bitmaps (chunks ≤240px) and printed via prnBitmap. Stored key ktp_text_size. Bitmap path NOT yet verified on device.
- Cleanup: method A (printText) removed from native + JS; test buttons removed. Panel renamed "Bon-instellingen" (beheermodus): text size Normaal/Groot(30px)/Extra groot(36px), method KT-V520 printer | Printvenster (key ktp_print_method_v3), Diagnose + logboek kept.
- Bitmap print now wraps on whole words (no mid-word breaks). Printer state != NORMAL (e.g. no paper) now rejects → dialog fallback.
- PRINT_HOOK_JS: sets window.SURIRENT_KTP = true; wraps window.WebSocket and forwards incoming PRINT_RECEIPT (flat, nested data/payload/message, Socket.IO 42[...]) to the APK → printed via method B (15s dedupe).
- Bluetooth printers (user request, overrides earlier "no Bluetooth"): new local module modules/bt-printer (BtPrinterModule.kt: discovery events, pair via createBond, ESC/POS over SPP secure→insecure→channel 1, WPC1252, 58mm). JS src/printer/bluetooth.ts (permissions: BLUETOOTH_SCAN/CONNECT on 12+, FINE_LOCATION ≤11; selected printer key bt_printer). UI src/printer/BluetoothSection.tsx in Bon-instellingen (Zoeken, koppelen, Testbon, Ontkoppelen, Open Instellingen when blocked).
- Print order (method "printer"): KT-V520 (if bound) → paired Bluetooth printer → Android print dialog. Text size → BT: Normaal 32 cols, Groot double height, Extra groot double size (16 cols); JS word wrap.
- App icon: SuriRent orange house. icon.png (1024, transparent corners), adaptive-icon.png (white house fg) + adaptive-icon-background.png (orange gradient); Expo prebuild generates mipmap mdpi–xxxhdpi.
- Push (FCM via Emergent push relay): backend/push.py (/api/register-push, /api/push/send + /api/push/devices protected by X-Api-Key=SURIRENT_PUSH_API_KEY in backend/.env, Mongo push_devices). Frontend src/push.ts (kiosk device id, registerForPush, weekly nudge, tapped action_url opens in WebView), app/_layout.tsx handlers/channel, window.SURIRENT_DEVICE_ID injected, Kiosk-ID shown in Bon-instellingen. Docs /app/docs/pushmeldingen.md. google-services.json (Firebase project surirent-b7379) added + expo.android.googleServicesFile set.
- Push debugging: backend logs "[push] ..." (register/trigger relay status+body, key state), stores token_prefix/register_result/send_result per device (GET /api/push/devices), new POST /api/push/test {device_id}. httpx added to requirements.txt. Frontend push.ts: step-by-step status + retries (30s/2m/5m/15m), sendTestPush; PushSection in Bon-instellingen (status, token, Opnieuw registreren, Testmelding). Deployed logs (deployment_agent) showed NO /api/register-push calls from the APK.
- Push to webapp: window.SURIRENT_FCM_TOKEN + event surirent-native-ready {deviceId,fcmToken,ktp}; docs/pushmeldingen.md rewritten with server integration (way A /api/push/send, way B direct FCM). Deployed: push works end-to-end (test push received); SuriRent server had not yet called /api/push/send.
- NFC: modules/kiosk-nfc (KioskNfcModule.kt: reader mode in foreground, state receiver, openSettings to ACTION_NFC_SETTINGS — Android cannot enable NFC programmatically). src/nfc.ts, NfcSection in Bon-instellingen, 'NFC uit – aanzetten' button in admin bar only. Tags → WebView window.SURIRENT_NFC_LAST + 'surirent-nfc' event.
- NFC scan feedback: native beep (ToneGenerator, KioskNfc.beep) + green 'Kaart gescand' toast 3s (index.tsx). Tenant balance handled by webapp: /app/docs/nfc_saldo.js (listens surirent-nfc, GET /api/huurders/kaart/{id}/saldo, big card 10s, red 'Kaart onbekend' on 404) + docs/nfc_saldo_instructies.md. Verified in browser with mocked fetch.
- nfc_saldo.js v2: 'Nu betalen' button (betaal_url or /huurders/{id}/betalen), unknown card → search (/api/huurders/zoek) → confirm → POST /api/huurders/{id}/kaart {kaart_id} (409 = already linked) → shows balance. CSRF header from meta. Browser-tested with mocks.
- window.onFcmToken(token, deviceName) called from APK (fcmTokenJs in src/push.ts, retry 10s, on token + every page load). DEVICE_NAME via expo-device.
- Receipt: added huurder telefoon (TEL: under appartement) and MEDEWERKER (under betaalwijze) in KTP/BT lines + HTML fallback; field aliases F.huurderTelefoon / F.medewerker.
- Layout v3 (KTP+BT): only bedrijfsnaam large (KTP Normaal: prnBitmap 24px*1.4 for that line, rest prnStr); BETAALD/Nog openstaand normal size, left aligned 'Label: value'; 'Ontvangen door:' + name on next line. HTML fallback unchanged.
- Push sound: webapp chime (triangle E5/A5/E6, from SuriRent bundle function wl) synthesized to assets/sounds/surirent_melding.wav; expo-notifications plugin sounds + defaultChannel 'meldingen'; channel 'meldingen' (MAX, custom sound, vibration) in _layout, old 'default' channel deleted.
- Admin settings panel (PrinterDiagnostics.tsx) split into tabs: Bon (size, method, Printer controleren) | Bluetooth | Pushmeldingen | NFC | Logboek. Admin bar button renamed 'Instellingen'.
- Status bar visible: StatusBar style light (was hidden), root paddingTop insets.top.

- Statusbalk volgt automatisch de bovenkleur van de webpagina (kiosk oranje → witte iconen, beheer licht → donkere iconen) via src/kiosk/statusBarColor.ts
- Android-navigatiebalk volgt de onderkleur van de webpagina (expo-navigation-bar, knopkleur licht/donker automatisch)
- Bon: regels "BETAALD" en "Nog openstaand" vetgedrukt en iets groter (KT-V520 bitmap 26px / BT dubbele hoogte / HTML 10pt)
- Papierstatus KT-V520 → webapp via window.onKtpPaperStatus(ok|low|empty) (poll 30s, na print, na paginalading). Docs: docs/papierstatus_instructies.md
- NFC: na elke scan window.onNfcTag(hexId) in WebView (src/nfc.ts nfcTagJs)
- NFC: intent-filters (NDEF/TECH/TAG) op MainActivity + OnNewIntent fallback; reader mode opnieuw aan bij elke navigatie (/huurder fix)
- PRINT_RECEIPT template:"lines" → regels van webapp direct printen (KTP/BT/dialoog/WebSocket); dedupe op inhoud. Docs: docs/bon_regels_instructies.md
- Bon: bedrijfsnaam op 2 regels (1e woord / rest), adres/tel/KWITANTIE sub-grootte, KTP Normaal volledig bitmap (kleine tekst 24px), "Extra groot" verwijderd
- Instellingen > Bon: Voorbeeldbon printen + papierstatus KT-V520 (vernieuwbaar)
- Instellingen > Bon: Voorbeeld-kasbon (template lines)
- Printer altijd actief: Foreground Service (modules/ktp-printer PrintService.kt) met eigen WebSocket (?device=KIOSK-ID), KTP + BT ESC/POS, boot-start, schakelaar in Instellingen > Bon. WS-URL geleerd uit webapp of handmatig. Docs: docs/printer_altijd_actief.md
- Overleeft wegvegen/afsluiten app: stopWithTask=false, onTaskRemoved/onDestroy herstart-alarm, waakhond-alarm elke minuut (PrintKeepAlive in PrintBootReceiver.kt), melding komt terug na wegvegen, verzoek batterijbeperking uitzetten (requestBatteryExemption, batteryOk in getServiceState).
- Kasbon (template lines) altijd op tekstgrootte Groot (KTP 30px / BT dubbele hoogte)
- Bon: appartement en adres (vestiging) op aparte regels; optioneel veld openstaand_periode → "Maand(en): ..." onder Nog openstaand
- Basis-URL webapp: https://surirent.sr/login; service-WebSocket standaard wss://surirent.sr/api/kiosk/ws
- Expo SDK 58 (RN 0.88.1, React 19.3): WebView ref typed as WebView<object>
- template "lines" + size_mode "normal" → Normaal (large=L, medium=M vet, small=S); zonder size_mode Groot
- Beheerdersingang: 5 s ingedrukt houden in het midden (injected JS in WebView, passieve listeners; loading-scherm: logo 5 s vasthouden). Oude 5-tik zone linksboven verwijderd.
- Beheerdersingang: oranje voortgangsring boven de vinger tijdens 5 s vasthouden (verschijnt na 0,6 s)
- Printer-service: vaste herverbinding elke 5 s, waakhond, netwerk-callbacks (onAvailable/onLost), status: 'Verbonden - wacht op printopdracht' / 'Verbinding verbroken - herverbinden...' / 'Fout: reden' (NL); printresultaat apart (lastPrint); UI herstart service als die gestopt is
- Basis-URL terug naar https://app.surirent.sr/login; WS wss://app.surirent.sr/api/kiosk/ws
- Instellingen > Bon: Verbindingstest (webapp HTTPS + kiosk WebSocket met ?device=ID, 8 s time-out)
