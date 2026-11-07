import * as Print from "expo-print";
import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

import { bt, getBtPrinter, printOnBt, wrapLines } from "@/src/printer/bluetooth";
import { learnWsUrl, serviceHandlesWebSocket, syncServiceConfig } from "@/src/printer/printService";
import { storage } from "@/src/utils/storage";

// KingTop KT-V520 built-in printer (modules/ktp-printer, KTPsdk.aar).
type KtpLine = { text: string; size: number; bold: boolean; align: "left" | "center" | "right" };
type KtpNative = {
  FONT_NORMAL: number; // 8
  FONT_LARGE: number; // 16
  bindServer(): Promise<boolean>;
  printReceipt(lines: KtpLine[], gray: number, fontPx: number): Promise<boolean>;
  paperStatus(): Promise<string>; // "ok" | "empty" | "" (other printer state)
  diagnose(): Promise<Record<string, unknown>>;
  getLogs(): Promise<string[]>;
  clearLogs(): Promise<void>;
};
const ktp = Platform.OS === "android" ? requireOptionalNativeModule<KtpNative>("KtpPrinter") : null;
const KTP_GRAY = 500; // print density 50-500

// ---- Print log (JS side; native log via ktp.getLogs) -----------------------
const jsLogs: string[] = [];
export function plog(msg: string) {
  const t = new Date().toTimeString().slice(0, 8);
  console.log("[Kiosk]", msg);
  jsLogs.push(`${t} ${msg}`);
  if (jsLogs.length > 300) jsLogs.shift();
}
plog(`App gestart, KtpPrinter module ${ktp ? "aanwezig" : "ONTBREEKT"} (${Platform.OS})`);

/** All print logs: app (JS) + native KT-V520 module. */
export async function getPrintLogs(): Promise<string> {
  const native = ktp ? await ktp.getLogs().catch((e) => [`getLogs fout: ${e}`]) : ["(geen native module)"];
  const btLogs = bt ? await bt.getLogs().catch((e) => [`getLogs fout: ${e}`]) : ["(geen native module)"];
  return ["== APP ==", ...jsLogs, "", "== KT-V520 NATIVE ==", ...native, "", "== BLUETOOTH ==", ...btLogs].join("\n");
}
export async function clearPrintLogs() {
  jsLogs.length = 0;
  await ktp?.clearLogs();
  await bt?.clearLogs();
}
export async function diagnosePrinter(): Promise<string> {
  if (!ktp) return "KtpPrinter module ontbreekt in deze build";
  const bound = await bindKtp();
  const d = await ktp.diagnose().catch((e) => ({ fout: String(e) }));
  return [`Verbonden: ${bound ? "ja" : "nee"}`, ...Object.entries(d).map(([k, v]) =>
    `${k}: ${Array.isArray(v) ? "\n  " + (v.length ? v.join("\n  ") : "-") : String(v)}`)].join("\n");
}

// ---- Print method + text size (stored, chosen in the admin panel) --------
// "printer": KT-V520 directly (label interface), "dialog": Android print dialog.
export type PrintMethod = "printer" | "dialog";
const METHOD_KEY = "ktp_print_method_v3";
let printMethod: PrintMethod = "printer";
storage.getItem<string>(METHOD_KEY, "printer").then((m) => {
  if (m === "printer" || m === "dialog") printMethod = m;
  plog(`Printmethode: ${printMethod}`);
  syncServiceConfig({ method: printMethod });
});
export const getPrintMethod = () => printMethod;
export async function setPrintMethod(m: PrintMethod) {
  printMethod = m;
  plog(`Printmethode gewijzigd naar: ${m}`);
  syncServiceConfig({ method: m });
  await storage.setItem(METHOD_KEY, m);
}

// 0 = printer's own font (prnStr), else text height in dots
// (bitmap print, 58mm = 384 dots wide).
export const TEXT_SIZES = [
  { px: 0, label: "Normaal" },
  { px: 30, label: "Groot" },
] as const;
const SIZE_KEY = "ktp_text_size";
let textSizePx = 0;
storage.getItem<number>(SIZE_KEY, 0).then((n) => {
  if (typeof n === "number" && TEXT_SIZES.some((s) => s.px === n)) textSizePx = n;
  plog(`Tekstgrootte: ${textSizePx || "normaal"}`);
  syncServiceConfig({ textSizePx });
});
export const getTextSize = () => textSizePx;
export async function setTextSize(px: number) {
  textSizePx = px;
  plog(`Tekstgrootte gewijzigd naar: ${px || "normaal"}`);
  syncServiceConfig({ textSizePx: px });
  await storage.setItem(SIZE_KEY, px);
}
// KT-V520 "Normaal": the whole receipt as a bitmap with small text at 24px
// (a bit larger than the printer font); "Groot" uses its own px.
// Height factor of BETAALD / Nog openstaand (same values as KtpPrinterModule.printLabel).
const NORMAL_PX = 24;
const KASBON_PX = 30; // = TEXT_SIZES "Groot": kasbonnen (template "lines") always print at this size
const medScale = (px: number) => (px ? 1.3 : 26 / NORMAL_PX);
// Characters per line: monospace glyph ≈ 0.6 × text height.
const colsFor = (px: number) => Math.floor(384 / ((px || NORMAL_PX) * 0.6));

