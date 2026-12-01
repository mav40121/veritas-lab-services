// scripts/verify-gs1-parser.mts
// Receipt for shared/gs1.ts. Every expected value below is printed in the GS1 General Specifications, Release 24.0 (January
// 2024, https://www.gs1.org/genspecs), at the section named beside it. Where a case sends a published element string the way
// a scanner transmits it (symbology identifier, <GS> separators), the transmission follows the rules cited (5.1.3, 5.4.7.4,
// 7.8.4 to 7.8.6); the values expected back are the published ones. Exits non-zero on any failure.
import { GS, gs1CheckDigit, gs1Date, normalizeGtin, parseGs1, type Gs1Data } from "../shared/gs1";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
// 7.12 places a two-digit year relative to the current year, so the receipt fixes "today" and reads the same any day it runs.
const TODAY = new Date(Date.UTC(2026, 11, 1));
const read = (s: string): Gs1Data | null => { const r = parseGs1(s, TODAY); return r && r.ok ? r.data : null; };
const expect = (name: string, s: string, want: Partial<Gs1Data>) => {
  const got = read(s);
  const bad = !got ? "not parsed: " + JSON.stringify(parseGs1(s, TODAY)) : Object.entries(want).filter(([k, v]) => (got as any)[k] !== v).map(([k, v]) => `${k}=${JSON.stringify((got as any)[k])} want ${JSON.stringify(v)}`).join("; ");
  check(name, !bad, bad);
};

// ── Symbology identifiers: each section's own example, AI (01) element string 10012345678902 ─────────────────────────────
expect("5.6.3.3 GS1 DataMatrix: \"]d20110012345678902\" is GTIN 10012345678902", "]d20110012345678902", { gtin: "10012345678902", symbology: "]d2" });
expect("5.5.4.1 GS1 DataBar: \"]e00110012345678902\" is GTIN 10012345678902", "]e00110012345678902", { gtin: "10012345678902", symbology: "]e0" });
expect("5.7.4.3 GS1 QR Code: \"]Q30110012345678902\" is GTIN 10012345678902", "]Q30110012345678902", { gtin: "10012345678902", symbology: "]Q3" });

// ── Variable-length field last, so no separator (7.8.6.2) ───────────────────────────────────────────────────────────────
expect("5.11.4.1 Composite: \"]e0011001234567890210ABC123\" is GTIN 10012345678902, lot ABC123", "]e0011001234567890210ABC123",
  { gtin: "10012345678902", lot: "ABC123", serial: null, expiry: null });

// ── Figure 5.1-8 (GS1 DotCode): (01)04012345678901(17)050101(10)ABC123 ───────────────────────────────────────────────────
expect("figure 5.1-8, printed form: GTIN 04012345678901, expiry 050101, lot ABC123", "(01)04012345678901(17)050101(10)ABC123",
  { gtin: "04012345678901", expiryRaw: "050101", lot: "ABC123" });
expect("figure 5.1-8, as a DotCode reader sends it (]J1, figure 5.1.3-2; (01) and (17) predefined, figure 7.8.5-2)",
  "]J1" + "0104012345678901" + "17050101" + "10ABC123", { gtin: "04012345678901", expiryRaw: "050101", lot: "ABC123", symbology: "]J1" });

// ── Figure 5.11.2-1: (01)13112345678906(17)010615(10)A123456 ────────────────────────────────────────────────────────────
expect("figure 5.11.2-1, printed form: GTIN 13112345678906, expiry 010615, lot A123456", "(01)13112345678906(17)010615(10)A123456",
  { gtin: "13112345678906", expiryRaw: "010615", lot: "A123456" });
expect("figure 5.11.2-1 with ]e0 (5.11.4.1)", "]e0" + "0113112345678906" + "17010615" + "10A123456", { gtin: "13112345678906", expiryRaw: "010615", lot: "A123456" });

// ── A variable-length field followed by a separator: figure 5.11.2-2, (01)03812345678908(10)ABCD123456(410)3898765432108 ─
// 7.8.6.2: the lot is not predefined, so <GS> (ASCII 29, 7.8.4) follows it before AI (410).
const withGs = "0103812345678908" + "10ABCD123456" + GS + "4103898765432108";
for (const prefix of ["]e0", "]C1"]) {
  const d = read(prefix + withGs);
  check(`figure 5.11.2-2 sent as ${prefix} with <GS> after the lot: GTIN 03812345678908, lot ABCD123456, (410) 3898765432108`,
    !!d && d.gtin === "03812345678908" && d.lot === "ABCD123456" && d.elements.some((e) => e.ai === "410" && e.value === "3898765432108"), JSON.stringify(d));
}
expect("figure 5.11.2-2 from a scanner with identifiers off (5.4.7.4: leading FNC1 not sent)", withGs, { gtin: "03812345678908", lot: "ABCD123456" });
expect("figure 5.11.2-2 printed form", "(01)03812345678908(10)ABCD123456(410)3898765432108", { gtin: "03812345678908", lot: "ABCD123456" });
const noGs = parseGs1("]C1" + "0103812345678908" + "10ABCD123456" + "4103898765432108", TODAY);
check("figure 5.11.2-2 with the separator missing is refused, not guessed (3.4.1: lot is X..20)", !!noGs && noGs.ok === false, JSON.stringify(noGs));

