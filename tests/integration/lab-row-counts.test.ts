// tests/integration/lab-row-counts.test.ts
//
// GET /api/admin/lab-row-counts (server/exportAll.ts exportRowCounts; Michael 2026-12-22, after Lifepoint's new labs showed
// his own account's VeritaQA indicators): for each lab, how many rows "Download all records" would hand back that are the
// lab's own, and how many it gets only through its owner's account. Scratch DB, made-up people. This pins:
//   1. a lab's own row counts as own; the owner's row with no lab counts as fromOwner in each of the owner's labs
//   2. another owner's rows count nowhere
//   3. the secret is taken from the header only; bad lab ids are refused; an unknown lab says missing
//   4. it writes nothing
// Run: npx tsx tests/integration/lab-row-counts.test.ts (scratch DB_PATH)

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

async function main() {
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express(); app.use(express.json());
  const server = http.createServer(app); await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address(); const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const post = async (p: string, body: unknown) => {
    const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return r.json() as Promise<any>;
  };
  const counts = async (q: string, headers: Record<string, string> = { "x-admin-secret": ADMIN }) => {
    const r = await fetch(`${base}/api/admin/lab-row-counts${q}`, { headers });
    let j: any = {}; try { j = await r.json(); } catch { /* not JSON */ }
    return { s: r.status, j };
  };

  try {
    const PW = ["Zq", "cnt", "7x!"].join("-");
    const stamp = Date.now();
    const ownerEmail = `it-rowcount-owner-${stamp}@example.com`, otherEmail = `it-rowcount-other-${stamp}@example.com`;
    await post("/api/auth/register", { email: ownerEmail, password: PW, name: "Made Up Owner", hipaa_acknowledged: true });
    await post("/api/auth/register", { email: otherEmail, password: PW, name: "Made Up Other", hipaa_acknowledged: true });
    const A = Number((await post("/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail, labName: "Count Lab A", plan: "hospital" })).labId);
    const B = Number((await post("/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail, labName: "Count Lab B", plan: "hospital" })).labId);
    const C = Number((await post("/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: otherEmail, labName: "Count Lab C", plan: "hospital" })).labId);
    const ownerId = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(ownerEmail) as any).id);
    const otherId = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(otherEmail) as any).id);
    const now = new Date().toISOString();
    const dept = sqlite.prepare("INSERT INTO pi_departments (account_id, lab_id, name, sort_order, active, created_at) VALUES (?, ?, ?, 0, 1, ?)");
    dept.run(ownerId, null, "Owner account-wide", now);
    dept.run(ownerId, A, "Lab A own", now);
    dept.run(otherId, null, "Other owner account-wide", now);
    dept.run(otherId, C, "Lab C own", now);
    check("0. fixture: two labs on one owner, one on another", A > 0 && B > 0 && C > 0 && A !== B);

    // 1 and 2
    const before = Number((sqlite.prepare("SELECT total_changes() AS n").get() as any).n);
    const r = await counts(`?labIds=${A},${B},${C},999999`);
    const after = Number((sqlite.prepare("SELECT total_changes() AS n").get() as any).n);
    const lab = (id: number) => (r.j.labs || []).find((l: any) => l.labId === id);
    const pi = (id: number) => (lab(id)?.tables || []).find((t: any) => t.table === "pi_departments");
    check("1a. lab A: its own department is own, the owner's account-wide one is fromOwner",
      r.s === 200 && pi(A)?.own === 1 && pi(A)?.fromOwner === 1 && pi(A)?.module === "VeritaQA", `${r.s} ${JSON.stringify(pi(A))}`);
    check("1b. lab B, with nothing of its own: the owner's account-wide one only", pi(B)?.own === 0 && pi(B)?.fromOwner === 1, JSON.stringify(pi(B)));
    check("1c. each lab names its owner and totals its tables", lab(A)?.ownerUserId === ownerId && lab(B)?.own === (lab(B)?.tables || []).reduce((n: number, t: any) => n + t.own, 0));
    check("2. the other owner's rows count only in its own lab", pi(C)?.own === 1 && pi(C)?.fromOwner === 1 && pi(B)?.fromOwner === 1, `${JSON.stringify(pi(C))}`);
    check("3a. an unknown lab says missing", lab(999999)?.missing === true);

    // 3
    const noHeader = await counts(`?labIds=${A}&secret=${encodeURIComponent(ADMIN)}`, {});
    const wrong = await counts(`?labIds=${A}`, { "x-admin-secret": "nope" });
    const bad = [await counts(""), await counts("?labIds=0"), await counts("?labIds=a,b"), await counts(`?labIds=${Array.from({ length: 201 }, (_, i) => i + 1).join(",")}`)];
    check("3b. the secret only from the header", noHeader.s === 403 && wrong.s === 403, `${noHeader.s} ${wrong.s}`);
    check("3c. no ids, a zero, letters or more than 200 are refused", bad.every((x) => x.s === 400 && x.j.code === "BAD_LAB_IDS"), bad.map((x) => x.s).join(","));

    // 4
    check("4. it writes nothing", after === before, `${before} -> ${after}`);
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
