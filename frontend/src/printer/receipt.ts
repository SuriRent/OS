import * as Print from "expo-print";

/**
 * Receipt printing for the SuriRent kiosk APK.
 *
 * Every receipt opens the Android system print dialog (expo-print), so the
 * user picks the printer. The receipt HTML comes from (in order of preference):
 *  1. PRINT_HOOK_JS catching the web kiosk's own receipt request
 *     GET /api/payments/{id}/print.html → exact same receipt as the browser.
 *  2. window.print() called by the web app → the current page (its
 *     @media print CSS applies).
 *  3. A PRINT_RECEIPT message with fields (naam, bedrag, ...) → simple receipt.
 */

type Align = "left" | "center" | "right";

export type ReceiptLine = {
  type?: "text" | "divider";
  text?: string;
  align?: Align;
  bold?: boolean;
  big?: boolean;
};

export type ReceiptPayload = {
  type: "PRINT_RECEIPT";
  html?: string;
  lines?: ReceiptLine[];
  text?: string;
};

// Decode JSON (also double-encoded strings) without throwing.
function decode(value: unknown): unknown {
  let v = value;
  for (let i = 0; i < 3 && typeof v === "string"; i++) {
    try {
      v = JSON.parse(v);
    } catch {
      break;
    }
  }
  return v;
}

export function parseReceiptMessage(raw: string): ReceiptPayload | null {
  const msg = decode(raw) as Record<string, unknown> | null;
  if (!msg || typeof msg !== "object") return null;
  if (msg.type === "KIOSK_LOG") {
    console.log("[Kiosk] web:", msg.message);
    return null;
  }
  if (msg.type === "PRINT_READY") {
    console.log("[Kiosk] PRINT_READY", msg.source, msg.widthPx, "x", msg.heightPx);
    printReady(msg as unknown as { html: string; widthPx: number; heightPx: number });
    return null;
  }
  if (msg.type === "PRINT_FAILED") {
    status(`Bon ophalen mislukt: ${msg.error}`, "error");
    return null;
  }
  console.log("[Kiosk] WebView message ontvangen:", raw.length > 2000 ? raw.slice(0, 2000) + "…" : raw);
  const type = String(msg.type ?? msg.action ?? "").toUpperCase();
  if (type !== "PRINT_RECEIPT") return null;

  // Receipt data may be at the top level or nested (data / payload / receipt).
  const nested = [msg.data, msg.payload, msg.receipt]
    .map(decode)
    .find((n) => n && typeof n === "object") as Record<string, unknown> | undefined;
  return { ...msg, ...(nested ?? {}), type: "PRINT_RECEIPT" } as ReceiptPayload;
}

// Receipt fields sent by the web kiosk, with accepted key aliases.
const FIELDS: { label: string; keys: string[] }[] = [
  { label: "Naam", keys: ["name", "naam", "tenant", "tenantName", "tenant_name", "huurder", "customer", "customerName", "customer_name", "klant"] },
  { label: "Appartement", keys: ["apartment", "appartement", "apartmentName", "apartment_name", "apartmentNumber", "apartment_number", "unit", "unitName", "room", "kamer"] },
  { label: "Bedrag", keys: ["amount", "bedrag", "total", "totaal", "amountPaid", "amount_paid", "price"] },
  { label: "Methode", keys: ["method", "methode", "paymentMethod", "payment_method", "betaalmethode"] },
  { label: "Datum", keys: ["date", "datum", "paymentDate", "payment_date", "paidAt", "paid_at", "createdAt", "created_at"] },
  { label: "Kwitantienr", keys: ["receiptNumber", "receipt_number", "receiptNo", "receipt_no", "kwitantienummer", "kwitantie_nummer", "kwitantieNummer", "kwitantie", "receiptId", "receipt_id", "number", "nummer"] },
];
const KNOWN_KEYS = new Set([
  "type", "action", "data", "payload", "receipt", "lines", "text", "html", "source",
  "paymentId", "payment_id", "paymentID", "id", "printer", "printerType", "paper", "paperSize",
  "url", "printUrl", "print_url", "receiptUrl", "receipt_url",
  "title", "company", "companyName", "company_name", "header", "footer", "currency", "description", "omschrijving",
  ...FIELDS.flatMap((f) => f.keys),
]);

function fieldText(v: unknown): string {
  if (v == null || v === "") return "";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return String(o.name ?? o.naam ?? o.number ?? o.label ?? JSON.stringify(v));
  }
  return String(v);
}