// ── Expiry with day 00 (3.4.7 note: "130200" is 2013 February 28, "160200" is 2016 February 29) ──────────────────────────
check("3.4.7: \"130200\" is 2013-02-28", gs1Date("130200", TODAY) === "2013-02-28", String(gs1Date("130200", TODAY)));
check("3.4.7: \"160200\" is 2016-02-29 (leap year)", gs1Date("160200", TODAY) === "2016-02-29", String(gs1Date("160200", TODAY)));
expect("5.6.3.3 element string with AI (17) 130200 after it: expiry 2013-02-28", "]d2" + "0110012345678902" + "17130200", { gtin: "10012345678902", expiry: "2013-02-28", expiryRaw: "130200" });
expect("5.6.3.3 element string with AI (17) 160200 after it: expiry 2016-02-29", "]d2" + "0110012345678902" + "17160200", { gtin: "10012345678902", expiry: "2016-02-29" });
expect("figure 5.11.8-6, (01)03412345678900(17)010200: the day-00 expiry reads as printed", "(01)03412345678900(17)010200", { gtin: "03412345678900", expiryRaw: "010200" });

// ── Serial, AI (21): figure 5.11.8-9, (01)03212345678906(21)A1B2C3D4E5F6G7H8 ──────────────────────────────────────────────
expect("figure 5.11.8-9: GTIN 03212345678906, serial A1B2C3D4E5F6G7H8", "]C1" + "0103212345678906" + "21A1B2C3D4E5F6G7H8", { gtin: "03212345678906", serial: "A1B2C3D4E5F6G7H8", lot: null });

// ── 7.8.6.3: a single separator after any element string is tolerated; figure 7.8.6.3-1 ─────────────────────────────────
expect("7.8.6.3: an unneeded <GS> after (01) is tolerated", "]d2" + "0110012345678902" + GS + "17160200", { gtin: "10012345678902", expiry: "2016-02-29" });
const twoGs = parseGs1("]d2" + "0110012345678902" + GS + GS + "17160200", TODAY);
check("7.8.6.3 tolerates a single separator, not two", !!twoGs && twoGs.ok === false, JSON.stringify(twoGs));
{
  const d = read("(01)90614141000015(3202)000150");
  check("figure 7.8.6.3-1, (01)90614141000015(3202)000150: GTIN 90614141000015, (3202) 000150",
    !!d && d.gtin === "90614141000015" && d.elements.some((e) => e.ai === "3202" && e.value === "000150"), JSON.stringify(d));
}

// ── The camera decoder in this repo returns DataMatrix's leading FNC1 as <GS> (zxing DecodedBitStreamParser) ─────────────
expect("leading <GS> from the camera decoder, 5.6.3.3's element string: GTIN 10012345678902", GS + "0110012345678902", { gtin: "10012345678902" });

// ── Check digit, 7.9.1 (figure 7.9.1-2: 37610425002123456 gives 9); 3.3.2 says it must be verified ───────────────────────
check("figure 7.9.1-2: the check digit of 37610425002123456 is 9", gs1CheckDigit("37610425002123456") === 9, String(gs1CheckDigit("37610425002123456")));
for (const g of ["10012345678902", "04012345678901", "13112345678906", "03812345678908", "03412345678900", "03212345678906", "90614141000015"]) {
  check(`published GTIN ${g} passes 7.9.1`, gs1CheckDigit(g.slice(0, 13)) === Number(g[13]));
}
const wrong = parseGs1("]d20110012345678903", TODAY);
check("5.6.3.3's GTIN with its last digit changed is refused (3.3.2)", !!wrong && wrong.ok === false, JSON.stringify(wrong));

// ── A GTIN typed into the item's GTIN field (figure 3.3.2-1: shorter GTINs right-justified behind zeros) ─────────────────
const n1 = normalizeGtin("10012345678902"), n2 = normalizeGtin("4012345678901"), n3 = normalizeGtin("]d20110012345678902"), n4 = normalizeGtin("10012345678903");
check("normalizeGtin keeps a GTIN-14", n1.ok && n1.gtin === "10012345678902", JSON.stringify(n1));
check("normalizeGtin pads the GTIN-13 4012345678901 (figure 5.1-8's GTIN without its leading 0) to 04012345678901", n2.ok && n2.gtin === "04012345678901", JSON.stringify(n2));
check("normalizeGtin takes AI (01) from a whole scanned barcode", n3.ok && n3.gtin === "10012345678902", JSON.stringify(n3));
check("normalizeGtin refuses a wrong check digit", !n4.ok, JSON.stringify(n4));

// ── Not GS1: left to the in-house barcode match ─────────────────────────────────────────────────────────────────────────
check("an in-house label (VLS-00000012) is not GS1", parseGs1("VLS-00000012", TODAY) === null);
check("plain Code 128 (]C0 is not one of figure 5.1.3-2's GS1 identifiers) is not GS1", parseGs1("]C0ABC123", TODAY) === null);
check("an empty scan is not GS1", parseGs1("   ", TODAY) === null);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
