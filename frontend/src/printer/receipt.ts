import * as Print from "expo-print";
import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

import { buildEscPos } from "./escpos";
import { getBtPrinter } from "./settings";

/**
 * Receipt printing for the SuriRent kiosk via the KTP Print SDK
 * (local native module modules/ktp-printer, KTPsdk.aar).
 *
 * Sources of a receipt:
 *  1. PRINT_HOOK_JS (injected in the WebView) catches the web kiosk's own
 *     GET /api/payments/{id}/print.html, renders that 58mm HTML off-screen and
 *     extracts its text lines (with size/bold/alignment) → identical content.
 *  2. A PRINT_RECEIPT message from the web app: { lines | text | fields... }.
 *
 * Print flow (native): bindServer → getPrinterState → setPrinterGray(300) →
 * setPrintMode(0) → prnFontSet → printText(list, AidlPrinterListener) → printClose.
 * Without the KTP module (Expo Go / web / other device) → Android print dialog.
 */

type Align = "left" | "center" | "right";
type Font = "small" | "normal" | "large" | "xlarge";

export type ReceiptLine = {
  type?: "text" | "divider" | "feed";
  text?: string;
  align?: Align;
  bold?: boolean;
  font?: Font;
  /** Legacy pixel-ish size from the web app (24 = normal). */
  size?: number;
  /** CSS font-size in px, set by PRINT_HOOK_JS. */
  px?: number;
  lines?: number;
};

export type ReceiptPayload = {
  type: "PRINT_RECEIPT";
  lines?: ReceiptLine[];
  text?: string;
  feed?: number;
  printer?: string;
  paper?: string;
};

export type PrinterKind = "ktp" | "sunmi" | "bluetooth";
export type Paper = "58mm" | "80mm";

type KtpLine = { text: string; size: number; bold: boolean; align: Align };

type KtpNative = {
  FONT_SMALL: number;
  FONT_NORMAL: number;
  FONT_LARGE: number;
  FONT_XLARGE: number;
  bindServer(): Promise<boolean>;
  getPrinterState(): Promise<number>;
  printReceipt(lines: KtpLine[], gray: number, baseFont: number): Promise<boolean>;
  getPairedPrinters(): Promise<{ name: string; address: string }[]>;
  btPrint(address: string, base64: string): Promise<boolean>;
};

type SunmiNative = {
  initPrinter(): Promise<boolean>;
  printTextWithSize(text: string, size: number): Promise<void>;
  lineWrap(lines: number): Promise<void>;
  cutPaper(): Promise<void>;
};

// null in Expo Go, on web and on builds without the module.
const ktp =
  Platform.OS === "android"
    ? requireOptionalNativeModule<KtpNative>("KtpPrinter")
    : null;

export const ktpModule = ktp;

const sunmi =
  Platform.OS === "android"
    ? requireOptionalNativeModule<SunmiNative>("SunmiPrinter")
    : null;

const PRINTER_GRAY = 300;

// Characters per line per printer, paper and font (used for padding/columns).
const COLS: Record<PrinterKind | "dialog", Record<Paper, Record<Font, number>>> = {
  ktp: { "58mm": { small: 42, normal: 32, large: 24, xlarge: 16 }, "80mm": { small: 64, normal: 48, large: 36, xlarge: 24 } },
  sunmi: { "58mm": { small: 38, normal: 32, large: 24, xlarge: 19 }, "80mm": { small: 56, normal: 48, large: 36, xlarge: 28 } },
  bluetooth: { "58mm": { small: 32, normal: 32, large: 32, xlarge: 16 }, "80mm": { small: 48, normal: 48, large: 48, xlarge: 24 } },
  dialog: { "58mm": { small: 42, normal: 32, large: 24, xlarge: 16 }, "80mm": { small: 64, normal: 48, large: 36, xlarge: 24 } },
};
const SUNMI_SIZE: Record<Font, number> = { small: 20, normal: 24, large: 32, xlarge: 40 };
const ESC_SCALE: Record<Font, 0 | 1 | 2> = { small: 0, normal: 0, large: 1, xlarge: 2 };

