# Bonopmaak KT-V520 (betaalbon)

De APK tekent de hele bon als zwart-wit afbeelding van **384 px breed** (58 mm), in het lettertype **monospace** van Android, zwarte tekst op wit. Een regel is 1,25 × de tekstgrootte hoog. Te lange regels lopen op een hele woordgrens door op de volgende regel. Ontbreekt een veld, dan print de APK `-`.

## Tekstgroottes (px = letterhoogte)

| Soort | Normaal | Groot | Vet |
|---|---|---|---|
| **N** normaal | 24 px | 30 px | nee |
| **S** iets groter | 26 px | 34,5 px | nee |
| **M** middel | 26 px | 39 px | ja |
| **L** groot | 33,6 px | 42 px | ja |
| Tekens per regel (N) | 26 | 21 | |
| Tekens per regel (M) | 24 | 16 | |

`---` = streepjeslijn: zoveel `-` als er tekens op een regel passen bij N (26 bij Normaal, 21 bij Groot).

## Regels

| # | Tekst | Uitlijning | Vet | Grootte |
|---|---|---|---|---|
| 1 | Eerste woord van de bedrijfsnaam (`SuriRent`) | midden | ja | L |
| 2 | Rest van de bedrijfsnaam (`Vastgoed N.V.`), alleen als er meer dan één woord is | midden | ja | L |
| 3 | `{adres}` | midden | nee | S |
| 4 | `TEL: {telefoon}` | midden | nee | S |
| 5 | `---` | links | nee | N |
| 6 | `KWITANTIE` | midden | nee | S |
| 7 | `---` | links | nee | N |
| 8 | `NR.` links + `{kwitantie}` rechts op dezelfde regel (*) | links/rechts | nee | N |
| 9 | `DATUM` links + `{datum}` rechts op dezelfde regel (*) | links/rechts | nee | N |
| 10 | `---` | links | nee | N |
| 11 | `HUURDER:` | links | nee | N |
| 12 | `{naam huurder}` | links | nee | N |
| 13 | `{appartement}` (bijv. `HUIS 7A`) | links | nee | N |
| 14 | `{vestiging/adres}` (bijv. `Kewalbansingweg, #7`) | links | nee | N |
| 15 | `TEL: {telefoon huurder}` | links | nee | N |
| 16 | `---` | links | nee | N |
| 17 | `OMSCHRIJVING:` | links | nee | N |
| 18 | `{omschrijving}` | links | nee | N |
| 19 | `---` | links | nee | N |
| 20 | `BETAALD: {bedrag}` (**) | links | ja | M |
| 21 | `BETAALWIJZE` links + `{methode}` rechts op dezelfde regel (*) | links/rechts | nee | N |
| 22 | `Ontvangen door:` | links | nee | N |
| 23 | `{medewerker}` | links | nee | N |
| 24 | `---` | links | nee | N |
| 25 | `Nog openstaand: {openstaand}` (**) | links | ja | M |
| 26 | `Maand(en): {openstaand_periode}`, alleen als dit veld is meegestuurd | links | nee | N |
| 27 | `---` | links | nee | N |
| 28 | `OPMERKING:` | links | nee | N |
| 29 | `{opmerking}` | links | nee | N |
| 30 | `---` | links | nee | N |
| 31 | `Bedankt voor uw betaling` | midden | nee | N |
| 32 | `- {kwitantie} -` | midden | nee | N |
| 33–35 | 3 lege regels (papierdoorvoer) | | | N |

(*) Label links, waarde rechts, aangevuld met spaties tot de volle regelbreedte (26 of 21 tekens). Past het niet, dan komt het label op één regel en de waarde rechts uitgelijnd op de regel eronder.

(**) Past `label + spatie + bedrag` binnen de tekens voor M (24 of 16), dan staat het op één regel. Anders staat het label op één regel en het bedrag op de regel eronder, ook vet en M.

Regels 13 en 14: zijn ze allebei leeg, dan print de APK één regel `-`.

## Daarna
De APK zet de printdichtheid (grijswaarde) op 500, start het printen en sluit af. De KT-V520 heeft geen mes, dus de bon wordt niet gesneden.

## Kasbon (`template: "lines"`)
De regels van de webapp worden precies zo geprint, altijd op **Groot**: normaal 30 px, `size: "large"` 42 px vet. Uitlijning en vet komen uit het bericht. Daarna volgen 3 lege regels.

### `size_mode: "normal"`
Met `size_mode: "normal"` print de APK een bon met `template: "lines"` op **Normaal**:

| `size` van de regel | Grootte | Vet |
|---|---|---|
| geen / normaal | N, 24 px (26 tekens per regel) | volgens `bold` |
| `"small"` | S, 26 px | volgens `bold` |
| `"medium"` | M, 26 px | altijd vet |
| `"large"` | L, 33,6 px | altijd vet |

Zonder `size_mode` blijft alles op Groot zoals hierboven, en tellen `medium`/`small` als normale tekst. Kasbon en borgbon veranderen dus niet.
Op de Bluetooth-printer betekent Normaal enkele hoogte; small en medium worden daar dubbel zo hoog, large dubbel zo groot.
