// shared/gs1.ts
//
// Reading a manufacturer's GS1 barcode (GS1 DataMatrix, GS1-128, UDI labels) into GTIN, expiry, lot and serial.
// Rules are from the GS1 General Specifications, Release 24.0 (January 2024); section numbers below are that release's.
//
// What arrives here is the decoded text, from a keyboard-style scanner or the camera:
//   - a symbology identifier prefix may lead it (5.1.3, figure 5.1.3-2): ]C1 GS1-128, ]e0 GS1 DataBar and Composite,
//     ]d2 GS1 DataMatrix, ]Q3 GS1 QR Code, ]J1 GS1 DotCode;
//   - a scanner without identifiers sends the element strings alone (5.4.7.4: the leading FNC1 is not transmitted);
//   - the camera decoder in this repo (ZXing, through html5-qrcode) returns DataMatrix's leading FNC1 as <GS>;
//   - a person may type the printed form, "(01)...(17)...(10)...".
// Between element strings the separator is <GS>, ASCII 29 (7.8.4). It is needed after every element string that is not
// of predefined length (7.8.6.2); a single separator after any element string is tolerated (7.8.6.3).
//
// parseGs1 returns null for text that is not GS1 at all (an in-house Code 128 label), so a caller falls back to its own
// barcode match. It never guesses: a string that claims to be GS1 but breaks a rule comes back { ok: false, reason }.

export const GS = "\u001d";

/** Figure 7.8.2-1: the length of a GS1 Application Identifier, by its first two digits. */
const AI_LENGTH: Record<string, number> = {
  "00": 2, "01": 2, "02": 2, "10": 2, "11": 2, "12": 2, "13": 2, "15": 2, "16": 2, "17": 2,
  "20": 2, "21": 2, "22": 2, "23": 3, "24": 3, "25": 3, "30": 2, "31": 4, "32": 4, "33": 4,
  "34": 4, "35": 4, "36": 4, "37": 2, "39": 4, "40": 3, "41": 3, "42": 3, "43": 4, "70": 4,
  "71": 3, "72": 4, "80": 4, "81": 4, "82": 4, "90": 2, "91": 2, "92": 2, "93": 2, "94": 2,
  "95": 2, "96": 2, "97": 2, "98": 2, "99": 2,
};

/** Figure 7.8.5-2: element strings of predefined length (AI plus data); every other one runs to a separator or the end. */
const PREDEFINED: Record<string, number> = {
  "00": 20, "01": 16, "02": 16, "03": 16, "04": 18, "11": 8, "12": 8, "13": 8, "14": 8, "15": 8,
  "16": 8, "17": 8, "18": 8, "19": 8, "20": 4, "31": 10, "32": 10, "33": 10, "34": 10, "35": 10,
  "36": 10, "41": 16,
};

/** Figure 5.1.3-2: the symbology identifiers whose content is standard AI element strings. */
const GS1_SYMBOLOGIES = ["]C1", "]e0", "]d2", "]Q3", "]J1"];

/** Character Set 82 (7.11, glossary 9.1): digits, letters and twenty special characters, no space. AI (10) and (21) are X..20. */
const CSET82_UP_TO_20 = /^[0-9A-Za-z!"%&'()*+,\-./:;<=>?_]{1,20}$/;

export interface Gs1Element { ai: string; value: string }
export interface Gs1Data {
  gtin: string | null;      // AI (01), 14 digits, check digit verified (3.3.2, 7.9.1)
  lot: string | null;       // AI (10)
  serial: string | null;    // AI (21)
  expiry: string | null;    // AI (17) as YYYY-MM-DD; day 00 is the month's last day (3.4.7)
  expiryRaw: string | null; // AI (17) as encoded, YYMMDD
  symbology: string | null; // the identifier prefix, when one was sent
  elements: Gs1Element[];
}
export type Gs1Parse = { ok: true; data: Gs1Data } | { ok: false; reason: string };

/** 7.9.1: the standard GS1 check digit for the digits before it (weights 3 and 1 from the right). */
export function gs1CheckDigit(digitsWithoutCheck: string): number {
  let sum = 0;
  for (let i = digitsWithoutCheck.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += Number(digitsWithoutCheck[i]) * w;
  return (10 - (sum % 10)) % 10;
}

const checkDigitOk = (digits: string) => /^\d+$/.test(digits) && gs1CheckDigit(digits.slice(0, -1)) === Number(digits.slice(-1));

/**
 * A GTIN a person typed or scanned into a GTIN field, as the 14-digit form AI (01) carries (figure 3.3.2-1: GTIN-8, -12 and
 * -13 sit right-justified behind leading zeros). A whole GS1 barcode is accepted too; its AI (01) is used.
 */
export function normalizeGtin(raw: unknown): { ok: true; gtin: string } | { ok: false; reason: string } {
  const text = String(raw ?? "").trim();
  const asBarcode = parseGs1(text);
  if (asBarcode?.ok && asBarcode.data.gtin) return { ok: true, gtin: asBarcode.data.gtin };
  const digits = text.replace(/\s+/g, "");
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(digits)) return { ok: false, reason: "A GTIN is 8, 12, 13 or 14 digits." };
  if (!checkDigitOk(digits)) return { ok: false, reason: "That GTIN's check digit is wrong. Check the number against the box." };
  return { ok: true, gtin: digits.padStart(14, "0") };
}

/** 7.12: a two-digit year is placed from 49 years before the current year to 50 years after it. */
function fullYear(yy: number, today: Date): number {
  const current = today.getUTCFullYear();
  const century = current - (current % 100);
  const diff = yy - (current % 100);
  if (diff >= 51) return century - 100 + yy;
  if (diff <= -50) return century + 100 + yy;
  return century + yy;
}

/** 3.4.7: YYMMDD; day 00 means the last day of that month, leap years included. Null when it is not a date. */
export function gs1Date(yymmdd: string, today: Date = new Date()): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const year = fullYear(Number(yymmdd.slice(0, 2)), today);
  const month = Number(yymmdd.slice(2, 4));
  let day = Number(yymmdd.slice(4, 6));
  if (month < 1 || month > 12) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day === 0) day = lastDay;
  if (day > lastDay) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function splitTransmitted(s: string): Gs1Element[] | string {
  const out: Gs1Element[] = [];
  let i = 0;
  while (i < s.length) {
    // 7.8.6.3: tolerate a single separator after an element string, needed or not.
    if (s[i] === GS) {
      if (i === 0 || s[i - 1] === GS) return "Two separators in a row.";
      i++;
      continue;
    }
    const lead = s.slice(i, i + 2);
    const aiLen = AI_LENGTH[lead];
    const ai = s.slice(i, i + (aiLen || 2));
    if (!aiLen || !/^\d+$/.test(ai) || ai.length !== aiLen) return `No GS1 application identifier at character ${i + 1}.`;
    const fixed = PREDEFINED[lead];
    if (fixed) {
      const value = s.slice(i + aiLen, i + fixed);
      if (value.length !== fixed - aiLen || value.includes(GS)) return `AI (${ai}) is cut short.`;
      out.push({ ai, value });
      i += fixed;
    } else {
      const end = s.indexOf(GS, i + aiLen);
      const stop = end < 0 ? s.length : end;
      const value = s.slice(i + aiLen, stop);
      if (!value) return `AI (${ai}) has no data.`;
      out.push({ ai, value });
      i = stop;
    }
  }
  return out;
}

