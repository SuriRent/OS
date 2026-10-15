# Pushmeldingen naar de kiosk – koppeling voor de SuriRent-server

De kiosk-APK is klaar: elke kiosk meldt zich bij het opstarten aan en ontvangt meldingen
(getest: testmelding kwam binnen 2 s binnen op kiosk-d794cd8d8074).
De SuriRent-server moet nu zelf een melding versturen. Kies **één** van de twee manieren.

## In de webapp beschikbaar (alleen in de kiosk-APK)
- `window.SURIRENT_KTP` = true
- `window.SURIRENT_DEVICE_ID` = bijv. `"kiosk-d794cd8d8074"` (Kiosk-ID)
- `window.SURIRENT_FCM_TOKEN` = het FCM-token van dit apparaat (alleen nodig bij manier B)
- Event `surirent-native-ready` (detail: `{deviceId, fcmToken, ktp}`) zodra deze bekend zijn.

Laat de webapp na het inloggen de Kiosk-ID (of het token) naar de eigen server sturen en
bewaar die bij de vestiging/gebruiker:
```js
function koppelKiosk(d) {
  if (!d || !d.deviceId) return;
  fetch("/api/kiosk/koppel", {               // eigen endpoint van de SuriRent-server
    method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({ deviceId: d.deviceId, fcmToken: d.fcmToken }),
  });
}
if (window.SURIRENT_DEVICE_ID) koppelKiosk({ deviceId: window.SURIRENT_DEVICE_ID, fcmToken: window.SURIRENT_FCM_TOKEN });
window.addEventListener("surirent-native-ready", (e) => koppelKiosk(e.detail));
```

## Manier A (aanbevolen): via de kiosk-backend, geen Firebase-sleutel nodig
```
POST https://kiosk-launcher-5.emergent.host/api/push/send
X-Api-Key: f_3WHSGZIeImLSEQ_X_7g75NoFEugfOfVhKbcgFhEHg
Content-Type: application/json

{ "device_ids": ["kiosk-d794cd8d8074"], "title": "Nieuwe betaling", "message": "HUIS 7K heeft SRD 1.500 betaald", "action_url": "/payments/123" }
```
- `device_ids` weglaten = naar alle kiosks. `action_url` (optioneel) opent bij tikken in de kiosk.
- Antwoord `200 {"status":"sent","recipients":1}`. Fouten: 401 verkeerde X-Api-Key, 404 onbekende kiosk / geen kiosks, 422 ontbrekend veld (title/message), 402 push gepauzeerd.
- Controleren: `GET https://kiosk-launcher-5.emergent.host/api/push/devices` (zelfde X-Api-Key) toont per kiosk `last_send` en `send_result`.

Voorbeeld PHP (Laravel):
```php
Http::withHeaders(['X-Api-Key' => env('KIOSK_PUSH_API_KEY')])
  ->post('https://kiosk-launcher-5.emergent.host/api/push/send', [
    'device_ids' => [$kioskId], 'title' => 'Nieuwe betaling', 'message' => $tekst,
  ])->throw();
```
Voorbeeld Node.js:
```js
await fetch("https://kiosk-launcher-5.emergent.host/api/push/send", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Api-Key": process.env.KIOSK_PUSH_API_KEY },
  body: JSON.stringify({ device_ids: [kioskId], title: "Nieuwe betaling", message: tekst }),
});
```
Test met curl:
```
curl -X POST https://kiosk-launcher-5.emergent.host/api/push/send -H "X-Api-Key: f_3WHSGZIeImLSEQ_X_7g75NoFEugfOfVhKbcgFhEHg" -H "Content-Type: application/json" -d '{"device_ids":["kiosk-d794cd8d8074"],"title":"Test","message":"Van de SuriRent-server"}'
```
Houd de X-Api-Key geheim (alleen server-side).

## Manier B: rechtstreeks via Firebase (eigen service account van project surirent-b7379)
Gebruik `window.SURIRENT_FCM_TOKEN` als token. Stuur een **notification**-bericht (geen data-only),
anders toont Android niets als de app op de achtergrond/gesloten is. Gebruik kanaal `meldingen` (met het SuriRent-meldingsgeluid):
```json
{ "message": { "token": "<FCM-token>",
  "notification": { "title": "Nieuwe betaling", "body": "HUIS 7K heeft SRD 1.500 betaald" },
  "android": { "priority": "HIGH", "notification": { "channel_id": "meldingen", "sound": "surirent_melding" } },
  "data": { "action_url": "/payments/123" } } }
```
(POST https://fcm.googleapis.com/v1/projects/surirent-b7379/messages:send met OAuth2-token van het service account.)
Let op: het token kan wijzigen; laat de webapp het bij elk opstarten opnieuw doorsturen.

## window.onFcmToken (aanroep vanuit de APK)
Zodra de APK het FCM-token heeft (en bij elke paginalading) roept hij aan:
```js
window.onFcmToken('TOKEN', 'Toestelnaam');   // bijv. ('eeRCM3E9SeS_…', 'KingTop V520')
```
- Toestelnaam = Android-apparaatnaam (Instellingen → Over het apparaat), anders "fabrikant model".
- Bestaat `window.onFcmToken` nog niet (scripts laden nog), dan probeert de APK het ~10 s lang elke 0,5 s opnieuw.
- De functie kan meerdere keren per sessie worden aangeroepen: sla het token op als upsert (per toestel).
Voorbeeld in de webapp:
```js
window.onFcmToken = function (token, naam) {
  fetch('/api/kiosk/fcm-token', { method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-TOKEN': document.querySelector('meta[name="csrf-token"]')?.content || '' },
    body: JSON.stringify({ token: token, toestel: naam, kiosk_id: window.SURIRENT_DEVICE_ID }) });
};
```
