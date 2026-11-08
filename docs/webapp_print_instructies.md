# Bon printen in de SuriRent webapp (window.print + @media print)

Deze stappen zijn voor de **webapp** (app.surirent.sr). De APK hoeft hiervoor niet aangepast te worden:
- `window.print()` in de APK opent automatisch het Android-printvenster.
- Een `PRINT_RECEIPT`-bericht opent ook het printvenster.

## 1. Printen starten

```js
// Na een geslaagde betaling of op de knop "Bon printen":
function printBon() {
  window.print();
}
```

Gebruik **geen** verborgen iframe meer met `iframe.contentWindow.print()`. Zet de bon gewoon in de pagina, in een blok met `id="bon"`. Voor de APK mag het `PRINT_RECEIPT`-bericht blijven. Wil je één printvenster, roep dan in de APK niet óók `window.print()` aan:

```js
if (window.ReactNativeWebView) {
  window.ReactNativeWebView.postMessage(JSON.stringify({ type: "PRINT_RECEIPT", data: bonData }));
} else {
  window.print();
}
```

## 2. De bon in de pagina

```html
<div id="bon" class="bon">
  <!-- inhoud van /app/docs/surirent_bon_58mm.html (body) -->
</div>
```

## 3. @media print CSS

Bij het printen is alleen de bon zichtbaar, op 58mm-breedte. Wil je 80mm, vervang dan `58mm` door `80mm`.

```css
@media print {
  @page { size: 58mm auto; margin: 0; }

  /* Alles verbergen behalve de bon */
  body * { visibility: hidden !important; }
  #bon, #bon * { visibility: visible !important; }
  #bon {
    position: absolute; left: 0; top: 0;
    width: 58mm; margin: 0; padding: 1.5mm 1.5mm 3mm;
    background: #fff; color: #000;
    font-family: "DejaVu Sans Mono", "Courier New", monospace; font-size: 9.5px; line-height: 1.35;
  }

  /* Zwarte balken en tabelkoppen ook echt zwart printen */
  #bon * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }

  /* Niet halverwege een blok afbreken */
  #bon table, #bon tr, #bon .sign { break-inside: avoid; page-break-inside: avoid; }

  /* Knoppen, menu's en dergelijke nooit printen */
  .no-print, nav, header, footer, button { display: none !important; }
}

/* Op het scherm de bon verbergen (alleen tonen bij printen) */
@media screen {
  #bon.print-only { display: none; }
}
```

De volledige opmaak van de bon (balken, tabel, stempel) staat in `/app/docs/surirent_bon_58mm.html`. Zet die stijlen onder `#bon …`, zodat ze de rest van de webapp niet raken.
