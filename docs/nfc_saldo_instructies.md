# Huurder-saldo bij NFC-scan – instructies voor de webapp-ontwikkelaar

De kiosk-APK leest de kaart, laat een piep horen en toont "✓ Kaart gescand". Daarna stuurt de APK het event
`surirent-nfc` naar de webapp. Het saldo tonen gebeurt **in de webapp** met `nfc_saldo.js`.

## 1. Script opnemen
Zet `/app/docs/nfc_saldo.js` in de webapp (bijv. `public/js/nfc_saldo.js`) en laad het op alle pagina's na het inloggen:
```html
<script src="/js/nfc_saldo.js"></script>
```
Het script doet niets buiten de kiosk (geen `surirent-nfc` events).

## 2. Endpoint op de SuriRent-server
`GET /api/huurders/kaart/{kaartId}/saldo` (achter de normale login-sessie). Pas eventueel `SALDO_URL` bovenin het script aan.
- `kaartId` = het NFC-ID in hoofdletters hex zonder scheidingstekens, bijv. `04A1B2C3D4`.
- **200**: `{ "naam": "J. Jansen", "appartement": "HUIS 7K", "vestiging": "Kewalbansingweg #7", "openstaand": 1500.00, "valuta": "SRD" }`
- **404**: kaart hoort bij geen huurder → rode kaart "Kaart onbekend" met het ID (personeel kan het koppelen).
- Andere fout / geen netwerk → "Saldo ophalen mislukt".

Voorbeeld (Laravel):
```php
Route::middleware('auth')->get('/api/huurders/kaart/{kaartId}/saldo', function ($kaartId) {
    $huurder = Huurder::where('nfc_kaart_id', strtoupper($kaartId))->first();
    if (!$huurder) abort(404);
    return [
        'naam' => $huurder->naam,
        'appartement' => $huurder->appartement->naam ?? null,
        'vestiging' => $huurder->vestiging->naam ?? null,
        'openstaand' => (float) $huurder->openstaandSaldo(),
        'valuta' => 'SRD',
    ];
});
```
Kaart koppelen: sla het ID (zichtbaar in de rode melding of in Bon-instellingen → NFC → "Laatste tag") op in een kolom `nfc_kaart_id` bij de huurder.

## 3. Weergave
- Grote kaart midden op het scherm: naam, appartement – vestiging, openstaand bedrag (rood als > 0, groen bij 0).
- Sluit automatisch na 10 seconden of bij tikken.

## Testen zonder kaart
In de browserconsole: `surirentNfcTest("04A1B2C3D4")`.
