# Pushmeldingen naar de kiosk (voor de SuriRent-server)

Elke kiosk-APK heeft een eigen **Kiosk-ID** (bijv. `kiosk-3f9a1c2b4d1e`).
- In de webapp: `window.SURIRENT_DEVICE_ID` (naast `window.SURIRENT_KTP`).
- In de APK: Beheermodus → Bon-instellingen → "Kiosk-ID".

## Melding versturen
```
POST <BACKEND_URL>/api/push/send
X-Api-Key: f_3WHSGZIeImLSEQ_X_7g75NoFEugfOfVhKbcgFhEHg
Content-Type: application/json

{
  "device_ids": ["kiosk-3f9a1c2b4d1e"],   // weglaten of null = alle kiosks
  "title": "Nieuwe betaling",
  "message": "HUIS 7K heeft SRD 1.500 betaald",
  "action_url": "/payments/123"           // optioneel: opent in de kiosk-WebView bij tikken
}
```
Antwoord: `{"status":"sent","recipients":1}`. Fouten: 401 (verkeerde X-Api-Key), 404 (geen kiosks), 402 (push gepauzeerd: tegoed/limiet), 502 (pushdienst onbereikbaar).

## Geregistreerde kiosks
`GET <BACKEND_URL>/api/push/devices` met dezelfde `X-Api-Key`.

<BACKEND_URL> = de gepubliceerde (deployed) URL van deze app. Houd de X-Api-Key geheim (alleen server-side gebruiken).
