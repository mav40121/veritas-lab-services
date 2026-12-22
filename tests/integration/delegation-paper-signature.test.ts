// tests/integration/delegation-paper-signature.test.ts
//
// REQ-201 (Redington 2026-12-22, Michael Q106 = 1): a medical director who signs Letters of Delegation on paper. The lab's
// owner or an admin records the paper signature (server/delegationPaperSignature.ts): the director's name as signed, the
// date on the paper, where the original is kept, and an optional scan. The letter becomes active and counts everywhere a
// signed letter does; the record says it was signed on paper and who entered it, never that the owner signed. Scratch DB,
// made-up people.
// This pins:
//   1. an editor who isn't the owner, an admin or the director is refused; nothing changes
//   2. each missing or wrong field is refused with its code, nothing changes (name, date, future date, location, file type)
//   3. the owner records it with a scan: the letter is active, signed_with paper, signed_by_user_id empty, the paper fields
//      kept; the list carries the sentence and the scan; the scan downloads as sent; one audit row
//   4. a second recording is refused (409 NOT_DRAFT)
//   5. the GS letter now counts: VeritaComp's delegated GS list includes the person
//   6. the director's own electronic signature records signed_with electronic
//   7. the competency attestation (Michael Q111 = 1): electronic signing without it is refused and nothing changes; with it the
//      sentence and the moment are kept; a paper entry without the box keeps none, with the box keeps the sentence as of the
//      paper's date; the list carries both
// Run: npx tsx tests/integration/delegation-paper-signature.test.ts (scratch DB_PATH)

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { gsCompetencyDelegatedIds } from "../../server/competencyObserver";
import { competencyAttestationText } from "../../shared/delegationCompetencyAttestation";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}
// A 1 x 1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

