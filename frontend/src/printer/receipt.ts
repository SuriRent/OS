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

export function parseReceiptMessage(raw: string): ReceiptPayload | null {
  try {
    const msg = JSON.parse(raw);
    return msg && msg.type === "PRINT_RECEIPT" ? (msg as ReceiptPayload) : null;
  } catch {
    return null;
  }
}

const stripDataUri = (s: string) => s.replace(/^data:image\/\w+;base64,/, "");

function normalizeLines(p: ReceiptPayload): ReceiptLine[] {
  const lines: ReceiptLine[] = [];
  if (p.image) lines.push({ type: "image", data: p.image });
  if (p.text) lines.push({ type: "text", text: p.text });
  if (p.lines) lines.push(...p.lines);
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
