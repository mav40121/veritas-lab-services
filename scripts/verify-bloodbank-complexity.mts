// Receipt for server/bloodBankComplexity.ts (2026-12-23): the boot backfill moves blood bank compatibility tests from MODERATE to
// HIGH in BOTH VeritaMap tables, so the nightly consistency check stops finding veritamap_tests MODERATE against instrument rows HIGH
// after every deploy (demo lab 24 map 194, 12/19, 12/22, 12/23/2026). Runs on an in-memory database; prints PASS/FAIL, exits 1 on any FAIL.
//   npx tsx scripts/verify-bloodbank-complexity.mts
import Database from "better-sqlite3";
import { alignBloodBankCompatibilityComplexity, BB_COMPAT_ANALYTE, BB_COMPAT_SPECIALTY } from "../server/bloodBankComplexity";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!ok) failures++;
};

const SCHEMA = `
  CREATE TABLE veritamap_instrument_tests (id INTEGER PRIMARY KEY AUTOINCREMENT, instrument_id INTEGER, map_id INTEGER NOT NULL,
    analyte TEXT NOT NULL, specialty TEXT NOT NULL, complexity TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE veritamap_tests (id INTEGER PRIMARY KEY AUTOINCREMENT, map_id INTEGER NOT NULL, analyte TEXT NOT NULL,
    specialty TEXT NOT NULL, complexity TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, UNIQUE(map_id, analyte));
`;
const db = new Database(":memory:");
db.exec(SCHEMA);
// The production case: map 194's three rows, MODERATE in both tables (as a writer leaves them before the backfill runs).
const rows: Array<[string, string, string]> = [
  ["ABO/Rh", "Blood Bank", "MODERATE"],
  ["Antibody Screen", "Blood Bank", "MODERATE"],
  ["Crossmatch", "Blood Bank", "MODERATE"],
  ["DAT", "Immunohematology", "MODERATE"],
  // Must not move: not a compatibility test, another specialty, already HIGH, waived.
  ["Hemoglobin", "Blood Bank", "MODERATE"],
  ["ABO/Rh", "Chemistry", "MODERATE"],
  ["Antibody Identification", "Blood Bank", "HIGH"],
  ["Rh Type", "Blood Bank", "WAIVED"],
];
const insI = db.prepare("INSERT INTO veritamap_instrument_tests (instrument_id, map_id, analyte, specialty, complexity) VALUES (1, ?, ?, ?, ?)");
const insM = db.prepare("INSERT INTO veritamap_tests (map_id, analyte, specialty, complexity, updated_at) VALUES (?, ?, ?, ?, '2026-01-01T00:00:00.000Z')");
for (const [a, s, c] of rows) { const map = s === "Chemistry" ? 195 : 194; insI.run(map, a, s, c); insM.run(map, a, s, c); }
// A map row the lab entered with no analyzer behind it keeps the complexity the lab stated.
insM.run(194, "ABO Manual Tube", "Blood Bank", "MODERATE");

const first = alignBloodBankCompatibilityComplexity(db);
check("first run moves the 4 compatibility rows in each table", first.instrumentTests === 4 && first.mapTests === 4, JSON.stringify(first));

const comp = (table: string, map: number, analyte: string) =>
  (db.prepare(`SELECT complexity FROM ${table} WHERE map_id = ? AND analyte = ?`).get(map, analyte) as any)?.complexity;
for (const a of ["ABO/Rh", "Antibody Screen", "Crossmatch", "DAT"]) {
  check(`${a}: HIGH in veritamap_tests and veritamap_instrument_tests`, comp("veritamap_tests", 194, a) === "HIGH" && comp("veritamap_instrument_tests", 194, a) === "HIGH");
}
check("Hemoglobin (Blood Bank, not a compatibility test) stays MODERATE", comp("veritamap_tests", 194, "Hemoglobin") === "MODERATE" && comp("veritamap_instrument_tests", 194, "Hemoglobin") === "MODERATE");
check("ABO/Rh filed under Chemistry stays MODERATE", comp("veritamap_tests", 195, "ABO/Rh") === "MODERATE" && comp("veritamap_instrument_tests", 195, "ABO/Rh") === "MODERATE");
check("a map row with no instrument row behind it keeps MODERATE", comp("veritamap_tests", 194, "ABO Manual Tube") === "MODERATE");
check("a WAIVED Rh Type is never touched", comp("veritamap_tests", 194, "Rh Type") === "WAIVED" && comp("veritamap_instrument_tests", 194, "Rh Type") === "WAIVED");
const moved = db.prepare("SELECT updated_at FROM veritamap_tests WHERE map_id = 194 AND analyte = 'Crossmatch'").get() as any;
const kept = db.prepare("SELECT updated_at FROM veritamap_tests WHERE map_id = 194 AND analyte = 'Hemoglobin'").get() as any;
check("a moved map row gets a new updated_at; an untouched one keeps its own", moved.updated_at !== "2026-01-01T00:00:00.000Z" && kept.updated_at === "2026-01-01T00:00:00.000Z");

// The divergence the nightly check reports (complexity drift): a map row whose complexity differs from the highest of its instrument
// rows. A map row with no instrument row is another class (missing analyte), not drift.
const divergences = (db.prepare(`
  SELECT COUNT(*) AS n FROM veritamap_tests t
  WHERE t.active = 1 AND t.complexity <> (SELECT CASE MAX(CASE i.complexity WHEN 'HIGH' THEN 3 WHEN 'MODERATE' THEN 2 ELSE 1 END)
    WHEN 3 THEN 'HIGH' WHEN 2 THEN 'MODERATE' ELSE 'WAIVED' END FROM veritamap_instrument_tests i
    WHERE i.map_id = t.map_id AND lower(i.analyte) = lower(t.analyte) AND i.active = 1)
    AND EXISTS (SELECT 1 FROM veritamap_instrument_tests i WHERE i.map_id = t.map_id AND lower(i.analyte) = lower(t.analyte) AND i.active = 1)`).get() as any).n;
check("no complexity divergence left between the two tables", divergences === 0, `divergences ${divergences}`);

// The old backfill (instrument rows only) on the same starting rows leaves exactly the divergence production showed.
const old = new Database(":memory:");
old.exec(SCHEMA);
const oI = old.prepare("INSERT INTO veritamap_instrument_tests (instrument_id, map_id, analyte, specialty, complexity) VALUES (1, 194, ?, 'Blood Bank', 'MODERATE')");
const oM = old.prepare("INSERT INTO veritamap_tests (map_id, analyte, specialty, complexity, updated_at) VALUES (194, ?, 'Blood Bank', 'MODERATE', 'x')");
for (const a of ["ABO/Rh", "Antibody Screen", "Crossmatch"]) { oI.run(a); oM.run(a); }
old.prepare(`UPDATE veritamap_instrument_tests SET complexity = 'HIGH' WHERE complexity = 'MODERATE' AND ${BB_COMPAT_SPECIALTY} AND ${BB_COMPAT_ANALYTE}`).run();
const oldLeft = (old.prepare("SELECT COUNT(*) AS n FROM veritamap_tests WHERE complexity = 'MODERATE'").get() as any).n;
check("the old instrument-only backfill leaves the 3 map rows MODERATE (the bug this fixes)", oldLeft === 3, `left ${oldLeft}`);

const second = alignBloodBankCompatibilityComplexity(db);
check("a second run changes nothing", second.instrumentTests === 0 && second.mapTests === 0, JSON.stringify(second));

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