function fieldLines(p: ReceiptPayload): ReceiptLine[] {
  const r = p as unknown as Record<string, unknown>;
  const pick = (keys: string[]) => keys.map((k) => fieldText(r[k])).find(Boolean) ?? "";
  const rows: ReceiptLine[] = [];
  for (const f of FIELDS) {
    let value = pick(f.keys);
    if (!value) continue;
    if (f.label === "Bedrag" && r.currency && !value.includes(String(r.currency))) value = `${r.currency} ${value}`;
    rows.push({ text: `${f.label}: ${value}`, ...(f.label === "Bedrag" ? { big: true, bold: true } : {}) });
  }
  const desc = fieldText(r.description ?? r.omschrijving);
  if (desc) rows.push({ text: `Omschrijving: ${desc}` });
  for (const [k, v] of Object.entries(r)) {
    if (KNOWN_KEYS.has(k) || v == null || typeof v === "object") continue;
    rows.push({ text: `${k}: ${v}` });
  }
  if (!rows.length) return [];
  const title = fieldText(r.company_name ?? r.companyName ?? r.company ?? r.title ?? r.header);
  const out: ReceiptLine[] = [];
  if (title) out.push({ text: title, align: "center", bold: true, big: true });
  out.push({ text: "KWITANTIE", align: "center", bold: true }, { type: "divider" }, ...rows, { type: "divider" });
  out.push({ text: fieldText(r.footer) || "Bedankt voor uw betaling", align: "center" });
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Simple 58mm receipt HTML from lines/fields (fallback only). */
function fieldsHtml(p: ReceiptPayload): string {
  const lines = Array.isArray(p.lines) ? p.lines : fieldLines(p);
  if (p.text) lines.unshift({ text: p.text });
  const body = lines
    .map((l) =>
      l.type === "divider"
        ? `<hr/>`
        : `<div style="text-align:${l.align ?? "left"};font-size:${l.big ? 16 : 12}px;font-weight:${l.bold ? 700 : 400};white-space:pre-wrap">${esc(l.text ?? "")}</div>`,
    )
    .join("");
  return `<html><head><meta charset="utf-8"><style>
body { font-family: monospace; margin: 0; padding: 2mm; box-sizing: border-box; }
hr { border: 0; border-top: 1px dashed #000; margin: 4px 0; }
</style></head><body>${body}</body></html>`;
}

/**
 * Injected into the WebView.
 * - window.__kioskRender({url|html, paper}) fetches/renders a receipt
 *   off-screen at the paper width, measures its real height and posts
 *   PRINT_READY {html, widthPx, heightPx} → APK prints on an exact-size page.
 * - Catches GET /api/payments/{id}/print.html (web kiosk receipt).
 * - Replaces window.print() so a web "print" prints the current page.
 */
export const PRINT_HOOK_JS = `(function(){
  if (window.__kioskPrintHook) return; window.__kioskPrintHook = true;
  var re = /\\/payments\\/([^/?#]+)\\/print\\.html/;
  var busy = {};
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  function post(msg){ try { window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(msg)); } catch (e) {} }
  function log(m){ post({type:"KIOSK_LOG", message:String(m)}); }
  function inject(html, css){
    var head = '<base href="' + location.origin + '/"><style id="kiosk-print">' + css + '</style>';
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, function(h){ return h + head; }) : head + html;
  }
  function render(html, paper, source){
    var mm = paper === "80mm" ? 80 : 58;
    var px = Math.round(mm * 96 / 25.4);
    var base = "@page{margin:0}html,body{margin:0 !important;background:#fff}";
    var ifr = document.createElement("iframe");
    ifr.style.cssText = "position:fixed;left:-10000px;top:0;width:" + px + "px;height:10px;border:0;background:#fff";
    ifr.srcdoc = inject(html, base);
    var done = false;
    function finish(){ done = true; setTimeout(function(){ ifr.remove(); }, 300); }
    setTimeout(function(){ if (!done) { log("render timeout"); finish(); } }, 10000);
    ifr.onload = function(){
      setTimeout(function(){
        try {
          var d = ifr.contentDocument;
          var sw = Math.max(d.documentElement.scrollWidth, d.body.scrollWidth);
          var zoom = sw > px + 1 ? px / sw : 1;
          var css = base + (zoom < 1 ? "body{zoom:" + zoom.toFixed(4) + "}" : "");
          if (zoom < 1) d.body.style.zoom = zoom;
          var h = Math.ceil(Math.max(d.documentElement.scrollHeight, d.body.scrollHeight, d.body.getBoundingClientRect().height * zoom));
          post({type:"PRINT_READY", html: inject(html, css), widthPx: px, heightPx: h, paper: mm + "mm", source: source});
        } catch (e) { log("bon meten fout " + e); }
        finish();
      }, 300);
    };
    document.body.appendChild(ifr);
  }
  window.__kioskRender = function(o){
    o = o || {};
    if (o.html) return render(o.html, o.paper, o.source || "html");
    if (!o.url) return;
    var full = new URL(o.url, location.origin);
    origFetch(full.toString()).then(function(r){ if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); })
      .then(function(html){ render(html, o.paper, "url"); })
      .catch(function(e){ log("bon ophalen mislukt " + e); post({type:"PRINT_FAILED", error:String(e)}); });
  };
  function check(url){
    try {
      var u = String(url), m = re.exec(u);
      if (!m) return;
      var id = decodeURIComponent(m[1]);
      if (busy[id]) return; busy[id] = true;
      setTimeout(function(){ delete busy[id]; }, 5000);
      var full = new URL(/^https?:/.test(u) || u.indexOf("/api/") === 0 ? u : "/api" + (u[0] === "/" ? u : "/" + u), location.origin);
      window.__kioskRender({url: full.toString(), paper: window.__kioskPaper});
    } catch (e) { log("hook fout " + e); }
  }
  var open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url){ check(url); return open.apply(this, arguments); };
  if (window.fetch) {
    var f = window.fetch;
    window.fetch = function(input){ check(input && input.url ? input.url : input); return f.apply(this, arguments); };
  }
  window.print = function(){
    var bon = document.getElementById("bon");
    var html = bon ? "<!DOCTYPE html><html><head>" + document.head.innerHTML + "</head><body>" + bon.outerHTML + "</body></html>"
                   : "<!DOCTYPE html>" + document.documentElement.outerHTML;
    render(html, window.__kioskPaper, "window.print");
  };
})(); true;`;

// ---- On-screen status ---------------------------------------------------
type StatusFn = (msg: string, kind: "info" | "ok" | "error") => void;
let statusFn: StatusFn = () => {};
export function setPrintStatusListener(fn: StatusFn) {
  statusFn = fn;
}
function status(msg: string, kind: "info" | "ok" | "error" = "info") {
  console.log(`[Kiosk] status(${kind}): ${msg}`);
  statusFn(msg, kind);
}

// Runs JS in the kiosk WebView (set by the screen).
let inject: (js: string) => void = () => {};
export function setWebInjector(fn: (js: string) => void) {
  inject = fn;
}
function renderInWeb(opts: { url?: string; html?: string; paper: string }) {
  inject(`window.__kioskPaper=${JSON.stringify(opts.paper)};window.__kioskRender(${JSON.stringify(opts)});true;`);
}

export type PrintResult = { ok: boolean; method: "dialog"; error?: string };

const DEDUPE_MS = 15000; // one dialog per receipt (auto + manual triggers)
const WAIT_FOR_HTML_MS = 9000; // web auto-print fires ~3s after PRINT_RECEIPT
let lastPrint = 0;
let dialogOpen = false;

function paperOf(p: Record<string, unknown>): "58mm" | "80mm" {
  const v = String(p.paper ?? p.paperSize ?? p.paper_size ?? p.paperWidth ?? "");
  return v.includes("80") ? "80mm" : "58mm";
}

function urlOf(p: Record<string, unknown>): string {
  const v = p.url ?? p.printUrl ?? p.print_url ?? p.receiptUrl ?? p.receipt_url;
  return typeof v === "string" && /^https?:\/\/|^\//.test(v) ? v : "";
}

/** PRINT_READY from the WebView: exact receipt HTML + measured size. */
export async function printReady(msg: { html: string; widthPx: number; heightPx: number }): Promise<PrintResult | null> {
  const now = Date.now();
  if (dialogOpen || now - lastPrint < DEDUPE_MS) {
    console.log("[Kiosk] Bon al in printvenster, overslaan");
    return null;
  }
  lastPrint = now;
  dialogOpen = true;
  // expo-print renders HTML into a PDF page of width x height points
  // (default US Letter!). 1 CSS px = 0.75 pt → page exactly as wide as the paper.
  const width = Math.round(msg.widthPx * 0.75);
  const height = Math.max(width, Math.ceil(msg.heightPx * 0.75) + 6);
  try {
    status("Printvenster openen...");
    await Print.printAsync({ html: msg.html, width, height });
    return { ok: true, method: "dialog" };
  } catch (e) {
    status(`Printvenster mislukt: ${String(e)}`, "error");
    return { ok: false, method: "dialog", error: String(e) };
  } finally {
    dialogOpen = false;
  }
}

/**
 * Entry point for every PRINT_RECEIPT message.
 * - url (real kiosk receipt) or html → render + measure in the WebView → printReady.
 * - fields only → wait for the real receipt; otherwise print a simple one.
 */
export async function handleReceipt(p: ReceiptPayload): Promise<PrintResult | null> {
  const rec = p as unknown as Record<string, unknown>;
  const paper = paperOf(rec);
  const url = urlOf(rec);
  if (url || p.html) {
    status("Bon wordt opgemaakt...");
    renderInWeb(url ? { url, paper } : { html: p.html, paper });
    return null;
  }
  const now = Date.now();
  status("Betaling ontvangen, bon wordt opgehaald...");
  await new Promise((r) => setTimeout(r, WAIT_FOR_HTML_MS));
  if (lastPrint >= now - 1000) return null;
  renderInWeb({ html: fieldsHtml(p), paper });
  return null;
}