async function main() {
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express(); app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app); await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address(); const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const call = async (method: string, p: string, body?: unknown, token?: string, labId?: number) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };
  const paper = async (letterId: number, fields: Record<string, string>, token: string, labId: number, file?: { buf: Buffer; name: string; type: string }) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    if (file) fd.append("file", new Blob([file.buf], { type: file.type }), file.name);
    const r = await fetch(`${base}/api/labs/${labId}/director-delegations/${letterId}/paper-signature`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "X-Active-Lab-Id": String(labId) }, body: fd });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };

  try {
    const PW = ["Zq", "lod", "7x!"].join("-");
    const email = `it-lod-paper-${Date.now()}@example.com`;
    const owner = (await call("POST", "/api/auth/register", { email, password: PW, name: "Morgan Chen", hipaa_acknowledged: true })).j;
    const tk = owner.token;
    const labId = Number((await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Paper Letter Lab", plan: "hospital" })).j.labId);
    const L = `/api/labs/${labId}`;
    await call("POST", `${L}/staff/lab`, { labName: "Paper Letter Lab", cliaNumber: "11D7654376", accreditationBody: "CLIA_ONLY", complexity: "high" }, tk, labId);
    const gs = Number((await call("POST", `${L}/staff/employees`, { lastName: "Ellis", firstName: "Jordan", highestComplexity: "H", roles: [{ role: "GS" }] }, tk, labId)).j.id);
    const letter = (await call("POST", `${L}/director-delegations`, { delegate_name: "Jordan Ellis", delegate_staff_employee_id: gs, position: "general_supervisor", complexity_scope: "high", responsibilities: { gs_orientation_training: true } }, tk, labId)).j;
    const id = Number(letter.id ?? letter.letter?.id);
    check("0. fixture: a GS on the roster and a draft GS letter for competency", gs > 0 && id > 0 && !gsCompetencyDelegatedIds(sqlite, labId).has(gs));

    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    const ok = { signedName: "Dr. Riley Moss, MD", signedDate: "2026-12-18", paperLocation: "Laboratory office, delegation binder" };
    const rowNow = () => sqlite.prepare("SELECT status, signed_with, signed_by_user_id, signed_name, signed_at, paper_signed_date, paper_location, paper_entered_by_user_id FROM director_delegations WHERE id = ?").get(id) as any;

    // 1. an editor who isn't the owner, an admin or the director
    const edEmail = `it-lod-editor-${Date.now()}@example.com`;
    const editor = (await call("POST", "/api/auth/register", { email: edEmail, password: PW, name: "Casey Tate", hipaa_acknowledged: true })).j;
    const edId = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(edEmail) as any).id);
    try {
      sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, created_at) VALUES (?, ?, 'editor', 'active', ?)").run(labId, edId, now);
    } catch {
      sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status) VALUES (?, ?, 'editor', 'active')").run(labId, edId);
    }
    const r1 = await paper(id, ok, editor.token, labId);
    check("1. an editor can't record it, and nothing changes", (r1.s === 403) && rowNow().status === "draft", `${r1.s} ${r1.j.code || r1.j.error}`);

    // 2. each refusal
    const r2a = await paper(id, { ...ok, signedName: " " }, tk, labId);
    const r2b = await paper(id, { ...ok, signedDate: "12/18/2026" }, tk, labId);
    const r2c = await paper(id, { ...ok, signedDate: "2099-01-01" }, tk, labId);
    const r2d = await paper(id, { ...ok, paperLocation: "x" }, tk, labId);
    const r2e = await paper(id, ok, tk, labId, { buf: Buffer.from("<html><body>hi</body></html>"), name: "scan.html", type: "text/html" });
    check("2. name, date, future date, location and file type are each refused, nothing changes",
      r2a.s === 400 && r2a.j.code === "NAME_REQUIRED" && r2b.j.code === "DATE_REQUIRED" && r2c.j.code === "FUTURE_DATE" && r2d.j.code === "LOCATION_REQUIRED"
      && r2e.s === 400 && r2e.j.code === "BAD_TYPE" && rowNow().status === "draft",
      [r2a, r2b, r2c, r2d, r2e].map((x) => `${x.s}:${x.j.code}`).join(" "));

    // 3. the owner records it, with a scan
    const ownerId = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any).id);
    const auditBefore = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM lab_audit_log WHERE lab_id = ? AND field_name = 'director_delegation' AND old_value = 'sign_paper'").get(labId) as any).n);
    const r3 = await paper(id, ok, tk, labId, { buf: PNG, name: "signed-letter.png", type: "image/png" });
    const row = rowNow();
    check("3a. the owner records it: active, on paper, nobody signed in VeritaAssure, the paper's date and place kept",
      r3.s === 200 && row.status === "active" && row.signed_with === "paper" && row.signed_by_user_id == null && row.signed_name === "Dr. Riley Moss, MD"
      && row.paper_signed_date === "2026-12-18" && String(row.signed_at).startsWith("2026-12-18") && row.paper_location === "Laboratory office, delegation binder" && Number(row.paper_entered_by_user_id) === ownerId,
      `${r3.s} ${JSON.stringify(row)}`);
    const list = (await call("GET", `${L}/director-delegations`, undefined, tk, labId)).j as any[];
    const listed = list.find((l) => Number(l.id) === id);
    check("3b. the list carries the sentence and the scan",
      /^Signed on paper by Dr\. Riley Moss, MD on December 18, 2026\. Original kept at Laboratory office, delegation binder\. Entered into VeritaAssure by Morgan Chen on /.test(listed?.paper_note || "") && Number(listed?.paper_scan_id) > 0 && !("file_data" in (listed || {})),
      String(listed?.paper_note));
    const scan = await fetch(`${base}${L}/director-delegations/${id}/paper-scan`, { headers: { Authorization: `Bearer ${tk}`, "X-Active-Lab-Id": String(labId) } });
    const scanBuf = Buffer.from(await scan.arrayBuffer());
    check("3c. the scan downloads as sent", scan.status === 200 && scan.headers.get("content-type") === "image/png" && scanBuf.equals(PNG), `${scan.status} ${scan.headers.get("content-type")} ${scanBuf.length}`);
    const auditAfter = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM lab_audit_log WHERE lab_id = ? AND field_name = 'director_delegation' AND old_value = 'sign_paper'").get(labId) as any).n);
    check("3d. one audit row", auditAfter === auditBefore + 1, `${auditBefore} -> ${auditAfter}`);

    // 4. once more
    const r4 = await paper(id, ok, tk, labId);
    check("4. a second recording is refused", r4.s === 409 && r4.j.code === "NOT_DRAFT", `${r4.s} ${r4.j.code}`);

    // 5. the letter counts
    check("5. VeritaComp now counts the GS as delegated for competency", gsCompetencyDelegatedIds(sqlite, labId).has(gs));

    // 6. the director's own electronic signature
    const second = (await call("POST", `${L}/director-delegations`, { delegate_name: "Ana Reyes", position: "technical_supervisor", complexity_scope: "high", responsibilities: {} }, tk, labId)).j;
    const id2 = Number(second.id ?? second.letter?.id);
    sqlite.prepare("UPDATE labs SET medical_director_email = ? WHERE id = ?").run(email, labId);
    const r6no = await call("POST", `${L}/director-delegations/${id2}/sign`, { signed_name: "Morgan Chen" }, tk, labId);
    const r6false = await call("POST", `${L}/director-delegations/${id2}/sign`, { signed_name: "Morgan Chen", competency_attested: false }, tk, labId);
    const still = sqlite.prepare("SELECT status, competency_attested_at FROM director_delegations WHERE id = ?").get(id2) as any;
    check("7a. signing without the competency attestation is refused, and the letter stays a draft",
      r6no.s === 400 && r6no.j.code === "ATTESTATION_REQUIRED" && r6false.s === 400 && still.status === "draft" && still.competency_attested_at == null, `${r6no.s} ${r6no.j.code} ${r6false.s} ${JSON.stringify(still)}`);
    const r6 = await call("POST", `${L}/director-delegations/${id2}/sign`, { signed_name: "Morgan Chen", competency_attested: true }, tk, labId);
    const row2 = sqlite.prepare("SELECT status, signed_with, signed_at, competency_attested_at, competency_attestation FROM director_delegations WHERE id = ?").get(id2) as any;
    check("6. the director's electronic signature records signed_with electronic", r6.s === 200 && row2.status === "active" && row2.signed_with === "electronic", `${r6.s} ${r6.j.error || ""} ${JSON.stringify(row2)}`);
    check("7b. with it, the sentence as attested and the moment are kept",
      row2.competency_attestation === competencyAttestationText("Ana Reyes") && row2.competency_attested_at === row2.signed_at
      && /^I attest that I have assessed Ana Reyes and found this individual competent to perform the responsibilities delegated in this letter\.$/.test(row2.competency_attestation),
      JSON.stringify(row2));

    // 7. paper, with and without the box
    const paperRow = sqlite.prepare("SELECT competency_attested_at, competency_attestation FROM director_delegations WHERE id = ?").get(id) as any;
    check("7c. a paper entry without the box keeps no attestation", paperRow.competency_attested_at == null && paperRow.competency_attestation == null, JSON.stringify(paperRow));
    const third = (await call("POST", `${L}/director-delegations`, { delegate_name: "Riley Park", position: "technical_supervisor", complexity_scope: "high", responsibilities: {} }, tk, labId)).j;
    const id3 = Number(third.id ?? third.letter?.id);
    const r7 = await paper(id3, { ...ok, competencyAttested: "true" }, tk, labId);
    const row3 = sqlite.prepare("SELECT status, signed_with, competency_attested_at, competency_attestation FROM director_delegations WHERE id = ?").get(id3) as any;
    check("7d. a paper entry with the box keeps the sentence as of the paper's date",
      r7.s === 200 && row3.status === "active" && row3.signed_with === "paper" && row3.competency_attested_at === "2026-12-18" && row3.competency_attestation === competencyAttestationText("Riley Park"),
      `${r7.s} ${JSON.stringify(row3)}`);
    const list7 = (await call("GET", `${L}/director-delegations`, undefined, tk, labId)).j as any[];
    const att = (lid: number) => list7.find((l) => Number(l.id) === lid);
    check("7e. the list carries each letter's attestation", !!att(id2)?.competency_attested_at && !!att(id3)?.competency_attested_at && att(id)?.competency_attested_at == null);
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