/** printer: "ktp" | "sunmi" | "bluetooth" (also printerType, printer_type, ...). */
function printerOf(p: Record<string, unknown>): PrinterKind | null {
  const v = String(p.printer ?? p.printerType ?? p.printer_type ?? p.printerKind ?? "").toLowerCase();
  if (v.includes("ktp")) return "ktp";
  if (v.includes("sunmi")) return "sunmi";
  if (v.includes("blue") || v === "bt" || v.includes("escpos") || v.includes("esc/pos")) return "bluetooth";
  return null;
}

/** paper: "58mm" | "80mm" (also paperSize, paper_size, 58, 80). */
function paperOf(p: Record<string, unknown>): Paper | null {
  const v = String(p.paper ?? p.paperSize ?? p.paper_size ?? p.paperWidth ?? p.paper_width ?? "");
  if (v.includes("80")) return "80mm";
  if (v.includes("58")) return "58mm";
  return null;
}

// Last printer/paper sent by the web app; also used for receipts from the print hook.
let prefs: { printer: PrinterKind | null; paper: Paper } = { printer: null, paper: "58mm" };
const AMOUNT_RE = /(SRD|USD|EUR|US\$|€|\$)\s?-?[\d.,]+\d/i;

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
  console.log("[Kiosk] WebView message ontvangen:", raw.length > 2000 ? raw.slice(0, 2000) + "…" : raw);
  const type = String(msg.type ?? msg.action ?? "").toUpperCase();
  if (type !== "PRINT_RECEIPT") return null;

  // Receipt data may be at the top level or nested (data / payload / receipt).
  const nested = [msg.data, msg.payload, msg.receipt]
    .map(decode)
    .find((n) => n && typeof n === "object") as Record<string, unknown> | undefined;
  const payload = { ...msg, ...(nested ?? {}), type: "PRINT_RECEIPT" } as ReceiptPayload;
  const rec = payload as unknown as Record<string, unknown>;
  const printer = printerOf(rec);
  const paper = paperOf(rec);
  if (printer || paper) {
    prefs = { printer: printer ?? prefs.printer, paper: paper ?? prefs.paper };
    console.log("[Kiosk] Printer/papier:", JSON.stringify(prefs));
  }
  console.log("[Kiosk] PRINT_RECEIPT payload:", JSON.stringify(payload).slice(0, 2000));
  return payload;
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
  "type", "action", "data", "payload", "receipt", "lines", "text", "image", "qr", "barcode", "cut", "feed", "source",
  "printer", "printerType", "printer_type", "printerKind", "paper", "paperSize", "paper_size", "paperWidth", "paper_width",
  "paymentId", "payment_id", "paymentID", "id",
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

function paymentIdOf(p: ReceiptPayload): string {
  const r = p as unknown as Record<string, unknown>;
  return fieldText(r.paymentId ?? r.payment_id ?? r.paymentID);
}

function fieldLines(p: ReceiptPayload): ReceiptLine[] {
  const r = p as unknown as Record<string, unknown>;
  const pick = (keys: string[]) => keys.map((k) => fieldText(r[k])).find(Boolean) ?? "";
  const rows: ReceiptLine[] = [];
  for (const f of FIELDS) {
    let value = pick(f.keys);
    if (!value) continue;
    if (f.label === "Bedrag" && r.currency && !value.includes(String(r.currency))) {
      value = `${r.currency} ${value}`;
    }
    rows.push({ text: `${f.label}: ${value}`, ...(f.label === "Bedrag" ? { font: "large" as Font, bold: true } : {}) });
  }
  const desc = fieldText(r.description ?? r.omschrijving);
  if (desc) rows.push({ text: `Omschrijving: ${desc}` });
  // Any extra simple fields the web app sends are printed too.
  for (const [k, v] of Object.entries(r)) {
    if (KNOWN_KEYS.has(k) || v == null || typeof v === "object") continue;
    rows.push({ text: `${k}: ${v}` });
  }
  if (!rows.length) return [];
  const title = fieldText(r.company_name ?? r.companyName ?? r.company ?? r.title ?? r.header);
  const out: ReceiptLine[] = [];
  if (title) out.push({ text: title, align: "center", bold: true, font: "xlarge" });
  out.push({ text: "KWITANTIE", align: "center", bold: true }, { type: "divider" }, ...rows, { type: "divider" });
  out.push({ text: fieldText(r.footer) || "Bedankt voor uw betaling", align: "center" });
  return out;
}

