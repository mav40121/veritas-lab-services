// tests/integration/veritamap-band-condition.test.ts
//
// Michael 2026-12-22, Q115 = 1 (Heywood's Chemistry Supervisor: "I entered in the morning Cortisol ranges but is there a
// way to get morning and afternoon cortisol bands?", and the female hormone tests, whose ranges differ by phase). A band
// now carries a collection condition (shared/veritamapCondition.ts), the fourth part of its key. Scratch DB, made-up lab.
// This pins:
//   1. migration: a database in the specimen-type shape keeps every row, attestation, MEC review and lock; old rows read
//      condition '' and the unique key includes condition_label
//   2. AM and PM cortisol bands, same ages, sex and specimen, save side by side with their own values and labels
//   3. attesting AM locks only AM; with both attested, unlocking AM leaves PM locked; deleting AM leaves PM; a locked PM
//      can't be deleted
//   4. four female phase bands for FSH coexist
//   5. a client that sends no condition reads and writes the no-condition band, and its MEC review addresses that band
//   6. conditions are normalized ("none" = no condition, spaces collapsed) and an overlong one is refused
//   7. the Excel export has a Collection Condition column with Cortisol's AM and PM rows
//   8. the legacy (non-lab-scoped) PUT writes the no-condition band
// Run (Windows, from bash): DB_PATH=.tmp-band-condition.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/veritamap-band-condition.test.ts
import http from "node:http";
import fs from "node:fs";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);
const require_ = createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