/**
 * Receipt printing for the SuriRent kiosk APK.
 *
 * Every receipt opens the Android system print dialog (expo-print), so the
 * user picks the printer. The receipt HTML comes from (in order of preference):
 *  1. PRINT_HOOK_JS catching the web kiosk's own receipt request
 *     GET /api/payments/{id}/print.html → exact same receipt as the browser.
 *  2. window.print() called by the web app → the current page (its
 *     @media print CSS applies).
 *  3. A PRINT_RECEIPT message with fields → the 26-line kiosk receipt
 *     (receiptHtml), which takes priority over url/html.
 */

export type ReceiptPayload = {
  type: "PRINT_RECEIPT";
  html?: string;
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
    plog(`web: ${msg.message}`);
    return null;
  }
  if (msg.type === "PRINT_READY") {
    plog(`PRINT_READY ${msg.source} ${msg.widthPx}x${msg.heightPx}`);
    printReady(msg as unknown as { html: string; widthPx: number; heightPx: number });
    return null;
  }
  if (msg.type === "KIOSK_WS") {
    learnWsUrl(String(msg.url ?? ""), msg.confirmed === true);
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

// Receipt fields from PRINT_RECEIPT, with accepted key aliases.
const F = {
  bedrijfsnaam: ["bedrijfsnaam", "company_name", "companyName", "company", "verhuurder", "landlord_name", "landlordName"],
  adres: ["adres", "address", "bedrijfsadres", "landlord_address", "landlordAddress", "company_address"],
  telefoon: ["telefoon", "tel", "phone", "telephone", "landlord_phone", "landlordPhone", "company_phone"],
  kwitantie: ["kwitantie", "kwitantienummer", "kwitantie_nummer", "kwitantieNummer", "receiptNumber", "receipt_number", "receiptNo", "nummer"],
  datum: ["datum", "date", "paymentDate", "payment_date", "paidAt", "paid_at"],
  naam: ["naam", "huurder", "name", "tenant", "tenantName", "tenant_name", "klant", "customer", "customerName"],
  appartement: ["appartement", "apartment", "apartmentName", "apartment_name", "unit", "unitName", "kamer"],
  vestiging: ["vestiging", "branch", "branchName", "branch_name", "locatie", "location"],
  omschrijving: ["omschrijving", "description", "beschrijving"],
  bedrag: ["bedrag", "amount", "betaald", "amountPaid", "amount_paid", "total", "totaal"],
  methode: ["methode", "betaalwijze", "betaalmethode", "method", "paymentMethod", "payment_method"],
  openstaand: ["openstaand", "outstanding", "remaining", "balance", "saldo", "open"],
  opmerking: ["opmerking", "note", "notes", "remark", "comment"],
  // Which month(s) are still open, e.g. "Oktober 2026" or ["Oktober 2026", "November 2026"].
  openstaandPeriode: ["openstaand_periode", "openstaandPeriode", "openstaande_maanden", "openstaandeMaanden", "openstaand_maanden", "openstaandMaanden", "openstaand_maand", "outstanding_months", "outstandingMonths", "outstanding_period", "outstandingPeriod", "open_maanden", "openMaanden", "achterstand_maanden"],
  huurderTelefoon: ["huurder_telefoon", "huurderTelefoon", "telefoon_huurder", "telefoonHuurder", "tenant_phone", "tenantPhone", "klant_telefoon", "customer_phone", "customerPhone", "huurder_tel", "mobiel"],
  medewerker: ["medewerker", "kiosk_medewerker", "kioskMedewerker", "medewerker_naam", "medewerkerNaam", "employee", "employee_name", "employeeName", "cashier", "kassier", "ontvangen_door", "ontvangenDoor", "user_name", "userName"],
} as const;

function fieldText(v: unknown): string {
  if (v == null || v === "") return "";
  if (Array.isArray(v)) return v.map(fieldText).filter(Boolean).join(", ");
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return String(o.name ?? o.naam ?? o.number ?? o.label ?? "");
  }
  return String(v).trim();
}

