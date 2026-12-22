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

/** For a query on labs with no alias. */
export const NOT_PRACTICE = "COALESCE(is_practice, 0) = 0";
/** For a query on labs aliased l (works on a LEFT JOIN: no lab reads as not practice). */
export const NOT_PRACTICE_L = "COALESCE(l.is_practice, 0) = 0";
/** For a query that has only a lab id column. */
export const NOT_PRACTICE_LAB_ID = (col: string) => `${col} NOT IN (SELECT id FROM labs WHERE COALESCE(is_practice, 0) = 1)`;

export const PRACTICE_NO_INVITES = "This is a practice lab, so nobody is invited into it and no email goes out from it. People reach it through their system's admin role.";

export function isPracticeLab(sqlite: any, labId: number | null | undefined): boolean {
  if (labId == null) return false;
  try {
    return Number((sqlite.prepare("SELECT COALESCE(is_practice, 0) AS p FROM labs WHERE id = ?").get(Number(labId)) as any)?.p || 0) === 1;
  } catch { return false; }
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