// 1) Seed the scratch DB in the specimen-type shape (no condition) before the server's db module opens it.
const DBP = process.env.DB_PATH!;
for (const f of [DBP, `${DBP}-wal`, `${DBP}-shm`]) { try { fs.unlinkSync(f); } catch { /* none */ } }
{
  const Database = require_("better-sqlite3");
  const old = new Database(DBP);
  old.exec(`
    CREATE TABLE veritamap_analyte_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT, map_id INTEGER NOT NULL, analyte TEXT NOT NULL,
      age_min_days INTEGER NOT NULL DEFAULT 0, age_max_days INTEGER NOT NULL DEFAULT 999999, sex TEXT NOT NULL DEFAULT 'A',
      specimen_type TEXT NOT NULL DEFAULT '',
      band_label TEXT, ref_range_low TEXT, ref_range_high TEXT, critical_low TEXT, critical_high TEXT, units TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')), mec_reviewed_at TEXT, mec_reviewed_by TEXT,
      ref_attested_at TEXT, ref_attested_by TEXT, ref_attested_title TEXT, ref_locked INTEGER NOT NULL DEFAULT 0,
      UNIQUE(map_id, analyte, age_min_days, age_max_days, sex, specimen_type));
    INSERT INTO veritamap_analyte_values (map_id, analyte, specimen_type, band_label, ref_range_low, ref_range_high, critical_low, units,
        mec_reviewed_at, mec_reviewed_by, ref_attested_at, ref_attested_by, ref_attested_title, ref_locked)
      VALUES (9002, 'Cortisol', 'Serum', 'All ages', '6.2', '19.4', '3', 'ug/dL', '2026-09-05', 'Pat Recorder', '2026-09-01T00:00:00Z', 'Pat Director', 'Medical Director', 1);
    INSERT INTO veritamap_analyte_values (map_id, analyte, age_min_days, age_max_days, sex, band_label, ref_range_low, ref_range_high)
      VALUES (9002, 'Cortisol', 0, 6570, 'A', '0 to 18 y', '3', '21');
  `);
  old.close();
}

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { default: ExcelJS } = await import("exceljs");
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";

  // 1) migration
  const migrated = sqlite.prepare("SELECT * FROM veritamap_analyte_values WHERE map_id = 9002 ORDER BY age_max_days DESC").all() as any[];
  check("1a. migration keeps both bands with condition '', the attestation, MEC review and lock",
    migrated.length === 2 && migrated.every((r) => r.condition_label === "") && migrated[0].specimen_type === "Serum" && migrated[0].ref_locked === 1
      && migrated[0].ref_attested_by === "Pat Director" && migrated[0].mec_reviewed_by === "Pat Recorder" && migrated[0].critical_low === "3" && migrated[1].ref_range_high === "21",
    JSON.stringify(migrated.map((r) => [r.band_label, r.specimen_type, r.condition_label, r.ref_locked])));
  const idx = (sqlite.prepare("PRAGMA index_list(veritamap_analyte_values)").all() as any[]).find((i) => i.unique && i.origin === "u");
  const keyCols = idx ? (sqlite.prepare(`PRAGMA index_info(${idx.name})`).all() as any[]).map((c) => c.name).join(",") : "";
  check("1b. the unique key now includes condition_label", keyCols === "map_id,analyte,age_min_days,age_max_days,sex,specimen_type,condition_label", keyCols);

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, r, body: await r.clone().json().catch(() => ({})) as any };
  };

  const email = `band-condition-${Date.now()}@example.com`;
  const reg = (await call("POST", "/api/auth/register", { email, password: ["Zq", "cond", "7x!"].join("-"), name: "Made Up Owner", hipaa_acknowledged: true })).body;
  const lab = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Condition Lab", plan: "hospital" })).body.labId;
  const T = reg.token as string;
  const L = `/api/labs/${lab}/veritamap`;
  const map = (await call("POST", `${L}/maps`, { name: "Condition Chemistry" }, T)).body;
  const inst = (await call("POST", `${L}/maps/${map.id}/instruments`, { instrument_name: "Made Up Analyzer", role: "Primary", category: "Chemistry" }, T)).body;
  const t = (analyte: string) => ({ analyte, specialty: "Endocrinology", complexity: "MODERATE", active: 1 });
  await call("PUT", `${L}/maps/${map.id}/instruments/${inst.id}/tests`, { tests: [t("Cortisol"), t("FSH"), t("Prolactin")] }, T);
  const M = `${L}/maps/${map.id}`;
  const ADULT = { age_min_days: 6570, age_max_days: 999999, sex: "A", specimen_type: "Serum" };

  // 2) AM and PM
  const am = await call("PUT", `${M}/analyte-values/Cortisol`, { ...ADULT, condition_label: "AM", ref_range_low: "6.2", ref_range_high: "19.4", units: "ug/dL" }, T);
  const pm = await call("PUT", `${M}/analyte-values/Cortisol`, { ...ADULT, condition_label: "PM", ref_range_low: "2.3", ref_range_high: "11.9", units: "ug/dL" }, T);
  const cort = () => sqlite.prepare("SELECT * FROM veritamap_analyte_values WHERE map_id = ? AND analyte = 'Cortisol'").all(map.id) as any[];
  const amRow = () => cort().find((b) => b.condition_label === "AM"), pmRow = () => cort().find((b) => b.condition_label === "PM");
  check("2a. AM and PM save side by side with their own values", am.status === 200 && pm.status === 200 && cort().length === 2 && amRow()?.ref_range_low === "6.2" && pmRow()?.ref_range_low === "2.3",
    JSON.stringify(cort().map((b) => [b.condition_label, b.ref_range_low])));
  check("2b. each band's label names its condition", /, AM$/.test(amRow()?.band_label || "") && /, PM$/.test(pmRow()?.band_label || ""), `${amRow()?.band_label} | ${pmRow()?.band_label}`);

  // 3) attest, unlock, delete
  const attAm = await call("POST", `${M}/analyte-values/Cortisol/attest-ref`, { ...ADULT, condition_label: "AM", attested_by: "Pat Director", attested_title: "Medical Director" }, T);
  const editAm = await call("PUT", `${M}/analyte-values/Cortisol`, { ...ADULT, condition_label: "AM", ref_range_low: "6.0", ref_range_high: "19.4", units: "ug/dL" }, T);
  const editPm = await call("PUT", `${M}/analyte-values/Cortisol`, { ...ADULT, condition_label: "PM", ref_range_low: "2.4", ref_range_high: "11.9", units: "ug/dL" }, T);
  check("3a. attesting AM locks only AM", attAm.status === 200 && amRow()?.ref_locked === 1 && pmRow()?.ref_locked === 0 && editAm.status === 409 && editPm.status === 200,
    `${attAm.status} ${editAm.status} ${editPm.status}`);
  await call("POST", `${M}/analyte-values/Cortisol/attest-ref`, { ...ADULT, condition_label: "PM", attested_by: "Pat Director", attested_title: "Medical Director" }, T);
  const unAm = await call("POST", `${M}/analyte-values/Cortisol/unlock-ref`, { ...ADULT, condition_label: "AM", reason: "re-verification" }, T);
  check("3b. with both attested, unlocking AM leaves PM locked", unAm.status === 200 && amRow()?.ref_locked === 0 && pmRow()?.ref_locked === 1 && pmRow()?.ref_attested_by === "Pat Director");
  const delAm = await call("DELETE", `${M}/analyte-values/Cortisol/band`, { ...ADULT, condition_label: "AM" }, T);
  const delPm = await call("DELETE", `${M}/analyte-values/Cortisol/band`, { ...ADULT, condition_label: "PM" }, T);
  check("3c. deleting AM leaves PM; a locked PM can't be deleted", delAm.status === 200 && delPm.status === 409 && cort().length === 1 && !!pmRow(), `${delAm.status} ${delPm.status} ${cort().length}`);

  // 4) female phases
  const F = { age_min_days: 6570, age_max_days: 999999, sex: "F", specimen_type: "Serum" };
  const phases = ["Follicular phase", "Midcycle", "Luteal phase", "Postmenopausal"];
  const puts = [];
  for (const [i, c] of phases.entries()) puts.push(await call("PUT", `${M}/analyte-values/FSH`, { ...F, condition_label: c, ref_range_low: String(i + 1), ref_range_high: String(i + 10), units: "mIU/mL" }, T));
  const fsh = sqlite.prepare("SELECT condition_label, ref_range_low FROM veritamap_analyte_values WHERE map_id = ? AND analyte = 'FSH' ORDER BY id").all(map.id) as any[];
  check("4. four female phase bands for FSH coexist", puts.every((p) => p.status === 200) && fsh.length === 4 && JSON.stringify(fsh.map((r) => r.condition_label)) === JSON.stringify(phases), JSON.stringify(fsh));

  // 5) a client that sends no condition
  const plain = await call("PUT", `${M}/analyte-values/Prolactin`, { ref_range_low: "4.8", ref_range_high: "23.3", critical_low: "1", units: "ng/mL" }, T);
  const mec = await call("POST", `${M}/analyte-values/Prolactin/mec-review`, { reviewed_at: "2026-12-22", recorded_by: "Pat Recorder" }, T);
  const list = (await call("GET", `${M}/analyte-values`, undefined, T)).body.filter((r: any) => r.analyte === "Prolactin");
  check("5. no condition sent: the no-condition band is written and read, and its MEC review lands on it",
    plain.status === 200 && plain.body.condition_label === "" && mec.status === 200 && list.length === 1 && list[0].mec_reviewed_by === "Pat Recorder" && list[0].condition_label === "",
    `${plain.status} ${mec.status} ${JSON.stringify(list)}`);

  // 6) normalization
  const spaced = await call("PUT", `${M}/analyte-values/FSH`, { ...F, condition_label: "  Pregnancy,   1st trimester ", ref_range_low: "0", ref_range_high: "0.5" }, T);
  const none = await call("PUT", `${M}/analyte-values/FSH`, { ...F, condition_label: "None", ref_range_low: "1", ref_range_high: "12" }, T);
  const long = await call("PUT", `${M}/analyte-values/FSH`, { ...F, condition_label: "x".repeat(61), ref_range_low: "1", ref_range_high: "2" }, T);
  check("6. conditions are trimmed, 'None' means no condition, an overlong one is refused",
    spaced.status === 200 && spaced.body.condition_label === "Pregnancy, 1st trimester" && none.status === 200 && none.body.condition_label === "" && long.status === 400,
    `${spaced.body.condition_label}|${none.body.condition_label}|${long.status}`);

  // 7) export
  await call("POST", `${M}/analyte-values/Cortisol/unlock-ref`, { ...ADULT, condition_label: "PM" }, T);
  await call("PUT", `${M}/analyte-values/Cortisol`, { ...ADULT, condition_label: "AM", ref_range_low: "6.2", ref_range_high: "19.4", units: "ug/dL" }, T);
  const xl = await call("POST", `${M}/excel`, {}, T);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await xl.r.arrayBuffer()) as any);
  let head: string[] = [];
  const out: Record<string, string>[] = [];
  for (const ws of wb.worksheets) {
    ws.eachRow((row) => {
      const v = Array.from(row.values as any[], (x) => (x && typeof x === "object" && "richText" in x ? x.richText.map((y: any) => y.text).join("") : String(x ?? "")));
      if (!head.length) { if (v.includes("Collection Condition")) head = v; return; }
      out.push(Object.fromEntries(head.map((h, i) => [h, v[i]])));
    });
    if (head.length) break;
  }
  const co = out.filter((r) => r.Analyte === "Cortisol");
  check("7. the export has Collection Condition, with Cortisol's AM and PM rows and their own ranges",
    head.indexOf("Collection Condition") === head.indexOf("Specimen Type") + 1 && co.length === 2
      && co.find((r) => r["Collection Condition"] === "AM")?.["Reference Range Low"] === "6.2" && co.find((r) => r["Collection Condition"] === "PM")?.["Reference Range Low"] === "2.4",
    JSON.stringify(co.map((r) => [r["Collection Condition"], r["Reference Range Low"]])));

  // 8) legacy PUT
  const legacy = await call("PUT", `/api/veritamap/maps/${map.id}/analyte-values/Prolactin`, { ref_range_low: "4.8", ref_range_high: "23.0" }, T);
  check("8. the legacy PUT writes the no-condition band", legacy.status === 200 && legacy.body.condition_label === "" && legacy.body.ref_range_high === "23.0", `${legacy.status} ${JSON.stringify(legacy.body).slice(0, 120)}`);

  server.close();
  console.log(failures === 0 ? "ALL PASS" : `${failures} FAIL`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
