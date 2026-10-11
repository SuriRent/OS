/**
 * Minimal ESC/POS encoder for Bluetooth thermal printers (58mm / 80mm).
 * Produces base64 bytes for KtpPrinter.btPrint().
 */

export type EscLine = {
  text: string;
  align: "left" | "center" | "right";
  bold: boolean;
  /** 0 = normal, 1 = double height, 2 = double width + height */
  scale: 0 | 1 | 2;
};

const ESC = 0x1b;
const GS = 0x1d;

// Windows-1252 for €, ë, é etc. (ESC t 16). Anything else becomes "?".
const CP1252: Record<string, number> = {
  "€": 0x80, "‚": 0x82, "„": 0x84, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "–": 0x96, "—": 0x97,
};

function encodeText(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 63;
    if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) out.push(c);
    else out.push(CP1252[ch] ?? 0x3f);
  }
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function toBase64(bytes: number[]): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b = 0, c = 0] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64[n & 63] : "=";
  }
  return out;
}

export function buildEscPos(lines: EscLine[], cut = true): string {
  const bytes: number[] = [ESC, 0x40, ESC, 0x74, 16]; // init + code page 1252
  const ALIGN = { left: 0, center: 1, right: 2 };
  const SIZE = { 0: 0x00, 1: 0x01, 2: 0x11 };
  for (const l of lines) {
    bytes.push(ESC, 0x61, ALIGN[l.align]);
    bytes.push(ESC, 0x45, l.bold ? 1 : 0);
    bytes.push(GS, 0x21, SIZE[l.scale]);
    bytes.push(...encodeText(l.text), 0x0a);
  }
  bytes.push(ESC, 0x45, 0, GS, 0x21, 0, ESC, 0x61, 0);
  bytes.push(ESC, 0x64, 4); // feed 4 lines
  if (cut) bytes.push(GS, 0x56, 0x01); // partial cut (ignored without cutter)
  return toBase64(bytes);
}
