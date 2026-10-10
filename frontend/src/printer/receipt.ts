import * as Print from "expo-print";
import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

/**
 * Receipt printing for the SuriRent kiosk.
 *
 * The web kiosk posts a PRINT_RECEIPT message via
 * window.ReactNativeWebView.postMessage(JSON.stringify({...})).
 * On a Sunmi V3 the receipt goes straight to the built-in thermal printer
 * (no dialog). On any other device we fall back to the Android print dialog.
 *
 * Supported payloads (all may be combined):
 *  { type: "PRINT_RECEIPT", lines: [{ text, align, bold, size }, { type: "qr", data }, ...], qr, barcode, cut }
 *  { type: "PRINT_RECEIPT", text: "full receipt as plain text" }
 *  { type: "PRINT_RECEIPT", image: "data:image/png;base64,..." }
 */

type Align = "left" | "center" | "right";

export type ReceiptLine = {
  type?: "text" | "qr" | "barcode" | "image" | "divider" | "feed";
  text?: string;
  data?: string;
  align?: Align;
  bold?: boolean;
  size?: number;
  lines?: number;
};

export type ReceiptPayload = {
  type: "PRINT_RECEIPT";
  lines?: ReceiptLine[];
  text?: string;
  image?: string;
  qr?: string;
  barcode?: string;
  cut?: boolean;
  feed?: number;
};

type SunmiNative = {
  initPrinter(): Promise<boolean>;
  printText(text: string): Promise<void>;
  printTextWithSize(text: string, size: number): Promise<void>;
  lineWrap(lines: number): Promise<void>;
  cutPaper(): Promise<void>;
  printBarcode(data: string): Promise<void>;
  printQRCode(data: string): Promise<void>;
  printImageBase64(base64: string): Promise<void>;
};

// null in Expo Go, on web and on builds without the module.
const sunmi =
  Platform.OS === "android"
    ? requireOptionalNativeModule<SunmiNative>("SunmiPrinter")
    : null;

const DEFAULT_SIZE = 24;
const PAPER_DOTS = 384; // Sunmi V3: 58mm paper = 384 dots
const INIT_TIMEOUT_MS = 4000;

let sunmiReady: Promise<boolean> | null = null;

function initSunmi(): Promise<boolean> {
  if (!sunmi) return Promise.resolve(false);
  if (!sunmiReady) {
    sunmiReady = Promise.race([
      sunmi.initPrinter().then(Boolean),
      new Promise<boolean>((r) => setTimeout(() => r(false), INIT_TIMEOUT_MS)),
    ]).catch(() => false);
    // Allow a retry later if this attempt failed.
    sunmiReady.then((ok) => {
      if (!ok) sunmiReady = null;
    });
  }
  return sunmiReady;
}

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
  console.log("[Kiosk] WebView message ontvangen:", raw);
  const msg = decode(raw) as Record<string, unknown> | null;
  if (!msg || typeof msg !== "object") return null;
  const type = String(msg.type ?? msg.action ?? "").toUpperCase();
  if (type !== "PRINT_RECEIPT") return null;

  // Receipt data may be at the top level or nested (data / payload / receipt).
  const nested = [msg.data, msg.payload, msg.receipt]
    .map(decode)
    .find((n) => n && typeof n === "object") as Record<string, unknown> | undefined;
  const payload = { ...msg, ...(nested ?? {}), type: "PRINT_RECEIPT" } as ReceiptPayload;
  console.log("[Kiosk] PRINT_RECEIPT payload:", JSON.stringify(payload));
  return payload;
}

const stripDataUri = (s: string) => s.replace(/^data:image\/\w+;base64,/, "");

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
  "type", "action", "data", "payload", "receipt", "lines", "text", "image", "qr", "barcode", "cut", "feed",
  "paymentId", "payment_id", "paymentID", "id",
  "title", "company", "companyName", "header", "footer", "currency", "description", "omschrijving",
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
    if (f.label === "Bedrag" && r.currency && !value.includes(String(r.currency))) {
      value = `${r.currency} ${value}`;
    }
    rows.push({ text: `${f.label}: ${value}` });
  }
  const desc = fieldText(r.description ?? r.omschrijving);
  if (desc) rows.push({ text: `Omschrijving: ${desc}` });
  // Any extra simple fields the web app sends are printed too.
  for (const [k, v] of Object.entries(r)) {
    if (KNOWN_KEYS.has(k) || v == null || typeof v === "object") continue;
    rows.push({ text: `${k}: ${v}` });
  }
  if (!rows.length) return [];
  const title = fieldText(r.title ?? r.company ?? r.companyName ?? r.header) || "SuriRent";
  const out: ReceiptLine[] = [
    { text: title, align: "center", bold: true, size: 32 },
    { text: "KWITANTIE", align: "center", bold: true },
    { type: "divider" },
    ...rows,
    { type: "divider" },
  ];
  const footer = fieldText(r.footer);
  out.push({ text: footer || "Bedankt voor uw betaling", align: "center" });
  return out;
}