function pick(r: Record<string, unknown>, keys: readonly string[]): string {
  for (const k of keys) {
    const v = fieldText(r[k]);
    if (v) return v;
  }
  return "";
}

/** True when the message carries receipt fields (not only a url/html). */
function hasFields(p: ReceiptPayload): boolean {
  const r = p as unknown as Record<string, unknown>;
  return r.template === "lines" || !!(pick(r, F.kwitantie) || pick(r, F.naam) || pick(r, F.bedrag));
}

/**
 * template: "lines" → the webapp sends the receipt line by line (kasbon, financial receipt):
 * [{ text, align: "left"|"center"|"right", bold, size: "large"|"normal" }]. Printed as-is,
 * without the payment template.
 */
function templateLines(p: ReceiptPayload): KtpLine[] | null {
  const r = p as unknown as Record<string, unknown>;
  if (r.template !== "lines") return null;
  const normalMode = r.size_mode === "normal";
  const raw = decode(r.lines);
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => {
    const o = (x && typeof x === "object" ? x : { text: x }) as Record<string, unknown>;
    const align = o.align === "center" || o.align === "right" ? o.align : "left";
    // size_mode "normal": large → L, medium → M, small → S. Without size_mode only "large" counts (kasbon/borgbon unchanged).
    const size = o.size === "large" ? 16 : normalMode && o.size === "medium" ? 12 : normalMode && o.size === "small" ? 10 : 8;
    return { text: String(o.text ?? ""), align, bold: o.bold === true || size === 12, size };
  });
}

/** template "lines" with size_mode "normal": print at Normaal instead of Groot. */
const linesNormal = (p: ReceiptPayload) => (p as unknown as Record<string, unknown>).size_mode === "normal";

