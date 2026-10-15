/*
 * SuriRent – Huurder-saldo bij NFC-scan (alleen actief in de kiosk-APK).
 * - Saldo-kaart met knop "Nu betalen"
 * - Onbekende kaart direct koppelen aan een huurder
 *
 * Gebruik: neem dit script op in de webapp (na het inloggen):
 *   <script src="/js/nfc_saldo.js"></script>
 * en pas de URL's in CONFIG aan naar de eigen endpoints van de SuriRent-server.
 * Zie nfc_saldo_instructies.md voor de verwachte antwoorden.
 */
(function () {
  if (window.__surirentNfcSaldo) return;
  window.__surirentNfcSaldo = true;

  var CONFIG = {
    // GET → 200 {id, naam, appartement, vestiging, openstaand, valuta, betaal_url?} | 404 onbekend
    saldoUrl: function (kaartId) { return "/api/huurders/kaart/" + encodeURIComponent(kaartId) + "/saldo"; },
    // GET → 200 [{id, naam, appartement, vestiging}]
    zoekUrl: function (q) { return "/api/huurders/zoek?q=" + encodeURIComponent(q); },
    // POST {kaart_id} → 200/201 | 409 kaart al gekoppeld
    koppelUrl: function (huurderId) { return "/api/huurders/" + encodeURIComponent(huurderId) + "/kaart"; },
    // Pagina om te betalen (als het saldo-antwoord geen betaal_url bevat)
    betaalUrl: function (huurderId) { return "/huurders/" + encodeURIComponent(huurderId) + "/betalen"; },
    sluitNaMs: 10000,
  };
  var timer = null;

  function csrf() {
    var m = document.querySelector('meta[name="csrf-token"]');
    return m ? m.getAttribute("content") : "";
  }
  function api(url, opts) {
    opts = opts || {};
    opts.credentials = "include";
    opts.headers = Object.assign({ Accept: "application/json", "X-CSRF-TOKEN": csrf(), "X-Requested-With": "XMLHttpRequest" }, opts.headers || {});
    return fetch(url, opts);
  }
  function bedrag(n, valuta) {
    var v = Number(n || 0).toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (valuta || "SRD") + " " + v;
  }
  function el(tag, css, text) {
    var e = document.createElement(tag);
    e.style.cssText = css || "";
    if (text != null) e.textContent = text;
    return e;
  }
  function knop(text, kleur, onClick, outline) {
    var b = el("button",
      "display:block;width:100%;min-height:52px;margin-top:12px;border-radius:12px;font-size:18px;font-weight:700;cursor:pointer;" +
      (outline ? "background:#fff;color:" + kleur + ";border:2px solid " + kleur + ";" : "background:" + kleur + ";color:#fff;border:0;"),
      text);
    b.addEventListener("click", function (e) { e.stopPropagation(); onClick(); });
    return b;
  }
  function stopTimer() { if (timer) clearTimeout(timer); timer = null; }
  function sluit() {
    var o = document.getElementById("surirent-nfc-saldo");
    if (o) o.remove();
    stopTimer();
  }

  // Shell: overlay + card with colored header; returns the body element.
  function kaart(titel, kleur, autoSluit) {
    sluit();
    var overlay = el("div",
      "position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:flex;" +
      "align-items:center;justify-content:center;padding:24px;font-family:system-ui,-apple-system,Roboto,sans-serif;");
    overlay.id = "surirent-nfc-saldo";
    overlay.addEventListener("click", sluit);
    var k = el("div",
      "width:100%;max-width:440px;max-height:90vh;overflow:auto;background:#fff;border-radius:20px;" +
      "box-shadow:0 20px 60px rgba(0,0,0,.35);text-align:center;");
    k.addEventListener("click", function (e) { e.stopPropagation(); });
    k.appendChild(el("div", "background:" + kleur + ";color:#fff;padding:18px;font-size:20px;font-weight:700;", titel));
    var body = el("div", "padding:24px 20px 24px;color:#0F172A;");
    k.appendChild(body);
    overlay.appendChild(k);
    document.body.appendChild(overlay);
    if (autoSluit) timer = setTimeout(sluit, CONFIG.sluitNaMs);
    return body;
  }
  function sluitTekst(body) { body.appendChild(el("div", "font-size:13px;color:#94A3B8;margin-top:16px;", "Tik buiten de kaart om te sluiten")); }

  function toonSaldo(d) {
    var body = kaart("Openstaand saldo", "#FC6201", true);
    body.appendChild(el("div", "font-size:24px;font-weight:700;", d.naam || "-"));
    body.appendChild(el("div", "font-size:16px;color:#475569;margin-top:6px;", [d.appartement, d.vestiging].filter(Boolean).join(" – ")));
    var open = Number(d.openstaand || 0);
    body.appendChild(el("div", "font-size:44px;font-weight:800;margin-top:20px;color:" + (open > 0 ? "#B91C1C" : "#15803D") + ";",
      bedrag(open, d.valuta)));
    if (open > 0) {
      body.appendChild(knop("Nu betalen", "#FC6201", function () {
        sluit();
        window.location.href = d.betaal_url || CONFIG.betaalUrl(d.id);
      }));
    } else {
      body.appendChild(el("div", "font-size:16px;color:#15803D;margin-top:4px;", "Geen openstaand bedrag"));
    }
    sluitTekst(body);
  }

  function toonOnbekend(id) {
    var body = kaart("Kaart onbekend", "#B91C1C", true);
    body.appendChild(el("div", "font-size:16px;color:#475569;", "Deze kaart is aan geen huurder gekoppeld."));
    body.appendChild(el("div", "font-size:22px;font-weight:700;margin-top:14px;letter-spacing:1px;user-select:all;", "ID: " + id));
    body.appendChild(knop("Koppelen aan huurder", "#B91C1C", function () { toonKoppelen(id); }));
    sluitTekst(body);
  }

  function toonKoppelen(id) {
    var body = kaart("Kaart koppelen", "#0F172A", false); // no auto-close while searching
    body.appendChild(el("div", "font-size:14px;color:#475569;", "Kaart " + id + " koppelen aan:"));
    var input = el("input",
      "width:100%;box-sizing:border-box;margin-top:12px;min-height:52px;padding:0 14px;font-size:18px;" +
      "border:2px solid #CBD5E1;border-radius:12px;outline:none;");
    input.type = "search";
    input.placeholder = "Zoek op naam of appartement";
    var lijst = el("div", "margin-top:12px;text-align:left;");
    var melding = el("div", "font-size:14px;color:#475569;margin-top:10px;");
    body.appendChild(input);
    body.appendChild(melding);
    body.appendChild(lijst);
    body.appendChild(knop("Annuleren", "#475569", sluit, true));
    var t = null, zoekNr = 0;
    input.addEventListener("input", function () {
      clearTimeout(t);
      var q = input.value.trim();
      if (q.length < 2) { lijst.innerHTML = ""; melding.textContent = "Typ minstens 2 tekens"; return; }
      t = setTimeout(function () {
        var nr = ++zoekNr;
        melding.textContent = "Zoeken…";
        api(CONFIG.zoekUrl(q))
          .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
          .then(function (rows) {
            if (nr !== zoekNr) return;
            lijst.innerHTML = "";
            melding.textContent = rows.length ? "" : "Geen huurders gevonden";
            rows.slice(0, 20).forEach(function (h) {
              var rij = el("button",
                "display:block;width:100%;text-align:left;min-height:56px;padding:10px 14px;margin-bottom:8px;" +
                "border:1px solid #E2E8F0;border-radius:12px;background:#F8FAFC;cursor:pointer;");
              rij.appendChild(el("div", "font-size:17px;font-weight:700;color:#0F172A;", h.naam || "-"));
              rij.appendChild(el("div", "font-size:14px;color:#475569;", [h.appartement, h.vestiging].filter(Boolean).join(" – ")));
              rij.addEventListener("click", function () { bevestig(id, h); });
              lijst.appendChild(rij);
            });
          })
          .catch(function (e) { if (nr === zoekNr) melding.textContent = "Zoeken mislukt (" + e.message + ")"; });
      }, 300);
    });
    setTimeout(function () { input.focus(); }, 50);
  }

  function bevestig(id, h) {
    var body = kaart("Kaart koppelen", "#0F172A", false);
    body.appendChild(el("div", "font-size:16px;color:#475569;", "Kaart " + id + " koppelen aan"));
    body.appendChild(el("div", "font-size:22px;font-weight:700;margin-top:8px;", h.naam || "-"));
    body.appendChild(el("div", "font-size:16px;color:#475569;margin-top:4px;", [h.appartement, h.vestiging].filter(Boolean).join(" – ")));
    var melding = el("div", "font-size:15px;color:#B91C1C;margin-top:12px;");
    body.appendChild(melding);
    var bezig = false;
    body.appendChild(knop("Ja, koppelen", "#15803D", function () {
      if (bezig) return;
      bezig = true;
      melding.style.color = "#475569";
      melding.textContent = "Bezig met koppelen…";
      api(CONFIG.koppelUrl(h.id), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kaart_id: id }),
      })
        .then(function (r) {
          if (r.status === 409) throw new Error("Deze kaart is al aan een andere huurder gekoppeld");
          if (!r.ok) throw new Error("Koppelen mislukt (HTTP " + r.status + ")");
          opScan({ id: id }); // show the new tenant's balance right away
        })
        .catch(function (e) { bezig = false; melding.style.color = "#B91C1C"; melding.textContent = e.message; });
    }));
    body.appendChild(knop("Andere huurder kiezen", "#475569", function () { toonKoppelen(id); }, true));
  }

  function toonFout(tekst) {
    var body = kaart("Saldo ophalen mislukt", "#B91C1C", true);
    body.appendChild(el("div", "font-size:16px;color:#475569;", tekst));
    sluitTekst(body);
  }

  function opScan(tag) {
    if (!tag || !tag.id) return;
    // Don't interrupt staff who are linking a card.
    var open = document.getElementById("surirent-nfc-saldo");
    if (open && open.querySelector("input")) return;
    var body = kaart("Kaart wordt gecontroleerd…", "#475569", false);
    body.appendChild(el("div", "font-size:16px;color:#475569;", "Even geduld"));
    api(CONFIG.saldoUrl(tag.id))
      .then(function (r) {
        if (r.status === 404) return toonOnbekend(tag.id);
        if (!r.ok) return toonFout("Server antwoordde met HTTP " + r.status);
        return r.json().then(toonSaldo);
      })
      .catch(function () { toonFout("Geen verbinding met de server."); });
  }

  window.addEventListener("surirent-nfc", function (e) { opScan(e.detail); });
  // Testen in een gewone browser: surirentNfcTest("04A1B2C3D4")
  window.surirentNfcTest = function (id) { opScan({ id: id }); };
})();
