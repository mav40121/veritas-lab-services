// tests/integration/edit-censored-drops.test.ts
//
// Receipt (2026-12-23) for GET /api/admin/veritacheck/edit-censored-drops: a save from Edit that dropped a censored value is counted
// from the study's edit history (audit_log 'study_edit' rows, server/studyEditHistory.ts). Boots the REAL routes on a throwaway DB
// with a made-up linearity study, saves it once the way the old Edit did (the "<17" replicate gone) and once keeping it, and proves:
//   1. the edit history records the drop as before "<17", after blank
//   2. the route counts it (one save, one value, one study, by lab id) and not the save that kept it; counts only, no names
//   3. the route refuses without the secret
// Run: rm -f .tmp-ecd.db && DB_PATH=.tmp-ecd.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/edit-censored-drops.test.ts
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
  const sqlite = (db as any).$client;
  const app = express();
  app.use(express.json({ limit: "5mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const call = async (method: string, p: string, body?: unknown, token?: string, labId?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(labId ? { "X-Active-Lab-Id": String(labId) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const email = `ecd-${Date.now()}@example.test`, pw = `Mu-${randomUUID()}`;
  const reg = await call("POST", "/api/auth/register", { email, password: pw, name: "Made Up Director", hipaa_acknowledged: true });
  const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: process.env.ADMIN_SECRET, ownerEmail: email, labName: "Made-up Edit Lab", plan: "hospital" })).body.labId as number;
  sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(Number(reg.body.user?.id ?? reg.body.id));
  const token = (await call("POST", "/api/auth/login", { email, password: pw })).body.token as string;
  const lt = (v: number) => ({ censored: true, censor_direction: "below", censor_value: v });
  const levels = (l1: unknown[]) => JSON.stringify({ analyte: "made-up", units: "mg/dL", levels: [
    { name: "L1", assigned_value: 20, replicates: l1 }, { name: "L2", assigned_value: 100, replicates: [100, 101, 99] }, { name: "L3", assigned_value: 150, replicates: [150, 149, 151] }] });
  const body = (dp: string) => ({ testName: "Made-up", instrument: "Made-up Analyzer", analyst: "MU", date: "2026-12-23", studyType: "linearity", cliaAllowableError: 0.1, teaIsPercentage: 1,
    teaUnit: "%", cliaAbsoluteFloor: null, cliaAbsoluteUnit: null, cliaPresetLabel: "Lab-defined", instruments: JSON.stringify(["Made-up Analyzer"]), dataPoints: dp, status: "pass", createdAt: new Date().toISOString() });
  const sid = (await call("POST", `/api/labs/${labId}/studies`, body(levels([lt(17), 19, 21])), token, labId)).body.id as number;
  const kept = await call("PUT", `/api/labs/${labId}/studies/${sid}`, { ...body(levels([lt(17), 19, 22])) }, token, labId);
  const dropped = await call("PUT", `/api/labs/${labId}/studies/${sid}`, { ...body(levels([19, 22])) }, token, labId);
  check("saves answered", kept.status === 200 && dropped.status === 200, `${kept.status} ${dropped.status}`);
  const edits = (sqlite.prepare("SELECT after_json FROM audit_log WHERE entity_type = 'study_edit' AND entity_id = ? ORDER BY id").all(String(sid)) as any[]).map((r) => JSON.parse(r.after_json));
  const last = edits[edits.length - 1]?.changes || [];
  check("1. the edit history records the drop: before <17, after not censored", last.some((c: any) => String(c.before).startsWith("<17") && !String(c.after).startsWith("<")), JSON.stringify(last).slice(0, 300));

  const no = await call("GET", "/api/admin/veritacheck/edit-censored-drops");
  check("3. refuses without the secret", no.status === 403);
  const r = await fetch(`${base}/api/admin/veritacheck/edit-censored-drops`, { headers: { "x-admin-secret": process.env.ADMIN_SECRET! } });
  const j: any = await r.json();
  check("2. counts the save that dropped it, not the one that kept it", r.status === 200 && j.savesDroppingCensored === 1 && j.studiesAffected === 1 && j.censoredValuesDropped >= 1, JSON.stringify(j));
  check("2. by lab id and type", j.byLab[String(labId)]?.studies === 1 && j.byType.linearity === 1, JSON.stringify(j.byLab));
  check("2. counts only, no names", !/Made|example\.test/.test(JSON.stringify(j)));
  server.close();
  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
