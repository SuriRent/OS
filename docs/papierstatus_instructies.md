# Papierstatus KT-V520 → webapp

De kiosk-APK roept in de webapp aan:
```js
window.onKtpPaperStatus('ok');     // papier aanwezig
window.onKtpPaperStatus('empty');  // papier op
window.onKtpPaperStatus('low');    // papier bijna op (alleen als de printer dit ooit meldt)
```
- Wanneer: bij het opstarten, elke 30 s als de status verandert, direct na elke print, en na elke paginalading (laatste bekende status).
- Let op: de KTPsdk van de KT-V520 kent alleen NORMAL en NOPAPER. In de praktijk krijg je dus `ok` of `empty`.
- Bestaat `window.onKtpPaperStatus` niet, dan gebeurt er niets (geen fout).

Voorbeeld:
```js
window.onKtpPaperStatus = function (status) {
  if (status === 'empty' || status === 'low') toonWaarschuwing('Papier is bijna op bij de printer');
  else verbergWaarschuwing();
  // eventueel doorsturen naar de eigen server (WebSocket / push voor de beheerder)
};
```
