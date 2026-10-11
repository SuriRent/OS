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
    opmerking: "Bedankt voor de tijdige betaling"     // regel 23
  }
}));
```

- Lege of ontbrekende velden worden als `-` geprint, zodat de opbouw van de bon gelijk blijft.
- Alternatieve namen worden ook herkend, zoals `company_name`, `address`, `phone`, `branch`, `description`, `amount`, `method`, `outstanding` en `note`.
- Een meegestuurde `url` wordt niet op de bon geprint.
- De bon opent in het Android-printvenster op een pagina van precies 58mm of 80mm breed. De tekst is 8pt, links uitgelijnd en zwart.
