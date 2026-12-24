// tests/integration/accept-despite-fail.test.ts
//
// Receipt for M5 (Michael 2026-12-23, option 1): ticking "Accepted" on a VeritaCheck study whose verdict is FAIL needs a written
// reason, single sign-off and Sign-off Group alike; 400 with a clear code without one, 500 characters at most, no patient
// information; stored with the sign-off and printed on page 1 inside the director or designee review block ("Accepted despite
// FAIL: <reason>"). Not accepted needs none, a PASS needs none, and a study signed before prints as it always did. Boots the REAL
// routes on a throwaway DB (DB_PATH from the runner) with made-up studies.
//
// Run: rm -f .tmp-adf.db && DB_PATH=.tmp-adf.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/accept-despite-fail.test.ts
import http from "node:http";
import express from "express";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { studyReportHtml } = await import("../../server/pdfReport");
  const { studyRowToClient } = await import("../../server/studyPdf");
  const { computeStudyResults } = await import("../../client/src/lib/studyResults");
  const sqlite = (db as any).$client;
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Acc", "ept", "44!"].join("-");
  const call = async (method: string, p: string, body?: unknown, token?: string, lab?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const email = `adf-${Date.now()}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: PW, name: "Owner A", hipaa_acknowledged: true });
  const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "Made-up Accept Lab", plan: "hospital" })).body.labId as number;
  const userId = Number(reg.body.user?.id ?? reg.body.id);
  sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
  const token = (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string;
  sqlite.prepare("UPDATE labs SET medical_director_email = ?, medical_director_name = 'Owner A', clia_number = '99D9999992' WHERE id = ?").run(email, labId);
  const L = `/api/labs/${labId}`;
  const AN = "Made-up Analyzer";
  const mk = async (name: string, values: number[]) => {
    const r = await call("POST", `${L}/studies`, {
      testName: name, instrument: AN, analyst: "MU", date: "2026-12-23", studyType: "cal_ver", cliaAllowableError: 4, teaIsPercentage: 0, teaUnit: "mmol/L",
      cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Sodium (±4 mmol/L)", instruments: JSON.stringify([AN]),
      dataPoints: JSON.stringify([120, 130, 140].map((e, i) => ({ level: i + 1, expectedValue: e, instrumentValues: { [AN]: values[i] } }))), status: "pass", createdAt: new Date().toISOString(),
    }, token, labId);
    return r.body.id as number;
  };
  const row = (id: number) => sqlite.prepare("SELECT status, lifecycle_state, finalized_decision, finalized_accept_reason FROM studies WHERE id = ?").get(id) as any;
  const sign = (id: number, body: Record<string, unknown>) => call("POST", `${L}/studies/${id}/finalize`, { signature: "Owner A", password: PW, ...body }, token, labId);
  const REASON = "Made-up reason: the director reviewed the failing level against the package insert claim & accepted it.";

  // 1. Single sign-off.
  const fail1 = await mk("Sodium FAIL one", [120, 137, 140]);
  check("1. the made-up study reads FAIL", row(fail1)?.status === "fail", JSON.stringify(row(fail1)));
  const noReason = await sign(fail1, { decision: "accepted" });
  check("1. Accepted on a FAIL with no reason: 400 ACCEPT_REASON_REQUIRED, nothing signed", noReason.status === 400 && noReason.body.code === "ACCEPT_REASON_REQUIRED" && row(fail1).lifecycle_state !== "finalized", JSON.stringify(noReason));
  const blank = await sign(fail1, { decision: "accepted", acceptReason: "   " });
  check("1. a blank reason is no reason", blank.status === 400 && blank.body.code === "ACCEPT_REASON_REQUIRED");
  const long = await sign(fail1, { decision: "accepted", acceptReason: "x".repeat(501) });
  check("1. 501 characters: 400 ACCEPT_REASON_TOO_LONG", long.status === 400 && long.body.code === "ACCEPT_REASON_TOO_LONG", JSON.stringify(long.body));
  const phi = await sign(fail1, { decision: "accepted", acceptReason: "Patient MRN 12345678 was fine" });
  check("1. a reason that looks like patient information: 400 PHI_REFUSED", phi.status === 400 && phi.body.code === "PHI_REFUSED", JSON.stringify(phi.body));
  const bad = `x-${randomUUID()}`; // made up at run time: any but the owner's
  const wrongPw = await sign(fail1, { decision: "accepted", password: bad });
  check("1. the reason is checked before the password (a missing reason never counts as a try)", wrongPw.status === 400 && wrongPw.body.code === "ACCEPT_REASON_REQUIRED");
  const ok = await sign(fail1, { decision: "accepted", acceptReason: `  ${REASON}  ` });
  check("1. with a reason: signed, the reason stored trimmed", ok.status === 200 && row(fail1).lifecycle_state === "finalized" && row(fail1).finalized_decision === "accepted" && row(fail1).finalized_accept_reason === REASON, JSON.stringify(row(fail1)));
  const max = await mk("Sodium FAIL max", [120, 137, 140]);
  const atMax = await sign(max, { decision: "accepted", acceptReason: "y".repeat(500) });
  check("1. exactly 500 characters is taken", atMax.status === 200 && row(max).finalized_accept_reason?.length === 500);
  const notAcc = await mk("Sodium FAIL not accepted", [120, 137, 140]);
  const na = await sign(notAcc, { decision: "not_accepted" });
  check("1. Not accepted on a FAIL needs no reason and stores none", na.status === 200 && row(notAcc).finalized_decision === "not_accepted" && row(notAcc).finalized_accept_reason == null, JSON.stringify(row(notAcc)));
  const passId = await mk("Sodium PASS", [120, 131, 140]);
  const pa = await sign(passId, { decision: "accepted", acceptReason: "ignored for a pass" });
  check("1. a PASS signed Accepted needs no reason and stores none", pa.status === 200 && row(passId).status === "pass" && row(passId).finalized_accept_reason == null, JSON.stringify(row(passId)));

  // 2. Sign-off Group: one reason, kept on the FAIL members only.
  const gFail = await mk("Sodium group FAIL", [120, 137, 140]);
  const gPass = await mk("Sodium group PASS", [120, 131, 140]);
  const grp = await call("POST", `${L}/veritacheck/signoff-groups`, { name: "Made-up group" }, token, labId);
  const gid = grp.body.id ?? grp.body.group?.id;
  await call("POST", `${L}/veritacheck/signoff-groups/${gid}/studies`, { studyIds: [gFail, gPass] }, token, labId);
  const gNo = await call("POST", `${L}/veritacheck/signoff-groups/${gid}/sign`, { signature: "Owner A", password: PW, decision: "accepted" }, token, labId);
  check("2. group Accepted holding a FAIL, no reason: 400 ACCEPT_REASON_REQUIRED, nothing signed", gNo.status === 400 && gNo.body.code === "ACCEPT_REASON_REQUIRED" && row(gFail).lifecycle_state !== "finalized", `${grp.status} ${JSON.stringify(grp.body).slice(0, 120)} | ${JSON.stringify(gNo)}`);
  const gOk = await call("POST", `${L}/veritacheck/signoff-groups/${gid}/sign`, { signature: "Owner A", password: PW, decision: "accepted", acceptReason: REASON }, token, labId);
  check("2. with a reason: both signed, the reason on the FAIL study only", gOk.status === 200 && row(gFail).finalized_accept_reason === REASON && row(gPass).lifecycle_state === "finalized" && row(gPass).finalized_accept_reason == null, JSON.stringify({ r: gOk.body, f: row(gFail), p: row(gPass) }));

  // 3. Page 1 prints it inside the review block; a study signed before prints as before.
  const html = async (id: number) => {
    const st = studyRowToClient(sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(id));
    return studyReportHtml(st, computeStudyResults(st), "99D9999992").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
  };
  const h1 = await html(fail1);
  const reviewAt = h1.toLowerCase().indexOf("laboratory director or designee review");
  check("3. the PDF prints \"Accepted despite FAIL: <reason>\" inside the review block", reviewAt >= 0 && h1.indexOf(`Accepted despite FAIL: ${REASON}`) > reviewAt, h1.slice(Math.max(0, reviewAt), reviewAt + 500));
  const hNa = await html(notAcc);
  check("3. Not accepted prints no reason line", !hNa.includes("Accepted despite FAIL"));
  sqlite.prepare("UPDATE studies SET finalized_accept_reason = NULL WHERE id = ?").run(max); // as a study signed before this rule reads
  check("3. a FAIL signed Accepted before the rule (no reason) prints no reason line", !(await html(max)).includes("Accepted despite FAIL"));
  await new Promise((r) => setTimeout(r, 300));
  const audits = sqlite.prepare("SELECT entity_id, after_json FROM audit_log WHERE entity_type = 'study_signature' ORDER BY id").all() as any[];
  const txt = audits.find((a) => String(a.entity_id) === String(fail1));
  check("3. the sign-off's audit row keeps the reason", String(txt?.after_json || "").includes(JSON.stringify(REASON).slice(1, -1)), JSON.stringify(audits.map((a) => [a.entity_id, String(a.after_json).slice(0, 80)])).slice(0, 400));
  check("3. the reason is escaped on page 1 (\"&\" printed as text)", (await (async () => { const st = studyRowToClient(sqlite.prepare("SELECT * FROM studies WHERE id = ?").get(fail1)); return studyReportHtml(st, computeStudyResults(st), "99D9999992"); })()).includes("claim &amp; accepted it"));

  server.close();
  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
