// server/practiceLab.ts
//
// The practice lab (Michael Q107 = 1, 2026-12-22): one training lab inside a health system's organization, where its admins
// learn and build without consequence. It is a real lab row with labs.is_practice = 1, so every screen works in it, and
// it is fenced off from everything that reaches past it:
//   - System-wide readers leave it out: the system overview and its findings, roll-up groups, the cross-lab menu, system
//     quality, system documents, the API, the VeritaLab sites overview, and moving equipment or copying scans between labs.
//     (rollupGroups.ts rollupLabsFor and scopeLabIds, apiKeys.ts organizationApiLabs, policySharedDocuments.ts
//     organizationLabs, veritalabRegistry.ts, equipment.ts moveTargets, veritascanCarry.ts.)
//   - No email leaves it. Every nightly job's lab query leaves it out (NOT_PRACTICE / NOT_PRACTICE_LAB_ID below), and any
//     email a request inside a practice lab would send is held (holdPracticeEmail: the request runs in practiceContext and
//     the Resend client's send returns without sending). Invitations into it are refused (PRACTICE_NO_INVITES), so nobody
//     gets a seat or a sign-in through it.
//   - It is listed first in a person's lab list (GET /api/labs/me) and every page shows a "Practice lab" banner; its name
//     says it on every printout and export.
// A new nightly email job, or a new system-wide reader, must leave it out too: tests/integration/practice-lab.test.ts fails
// when a module server/index.ts schedules sends email without reading NOT_PRACTICE (internal info@ alerts are listed there).

import { AsyncLocalStorage } from "node:async_hooks";
import { Resend } from "resend";

// The fence also covers a system's leadership location (server/leadershipLocation.ts, labs.is_leadership = 1, Michael 2026-12-23):
// a place for the system's leadership to share files with Veritas, never a laboratory record, so every system-wide reader and
// nightly job leaves it out exactly as it leaves out the practice lab. Unlike the practice lab, people are invited into it and
// its email goes out (invitations); nothing in it is a module.
/** For a query on labs with no alias: not a practice lab and not a leadership location. */
export const NOT_PRACTICE = "(COALESCE(is_practice, 0) = 0 AND COALESCE(is_leadership, 0) = 0)";
/** For a query on labs aliased l (works on a LEFT JOIN: no lab reads as not fenced). */
export const NOT_PRACTICE_L = "(COALESCE(l.is_practice, 0) = 0 AND COALESCE(l.is_leadership, 0) = 0)";
/** For a query that has only a lab id column. */
export const NOT_PRACTICE_LAB_ID = (col: string) => `${col} NOT IN (SELECT id FROM labs WHERE COALESCE(is_practice, 0) = 1 OR COALESCE(is_leadership, 0) = 1)`;
/** The practice lab alone, aliased l, for a reader that should still reach a leadership location (its invitations). */
export const NOT_PRACTICE_ONLY_L = "COALESCE(l.is_practice, 0) = 0";

export const PRACTICE_NO_INVITES = "This is a practice lab, so nobody is invited into it and no email goes out from it. People reach it through their system's admin role.";

export function isPracticeLab(sqlite: any, labId: number | null | undefined): boolean {
  if (labId == null) return false;
  try {
    return Number((sqlite.prepare("SELECT COALESCE(is_practice, 0) AS p FROM labs WHERE id = ?").get(Number(labId)) as any)?.p || 0) === 1;
  } catch { return false; }
}

const ROLE_RANK: Record<string, number> = { owner: 3, admin: 2 };

/**
 * Who reaches a system's practice lab (Michael Q107 = 1, the follow-up): everyone with an active membership in one of the
 * system's real labs, with no invitation. Their row in the practice lab is VeritaAssure's (practice_auto = 1): admin if they
 * are an owner or admin of a real lab, otherwise a member who can edit everything there (nothing in it is a record). It is
 * withdrawn when they no longer belong to any of the system's real labs. A row someone made by hand is never touched. A
 * membership in the system's leadership location isn't a real lab and doesn't reach the practice lab.
 * Run on each GET /api/labs/me, so a person's lab list is always current. Organization admins reach it through their role.
 */
export function syncPracticeMemberships(sqlite: any, userId: number): void {
  const practice = sqlite.prepare(
    "SELECT id, organization_id FROM labs WHERE COALESCE(is_practice, 0) = 1 AND organization_id IS NOT NULL AND retired_at IS NULL"
  ).all() as { id: number; organization_id: number }[];
  if (!practice.length) return;
  const now = new Date().toISOString();
  for (const p of practice) {
    const roles = (sqlite.prepare(
      `SELECT m.role FROM lab_members m JOIN labs l ON l.id = m.lab_id
        WHERE m.user_id = ? AND m.status = 'active' AND l.organization_id = ? AND COALESCE(l.is_practice, 0) = 0 AND COALESCE(l.is_leadership, 0) = 0 AND l.retired_at IS NULL`
    ).all(userId, p.organization_id) as { role: string }[]).map((r) => String(r.role || ""));
    const row = sqlite.prepare("SELECT id, role, status, practice_auto FROM lab_members WHERE lab_id = ? AND user_id = ?").get(p.id, userId) as any;
    if (roles.length) {
      const role = roles.some((r) => (ROLE_RANK[r] || 0) >= 2) ? "admin" : "staff";
      if (!row) {
        sqlite.prepare(
          `INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at, practice_auto)
           VALUES (?, ?, ?, ?, 'active', 0, ?, ?, ?, 1)`
        ).run(p.id, userId, role, JSON.stringify({ mode: "edit_all" }), now, now, now);
      } else if (Number(row.practice_auto) === 1 && (row.status !== "active" || row.role !== role)) {
        sqlite.prepare("UPDATE lab_members SET status = 'active', role = ?, updated_at = ? WHERE id = ?").run(role, now, row.id);
      }
    } else if (row && Number(row.practice_auto) === 1 && row.status === "active") {
      sqlite.prepare("UPDATE lab_members SET status = 'removed', updated_at = ? WHERE id = ?").run(now, row.id);
    }
  }
}

/** Set for the length of a request made inside a practice lab (labScopeMiddleware). */
export const practiceContext = new AsyncLocalStorage<{ labId: number }>();

let held = 0;
/** How many emails have been held since the server started (for the test and the logs). */
export const practiceEmailsHeld = () => held;

/**
 * Every email the server sends goes through a Resend client's emails.send. Wrap that once at startup: inside a practice
 * lab's request it returns without sending, and the caller reads it as sent with no id.
 */
export function holdPracticeEmail(ResendCtor: any): void {
  try {
    const probe = new ResendCtor("re_practice_lab_probe");
    const proto = Object.getPrototypeOf(probe.emails);
    if (!proto || typeof proto.send !== "function" || proto.__practiceHold) return;
    const original = proto.send;
    proto.send = function (this: any, ...args: any[]) {
      const ctx = practiceContext.getStore();
      if (ctx) {
        held += 1;
        console.log(`[practice-lab] held an email from practice lab ${ctx.labId}`);
        return Promise.resolve({ data: { id: null, heldInPracticeLab: true }, error: null });
      }
      return original.apply(this, args);
    };
    proto.__practiceHold = true;
  } catch (err: any) {
    console.error("[practice-lab] could not wrap the email client:", err?.message || err);
  }
}

// Installed when this module loads (routes.ts imports it), so the server and the tests run with it.
holdPracticeEmail(Resend);