function normalizeLines(p: ReceiptPayload): ReceiptLine[] {
  if (Array.isArray(p.lines)) {
    return (p.lines as unknown[]).map((l) => (typeof l === "string" ? { text: l } : (l as ReceiptLine)));
  }
  const lines = fieldLines(p);
  if (p.text) lines.unshift({ text: p.text });
  return lines;
}

/** Font level of a line: explicit font > CSS px (relative to body text) > legacy size. */
function fontOf(l: ReceiptLine, basePx: number): Font {
  if (l.font) return l.font;
  if (l.px) {
    const r = l.px / basePx;
    return r >= 1.6 ? "xlarge" : r >= 1.2 ? "large" : "normal";
  }
  if (l.size) return l.size >= 36 ? "xlarge" : l.size >= 28 ? "large" : "normal";
  return "normal";
}

/** Build the final text lines: company name + amounts larger, rest normal. */
type PrintLine = { text: string; font: Font; bold: boolean; align: Align };

function toPrintLines(lines: ReceiptLine[], COLS: Record<Font, number>): PrintLine[] {
  const pxs = lines.map((l) => l.px).filter((v): v is number => !!v).sort((a, b) => a - b);
  const basePx = pxs.length ? pxs[Math.floor(pxs.length / 2)] : 10;
  const out: PrintLine[] = [];
  let first = true;
  for (const l of lines) {
    const kind = l.type ?? "text";
    if (kind === "divider") {
      out.push({ text: "-".repeat(COLS.normal), font: "normal", bold: false, align: "left" });
      continue;
    }
    if (kind === "feed") {
      for (let i = 0; i < (l.lines ?? 1); i++) out.push({ text: " ", font: "normal", bold: false, align: "left" });
      continue;
    }
    for (const raw of (l.text ?? "").split("\n")) {
      const row = raw.replace(/[✓✔]/g, "[x]").replace(/[•·]/g, "-").replace(/\s+$/, "");
      if (!row.trim()) continue;
      let font = fontOf(l, basePx);
      let bold = !!l.bold;
      let align: Align = l.align ?? "left";
      if (first) {
        // Company name on top: largest, bold, centered.
        font = "xlarge";
        bold = true;
        align = "center";
        first = false;
      } else if (AMOUNT_RE.test(row) && font === "normal") {
        font = "large";
        bold = true;
      }
      // Two columns (table cells / label + value) → pad to paper width.
      const parts = row.split("\t").map((s) => s.trim()).filter(Boolean);
      let text = parts.join(" ");
      if (parts.length === 2) {
        const gap = COLS[font] - parts[0].length - parts[1].length;
        if (gap < 1 && AMOUNT_RE.test(parts[1])) {
          // Too wide for the large font: label normal, amount large on its own line.
          out.push({ text: parts[0], font: "normal", bold, align: "left" });
          out.push({ text: parts[1], font, bold: true, align: "right" });
          continue;
        }
        text = gap >= 1 ? parts[0] + " ".repeat(gap) + parts[1] : `${parts[0]} ${parts[1]}`;
        align = "left";
      }
      out.push({ text, font, bold, align });
    }
  }
  return out;
}

/**
 * Injected into the WebView. The web kiosk loads its real 58mm receipt from
 * GET /api/payments/{id}/print.html?format=thermal (then iframe.print(), which
 * does nothing in an Android WebView). We catch that request, render the same
 * HTML off-screen and send its visible text lines (with CSS font-size, bold
 * and alignment) to the APK.
 */
