# Printer altijd actief (achtergrondservice)

Instellingen → Bon → schakelaar **Printer altijd actief**.

- Android Foreground Service met melding "SuriRent printer actief" in de statusbalk.
- Maakt zelf verbinding met de WebSocket en print elke `PRINT_RECEIPT` (bonvelden of `template: "lines"`) op de KT-V520 (KTPsdk), anders op de gekoppelde Bluetooth printer (ESC/POS).
- Werkt ook als de app gesloten is; start automatisch na het opstarten van het toestel (als de schakelaar aan staat). Stopt alleen via de schakelaar.

## WebSocket-adres
- Standaard: `wss://app.surirent.sr/api/kiosk/ws`.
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

## Blijft actief na wegvegen / afsluiten van de app
- De service draait als Android Foreground Service met `stopWithTask="false"`: wegvegen uit "recente apps" stopt hem niet.
- Waakhond-alarm (elke minuut, ook als het app-proces is gekild): start de service opnieuw als hij niet draait.
- `onTaskRemoved` en onverwachte `onDestroy` plannen een herstart binnen 3 s; `START_STICKY` laat Android hem ook zelf herstarten.
- Na herstart wordt de WebSocket (`wss://app.surirent.sr/api/kiosk/ws`) automatisch opnieuw verbonden.
- Melding in de statusbalk toont altijd de status ("verbonden" / "herverbinden") en komt terug als hij wordt weggeveegd (Android 14+).
- Bij inschakelen vraagt de app om "Batterijbeperking uitzetten"; zonder die toestemming kan Android (vooral Xiaomi/Huawei/Oppo e.d.) de service blijvend stoppen.
- Let op: "Gedwongen stoppen" in de Android app-instellingen stopt alles (ook de waakhond) tot de app weer wordt geopend of het apparaat herstart.