function normalizeLines(p: ReceiptPayload): ReceiptLine[] {
  const lines: ReceiptLine[] = [];
  if (p.image) lines.push({ type: "image", data: p.image });
  if (p.text) lines.push({ type: "text", text: p.text });
  if (Array.isArray(p.lines)) {
    for (const l of p.lines as unknown[]) {
      lines.push(typeof l === "string" ? { text: l } : (l as ReceiptLine));
    }
  } else {
    lines.push(...fieldLines(p));
  }
  if (p.barcode) lines.push({ type: "barcode", data: p.barcode });
  if (p.qr) lines.push({ type: "qr", data: p.qr });
  return lines;
}

// Library has no alignment API, so align by padding with spaces.
function alignText(text: string, align: Align | undefined, size: number) {
  if (!align || align === "left") return text;
  const cols = Math.floor(PAPER_DOTS / (size / 2));
  return text
    .split("\n")
    .map((row) => {
      const free = cols - row.length;
      if (free <= 0) return row;
      const pad = align === "center" ? Math.floor(free / 2) : free;
      return " ".repeat(pad) + row;
    })
    .join("\n");
}

async function printOnSunmi(p: ReceiptPayload, mod: SunmiNative) {
  for (const line of normalizeLines(p)) {
    const kind = line.type ?? "text";
    if (kind === "text") {
      const size = line.size ?? DEFAULT_SIZE;
      const text = alignText(line.text ?? "", line.align, size);
      await mod.printTextWithSize(text.endsWith("\n") ? text : text + "\n", size);
    } else if (kind === "qr" && line.data) {
      await mod.printQRCode(line.data);
    } else if (kind === "barcode" && line.data) {
      await mod.printBarcode(line.data);
    } else if (kind === "image" && line.data) {
      await mod.printImageBase64(stripDataUri(line.data));
    } else if (kind === "divider") {
      await mod.printTextWithSize("-".repeat(32) + "\n", DEFAULT_SIZE);
    } else if (kind === "feed") {
      await mod.lineWrap(line.lines ?? 1);
    }
  }
  await mod.lineWrap(p.feed ?? 3);
  if (p.cut !== false) await mod.cutPaper();
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function toHtml(p: ReceiptPayload): string {
  const body = normalizeLines(p)
    .map((l) => {
      const kind = l.type ?? "text";
      const align = l.align ?? (kind === "text" ? "left" : "center");
      const style = `text-align:${align};`;
      if (kind === "text") {
        const size = Math.round(((l.size ?? DEFAULT_SIZE) / DEFAULT_SIZE) * 12);
        return `<div style="${style}font-size:${size}px;font-weight:${l.bold ? 700 : 400};white-space:pre-wrap">${esc(l.text ?? "")}</div>`;
      }
      if (kind === "image" && l.data) {
        const src = l.data.startsWith("data:") ? l.data : `data:image/png;base64,${l.data}`;
        return `<div style="${style}"><img src="${src}" style="max-width:100%"/></div>`;
      }
      if (kind === "qr" && l.data) {
        const src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(l.data)}`;
        return `<div style="${style}"><img src="${src}"/></div>`;
      }
      if (kind === "barcode" && l.data) return `<div style="${style}">${esc(l.data)}</div>`;
      if (kind === "divider") return `<hr style="border:0;border-top:1px dashed #000"/>`;
      if (kind === "feed") return `<br/>`.repeat(l.lines ?? 1);
      return "";
    })
    .join("");
  return `<html><body style="font-family:monospace;width:58mm;margin:0 auto">${body}</body></html>`;
}

export type PrintResult = { ok: boolean; method: "sunmi" | "dialog"; error?: string };

function paymentIdOf(p: ReceiptPayload): string {
  const r = p as unknown as Record<string, unknown>;
  return fieldText(r.paymentId ?? r.payment_id ?? r.paymentID);
}

/**
 * The web kiosk prints its real 58mm receipt from
 * GET /api/payments/{id}/print.html?format=thermal (then iframe.print(), which
 * does nothing in an Android WebView). This script, injected into the
 * WebView, catches that request, renders the same thermal HTML off-screen
 * with html2canvas at 384px (58mm @ 203dpi) and sends the PNG to the APK.
 */
export const PRINT_HOOK_JS = `(function(){
  if (window.__kioskPrintHook) return; window.__kioskPrintHook = true;
  var re = /\\/payments\\/([^/?#]+)\\/print\\.html/;
  var H2C = "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js";
  var DOTS = 384;
  var busy = {};
  function post(msg){ try { window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(msg)); } catch (e) {} }
  function log(m){ post({type:"KIOSK_LOG", message:String(m)}); }
  function render(html, id){
    var ifr = document.createElement("iframe");
    ifr.style.cssText = "position:fixed;left:-10000px;top:0;width:58mm;height:10px;border:0;background:#fff";
    var tag = '<script src="' + H2C + '"><\\/script>';
    ifr.srcdoc = /<\\/head>/i.test(html) ? html.replace(/<\\/head>/i, tag + "</head>") : tag + html;
    var done = false;
    function finish(){ done = true; setTimeout(function(){ ifr.remove(); delete busy[id]; }, 500); }
    setTimeout(function(){ if (!done) { log("render timeout " + id); finish(); } }, 10000);
    ifr.onload = function(){
      var tries = 0;
      (function wait(){
        var w = ifr.contentWindow, d = ifr.contentDocument;
        if (!w || !w.html2canvas) { if (++tries < 80) return setTimeout(wait, 100); log("html2canvas niet geladen"); return finish(); }
        var width = Math.max(d.documentElement.scrollWidth, d.body.scrollWidth) || 219;
        var height = Math.max(d.body.scrollHeight, d.body.offsetHeight) || 10;
        ifr.style.height = height + "px";
        w.html2canvas(d.body, {scale: DOTS / width, backgroundColor: "#ffffff", width: width, height: height, windowWidth: width, windowHeight: height, useCORS: true, logging: false})
          .then(function(c){ if (done) return; post({type:"PRINT_RECEIPT", data:{paymentId:id, image:c.toDataURL("image/png")}, source:"thermal-html"}); finish(); })
          .catch(function(e){ log("html2canvas fout " + e); finish(); });
      })();
    };
    document.body.appendChild(ifr);
  }
  function check(url){
    try {
      var u = String(url), m = re.exec(u);
      if (!m) return;
      var id = decodeURIComponent(m[1]);
      if (busy[id]) return; busy[id] = true;
      var full = new URL(u.indexOf("/api/") === 0 || /^https?:/.test(u) ? u : "/api" + (u[0] === "/" ? u : "/" + u), location.origin);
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

const DEDUPE_MS = 15000; // same payment printed once (auto + manual triggers)
const WAIT_FOR_ID_MS = 15000; // web auto-print fires ~3s later + render time
let lastServerPrint = { id: "", at: 0 };

/**
 * Entry point for every PRINT_RECEIPT message.
 * - With a paymentId → print the server receipt (deduped).
 * - Without → wait briefly for the web app's own print request; only if none
 *   arrives, print the field-based fallback receipt.
 */
export async function handleReceipt(p: ReceiptPayload): Promise<PrintResult | null> {
  const id = paymentIdOf(p);
  const now = Date.now();
  // Rendered thermal receipt from the web hook (identical to the browser bon).
  if (id && p.image) {
    if (lastServerPrint.id === id && now - lastServerPrint.at < DEDUPE_MS) {
      console.log("[Kiosk] Bon al geprint, overslaan:", id);
      return null;
    }
    lastServerPrint = { id, at: now };
    return printReceipt(p);
  }
  await new Promise((r) => setTimeout(r, WAIT_FOR_ID_MS));
  if (lastServerPrint.at >= now - 1000) {
    console.log("[Kiosk] Serverbon al geprint, tekstbon overslaan");
    return null;
  }
  return printReceipt(p);
}

export async function printReceipt(p: ReceiptPayload): Promise<PrintResult> {
  if (sunmi && (await initSunmi())) {
    try {
      await printOnSunmi(p, sunmi);
      return { ok: true, method: "sunmi" };
    } catch (e) {
      sunmiReady = null;
      return { ok: false, method: "sunmi", error: String(e) };
    }
  }
  try {
    await Print.printAsync({ html: toHtml(p) });
    return { ok: true, method: "dialog" };
  } catch (e) {
    return { ok: false, method: "dialog", error: String(e) };
  }
}
