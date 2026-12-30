// tests/integration/intake-templates.test.ts
//
// Receipt for the intake template downloads (Michael 2026-12-30, option 1; server/intakeTemplates.ts,
// shared/intakeTemplates.ts). Boots the REAL routes on a scratch DB and proves:
//   1. GET /api/intake-templates lists every template in shared/intakeTemplates.ts, signed out
//   2. every public workbook downloads signed out and is built to the customer-facing workbook standard: About first and
//      active, Laboratory second, Column Guide last, the Lists sheet very hidden, every sheet protected, the blank
//      identity line, header and footer on every sheet
//   3. Excel's limits on every dropdown and number check (title <= 32, message <= 255, which made Excel refuse two mocks),
//      and every dropdown's source names a sheet that is in the workbook
//   4. no data row holds a value (examples live only on the Column Guide), and no cell holds an em or en dash
//   5. marks: VeritaAssure, VeritaMap, VeritaScan, VeritaCheck carry the registered mark and no other product does
//   6. an unknown template is 404
//   7. signed in, the lab route carries that laboratory's own name and CLIA on About, the Laboratory sheet (locked) and
//      in every header and footer; a laboratory with no CLIA on file reads "Not on file" and its CLIA cell stays open
//   8. the lab route refuses someone who is not in that laboratory, and refuses a signed-out request
// Run (from bash): DB_PATH=.tmp-intake.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/intake-templates.test.ts
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const REGISTERED = ["VeritaAssure", "VeritaMap", "VeritaScan", "VeritaCheck"];

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { INTAKE_TEMPLATES } = await import("../../shared/intakeTemplates");
  const { default: ExcelJS } = await import("exceljs");
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const stamp = Date.now();
  const PW = ["Made", "up", "Pass", "31!"].join("-");
  const register = async (tag: string) => {
    const email = `intake-${tag.toLowerCase()}-${stamp}@example.com`;
    const reg = await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PW, name: `Intake ${tag}`, hipaa_acknowledged: true }) })).json();
    return { email, token: reg.token as string };
  };
  const provision = async (email: string, labName: string) => Number((await (await fetch(base + "/api/admin/provision-demo-lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: ADMIN, ownerEmail: email, labName, plan: "hospital" }) })).json()).labId);
  const open = async (buf: ArrayBuffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as any); return wb; };
  const allText = (wb: any) => {
    const out: string[] = [];
    wb.eachSheet((ws: any) => ws.eachRow((row: any) => row.eachCell((c: any) => { if (typeof c.value === "string") out.push(c.value); })));
    return out;
  };

  try {
    // 1
    const list = await (await fetch(`${base}/api/intake-templates`)).json();
    check("1  the list names every template, signed out", Array.isArray(list.templates) && list.templates.length === INTAKE_TEMPLATES.length && INTAKE_TEMPLATES.every((t) => list.templates.some((x: any) => x.key === t.key && x.file === t.file)), `${list.templates?.length}`);

    for (const t of INTAKE_TEMPLATES) {
      const r = await fetch(`${base}/api/intake-templates/${t.key}`);
      check(`2  ${t.key}: downloads signed out as a workbook`, r.status === 200 && (r.headers.get("content-type") || "").includes("spreadsheetml") && (r.headers.get("content-disposition") || "").includes(t.file), `${r.status}`);
      const wb = await open(await r.arrayBuffer());
      const names = wb.worksheets.map((w: any) => w.name);
      const want = ["About", "Laboratory", "Lists", ...t.sheets.map((s) => s.name), "Column Guide"];
      check(`2  ${t.key}: sheets in order (About first, Column Guide last)`, JSON.stringify(names) === JSON.stringify(want), names.join(", "));
      check(`2  ${t.key}: opens on About`, ((wb as any).views?.[0]?.activeTab ?? 0) === 0);
      check(`2  ${t.key}: Lists is very hidden`, (wb.getWorksheet("Lists") as any).state === "veryHidden");
      const about = wb.getWorksheet("About")!;
      check(`2  ${t.key}: About title and blank identity line`, about.getCell("A1").value === t.title && String(about.getCell("A2").value).startsWith("Prepared for: ____"));
      const visible = wb.worksheets.filter((w: any) => w.state !== "veryHidden");
      check(`2  ${t.key}: every visible sheet protected, header and footer on each`, visible.every((w: any) => !!w.sheetProtection?.sheet && String(w.headerFooter?.oddHeader || "").includes("see the Laboratory sheet") && String(w.headerFooter?.oddFooter || "").includes("see the Laboratory sheet")));

      // 3
      const bad: string[] = [];
      for (const ws of visible as any[]) {
        const model = ws.dataValidations?.model || {};
        for (const [ref, v] of Object.entries<any>(model)) {
          if ((v.errorTitle || "").length > 32) bad.push(`${ws.name}!${ref} title ${v.errorTitle.length}`);
          if ((v.error || "").length > 255) bad.push(`${ws.name}!${ref} message ${v.error.length}`);
          if (v.type === "list") {
            const f = String(v.formulae?.[0] || "");
            const sheet = f.includes("!") ? f.split("!")[0].replace(/^'|'$/g, "") : "";
            if (!sheet || !names.includes(sheet)) bad.push(`${ws.name}!${ref} source ${f}`);
          }
        }
      }
      check(`3  ${t.key}: every check within Excel's limits and every list source in the workbook`, bad.length === 0, bad.slice(0, 4).join("; "));

      // 4
      const filled: string[] = [];
      for (const s of t.sheets) {
        const ws = wb.getWorksheet(s.name)!;
        ws.eachRow((row: any, n: number) => { if (n === 1) return; row.eachCell((c: any) => { if (c.value !== null && c.value !== undefined && typeof c.value !== "object") filled.push(`${s.name}!${c.address}`); }); });
      }
      check(`4  ${t.key}: no data row holds a value`, filled.length === 0, filled.slice(0, 4).join(", "));
      const text = allText(wb);
      check(`4  ${t.key}: no em or en dash anywhere`, !text.some((s) => /[\u2013\u2014]/.test(s)));

      // 5
      const markBad = text.filter((s) => {
        for (const m of s.matchAll(/Verita[A-Z][A-Za-z]+(®|™)?/g)) {
          const name = m[0].replace(/[®™]$/, ""), mark = m[1];
          if (mark === "®" && !REGISTERED.includes(name)) return true;
          if (mark === "™" && REGISTERED.includes(name)) return true;
        }
        return false;
      });
      check(`5  ${t.key}: registered mark only on the four registered names`, markBad.length === 0, markBad.slice(0, 2).join(" | "));
    }

    // 6
    check("6  an unknown template is 404", (await fetch(`${base}/api/intake-templates/not-a-template`)).status === 404);

    // 7
    const A = await register("OwnerA"), B = await register("OwnerB");
    const labA = await provision(A.email, "Example Intake Lab A");
    const labB = await provision(B.email, "Example Intake Lab B");
    sqlite.prepare("UPDATE labs SET clia_number = ? WHERE id = ?").run("11D7650001", labA);
    sqlite.prepare("UPDATE labs SET clia_number = NULL WHERE id = ?").run(labB);
    const getLab = (labId: number, token?: string) => fetch(`${base}/api/labs/${labId}/intake-templates/test-menu`, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "X-Active-Lab-Id": String(labId) } });
    const ra = await getLab(labA, A.token);
    check("7  signed in: the lab route downloads", ra.status === 200, `${ra.status}`);
    const wa = await open(await ra.arrayBuffer());
    const idA = "Example Intake Lab A    CLIA: 11D7650001";
    check("7  About names the laboratory and its CLIA", String(wa.getWorksheet("About")!.getCell("A2").value) === `Prepared for: ${idA}`);
    const labSheet = wa.getWorksheet("Laboratory")!;
    // Excel's default is locked, so a locked cell carries no protection setting and reads back blank.
    const locked = (c: any) => (c.protection?.locked ?? true) === true;
    check("7  the Laboratory sheet holds both, locked", labSheet.getCell("B2").value === "Example Intake Lab A" && labSheet.getCell("B3").value === "11D7650001" && locked(labSheet.getCell("B2")) && locked(labSheet.getCell("B3")) && !locked(labSheet.getCell("B4")));
    check("7  every visible sheet's header and footer name it", wa.worksheets.filter((w: any) => w.state !== "veryHidden").every((w: any) => String(w.headerFooter?.oddHeader || "").includes(idA) && String(w.headerFooter?.oddFooter || "").includes(idA)));
    const rb = await getLab(labB, B.token);
    const wbB = await open(await rb.arrayBuffer());
    check("7  no CLIA on file: reads Not on file, and its cell stays open to type", String(wbB.getWorksheet("About")!.getCell("A2").value).endsWith("CLIA: Not on file") && wbB.getWorksheet("Laboratory")!.getCell("B3").protection?.locked === false);

    // 8
    const cross = await getLab(labB, A.token);
    const crossText = cross.status === 200 ? allText(await open(await cross.arrayBuffer())).join(" ") : "";
    check("8  someone not in the laboratory is refused, and never gets its name", cross.status !== 200 && !crossText.includes("Example Intake Lab B"), `${cross.status}`);
    check("8  a signed-out request to the lab route is refused", (await getLab(labA)).status === 401);
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
