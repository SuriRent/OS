/*
 * SuriRent – Huurder-saldo tonen bij NFC-scan (alleen actief in de kiosk-APK).
 *
 * Gebruik: neem dit script op in de webapp (na het inloggen), bijv.
 *   <script src="/js/nfc_saldo.js"></script>
 * en pas SALDO_URL aan naar het eigen endpoint van de SuriRent-server.
 *
 * Verwacht antwoord van het endpoint (HTTP 200):
 *   { "naam": "J. Jansen", "appartement": "HUIS 7K", "vestiging": "Kewalbansingweg #7",
 *     "openstaand": 1500.00, "valuta": "SRD" }
 * HTTP 404 = kaart hoort bij geen huurder → rode melding "Kaart onbekend".
 */
(function () {
  if (window.__surirentNfcSaldo) return;
  window.__surirentNfcSaldo = true;

  // Eigen endpoint van de SuriRent-server (gebruikt de ingelogde sessie/cookies).
  var SALDO_URL = function (kaartId) {
    return "/api/huurders/kaart/" + encodeURIComponent(kaartId) + "/saldo";
  };
  var SLUIT_NA_MS = 10000;
  var timer = null;

  function bedrag(n, valuta) {
    var v = Number(n || 0).toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (valuta || "SRD") + " " + v;
  }

  function el(tag, css, text) {
    var e = document.createElement(tag);
    e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }

  function sluit() {
    var o = document.getElementById("surirent-nfc-saldo");
    if (o) o.remove();
    if (timer) clearTimeout(timer);
    timer = null;
  }

  // kind: "ok" | "onbekend" | "fout" | "laden"
  function toon(kind, data) {
    sluit();
    var overlay = el("div",
      "position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:flex;" +
      "align-items:center;justify-content:center;padding:24px;font-family:system-ui,-apple-system,Roboto,sans-serif;");
    overlay.id = "surirent-nfc-saldo";
    overlay.addEventListener("click", sluit);

    var kleur = kind === "ok" ? "#FC6201" : kind === "laden" ? "#475569" : "#B91C1C";
    var kaart = el("div",
      "width:100%;max-width:440px;background:#fff;border-radius:20px;overflow:hidden;" +
      "box-shadow:0 20px 60px rgba(0,0,0,.35);text-align:center;");
    kaart.appendChild(el("div", "background:" + kleur + ";color:#fff;padding:18px;font-size:20px;font-weight:700;",
      kind === "ok" ? "Openstaand saldo" : kind === "laden" ? "Kaart wordt gecontroleerd…" :
      kind === "onbekend" ? "Kaart onbekend" : "Saldo ophalen mislukt"));

    var body = el("div", "padding:24px 20px 28px;color:#0F172A;");
    if (kind === "ok") {
      body.appendChild(el("div", "font-size:24px;font-weight:700;", data.naam || "-"));
      body.appendChild(el("div", "font-size:16px;color:#475569;margin-top:6px;",
        [data.appartement, data.vestiging].filter(Boolean).join(" – ") || ""));
      var open = Number(data.openstaand || 0);
      body.appendChild(el("div",
        "font-size:44px;font-weight:800;margin-top:20px;color:" + (open > 0 ? "#B91C1C" : "#15803D") + ";",
        bedrag(open, data.valuta)));
      if (open <= 0) body.appendChild(el("div", "font-size:16px;color:#15803D;margin-top:4px;", "Geen openstaand bedrag"));
    } else if (kind === "onbekend") {
      body.appendChild(el("div", "font-size:16px;color:#475569;", "Deze kaart is aan geen huurder gekoppeld."));
      body.appendChild(el("div", "font-size:22px;font-weight:700;margin-top:14px;letter-spacing:1px;user-select:all;",
        "ID: " + data.id));
    } else if (kind === "fout") {
      body.appendChild(el("div", "font-size:16px;color:#475569;", data.melding || "Probeer het opnieuw."));
    }
    if (kind !== "laden") {
      body.appendChild(el("div", "font-size:13px;color:#94A3B8;margin-top:22px;", "Tik om te sluiten"));
    }
    kaart.appendChild(body);
    overlay.appendChild(kaart);
    document.body.appendChild(overlay);
    if (kind !== "laden") timer = setTimeout(sluit, SLUIT_NA_MS);
  }

  function opScan(tag) {
    if (!tag || !tag.id) return;
    toon("laden");
    fetch(SALDO_URL(tag.id), { credentials: "include", headers: { Accept: "application/json" } })
      .then(function (r) {
        if (r.status === 404) return toon("onbekend", { id: tag.id });
        if (!r.ok) return toon("fout", { melding: "Server antwoordde met HTTP " + r.status });
        return r.json().then(function (d) { toon("ok", d); });
      })
      .catch(function () { toon("fout", { melding: "Geen verbinding met de server." }); });
  }

  window.addEventListener("surirent-nfc", function (e) { opScan(e.detail); });
  // Voor testen in een gewone browser: window.surirentNfcTest("04A1B2C3D4")
  window.surirentNfcTest = function (id) { opScan({ id: id }); };
})();
