# Bon met eigen regels (template: "lines")

Voor kasbonnen, financiële bonnen enz. stuurt de webapp de regels zelf mee. De APK print ze precies zo af, zonder het betalingssjabloon.

```js
window.ReactNativeWebView.postMessage(JSON.stringify({
  type: "PRINT_RECEIPT",
  template: "lines",
  lines: [
    { text: "SuriRent", align: "center", bold: true, size: "large" },
    { text: "KASBON", align: "center" },
    { text: "--------------------------------" },
    { text: "Ontvangen:        SRD 500,00", bold: true },
  ],
}));
```

- `align`: `left` (standaard), `center` of `right`.
- `bold`: `true` of `false`.
- `size`: `"large"` voor grote tekst, anders normaal.
- Daarna doet de APK een papierdoorvoer en snijdt (als de printer een mes heeft).
- Werkt voor alle routes: KT-V520, Bluetooth, WebSocket-berichten en het Android-printvenster als reserve.
- Zonder `template` gebruikt de APK het betalingssjabloon zoals voorheen.
- 58 mm papier = 32 tekens per regel bij normale tekst (16 bij `large`). Langere regels lopen door op de volgende regel.

## Openstaande maand(en)
Stuur in PRINT_RECEIPT het veld `openstaand_periode` (of `openstaande_maanden`) mee, als tekst ("Oktober 2026") of lijst (["Oktober 2026","November 2026"]). De bon toont dan onder "Nog openstaand" de regel `Maand(en): ...`.

## size_mode: "normal"
`{ type: "PRINT_RECEIPT", template: "lines", size_mode: "normal", lines: [...] }` → geprint op Normaal (N 24 px / 26 tekens). `size`: `"large"` = L (33,6 px, vet), `"medium"` = M (26 px, vet), `"small"` = S (26 px). Zonder `size_mode` blijft alles op Groot.
