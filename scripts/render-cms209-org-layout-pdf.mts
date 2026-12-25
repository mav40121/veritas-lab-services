// Renders the same made-up 8-person roster (scripts/render-cms209-lines-pdf.mts) as a CMS 209 from a lab inside an
// organization, before and after the organization is set to per_position (server/cms209Layout.ts; Lifepoint Health,
// Michael 2026-12-24: "match their 209 to the email layout"). The layout is read the way both PDF routes read it,
// cms209LayoutForLab on the lab's id, from a scratch database (DB_PATH); nothing real is read or written.
// Prints each one's line count (cms209Model) and page count, and writes both PDFs. Look at every page.
// Run: DB_PATH=.tmp-render209.db npx tsx scripts/render-cms209-org-layout-pdf.mts <before.pdf> <after.pdf>
import { writeFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { db } from "../server/db";
import { cms209LayoutForLab } from "../server/cms209Layout";
import { cms209Model, generateCMS209PDF } from "../server/pdfReport";

const R = (role: string, s: number | null = null) => ({ role, specialty_number: s });
const p = (last: string, first: string, mh: "M" | "H", roles: { role: string; specialty_number: number | null }[]) => ({
  last_name: last, first_name: first, middle_initial: null, highest_complexity: mh, performs_testing: 1, qualifications_text: null, roles,
});
const base = {
  lab: { lab_name: "Made-up Valley Hospital Laboratory", clia_number: "99D9999999", lab_address_street: "1 Sample Way",
    lab_address_city: "Nowhere", lab_address_state: "TN", lab_address_zip: "00000" },
  medicalDirectorName: "Paul Ardent",
  employees: [
    p("Birch", "Nora", "H", [R("CT")]),
    p("Crane", "Lena", "H", [R("TC", 7), R("TC", 8), R("TS", 8), R("GS"), R("TP")]),
    p("Dale", "Iris", "H", [R("TC", 9), R("TS", 9), R("GS"), R("TP")]),
    p("Ennis", "Kay", "H", [R("TP")]),
    p("Frost", "Vida", "M", [R("TC", 3), R("TC", 4)]),
    p("Gale", "Hope", "M", [R("TP")]),
    p("Hart", "Rob", "M", [R("TP")]),
    p("Ardent", "Paul", "H", [R("LD"), R("CC"), R("TS", 13), R("TS", 14), R("TS", 15), R("TS", 16), R("GS"), R("CT_GS")]),
  ],
  specialties: { 3: "Mycology", 4: "Parasitology", 7: "Chemistry", 8: "Hematology", 9: "Immunohematology", 13: "Dermatopathology" },
};

const sqlite = (db as any).$client;
const now = new Date().toISOString();
const orgId = Number(sqlite.prepare("INSERT INTO organizations (name, created_at, updated_at) VALUES ('Made-up Health System', ?, ?)").run(now, now).lastInsertRowid);
const ownerId = Number(sqlite.prepare("INSERT INTO users (email, password_hash, name, created_at) VALUES ('render209@example.test', 'x', 'Made Up Owner', ?)").run(now).lastInsertRowid);
const labId = Number(sqlite.prepare("INSERT INTO labs (lab_name, clia_number, organization_id, owner_user_id) VALUES ('Made-up Valley Hospital Laboratory', '99D9999999', ?, ?)").run(orgId, ownerId).lastInsertRowid);

const render = async (out: string, label: string) => {
  const layout = cms209LayoutForLab(sqlite, labId);
  const input = { ...base, layout };
  const lines = cms209Model(input as any).blocks.flat().length;
  const buf = await generateCMS209PDF(input as any, null);
  writeFileSync(out, buf);
  const pages = (await PDFDocument.load(buf)).getPageCount();
  console.log(`${label}: layout ${layout}, ${lines} lines, ${pages} pages (${pages - 1} form sheet${pages - 1 === 1 ? "" : "s"} + the specialty page) -> ${out}`);
};

await render(process.argv[2] || "cms209_before.pdf", "BEFORE (organization with no layout set, what every lab prints today)");
sqlite.prepare("UPDATE organizations SET cms209_layout = 'per_position' WHERE id = ?").run(orgId);
await render(process.argv[3] || "cms209_after.pdf", "AFTER (organization set to per_position)");