export const PRINT_HOOK_JS = `(function(){
  if (window.__kioskPrintHook) return; window.__kioskPrintHook = true;
  var re = /\\/payments\\/([^/?#]+)\\/print\\.html/;
  var busy = {};
  var SKIP = {SCRIPT:1, STYLE:1, NOSCRIPT:1, TEMPLATE:1, SVG:1, svg:1, IMG:1, HEAD:1, TITLE:1, META:1, LINK:1};
  function post(msg){ try { window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(msg)); } catch (e) {} }
  function log(m){ post({type:"KIOSK_LOG", message:String(m)}); }
  function extract(w, d){
    var out = [];
    function isBlock(el){ var s = w.getComputedStyle(el).display; return !/^(inline|inline-block|inline-flex|contents|none)$/.test(s) && el.tagName !== "BR"; }
    function push(el, text){
      var s = w.getComputedStyle(el);
      var bold = parseInt(s.fontWeight, 10) >= 600;
      var ta = s.textAlign, align = ta === "center" ? "center" : (ta === "right" || ta === "end") ? "right" : "left";
      String(text).split("\\n").forEach(function(t){ if (t.trim()) out.push({text: t.trim(), px: parseFloat(s.fontSize) || 0, bold: bold, align: align}); });
    }
    function walk(el){
      if (SKIP[el.tagName]) return;
      var s = w.getComputedStyle(el);
      if (s.display === "none" || s.visibility === "hidden") return;
      if (el.tagName === "HR") { out.push({type:"divider"}); return; }
      if (el.tagName === "TR") {
        var cells = [].map.call(el.children, function(c){ return c.innerText.replace(/\\s+/g, " ").trim(); }).filter(Boolean);
        var first = el.children[0] || el;
        var bold = [].some.call(el.children, function(c){ return parseInt(w.getComputedStyle(c).fontWeight, 10) >= 600; });
        if (cells.length) out.push({text: cells.join("\\t"), px: parseFloat(w.getComputedStyle(first).fontSize) || 0, bold: bold, align: "left"});
        return;
      }
      var kids = [].slice.call(el.children);
      if (!kids.some(isBlock)) { var t = el.innerText; if (t && t.trim()) push(el, t); return; }
      [].forEach.call(el.childNodes, function(n){
        if (n.nodeType === 3) { if (n.textContent.trim()) push(el, n.textContent); }
        else if (n.nodeType === 1) { if (isBlock(n)) walk(n); else if (!SKIP[n.tagName] && n.innerText && n.innerText.trim()) push(n, n.innerText); }
      });
    }
    walk(d.body);
    return out;
  }
  function render(html, id){
    var ifr = document.createElement("iframe");
    ifr.style.cssText = "position:fixed;left:-10000px;top:0;width:58mm;height:2000px;border:0;background:#fff";
    ifr.srcdoc = html;
    var done = false;
    function finish(){ done = true; setTimeout(function(){ ifr.remove(); delete busy[id]; }, 500); }
    setTimeout(function(){ if (!done) { log("render timeout " + id); finish(); } }, 10000);
    ifr.onload = function(){
      try {
        var lines = extract(ifr.contentWindow, ifr.contentDocument);
        if (!done && lines.length) post({type:"PRINT_RECEIPT", data:{paymentId:id, lines:lines}, source:"thermal-html"});
        else log("lege bon " + id);
      } catch (e) { log("bon uitlezen fout " + e); }
      finish();
    };
    document.body.appendChild(ifr);
  }
  function check(url){
    try {
      var u = String(url), m = re.exec(u);
      if (!m) return;
      var id = decodeURIComponent(m[1]);
      if (busy[id]) return; busy[id] = true;
      var full = new URL(/^https?:/.test(u) || u.indexOf("/api/") === 0 ? u : "/api" + (u[0] === "/" ? u : "/" + u), location.origin);
      full.searchParams.set("format", "thermal");
      fetch(full.toString()).then(function(r){ return r.text(); }).then(function(html){ render(html, id); })
        .catch(function(e){ log("bon ophalen mislukt " + e); delete busy[id]; });
    } catch (e) { log("hook fout " + e); }
  }
  var open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url){ check(url); return open.apply(this, arguments); };
  if (window.fetch) {
    var f = window.fetch;
    window.fetch = function(input){ check(input && input.url ? input.url : input); return f.apply(this, arguments); };
  }
})(); true;`;

