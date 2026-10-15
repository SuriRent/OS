# PRINT_RECEIPT – velden voor de 26-regel bon (APK)

De webapp stuurt in de APK na een betaling:

```js
window.ReactNativeWebView.postMessage(JSON.stringify({
  type: "PRINT_RECEIPT",
  paper: "58mm",            // of "80mm" (optioneel, standaard 58mm)
  data: {
    bedrijfsnaam: "Surirent",                         // regel 1 (verhuurder)
    adres: "Henck Arronstraat 1, Paramaribo",         // regel 2
    telefoon: "+597 123456",                          // regel 3 → "TEL: ..."
    kwitantie: "KW2026-00478",                        // regel 7 + 26
    datum: "11 oktober 2026",                         // regel 8
    naam: "Jan Pieterse",                             // regel 11 (huurder)
    appartement: "HUIS 1A",                           // regel 12
    vestiging: "Hoofdvestiging",                      // regel 12 → "HUIS 1A - Hoofdvestiging"
    omschrijving: "Huur oktober 2026",                // regel 15
    bedrag: "SRD 6.000,00",                           // regel 17 (groot, vet)
    methode: "Contant",                               // regel 18
    openstaand: "SRD 0,00",                           // regel 20
    opmerking: "Bedankt voor de tijdige betaling",    // regel 23
    huurder_telefoon: "+597 8123456",                 // onder appartement → "TEL: ..." (ook: telefoon_huurder, tenant_phone, customer_phone, mobiel)
    medewerker: "Anita K."                            // onder betaalwijze → "MEDEWERKER ..." (ook: kiosk_medewerker, employee, cashier, ontvangen_door)
  }
}));
```

- Lege of ontbrekende velden worden als `-` geprint, zodat de opbouw van de bon gelijk blijft.
- Alternatieve namen worden ook herkend, zoals `company_name`, `address`, `phone`, `branch`, `description`, `amount`, `method`, `outstanding` en `note`.
- Een meegestuurde `url` wordt niet op de bon geprint.
- De bon opent in het Android-printvenster op een pagina van precies 58mm of 80mm breed. De tekst is 8pt, links uitgelijnd en zwart.

## KT-V520 detectie en WebSocket
- De APK zet `window.SURIRENT_KTP = true` vóór de pagina laadt. De webapp kan hiermee zien dat hij in de KT-V520 kiosk draait.
- De APK luistert mee op alle WebSockets van de pagina. Elk binnenkomend bericht met `type: "PRINT_RECEIPT"` (plat JSON, genest in `data`/`payload`/`message`, of Socket.IO `42["PRINT_RECEIPT", {...}]`) wordt direct op de ingebouwde printer geprint (zelfde velden als hierboven).
- Stuurt de webapp hetzelfde bericht daarnaast ook via `ReactNativeWebView.postMessage`, dan wordt het binnen 15 s maar één keer geprint.

## NFC (kiosk-APK)
Zolang de app op de voorgrond staat, leest de kiosk NFC-tags/kaarten (alle typen, ook Mifare). Bij elke scan:
- `window.SURIRENT_NFC_LAST` = `{ id: "04A1B2C3D4", techs: ["NfcA","MifareClassic"], mifare: "Classic 1024B", records: [{type:"text"|"uri"|<mime>, value:"..."}], text: "<eerste tekstrecord of null>", scannedAt: <ms> }`
- Event: `window.addEventListener("surirent-nfc", (e) => console.log(e.detail.id, e.detail.text));`
Mifare Classic sectoren worden niet gelezen (vereist sleutels); alleen ID/type.

Let op: `telefoon` blijft het telefoonnummer van het bedrijf (regel 3). Het nummer van de huurder moet in `huurder_telefoon` (of een van de alternatieven) staan.