function splitPrinted(s: string): Gs1Element[] | string {
  const out: Gs1Element[] = [];
  const re = /\((\d{2,4})\)/g;
  const marks: Array<{ ai: string; at: number; end: number }> = [];
  for (let m = re.exec(s); m; m = re.exec(s)) marks.push({ ai: m[1], at: m.index, end: m.index + m[0].length });
  if (!marks.length || marks[0].at !== 0) return "Printed form starts with an application identifier in brackets.";
  for (let k = 0; k < marks.length; k++) {
    const { ai, end } = marks[k];
    if (AI_LENGTH[ai.slice(0, 2)] !== ai.length) return `(${ai}) is not a GS1 application identifier.`;
    const value = s.slice(end, k + 1 < marks.length ? marks[k + 1].at : s.length);
    const fixed = PREDEFINED[ai.slice(0, 2)];
    if (!value || (fixed && value.length !== fixed - ai.length)) return `AI (${ai}) has the wrong length.`;
    out.push({ ai, value });
  }
  return out;
}

/** Null when the text is not GS1; otherwise the parsed element strings or the rule they break. */
export function parseGs1(raw: unknown, today: Date = new Date()): Gs1Parse | null {
  if (typeof raw !== "string") return null;
  let s = raw.replace(/[\r\n]+$/g, "").trim();
  if (!s) return null;
  let symbology: string | null = null;
  let elements: Gs1Element[] | string;
  if (s.startsWith("]")) {
    symbology = s.slice(0, 3);
    if (!GS1_SYMBOLOGIES.includes(symbology)) return null; // another symbology (plain Code 128 is ]C0): not GS1 data
    s = s.slice(3);
    if (s.startsWith(GS)) s = s.slice(1);
    elements = splitTransmitted(s);
  } else if (s.startsWith(GS)) {
    elements = splitTransmitted(s.slice(1));
  } else if (/^\(\d{2,4}\)/.test(s)) {
    elements = splitPrinted(s);
  } else if (/^01\d{14}/.test(s) && checkDigitOk(s.slice(2, 16))) {
    elements = splitTransmitted(s);
  } else {
    return null;
  }
  if (typeof elements === "string") return { ok: false, reason: elements };

  const data: Gs1Data = { gtin: null, lot: null, serial: null, expiry: null, expiryRaw: null, symbology, elements };
  for (const { ai, value } of elements) {
    if (ai === "01") {
      if (!/^\d{14}$/.test(value) || !checkDigitOk(value)) return { ok: false, reason: "The GTIN's check digit is wrong." };
      data.gtin = value;
    } else if (ai === "17") {
      const iso = gs1Date(value, today);
      if (!iso) return { ok: false, reason: "The expiry date (17) is not a date." };
      data.expiry = iso;
      data.expiryRaw = value;
    } else if (ai === "10" || ai === "21") {
      if (!CSET82_UP_TO_20.test(value)) {
        return { ok: false, reason: `AI (${ai}) is more than 20 characters or has a character GS1 doesn't allow. A separator may be missing.` };
      }
      if (ai === "10") data.lot = value; else data.serial = value;
    }
  }
  return { ok: true, data };
}
