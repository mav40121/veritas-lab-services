// client/src/lib/gs1Input.ts
//
// B18: reading a manufacturer's GS1 barcode in a text box. A keyboard-style scanner "types" the barcode and usually ends it
// with Enter. GS1's separator is the control character <GS> (ASCII 29, GS1 General Specifications 7.8.4); a scanner sends it
// as Ctrl+], which a browser text box drops, so the boxes that take scans put it back here. The parsing is shared/gs1.ts,
// the same code the server runs.
import type { KeyboardEvent } from "react";
import { GS, parseGs1, type Gs1Data } from "@shared/gs1";

/** onKeyDown for a box that takes scans: Ctrl+] inserts <GS> at the cursor. Returns true when it handled the key. */
export function insertGsOnCtrlBracket(e: KeyboardEvent<HTMLInputElement>, setValue: (next: string) => void): boolean {
  if (!(e.ctrlKey && (e.key === "]" || e.code === "BracketRight"))) return false;
  e.preventDefault();
  const el = e.currentTarget;
  const start = el.selectionStart ?? el.value.length, end = el.selectionEnd ?? el.value.length;
  setValue(el.value.slice(0, start) + GS + el.value.slice(end));
  return true;
}

export type ScanRead = { kind: "plain"; text: string } | { kind: "error"; reason: string } | { kind: "gs1"; data: Gs1Data };

/** What a scan or a typed value is: a GS1 barcode (its GTIN, lot, expiry, serial), a GS1 barcode that breaks a rule, or plain text. */
export function readScan(text: string): ScanRead {
  const parsed = parseGs1(text);
  if (!parsed) return { kind: "plain", text: text.trim() };
  if (!parsed.ok) return { kind: "error", reason: parsed.reason };
  return { kind: "gs1", data: parsed.data };
}

/** "GTIN 10012345678902, lot ABC123, expires 2027-05-31", for a toast or a card. */
export function describeGs1(d: Gs1Data): string {
  return [d.gtin ? `GTIN ${d.gtin}` : null, d.lot ? `lot ${d.lot}` : null, d.expiry ? `expires ${d.expiry}` : null, d.serial ? `serial ${d.serial}` : null]
    .filter(Boolean).join(", ");
}