// ---- On-screen status (so problems are visible on the kiosk) -------------
type StatusFn = (msg: string, kind: "info" | "ok" | "error") => void;
let statusFn: StatusFn = () => {};
export function setPrintStatusListener(fn: StatusFn) {
  statusFn = fn;
}
function status(msg: string, kind: "info" | "ok" | "error" = "info") {
  console.log(`[Kiosk] status(${kind}): ${msg}`);
  statusFn(msg, kind);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what}: geen antwoord na ${ms / 1000}s`)), ms)),
  ]);
}

const DEDUPE_MS = 15000; // same payment printed once (auto + manual triggers)
const WAIT_FOR_ID_MS = 9000; // web auto-print fires ~3s after PRINT_RECEIPT
let lastServerPrint = { id: "", at: 0 };

/**
 * Entry point for every PRINT_RECEIPT message.
 * - From the print hook (paymentId + lines) → print it (deduped).
 * - Otherwise → wait for the web app's own receipt request; only if none
 *   arrives, print the field-based fallback receipt.
 */
export async function handleReceipt(p: ReceiptPayload): Promise<PrintResult | null> {
  const id = paymentIdOf(p);
  const now = Date.now();
  if (id && Array.isArray(p.lines)) {
    if (lastServerPrint.id === id && now - lastServerPrint.at < DEDUPE_MS) {
      console.log("[Kiosk] Bon al geprint, overslaan:", id);
      return null;
    }
    lastServerPrint = { id, at: now };
    status("Bon ontvangen, printen...");
    return printReceipt(p);
  }
  status("Betaling ontvangen, bon wordt opgehaald...");
  await new Promise((r) => setTimeout(r, WAIT_FOR_ID_MS));
  if (lastServerPrint.at >= now - 1000) {
    console.log("[Kiosk] Serverbon al geprint, tekstbon overslaan");
    return null;
  }
  status("Serverbon niet ontvangen, korte bon printen...");
  return printReceipt(p);
}

export type PrintResult = { ok: boolean; method: PrinterKind | "dialog"; error?: string };

let bound: Promise<boolean> | null = null;
function bindKtp(): Promise<boolean> {
  if (!ktp) return Promise.resolve(false);
  if (!bound) {
    bound = withTimeout(ktp.bindServer(), 25000, "bindServer").catch((e) => {
      console.warn("[Kiosk] KTP bindServer fout:", e);
      return false;
    });
    bound.then((ok) => {
      console.log("[Kiosk] KTP bindServer:", ok);
      if (!ok) bound = null; // retry next time
    });
  }
  return bound;
}

// Bind as soon as the app starts so the first receipt prints quickly.
bindKtp();

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const HTML_PX: Record<Font, number> = { small: 10, normal: 12, large: 16, xlarge: 22 };

function toHtml(lines: PrintLine[], paper: Paper): string {
  const body = lines
    .map((l) => `<div style="text-align:${l.align};font-size:${HTML_PX[l.font]}px;font-weight:${l.bold ? 700 : 400};white-space:pre">${esc(l.text)}</div>`)
    .join("");
  return `<html><body style="font-family:monospace;width:${paper};margin:0 auto">${body}</body></html>`;
}

// Space-pad centered/right text (Sunmi API has no alignment).
function padAlign(text: string, align: Align, cols: number) {
  const free = cols - text.length;
  if (align === "left" || free <= 0) return text;
  return " ".repeat(align === "center" ? Math.floor(free / 2) : free) + text;
}

let sunmiReady: Promise<boolean> | null = null;
function initSunmi(): Promise<boolean> {
  if (!sunmi) return Promise.resolve(false);
  if (!sunmiReady) {
    sunmiReady = withTimeout(sunmi.initPrinter().then(Boolean), 4000, "Sunmi init").catch(() => false);
    sunmiReady.then((ok) => {
      if (!ok) sunmiReady = null;
    });
  }
  return sunmiReady;
}

/** Print with one method. Returns "" on success, otherwise the error text. */
async function printWith(kind: PrinterKind, p: ReceiptPayload, paper: Paper): Promise<string> {
  const lines = toPrintLines(normalizeLines(p), COLS[kind][paper]);
  if (!lines.some((l) => l.text.trim())) return "Bon is leeg";
  const feed = p.feed ?? 3;
  try {
    if (kind === "ktp") {
      if (!ktp) return "KTP-printermodule ontbreekt in deze app-build";
      if (!(await bindKtp())) return "KTP printserver niet gevonden (bindServer mislukt)";
      const size: Record<Font, number> = { small: ktp.FONT_SMALL, normal: ktp.FONT_NORMAL, large: ktp.FONT_LARGE, xlarge: ktp.FONT_XLARGE };
      for (let i = 0; i < feed; i++) lines.push({ text: " ", font: "normal", bold: false, align: "left" });
      const items: KtpLine[] = lines.map((l) => ({ text: l.text, size: size[l.font], bold: l.bold, align: l.align }));
      try {
        await withTimeout(ktp.printReceipt(items, PRINTER_GRAY, ktp.FONT_NORMAL), 30000, "printText");
      } catch (e) {
        bound = null;
        throw e;
      }
      return "";
    }
    if (kind === "sunmi") {
      if (!sunmi) return "Sunmi-printer niet aanwezig in deze app-build";
      if (!(await initSunmi())) return "Sunmi-printer niet gevonden";
      const cols = COLS.sunmi[paper];
      for (const l of lines) {
        await sunmi.printTextWithSize(padAlign(l.text, l.align, cols[l.font]) + "\n", SUNMI_SIZE[l.font]);
      }
      await sunmi.lineWrap(feed);
      await sunmi.cutPaper().catch(() => {});
      return "";
    }
    // Bluetooth ESC/POS
    if (!ktp) return "Bluetooth-printmodule ontbreekt in deze app-build";
    const bt = await getBtPrinter();
    if (!bt) return "Geen Bluetooth-printer gekozen (Beheermodus → Bluetooth-printer)";
    const data = buildEscPos(lines.map((l) => ({ text: l.text, align: l.align, bold: l.bold, scale: ESC_SCALE[l.font] })));
    await withTimeout(ktp.btPrint(bt.address, data), 20000, "Bluetooth-printer");
    return "";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const LABEL: Record<PrinterKind, string> = { ktp: "KTP", sunmi: "Sunmi", bluetooth: "Bluetooth" };

export async function printReceipt(p: ReceiptPayload): Promise<PrintResult> {
  const rec = p as unknown as Record<string, unknown>;
  const chosen = printerOf(rec) ?? prefs.printer;
  const paper = paperOf(rec) ?? prefs.paper;

  // Chosen printer, or automatic: KTP → Sunmi → Bluetooth.
  const order: PrinterKind[] = chosen ? [chosen] : ["ktp", "sunmi", "bluetooth"];
  const errors: string[] = [];
  for (const kind of order) {
    if (!chosen && kind === "ktp" && !ktp) continue;
    if (!chosen && kind === "sunmi" && !sunmi) continue;
    if (!chosen && kind === "bluetooth" && !(await getBtPrinter())) continue;
    status(`Printen via ${LABEL[kind]} (${paper})...`);
    const err = await printWith(kind, p, paper);
    if (!err) {
      status(`Bon geprint (${LABEL[kind]}, ${paper})`, "ok");
      return { ok: true, method: kind };
    }
    console.warn(`[Kiosk] ${LABEL[kind]} printfout:`, err);
    errors.push(`${LABEL[kind]}: ${err}`);
  }

  const error = errors.join(" | ") || "Geen printer gevonden";
  status(`Printfout: ${error}. Printvenster wordt geopend...`, "error");
  // Never leave the user without a receipt: fall back to the Android print dialog.
  try {
    await Print.printAsync({ html: toHtml(toPrintLines(normalizeLines(p), COLS.dialog[paper]), paper) });
    return { ok: true, method: "dialog", error };
  } catch (e) {
    status(`Printvenster mislukt: ${String(e)}`, "error");
    return { ok: false, method: "dialog", error: `${error}; ${String(e)}` };
  }
}
