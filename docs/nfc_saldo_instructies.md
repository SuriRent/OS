# Huurder-saldo bij NFC-scan – instructies voor de webapp-ontwikkelaar

De kiosk-APK leest de kaart, laat een piep horen en toont "✓ Kaart gescand". Daarna stuurt de APK het event
`surirent-nfc` naar de webapp. Het saldo tonen gebeurt **in de webapp** met `nfc_saldo.js`.

## 1. Script opnemen
Zet `/app/docs/nfc_saldo.js` in de webapp (bijv. `public/js/nfc_saldo.js`) en laad het op alle pagina's na het inloggen:
```html
<script src="/js/nfc_saldo.js"></script>
```
Het script doet niets buiten de kiosk (geen `surirent-nfc` events).

## 2. Endpoints op de SuriRent-server (achter de normale login-sessie)
Alle URL's staan bovenin het script in `CONFIG` en kunnen aangepast worden. POST-verzoeken sturen `X-CSRF-TOKEN` mee uit `<meta name="csrf-token">`.

| Doel | Verzoek | Antwoord |
|---|---|---|
| Saldo | `GET /api/huurders/kaart/{kaartId}/saldo` | 200 saldo-object (zie hieronder) of 404 |
| Huurder zoeken (koppelen) | `GET /api/huurders/zoek?q=jan` | 200 `[{ "id": 7, "naam": "J. Jansen", "appartement": "HUIS 7K", "vestiging": "Kewalbansingweg #7" }]` |
| Kaart koppelen | `POST /api/huurders/{huurderId}/kaart` body `{ "kaart_id": "04A1B2C3D4" }` | 200/201 gelukt, 409 kaart al gekoppeld |
| Betalen | pagina `/huurders/{huurderId}/betalen` (of `betaal_url` uit het saldo-antwoord) | – |

Saldo-endpoint:
- `kaartId` = het NFC-ID in hoofdletters hex zonder scheidingstekens, bijv. `04A1B2C3D4`.
- **200**: `{ "id": 7, "naam": "J. Jansen", "appartement": "HUIS 7K", "vestiging": "Kewalbansingweg #7", "openstaand": 1500.00, "valuta": "SRD", "betaal_url": "/huurders/7/betalen" }` (`id` verplicht voor "Nu betalen"; `betaal_url` optioneel)
- **404**: kaart hoort bij geen huurder → rode kaart "Kaart onbekend" met het ID (personeel kan het koppelen).
- Andere fout / geen netwerk → "Saldo ophalen mislukt".

Voorbeeld (Laravel):
```php
Route::middleware('auth')->get('/api/huurders/kaart/{kaartId}/saldo', function ($kaartId) {
    $huurder = Huurder::where('nfc_kaart_id', strtoupper($kaartId))->first();
    if (!$huurder) abort(404);
    return [
        'id' => $huurder->id,
        'naam' => $huurder->naam,
        'appartement' => $huurder->appartement->naam ?? null,
        'vestiging' => $huurder->vestiging->naam ?? null,
        'openstaand' => (float) $huurder->openstaandSaldo(),
        'valuta' => 'SRD',
    ];
});
```
Kaart koppelen: sla het ID (zichtbaar in de rode melding of in Bon-instellingen → NFC → "Laatste tag") op in een kolom `nfc_kaart_id` bij de huurder.

Koppelen en zoeken (Laravel):
```php
Route::middleware('auth')->get('/api/huurders/zoek', fn (Request $r) =>
    Huurder::where('naam', 'like', '%'.$r->q.'%')
        ->orWhereHas('appartement', fn ($q) => $q->where('naam', 'like', '%'.$r->q.'%'))
        ->limit(20)->get()->map(fn ($h) => [
            'id' => $h->id, 'naam' => $h->naam,
            'appartement' => $h->appartement->naam ?? null, 'vestiging' => $h->vestiging->naam ?? null,
        ]));

Route::middleware('auth')->post('/api/huurders/{huurder}/kaart', function (Request $r, Huurder $huurder) {
    $id = strtoupper($r->input('kaart_id'));
    if (Huurder::where('nfc_kaart_id', $id)->where('id', '!=', $huurder->id)->exists()) abort(409);
    $huurder->update(['nfc_kaart_id' => $id]);
    return response()->json(['status' => 'gekoppeld'], 201);
});
```

## 3. Weergave
- Grote kaart midden op het scherm: naam, appartement – vestiging, openstaand bedrag (rood als > 0, groen bij 0).
- Openstaand > 0: oranje knop **"Nu betalen"** → opent direct de betaalpagina van die huurder.
- Sluit automatisch na 10 seconden of bij tikken buiten de kaart.
- **Kaart onbekend** → knop **"Koppelen aan huurder"** → zoeken op naam/appartement → huurder kiezen → **"Ja, koppelen"**. Daarna verschijnt meteen het saldo van die huurder. Tijdens het koppelen sluit de kaart niet automatisch en worden nieuwe scans genegeerd.

## Testen zonder kaart
In de browserconsole: `surirentNfcTest("04A1B2C3D4")`.

## window.onNfcTag
Na elke scan roept de APK ook aan: `window.onNfcTag("04EC8542CA2290")` (hex-ID, hoofdletters, alle tagtypen). Alleen als de functie bestaat.