/** Print-dialog HTML for template "lines". */
function linesHtml(lines: KtpLine[]): string {
  const body = lines
    .map((l) => {
      const cls = [l.align === "center" ? "c" : l.align === "right" ? "r" : "", l.bold ? "b" : "", l.size === 16 ? "big" : l.size === 12 ? "mid" : l.size === 10 ? "sub" : ""].join(" ");
      return `<div class="${cls}">${esc(l.text) || "&nbsp;"}</div>`;
    })
    .join("\n");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
* { box-sizing: border-box; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html, body { margin: 0; background: #fff; }
body { padding: 1.5mm 1.5mm 3mm; font-family: "DejaVu Sans Mono", "Courier New", monospace; font-size: 8pt; line-height: 1.3; }
div { white-space: pre-wrap; word-break: break-word; }
.c { text-align: center; } .r { text-align: right; } .b { font-weight: 700; } .big { font-size: 12pt; font-weight: 700; } .mid { font-size: 10pt; font-weight: 700; } .sub { font-size: 9.5pt; }
</style></head><body>
${body}
</body></html>`;
}

const FEED: KtpLine[] = [" ", " ", " "].map((text) => ({ text, size: 8, bold: false, align: "left" }));

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The 26-line kiosk receipt: plain text lines, font size 8pt, left aligned,
 * pure black. Rendered at paper width and printed via the system dialog.
 */
export function receiptHtml(p: ReceiptPayload): string {
  const r = p as unknown as Record<string, unknown>;
  const v = (k: keyof typeof F) => esc(pick(r, F[k]) || "-");
  // Appartement and address (vestiging) each on their own line.
  const unit = [pick(r, F.appartement), pick(r, F.vestiging)].filter(Boolean);
  if (!unit.length) unit.push("-");
  const periode = pick(r, F.openstaandPeriode);
  const dash = '<div class="dash"></div>';
  const c = (t: string, cls = "") => `<div class="c ${cls}">${t}</div>`;
  const l = (t: string) => `<div class="l">${t}</div>`;
  const lr = (label: string, value: string, cls = "") =>
    `<div class="lr ${cls}"><span>${label}</span><span class="v">${value}</span></div>`;
  const nr = v("kwitantie");
  const body = [
    ...splitName(pick(r, F.bedrijfsnaam) || "-").map((t) => c(esc(t), "b")), // 1 (first word / rest)
    c(v("adres"), "sub"), // 2
    c(`TEL: ${v("telefoon")}`, "sub"), // 3
    dash, // 4
    c("KWITANTIE", "sub"), // 5
    dash, // 6
    lr("NR.", nr), // 7
    lr("DATUM", v("datum")), // 8
    dash, // 9
    l("HUURDER:"), // 10
    l(v("naam")), // 11
    ...unit.map((u) => l(esc(u))), // 12
    l(`TEL: ${v("huurderTelefoon")}`), // huurder telefoon
    dash, // 13
    l("OMSCHRIJVING:"), // 14
    l(v("omschrijving")), // 15
    dash, // 16
    lr("BETAALD", v("bedrag"), "mid"), // 17
    lr("BETAALWIJZE", v("methode")), // 18
    lr("MEDEWERKER", v("medewerker")), // kiosk medewerker
    dash, // 19
    lr("Nog openstaand:", v("openstaand"), "mid"), // 20
    ...(periode ? [l(`Maand(en): ${esc(periode)}`)] : []),
    dash, // 21
    l("OPMERKING:"), // 22
    l(v("opmerking")), // 23
    dash, // 24
    c("Bedankt voor uw betaling"), // 25
    c(`- ${nr} -`), // 26
  ].join("\n");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
* { box-sizing: border-box; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html, body { margin: 0; background: #fff; }
body { padding: 1.5mm 1.5mm 3mm; font-family: "DejaVu Sans Mono", "Courier New", monospace; font-size: 8.5pt; line-height: 1.3; text-align: left; }
div { white-space: pre-wrap; word-break: break-word; }
.c { text-align: center; }
.b { font-weight: 700; font-size: 11pt; }
.sub { font-size: 9.5pt; }
.dash { border-top: 1px dashed #000; margin: 3px 0; height: 0; }
.lr { display: flex; justify-content: space-between; gap: 6px; }
.lr .v { text-align: right; }
.mid { font-size: 10pt; font-weight: 700; }
</style></head><body>
${body}
</body></html>`;
}

/** Company name on two lines: first word, then the rest. */
function splitName(name: string): string[] {
  const t = name.trim();
  const i = t.indexOf(" ");
  return i > 0 ? [t.slice(0, i), t.slice(i + 1).trim()] : [t];
}

/** The same 26-line receipt as text lines (KT-V520 + Bluetooth ESC/POS). */
// medCols: characters per line for the bold, slightly larger lines (Betaald / Nog openstaand).
function receiptLines(p: ReceiptPayload, cols: number, medCols = cols): KtpLine[] {
  const N = 8; // = KtpPrinter.FONT_NORMAL
  const S = 10; // sub: address, phone, KWITANTIE (a bit larger than normal, smaller than the name)
  const M = 12; // medium: bold + slightly larger (KT-V520 bitmap, Bluetooth double height)
  const L = 16; // = KtpPrinter.FONT_LARGE (Bluetooth: double size), company name only
  const r = p as unknown as Record<string, unknown>;
  const v = (k: keyof typeof F) => pick(r, F[k]) || "-";
  // Appartement and address (vestiging) each on their own line.
  const unit = [pick(r, F.appartement), pick(r, F.vestiging)].filter(Boolean);
  if (!unit.length) unit.push("-");
  const periode = pick(r, F.openstaandPeriode);
  const line = (text: string, align: KtpLine["align"] = "left", bold = false, size = N): KtpLine => ({ text, size, bold, align });
  const dash = line("-".repeat(cols));
  // Label left + value right on one line (value on its own line if too long).
  const lr = (label: string, value: string): KtpLine[] => {
    const gap = cols - label.length - value.length;
    if (gap >= 1) return [line(label + " ".repeat(gap) + value)];
    return [line(label), line(value, "right")];
  };
  // Label + value, both left aligned (value on the next line if it doesn't fit).
  const ll = (label: string, value: string): KtpLine[] =>
    label.length + 1 + value.length <= cols ? [line(`${label} ${value}`)] : [line(label), line(value)];
  // Same, bold and slightly larger.
  const llMed = (label: string, value: string): KtpLine[] =>
    label.length + 1 + value.length <= medCols
      ? [line(`${label} ${value}`, "left", true, M)]
      : [line(label, "left", true, M), line(value, "left", true, M)];
  const nr = v("kwitantie");
  return [
    ...splitName(v("bedrijfsnaam")).map((t) => line(t, "center", true, L)), // 1 (first word / rest)
    line(v("adres"), "center", false, S), // 2
    line(`TEL: ${v("telefoon")}`, "center", false, S), // 3
    dash, // 4
    line("KWITANTIE", "center", false, S), // 5
    dash, // 6
    ...lr("NR.", nr), // 7
    ...lr("DATUM", v("datum")), // 8
    dash, // 9
    line("HUURDER:"), // 10
    line(v("naam")), // 11
    ...unit.map((u) => line(u)), // 12
    line(`TEL: ${v("huurderTelefoon")}`), // huurder telefoon
    dash, // 13
    line("OMSCHRIJVING:"), // 14
    line(v("omschrijving")), // 15
    dash, // 16
    ...llMed("BETAALD:", v("bedrag")), // 17
    ...lr("BETAALWIJZE", v("methode")), // 18
    line("Ontvangen door:"), // kiosk medewerker
    line(v("medewerker")),
    dash, // 19
    ...llMed("Nog openstaand:", v("openstaand")), // 20
    ...(periode ? [line(`Maand(en): ${periode}`)] : []),
    dash, // 21
    line("OPMERKING:"), // 22
    line(v("opmerking")), // 23
    dash, // 24
    line("Bedankt voor uw betaling", "center"), // 25
    line(`- ${nr} -`, "center"), // 26
    line(" "),
    line(" "),
    line(" "),
  ];
}

let ktpBound: Promise<boolean> | null = null;
function bindKtp(): Promise<boolean> {
  if (!ktp) return Promise.resolve(false);
  if (!ktpBound) {
    plog("KT-V520 bindServer...");
    ktpBound = withTimeout(ktp.bindServer(), 25000, "bindServer").catch((e) => {
      plog(`KT-V520 bindServer fout: ${e}`);
      return false;
    });
    ktpBound.then((ok) => {
      plog(`KT-V520 bindServer: ${ok ? "verbonden" : "NIET verbonden"}`);
      if (!ok) ktpBound = null; // retry next time
    });
  }
  return ktpBound;
}
// Connect at app start so the first receipt prints quickly.
bindKtp();

// ---- Paper status → webapp: window.onKtpPaperStatus('ok' | 'low' | 'empty') ----
// The KTPsdk only reports NORMAL / NOPAPER (no "near end"), so in practice "ok" or "empty".
const PAPER_POLL_MS = 30000;
let ktpPrinting = false;
let paperStatus = "";

function sendPaperStatus() {
  if (!paperStatus) return;
  inject(`if(typeof window.onKtpPaperStatus==="function"){window.onKtpPaperStatus('${paperStatus}');}true;`);
}

/** Read the KT-V520 paper status; tells the webapp when it changed. */
export async function checkPaper(): Promise<string> {
  if (!ktp || ktpPrinting || !(await bindKtp())) return paperStatus;
  try {
    const s = await withTimeout(ktp.paperStatus(), 5000, "paperStatus");
    if ((s === "ok" || s === "low" || s === "empty") && s !== paperStatus) {
      plog(`Papierstatus: ${s}`);
      paperStatus = s;
      sendPaperStatus();
    }
  } catch (e) {
    plog(`Papierstatus fout: ${e instanceof Error ? e.message : e}`);
  }
  return paperStatus;
}

/** Re-send the last known status (after a page (re)load in the WebView). */
export function resendPaperStatus() {
  sendPaperStatus();
}

if (ktp) {
  checkPaper();
  setInterval(checkPaper, PAPER_POLL_MS);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what}: geen antwoord na ${ms / 1000}s`)), ms)),
  ]);
}

/** Print directly on the KT-V520. Returns "" on success, else the error. */
async function printOnKtp(p: ReceiptPayload): Promise<string> {
  if (!ktp) return "KT-V520 printermodule ontbreekt in deze app-build";
  if (!(await bindKtp())) return "KT-V520 printserver niet gevonden";
  try {
    const custom = templateLines(p);
    // Kasbon (template "lines") always at "Groot"; payment receipt at the chosen size.
    // size_mode "normal" → Normaal (0); other template "lines" → Groot.
    const fontPx = custom ? (linesNormal(p) ? 0 : KASBON_PX) : textSizePx;
    const cols = colsFor(fontPx);
    const medCols = Math.floor(384 / ((fontPx || NORMAL_PX) * medScale(fontPx) * 0.6));
    const lines = custom ? [...custom, ...FEED] : receiptLines(p, cols, medCols);
    plog(`KT-V520 printReceipt: ${lines.length} regels, tekst ${fontPx || "normaal"}`);
    const t = Date.now();
    ktpPrinting = true;
    await withTimeout(ktp.printReceipt(lines, KTP_GRAY, fontPx), 30000, "print");
    plog(`KT-V520 klaar na ${Date.now() - t}ms`);
    return "";
  } catch (e) {
    ktpBound = null;
    const err = e instanceof Error ? e.message : String(e);
    plog(`KT-V520 fout: ${err}`);
    return err;
  } finally {
    ktpPrinting = false;
    checkPaper();
  }
}

/** Print on the paired Bluetooth printer (ESC/POS, 58mm = 32 columns). */
async function printReceiptOnBt(p: ReceiptPayload): Promise<string> {
  // Text size: Normaal → normal, Groot → double height.
  const custom = templateLines(p);
  const scale = custom ? (linesNormal(p) ? 0 : 1) : textSizePx > 0 ? 1 : 0; // kasbon "Groot" unless size_mode "normal"
  const cols = 32;
  const lines = wrapLines(custom ? [...custom, ...FEED] : receiptLines(p, cols), cols, 16);
  plog(`Bluetooth print naar ${getBtPrinter()?.name || getBtPrinter()?.address}: ${lines.length} regels, schaal ${scale}`);
  const t = Date.now();
  const err = await withTimeout(printOnBt(lines, scale), 45000, "Bluetooth print").catch((e) => String(e?.message ?? e));
  plog(err ? `Bluetooth fout: ${err}` : `Bluetooth klaar na ${Date.now() - t}ms`);
  return err;
}

/** Sample payment receipt via the normal print route (KT-V520 → Bluetooth → print dialog). */
export async function printSampleReceipt(): Promise<string> {
  const now = new Date();
  const res = await handleReceipt({
    type: "PRINT_RECEIPT",
    bedrijfsnaam: "SuriRent Vastgoed N.V.",
    adres: "Kernkampweg 12, Paramaribo",
    telefoon: "+597 123 4567",
    kwitantie: `VB-${now.getTime().toString().slice(-6)}`, // unique: never skipped as duplicate
    datum: now.toLocaleDateString("nl-NL"),
    naam: "Voorbeeld Huurder",
    huurderTelefoon: "+597 765 4321",
    appartement: "App. 4B",
    vestiging: "Centrum",
    omschrijving: "Huur juni (voorbeeldbon)",
    bedrag: "SRD 2.000,00",
    methode: "Contant",
    medewerker: "Kiosk medewerker",
    openstaand: "SRD 6.500,00",
    openstaand_periode: "Juli 2026, Augustus 2026",
    opmerking: "Dit is een voorbeeldbon",
  } as ReceiptPayload);
  if (res?.ok) return `Voorbeeldbon geprint via ${res.method === "ktp" ? "KT-V520" : "Bluetooth"}`;
  return "Voorbeeldbon gaat naar het Android-printvenster (geen directe printer beschikbaar of printfout, zie Logboek)";
}

/** Sample kasbon with its own lines (template: "lines"), via the normal print route. */
export async function printSampleKasbon(): Promise<string> {
  const now = new Date();
  const nr = `KB-${now.getTime().toString().slice(-6)}`; // unique: never skipped as duplicate
  const dash = { text: "-".repeat(26) };
  const res = await handleReceipt({
    type: "PRINT_RECEIPT",
    template: "lines",
    lines: [
      { text: "SuriRent", align: "center", bold: true, size: "large" },
      { text: "KASBON", align: "center", bold: true },
      dash,
      { text: `NR. ${nr}` },
      { text: `DATUM ${now.toLocaleDateString("nl-NL")}` },
      dash,
      { text: "Kasstorting" },
      { text: "Ontvangen: SRD 500,00", bold: true },
      { text: "Kassaldo:  SRD 3.250,00" },
      dash,
      { text: "Dit is een voorbeeld-kasbon", align: "center" },
    ],
  } as unknown as ReceiptPayload);
  if (res?.ok) return `Voorbeeld-kasbon geprint via ${res.method === "ktp" ? "KT-V520" : "Bluetooth"}`;
  return "Voorbeeld-kasbon gaat naar het Android-printvenster (geen directe printer beschikbaar of printfout, zie Logboek)";
}

/** Test receipt on the Bluetooth printer (settings panel). Returns "" or the error. */
export function testBtPrint(): Promise<string> {
  return printReceiptOnBt({
    type: "PRINT_RECEIPT",
    bedrijfsnaam: "SuriRent TESTBON",
    kwitantie: "TEST-0001",
    datum: new Date().toLocaleDateString("nl-NL"),
    naam: "Test Huurder",
    omschrijving: "Bluetooth printertest",
    bedrag: "SRD 1,00",
  } as ReceiptPayload);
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
  // Tell the SuriRent webapp it runs inside the KT-V520 kiosk APK.
  window.__SURIRENT_KTP__ = true;
  window.SURIRENT_KTP = true;
  if (window.__kioskPrintHook) return; window.__kioskPrintHook = true;
  var re = /\\/payments\\/([^/?#]+)\\/print\\.html/;
  var busy = {};
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  function post(msg){ try { window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(msg)); } catch (e) {} }
  function log(m){ post({type:"KIOSK_LOG", message:String(m)}); }
  // WebSocket: forward PRINT_RECEIPT messages ({type:"PRINT_RECEIPT", ...fields},
  // also nested in data/payload or as a Socket.IO "42[event, data]" frame).
  function wsReceipt(raw){
    if (typeof raw !== "string" || raw.indexOf("PRINT_RECEIPT") < 0) return null;
    var s = raw.replace(/^\\d+/, ""), m;
    try { m = JSON.parse(s); } catch (e) { return null; }
    if (Array.isArray(m)) m = m[0] === "PRINT_RECEIPT" ? Object.assign({type:"PRINT_RECEIPT"}, m[1] || {}) : m[1];
    if (m && m.type !== "PRINT_RECEIPT") m = [m.data, m.payload, m.message].filter(function(x){ return x && x.type === "PRINT_RECEIPT"; })[0];
    return m && m.type === "PRINT_RECEIPT" ? m : null;
  }
  if (window.WebSocket) {
    var OrigWS = window.WebSocket;
    var WS = function(url, protocols){
      var ws = protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
      log("WebSocket geopend: " + url);
      post({type:"KIOSK_WS", url:String(url), confirmed:false});
      ws.addEventListener("message", function(ev){
        var r = wsReceipt(ev.data);
        if (r) {
          log("PRINT_RECEIPT via WebSocket ontvangen");
          post({type:"KIOSK_WS", url:String(url), confirmed:true});
          r = Object.assign({}, r, {__viaWs:true});
          post(r);
        }
      });
      return ws;
    };
    WS.prototype = OrigWS.prototype;
    ["CONNECTING","OPEN","CLOSING","CLOSED"].forEach(function(k){ WS[k] = OrigWS[k]; });
    window.WebSocket = WS;
  }
  // Viewport fix: render the receipt at a fixed width (58mm = 380px).
  function viewportJs(px){
    return "(function(){var ms=document.querySelectorAll('meta[name=viewport]');" +
      "if(!ms.length){var m=document.createElement('meta');m.setAttribute('name','viewport');(document.head||document.documentElement).appendChild(m);ms=[m];}" +
      "for(var i=0;i<ms.length;i++){ms[i].setAttribute('content','width=" + px + ", initial-scale=1.0');}})();";
  }
  function inject(html, css, px){
    var head = '<base href="' + location.origin + '/"><meta name="viewport" content="width=' + px + ', initial-scale=1.0">' +
      '<style id="kiosk-print">' + css + '</style>' +
      '<script>' + viewportJs(px) + 'window.addEventListener("load",function(){' + viewportJs(px) + '});<\\/script>';
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, function(h){ return h + head; }) : head + html;
  }
  function render(html, paper, source){
    var mm = paper === "80mm" ? 80 : 58;
    var px = mm === 80 ? 524 : 380; // fixed print width: 58mm = 380px
    var base = "@page{margin:0}html,body{margin:0 !important;background:#fff}";
    var ifr = document.createElement("iframe");
    ifr.style.cssText = "position:fixed;left:-10000px;top:0;width:" + px + "px;height:10px;border:0;background:#fff";
    ifr.srcdoc = inject(html, base, px);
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
          post({type:"PRINT_READY", html: inject(html, css, px), widthPx: px, heightPx: h, paper: mm + "mm", source: source});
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
    origFetch(full.toString(), {cache: "no-store"}).then(function(r){ if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); })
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
  plog(`status(${kind}): ${msg}`);
  statusFn(msg, kind);
}

// Runs JS in the kiosk WebView (set by the screen).
let inject: (js: string) => void = () => {};
export function setWebInjector(fn: (js: string) => void) {
  inject = fn;
}
function renderInWeb(opts: { url?: string; html?: string; paper: string }) {
  plog(`Bon renderen in WebView (${opts.url ? "url" : "html"}, ${opts.paper})`);
  inject(`window.__kioskPaper=${JSON.stringify(opts.paper)};if(window.__kioskRender){window.__kioskRender(${JSON.stringify(opts)});}else{window.ReactNativeWebView.postMessage(JSON.stringify({type:"KIOSK_LOG",message:"__kioskRender ontbreekt in pagina"}));}true;`);
}

export type PrintResult = { ok: boolean; method: "ktp" | "bt" | "dialog"; error?: string };

const DEDUPE_MS = 15000; // one dialog per receipt (auto + manual triggers)
// Print WebView text zoom (setTextZoom): from PRINT_RECEIPT `textZoom`,
// default 200. Also used for receipts caught by the print hook.
const DEFAULT_TEXT_ZOOM = 200;
let textZoom = DEFAULT_TEXT_ZOOM;

function textZoomOf(p: Record<string, unknown>): number {
  const n = Number(p.textZoom ?? p.text_zoom ?? p.textzoom);
  return Number.isFinite(n) && n >= 50 && n <= 500 ? Math.round(n) : DEFAULT_TEXT_ZOOM;
}
let lastPrint = 0;
let lastDirectKey = "";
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
  // Text is zoomed in the print WebView, so the measured height grows too
  // (a bit more than the zoom, because zoomed text wraps more).
  const zoom = textZoom;
  const width = Math.round(msg.widthPx * 0.75);
  const height = Math.max(width, Math.ceil(msg.heightPx * 0.75 * (zoom / 100) * 1.05) + 6);
  try {
    status("Printvenster openen...");
    console.log("[Kiosk] printAsync", width, "x", height, "pt, textZoom", zoom);
    // textZoom is supported by the Android print WebView (PrintOptions.kt) but missing in the TS type.
    await Print.printAsync({ html: msg.html, width, height, textZoom: zoom } as Print.PrintOptions);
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
 * - fields (kwitantie, naam, bedrag, ...) → 26-line receipt.
 * - otherwise url / html → render that.
 * Both are rendered + measured in the WebView → printReady (system dialog).
 */
export async function handleReceipt(p: ReceiptPayload): Promise<PrintResult | null> {
  const rec = p as unknown as Record<string, unknown>;
  const paper = paperOf(rec);
  const url = urlOf(rec);
  textZoom = textZoomOf(rec);
  plog(`PRINT_RECEIPT ontvangen: template=${rec.template ?? "betaling"}, velden=${hasFields(p)}, url=${url || "-"}, methode=${printMethod}`);
  // "Printer altijd actief": the background service prints WebSocket receipts itself.
  if (rec.__viaWs && printMethod !== "dialog" && serviceHandlesWebSocket()) {
    plog("PRINT_RECEIPT via WebSocket: wordt geprint door de achtergrondservice, hier overgeslagen");
    return null;
  }
  if (hasFields(p)) {
    const direct = printMethod !== "dialog";
    // KT-V520 present = module in this build and its print server is bound.
    const useKtp = direct && !!ktp && (await bindKtp());
    const useBt = direct && !!bt && !!getBtPrinter();
    // Same receipt was just printed directly → skip.
    const key = JSON.stringify(p);
    if ((useKtp || useBt) && key === lastDirectKey && Date.now() - lastPrint < DEDUPE_MS) {
      plog("Dubbele PRINT_RECEIPT binnen 15s, overgeslagen");
      return null;
    }
    lastPrint = Date.now();
    lastDirectKey = key;
    // 1. KT-V520 built-in printer, directly (no dialog).
    if (useKtp) {
      status("Bon printen op KT-V520...");
      const err = await printOnKtp(p);
      if (!err) {
        status("Bon geprint", "ok");
        return { ok: true, method: "ktp" };
      }
      status(`Printfout KT-V520: ${err}`, "error");
    } else if (direct) {
      plog("Geen KT-V520 beschikbaar");
    }
    // 2. Paired Bluetooth printer.
    if (useBt) {
      status("Bon printen op Bluetooth printer...");
      const err = await printReceiptOnBt(p);
      if (!err) {
        status("Bon geprint", "ok");
        return { ok: true, method: "bt" };
      }
      status(`Printfout Bluetooth: ${err}`, "error");
    }
    lastPrint = 0; // allow the dialog fallback below
    // 3. Fallback: Android print dialog.
    plog("Printvenster (fallback/dialoog) wordt voorbereid");
    status("Bon wordt opgemaakt...");
    const custom = templateLines(p);
    renderInWeb({ html: custom ? linesHtml(custom) : receiptHtml(p), paper });
  } else if (url || p.html) {
    status("Bon wordt opgemaakt...");
    renderInWeb(url ? { url, paper } : { html: p.html, paper });
  }
  return null;
}
