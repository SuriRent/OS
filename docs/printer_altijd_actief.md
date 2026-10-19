# Printer altijd actief (achtergrondservice)

Instellingen → Bon → schakelaar **Printer altijd actief**.

- Android Foreground Service met melding "SuriRent printer actief" in de statusbalk.
- Maakt zelf verbinding met de WebSocket en print elke `PRINT_RECEIPT` (bonvelden of `template: "lines"`) op de KT-V520 (KTPsdk), anders op de gekoppelde Bluetooth printer (ESC/POS).
- Werkt ook als de app gesloten is; start automatisch na het opstarten van het toestel (als de schakelaar aan staat). Stopt alleen via de schakelaar.

## WebSocket-adres
- Automatisch: de APK onthoudt het WebSocket-adres dat de webapp gebruikt (het adres waarop een PRINT_RECEIPT binnenkwam, anders het eerste dat geopend werd). Open de webapp dus één keer.
- Handmatig: in Instellingen → Bon kan een adres ingevuld worden (heeft voorrang).
- De service voegt `?device=KIOSK-ID` (of `&device=`) toe, zonder wachtwoord.
- Socket.IO-adressen (`/socket.io/`) worden ondersteund (namespace `/`, ping/pong).

## Berichtformaat (ongewijzigd)
```json
{ "type": "PRINT_RECEIPT", "kwitantie": "...", "naam": "...", "bedrag": "..." }
{ "type": "PRINT_RECEIPT", "template": "lines", "lines": [{ "text": "...", "align": "center", "bold": true, "size": "large" }] }
```
Ook genest in `data`/`payload`/`message` of als Socket.IO `42["PRINT_RECEIPT", {...}]`.

## Dubbele bonnen
- Staat de service aan, dan slaat de webapp-route WebSocket-bonnen over: alleen de service print ze.
- Bonnen die de webapp direct via `postMessage` stuurt, print de app zelf (zoals voorheen).
- Bonnen met alleen `url`/`html` (zonder velden) kunnen niet op de achtergrond geprint worden.
- Printmethode "Altijd printvenster": de service print niets (het printvenster heeft de app nodig).
