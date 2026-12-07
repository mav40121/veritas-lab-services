// Sentry must be initialized BEFORE any other imports that might throw at
// load time so it can capture early-startup errors. Guarded by env var so
// the app boots without Sentry when SENTRY_DSN is unset (e.g. local dev).
import * as Sentry from "@sentry/node";
import { SENTRY_DATA_COLLECTION, sentryBreadcrumbFilter, sentryEventFilter } from "@shared/sentryDataCollection";
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || "production",
    tracesSampleRate: 0,
    dataCollection: SENTRY_DATA_COLLECTION, // no personal information (shared/sentryDataCollection.ts)
    beforeBreadcrumb: sentryBreadcrumbFilter,
    beforeSend: sentryEventFilter,
  });
}

import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import { apiV1BodyParsers } from "./apiV1";
import { serveStatic } from "./static";
import path from "path";
import { loadCsp, cspHeaderName, imgTrialCsp } from "./securityHeaders";
import { createServer } from "http";
import { requestLogLine } from "./logRedact";

// Fail loud if required secrets are missing - catches Railway env var misconfigurations at deploy time
const REQUIRED_SECRETS = ["JWT_SECRET", "ADMIN_SECRET", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] as const;
const missingSecrets = REQUIRED_SECRETS.filter((key) => !process.env[key]);
if (missingSecrets.length > 0) {
  console.error(`[startup] FATAL: missing required environment variables: ${missingSecrets.join(", ")}`);
  process.exit(1);
}

const app = express();
// Do not announce the framework (a pentest flags X-Powered-By: Express; 2026-10-16, Q47 = 1).
app.disable("x-powered-by");
app.set("trust proxy", true);
const httpServer = createServer(app);

// 301-redirect apex domain to www (fixes Google Search Console HTTP 405 on apex)
app.use((req, res, next) => {
  const host = req.hostname;
  if (host === 'veritaslabservices.com') {
    return res.redirect(301, `https://www.veritaslabservices.com${req.originalUrl}`);
  }
  next();
});

// Security response headers. Improves trust signals for corporate URL reputation
// crawlers (Microsoft SmartScreen, Cisco Umbrella, Forcepoint, McAfee TrustedSource).
// Content-Security-Policy (2026-10-16): built from the production index.html (inline scripts allowed
// by exact hash only). Enforced by default since 2026-10-16; CSP_REPORT_ONLY=1 reverts to report-only, because a wrong CSP can silently
// break the React app, fonts, GA4, and Stripe Checkout. See server/securityHeaders.ts.
let cspValue: string | null | undefined;
app.use((req, res, next) => {
  if (cspValue === undefined) cspValue = process.env.NODE_ENV === "production" ? loadCsp(path.resolve(__dirname, "public", "index.html")) : null;
  if (cspValue) res.setHeader(cspHeaderName(), cspValue);
  // Report-only trial of a narrower img-src (securityHeaders.ts IMG_SRC_TRIAL); only beside the enforced policy.
  if (cspValue && cspHeaderName() === "Content-Security-Policy") res.setHeader("Content-Security-Policy-Report-Only", imgTrialCsp());
  // HSTS: force HTTPS for one year, including subdomains. Cert is Let's Encrypt
  // and we are 100% HTTPS today, so this is safe to commit to.
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  // Prevent MIME-sniffing.
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Block external sites from iframing us (clickjacking defense). SAMEORIGIN
  // keeps same-origin embeds working.
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  // Limit referrer leakage on cross-origin navigations.
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  // Explicitly deny powerful browser features the app does not use,
  // except camera which is needed by VeritaStock barcode scanning
  // (parking-lot #29 Phase 3). camera=(self) lets our own origin
  // request camera access; third-party iframes embedded on our pages
  // still cannot.
  res.setHeader(
    "Permissions-Policy",
    "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=()",
  );
  next();
});

// CORS - allow requests from the deployed frontend and localhost
app.use((req, res, next) => {
  const allowedOrigins = new Set([
    "https://www.perplexity.ai",
    "https://sites.pplx.app",
    "http://localhost:5000",
    "http://127.0.0.1:5000",
    "https://veritaslabservices.com",
    "https://www.veritaslabservices.com",
    // VeritaStock™ inventory front door: same app + DB, served on its own
    // domain, so browsers there make cross-origin API calls to this service.
    "https://veritastock.com",
    "https://www.veritastock.com",
    ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL] : []),
  ]);
  const origin = req.headers.origin || "";
  if (allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

// Stripe webhook needs raw body — must be registered BEFORE express.json()
app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));

// The API (/api/v1, B27 security review): its own 512 KB JSON parser runs first, so a larger body is refused before the 5 MB parser
// below reads it; that parser then leaves the body alone. Every other route keeps the 5 MB limit.
app.use("/api/v1", ...apiV1BodyParsers(express));

app.use(
  express.json({
    // Default is 100KB, which a large VeritaComp assessment overruns: a
    // technical competency PUT/POST resends every method group x 6 elements
    // (a 24-method-group program is ~144 item objects), and a big lab can
    // carry far more. That produced a 413 "request entity too large" on the
    // edit/create path. 5MB covers the largest realistic competency payload
    // with headroom; auth + rate limits remain the abuse controls.
    limit: "5mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);

app.use(express.urlencoded({ extended: false }));

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;

  res.on("finish", () => {
    if (path.startsWith("/api")) log(requestLogLine(req.method, path, res.statusCode, Date.now() - start));
  });

  next();
});

(async () => {
  // Seed demo data
  try {
    const { seedDemoData } = await import("./seedDemo");
    await seedDemoData();
  } catch (err: any) {
    console.error("[seed] Demo data seed error:", err.message);
  }

  // Verify demo data integrity -- restores any accidentally deleted demo studies
  try {
    const { verifyDemoIntegrity } = await import("./demoGuard");
    await verifyDemoIntegrity();
  } catch (err: any) {
    console.error("[demoGuard] Integrity check error:", err.message);
  }

  // Backfill clia_absolute_floor for studies missing it (must run before recompute)
  try {
    const { backfillAbsoluteFloorOnStartup } = await import("./backfillAbsoluteFloor");
    backfillAbsoluteFloorOnStartup();
  } catch (err: any) {
    console.error("[backfill] Startup backfill import error:", err.message);
  }

  // BUG-045 (2026-10-13): the startup "re-key VeritaPolicy seat-user rows to owner" backfill is removed. It was a
  // one-time fix for rows written under req.userId before the routes moved to the owner, but VeritaPolicy data is
  // now lab-scoped (UNIQUE(lab_id) settings; lab_id-keyed statuses), so on every boot it deleted LIVE rows by user_id:
  // an owner holding a seat in their own pool ("seat 102 -> owner 102") lost the lab's settings row and every policy
  // status they had set (Redington lab 34: 5 settings rows and 7 master-list statuses, 10/9-10/13), and a seat user
  // who also owns a lab lost that lab's settings ("seat 17 -> owner 81", 10/8). Nothing reads by seat user_id now.

  // Recompute pass/fail status for all existing studies to fix any stale values
  try {
    const { recomputeAllStudyStatuses } = await import("./routes");
    recomputeAllStudyStatuses();
  } catch (err: any) {
    console.error("[migration] Study status recompute error:", err.message);
  }

  // Schedule nightly snapshot at midnight UTC
  // Runs once at startup to catch any missed snapshot, then schedules daily
  try {
    const { runNightlySnapshots } = await import("./audit");
    const scheduleNightlySnapshot = () => {
      const now = new Date();
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      const msUntilMidnight = midnight.getTime() - now.getTime();
      setTimeout(() => {
        console.log("[snapshot] Running nightly snapshot...");
        runNightlySnapshots();
        // Schedule again for next midnight
        setInterval(() => {
          console.log("[snapshot] Running nightly snapshot...");
          runNightlySnapshots();
        }, 24 * 60 * 60 * 1000);
      }, msUntilMidnight);
      console.log(`[snapshot] Nightly snapshot scheduled in ${Math.round(msUntilMidnight / 60000)} minutes`);
    };
    scheduleNightlySnapshot();
  } catch (err: any) {
    console.error("[snapshot] Scheduler setup error:", err.message);
  }

  // Nightly PHI scan (Q56 item 4, 2026-10-16): server/phiNightly.ts, 05:00 UTC daily, logs to phi_scan_log and
  // emails info@ on any finding. Before this the scan ran only when called by hand.
  try {
    const { runNightlyPhiScan } = await import("./phiNightly");
    const { db: phiDb } = await import("./db");
    const runPhi = () => runNightlyPhiScan((phiDb as any).$client).catch((err: any) => console.error("[phi-scan] Run failed:", err?.message || err));
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(5, 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    const ms = next.getTime() - now.getTime();
    setTimeout(() => { runPhi(); setInterval(runPhi, 24 * 60 * 60 * 1000); }, ms);
    console.log(`[phi-scan] Nightly scan scheduled in ${Math.round(ms / 60000)} minutes`);
  } catch (err: any) {
    console.error("[phi-scan] Scheduler setup error:", err.message);
  }

  // Schedule daily TLS cert-expiry check (2026-09-29). Runs ~20s after boot so a
  // bad cert surfaces right on deploy, then daily at midnight UTC, mirroring the
  // snapshot scheduler. Alerts via Resend when a public cert is expired, expiring
  // within 14 days, or unreachable. Born from the Sanford incident: a lapsed www
  // cert got the site blocked by a hospital TLS proxy. See server/certMonitor.ts.
  try {
    const { runCertExpiryCheck } = await import("./certMonitor");
    setTimeout(() => {
      runCertExpiryCheck().catch((err) => console.error("[cert-monitor] Boot run failed:", err?.message || err));
    }, 20000);
    const scheduleCertCheck = () => {
      const now = new Date();
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      const msUntilMidnight = midnight.getTime() - now.getTime();
      setTimeout(() => {
        console.log("[cert-monitor] Running daily cert-expiry check...");
        runCertExpiryCheck().catch((err) => console.error("[cert-monitor] Run failed:", err?.message || err));
        setInterval(() => {
          console.log("[cert-monitor] Running daily cert-expiry check...");
          runCertExpiryCheck().catch((err) => console.error("[cert-monitor] Run failed:", err?.message || err));
        }, 24 * 60 * 60 * 1000);
      }, msUntilMidnight);
      console.log(`[cert-monitor] Daily cert-expiry check scheduled in ${Math.round(msUntilMidnight / 60000)} minutes`);
    };
    scheduleCertCheck();
  } catch (err: any) {
    console.error("[cert-monitor] Scheduler setup error:", err.message);
  }

  // Schedule VeritaResponse due-date reminder dispatch at midnight UTC.
  // Mirrors the snapshot scheduler shape so both daily jobs share their
  // failure semantics. Reminder dispatch is idempotent (UNIQUE constraint
  // on finding_reminder_log) so multiple invocations are safe.
  try {
    const { runFindingReminders } = await import("./audit");
    const scheduleFindingReminders = () => {
      const now = new Date();
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      const msUntilMidnight = midnight.getTime() - now.getTime();
      setTimeout(() => {
        console.log("[finding-reminder] Running due-date reminder dispatch...");
        runFindingReminders().catch((err) => console.error("[finding-reminder] Run failed:", err?.message || err));
        setInterval(() => {
          console.log("[finding-reminder] Running due-date reminder dispatch...");
          runFindingReminders().catch((err) => console.error("[finding-reminder] Run failed:", err?.message || err));
        }, 24 * 60 * 60 * 1000);
      }, msUntilMidnight);
      console.log(`[finding-reminder] Due-date reminder dispatch scheduled in ${Math.round(msUntilMidnight / 60000)} minutes`);
    };
    scheduleFindingReminders();
  } catch (err: any) {
    console.error("[finding-reminder] Scheduler setup error:", err.message);
  }

  // Schedule daily VeritaPolicy review-reminder dispatch at midnight UTC.
  // Mirrors the finding-reminder scheduler. Idempotent via
  // policy_review_reminders UNIQUE constraint on (document_id, reminder_type,
  // review date) at the application level; safe to re-run.
  try {
    // BUG-081 (2026-10-27): the nightly job also runs the auto-expire sweep (runNightlyPolicyJobs).
    const { runNightlyPolicyJobs } = await import("./veritapolicyReminders");
    const runPolicyNightly = () => {
      console.log("[policy-reminders] Running review-reminder dispatch + auto-expire...");
      runNightlyPolicyJobs()
        .then((s) => console.log(`[policy-reminders] reminders sent ${s.reminders?.sent ?? "n/a"}; auto-expire flipped ${s.expire.flipped} of ${s.expire.scanned}`))
        .catch((err) => console.error("[policy-reminders] Run failed:", err?.message || err));
    };
    const schedulePolicyReminders = () => {
      const now = new Date();
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      const msUntilMidnight = midnight.getTime() - now.getTime();
      setTimeout(() => {
        runPolicyNightly();
        setInterval(runPolicyNightly, 24 * 60 * 60 * 1000);
      }, msUntilMidnight);
      console.log(
        `[policy-reminders] Review-reminder dispatch scheduled in ${Math.round(msUntilMidnight / 60000)} minutes`
      );
    };
    schedulePolicyReminders();
  } catch (err: any) {
    console.error("[policy-reminders] Scheduler setup error:", err.message);
  }

  // VeritaDC version text (B30; server/policyVersionText.ts): the text of versions no upload read (stored before, or by a system
  // document's copy, the bulk load or an IQCP), read in the background, 200 at a time, 2 minutes after boot and every 30 minutes.
  // Counts only in the log; a run with nothing to read says nothing.
  try {
    const { runVersionTextBackfill } = await import("./policyVersionText");
    const { db: textDb } = await import("./db");
    const runText = () => { void runVersionTextBackfill((textDb as any).$client); };
    setTimeout(() => { runText(); setInterval(runText, 30 * 60 * 1000); }, 2 * 60 * 1000);
  } catch (err: any) {
    console.error("[dc-version-text] Scheduler setup error:", err.message);
  }

  // VeritaDC overdue read-and-sign email (B13; server/policyNotices.ts): off for a lab until its owner or an admin turns it on, and
  // never more than one per person in 7 days. Daily at 12:00 UTC, a US lab's morning, when every US lab is on the same calendar day.
  try {
    const { runOverdueSignNotices } = await import("./policyNotices");
    const { db: noticeDb } = await import("./db");
    const runSignNotices = () => {
      runOverdueSignNotices((noticeDb as any).$client)
        .then((r) => console.log(`[dc-overdue-sign] labs=${r.labs} people=${r.people} sent=${r.sent} failed=${r.failed} waiting=${r.waiting}`))
        .catch((err) => console.error("[dc-overdue-sign] Run failed:", err?.message || err));
    };
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(12, 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    const ms = next.getTime() - now.getTime();
    setTimeout(() => { runSignNotices(); setInterval(runSignNotices, 24 * 60 * 60 * 1000); }, ms);
    console.log(`[dc-overdue-sign] Scheduled in ${Math.round(ms / 60000)} minutes`);
  } catch (err: any) {
    console.error("[dc-overdue-sign] Scheduler setup error:", err.message);
  }

  // Schedule daily competency reminders and escalation at midnight UTC
  // (server/competencyReminders.ts). Per-lab opt-in; deduped by
  // competency_reminder_log; no-op without RESEND_API_KEY.
  try {
    const { runCompetencyReminders } = await import("./competencyReminders");
    // B16c: each person's own due dates, for labs whose owner or an admin turned it on (server/competencyEmployeeDueEmails.ts).
    const { runEmployeeDueEmails } = await import("./competencyEmployeeDueEmails");
    const runComp = () => {
      console.log("[competency-reminders] Running digest / escalation / monthly report...");
      runCompetencyReminders()
        .then((r) => console.log(`[competency-reminders] labs=${r.labs} sent=${r.emailsSent} skipped=${r.skipped} errors=${r.errors}`))
        .catch((err) => console.error("[competency-reminders] Run failed:", err?.message || err))
        .then(() => runEmployeeDueEmails())
        .then((r) => { if (r) console.log(`[competency-employee-emails] labs=${r.labs} people=${r.people} sent=${r.emailsSent} skipped=${r.skipped} errors=${r.errors} no_sign_in=${r.noSignIn}`); })
        .catch((err) => console.error("[competency-employee-emails] Run failed:", err?.message || err));
    };
    const now = new Date();
    const midnight = new Date(now);
    midnight.setUTCHours(24, 0, 0, 0);
    const ms = midnight.getTime() - now.getTime();
    setTimeout(() => { runComp(); setInterval(runComp, 24 * 60 * 60 * 1000); }, ms);
    console.log(`[competency-reminders] Scheduled in ${Math.round(ms / 60000)} minutes`);
  } catch (err: any) {
    console.error("[competency-reminders] Scheduler setup error:", err.message);
  }

  // BUG-135 (Michael 2026-11-09, Q246 = 1): VeritaScan items 21 and 29 read Compliant from VeritaCheck Coverage only while the
  // whole lab is current. Every pass and sign-off re-checks; this daily run at midnight UTC catches what no save does, a signed
  // study passing its 6 months. Only labs holding a coverage mark; each lab on its own calendar day (server/integrations.ts).
  try {
    const { recheckCoverageScanMarks } = await import("./integrations");
    const runScanCoverage = () => {
      try {
        const r = recheckCoverageScanMarks();
        console.log(`[scan-coverage] labs=${r.labs} lapsed=${r.lapsed} marked=${r.marked} errors=${r.errors}`);
      } catch (err: any) {
        console.error("[scan-coverage] Run failed:", err?.message || err);
      }
    };
    const now = new Date();
    const midnight = new Date(now);
    midnight.setUTCHours(24, 0, 0, 0);
    const ms = midnight.getTime() - now.getTime();
    setTimeout(() => { runScanCoverage(); setInterval(runScanCoverage, 24 * 60 * 60 * 1000); }, ms);
    console.log(`[scan-coverage] Daily re-check scheduled in ${Math.round(ms / 60000)} minutes`);
  } catch (err: any) {
    console.error("[scan-coverage] Scheduler setup error:", err.message);
  }

  // Compliance digest daily draft (Michael 2026-11-11, Q281 = 1; server/digestIssues.ts runDigestAutoDrafts): each lab that
  // turned it on gets a draft of its last finished month or quarter, on the lab's own calendar day. Daily at 12:00 UTC, when
  // every US lab from American Samoa (UTC-11) to Guam (UTC+10) is on the same calendar day as UTC, so a mainland lab finds the
  // draft the morning of the 1st (at midnight UTC it would still be the last day of the month there, and the draft would wait
  // until the evening of the 1st). Idempotent (one non-withdrawn issue per period); drafts only, never publishes or sends.
  try {
    const { runDigestAutoDrafts } = await import("./digestIssues");
    const runDigestDrafts = () => {
      try {
        const r = runDigestAutoDrafts();
        console.log(`[digest-autodraft] labs=${r.labs} drafted=${r.drafted} alreadyDone=${r.alreadyDone} notOnPlan=${r.notOnPlan} errors=${r.errors}`);
      } catch (err: any) {
        console.error("[digest-autodraft] Run failed:", err?.message || err);
      }
    };
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(12, 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    const ms = next.getTime() - now.getTime();
    setTimeout(() => { runDigestDrafts(); setInterval(runDigestDrafts, 24 * 60 * 60 * 1000); }, ms);
    console.log(`[digest-autodraft] Daily draft scheduled in ${Math.round(ms / 60000)} minutes`);
  } catch (err: any) {
    console.error("[digest-autodraft] Scheduler setup error:", err.message);
  }

  // Schedule daily VeritaTrack due-date reminder dispatch at midnight UTC.
  // Mirrors the finding/policy reminder schedulers. Per-lab opt-in
  // (veritatrack_reminder_config.enabled); idempotent via
  // veritatrack_reminder_log dedup; no-op when RESEND_API_KEY is unset.
  try {
    const { runVeritaTrackReminders } = await import("./veritatrackReminders");
    const scheduleTrackReminders = () => {
      const now = new Date();
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      const msUntilMidnight = midnight.getTime() - now.getTime();
      setTimeout(() => {
        console.log("[veritatrack-reminders] Running due-date reminder dispatch...");
        runVeritaTrackReminders().catch((err) =>
          console.error("[veritatrack-reminders] Run failed:", err?.message || err)
        );
        setInterval(() => {
          console.log("[veritatrack-reminders] Running due-date reminder dispatch...");
          runVeritaTrackReminders().catch((err) =>
            console.error("[veritatrack-reminders] Run failed:", err?.message || err)
          );
        }, 24 * 60 * 60 * 1000);
      }, msUntilMidnight);
      console.log(
        `[veritatrack-reminders] Due-date reminder dispatch scheduled in ${Math.round(msUntilMidnight / 60000)} minutes`
      );
    };
    scheduleTrackReminders();
  } catch (err: any) {
    console.error("[veritatrack-reminders] Scheduler setup error:", err.message);
  }

  // Schedule daily VeritaPT submission-deadline reminder dispatch at midnight
  // UTC (MLC-2b). Per-lab opt-in (pt_reminder_config.enabled); idempotent via
  // pt_reminder_log dedup; no-op when RESEND_API_KEY is unset.
  try {
    const { runPtReminders } = await import("./ptReminders");
    const schedulePtReminders = () => {
      const now = new Date();
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      const msUntilMidnight = midnight.getTime() - now.getTime();
      setTimeout(() => {
        console.log("[pt-reminders] Running due-date reminder dispatch...");
        runPtReminders().catch((err) =>
          console.error("[pt-reminders] Run failed:", err?.message || err)
        );
        setInterval(() => {
          console.log("[pt-reminders] Running due-date reminder dispatch...");
          runPtReminders().catch((err) =>
            console.error("[pt-reminders] Run failed:", err?.message || err)
          );
        }, 24 * 60 * 60 * 1000);
      }, msUntilMidnight);
      console.log(
        `[pt-reminders] Due-date reminder dispatch scheduled in ${Math.round(msUntilMidnight / 60000)} minutes`
      );
    };
    schedulePtReminders();
  } catch (err: any) {
    console.error("[pt-reminders] Scheduler setup error:", err.message);
  }

  // Schedule daily equipment maintenance-due reminder dispatch at midnight UTC
  // (MLC-1 Phase 2). Per-lab opt-in (equipment_reminder_config.enabled);
  // idempotent via equipment_reminder_log dedup; no-op when RESEND_API_KEY unset.
  try {
    const { runEquipmentReminders } = await import("./equipmentReminders");
    // B10: the email when last month's record review isn't signed by the 5th (server/maintainReviewDue.ts; per-lab opt-in, once a month).
    const { runMaintainReviewDueEmails } = await import("./maintainReviewDue");
    const { db: reviewDueDb } = await import("./db");
    const runReviewDue = () => runMaintainReviewDueEmails((reviewDueDb as any).$client).catch((err: any) => console.error("[maintain-review-due] Run failed:", err?.message || err));
    const scheduleEquipmentReminders = () => {
      const now = new Date();
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      const msUntilMidnight = midnight.getTime() - now.getTime();
      setTimeout(() => {
        console.log("[equipment-reminders] Running maintenance-due reminder dispatch...");
        runEquipmentReminders().catch((err) =>
          console.error("[equipment-reminders] Run failed:", err?.message || err)
        ).finally(runReviewDue);
        setInterval(() => {
          console.log("[equipment-reminders] Running maintenance-due reminder dispatch...");
          runEquipmentReminders().catch((err) =>
            console.error("[equipment-reminders] Run failed:", err?.message || err)
          ).finally(runReviewDue);
        }, 24 * 60 * 60 * 1000);
      }, msUntilMidnight);
      console.log(
        `[equipment-reminders] Maintenance-due reminder dispatch scheduled in ${Math.round(msUntilMidnight / 60000)} minutes`
      );
    };
    scheduleEquipmentReminders();
  } catch (err: any) {
    console.error("[equipment-reminders] Scheduler setup error:", err.message);
  }

  // Schedule daily VeritaStock overdue-recall reminders at midnight UTC: the
  // assigned manager of each open case past its due date, first day overdue
  // then every 3 days (cadence logged on stock_recall_events). No-op when
  // RESEND_API_KEY is unset.
  try {
    const { runRecallReminders } = await import("./stockRecalls");
    const now = new Date();
    const midnight = new Date(now);
    midnight.setUTCHours(24, 0, 0, 0);
    const run = () => {
      console.log("[recall-reminders] Running overdue recall reminder dispatch...");
      runRecallReminders().catch((err) => console.error("[recall-reminders] Run failed:", err?.message || err));
    };
    setTimeout(() => { run(); setInterval(run, 24 * 60 * 60 * 1000); }, midnight.getTime() - now.getTime());
  } catch (err: any) {
    console.error("[recall-reminders] Scheduler setup error:", err.message);
  }

  // Michael 2026-11-16: invitations nobody accepted in 30 days end, their seats go back, and each owner gets one email
  // listing them (server/unclaimedSeatInvites.ts). Daily at 13:10 UTC, beside the certificate reminders. No-op when
  // RESEND_API_KEY is unset (local and CI): nothing ends without the owner's email.
  try {
    const { runUnclaimedSeatInvites } = await import("./unclaimedSeatInvites");
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(13, 10, 0, 0);
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    const run = () => {
      if (!process.env.RESEND_API_KEY) return;
      runUnclaimedSeatInvites()
        .then((r) => console.log(`[unclaimed-seats] invitations ${r.invites}, owners ${r.owners}, emailed ${r.emailed}, ended ${r.ended}, errors ${r.errors}, pending with an account (left) ${r.pendingWithAccount}`))
        .catch((err) => console.error("[unclaimed-seats] Run failed:", err?.message || err));
    };
    setTimeout(() => { run(); setInterval(run, 24 * 60 * 60 * 1000); }, next.getTime() - now.getTime());
  } catch (err: any) {
    console.error("[unclaimed-seats] Scheduler setup error:", err.message);
  }

  // BUG-021 (2026-10-10): VeritaLab certificate renewal reminders, daily at 13:00 UTC (9 AM Eastern) so they
  // land in the morning. Newest due stage per certificate only (server/certificateReminders.ts). No-op when
  // RESEND_API_KEY is unset (local and CI).
  try {
    const { runCertificateReminders } = await import("./certificateReminders");
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(13, 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    const run = () => {
      if (!process.env.RESEND_API_KEY) return;
      runCertificateReminders()
        .then((r) => console.log(`[cert-reminders] due ${r.due}, sent ${r.sent}, skipped ${r.skipped.length}, errors ${r.errors}`))
        .catch((err) => console.error("[cert-reminders] Run failed:", err?.message || err));
    };
    setTimeout(() => { run(); setInterval(run, 24 * 60 * 60 * 1000); }, next.getTime() - now.getTime());
  } catch (err: any) {
    console.error("[cert-reminders] Scheduler setup error:", err.message);
  }

  // Schedule nightly off-site database backup at 04:00 UTC. Env-gated:
  // if GOOGLE_DRIVE_SA_JSON or GOOGLE_DRIVE_BACKUP_FOLDER_ID is unset
  // the run is a no-op. 04:00 chosen to clear the midnight UTC snapshot
  // and reminder jobs above.
  try {
    const { runNightlyBackup } = await import("./backup");
    const { runFileBackup } = await import("./fileBackup");
    // The stored documents go up right after the database (Michael 2026-11-17, Leads Q10 = 2; server/fileBackup.ts).
    // Each catches its own failure, so one never stops the other.
    const runNightlyAll = () => runNightlyBackup()
      .catch((err) => console.error("[backup] Run failed:", err?.message || err))
      .then(() => runFileBackup())
      .catch((err) => console.error("[file-backup] Run failed:", err?.message || err));
    const scheduleNightlyBackup = () => {
      const now = new Date();
      const next = new Date(now);
      next.setUTCHours(4, 0, 0, 0);
      if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
      const msUntil = next.getTime() - now.getTime();
      setTimeout(() => {
        console.log("[backup] Running nightly off-site backup...");
        runNightlyAll();
        setInterval(() => {
          console.log("[backup] Running nightly off-site backup...");
          runNightlyAll();
        }, 24 * 60 * 60 * 1000);
      }, msUntil);
      console.log(`[backup] Nightly off-site backup scheduled in ${Math.round(msUntil / 60000)} minutes`);
    };
    scheduleNightlyBackup();
  } catch (err: any) {
    console.error("[backup] Scheduler setup error:", err.message);
  }

  // Continuous backup (2026-10-16): Litestream streams every change to R2 about once a second. Runs as a child process
  // so a Litestream problem never stops the app; see server/continuousBackup.ts. On shutdown it gets a final sync.
  try {
    const { startContinuousBackup, stopContinuousBackup } = await import("./continuousBackup");
    const { db: cbDb } = await import("./db");
    const cb = startContinuousBackup((cbDb as any).$client);
    if (cb.enabled) {
      // Watchdog (2026-10-27, Michael Q17): hourly proof that changes still reach R2, daily restore test, email on a gap.
      const { startContinuousBackupWatchdog } = await import("./continuousBackupWatchdog");
      startContinuousBackupWatchdog((cbDb as any).$client).catch((err: any) => console.error("[backup-watchdog] start failed:", err?.message || err));
      for (const sig of ["SIGTERM", "SIGINT"] as const) {
        process.once(sig, () => { stopContinuousBackup().finally(() => process.exit(0)); });
      }
    }
  } catch (err: any) {
    console.error("[litestream] Continuous backup setup error:", err?.message || err);
  }

  // Weekly copy of all records (2026-10-16): Mondays 09:00 UTC, for each lab whose owner turned it on, build the
  // export-all zip and email the owner that it is ready (server/exportAll.ts runWeeklyExports). One lab at a time.
  try {
    const { runWeeklyExports } = await import("./exportAll");
    const { db: wkDb } = await import("./db");
    const runWeekly = () => runWeeklyExports((wkDb as any).$client, `http://127.0.0.1:${Number(process.env.PORT || 5000)}`)
      .catch((err: any) => console.error("[export-all] Weekly run failed:", err?.message || err));
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(9, 0, 0, 0);
    next.setUTCDate(next.getUTCDate() + ((8 - next.getUTCDay()) % 7)); // next Monday (today if Monday)
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 7);
    const ms = next.getTime() - now.getTime();
    setTimeout(() => { runWeekly(); setInterval(runWeekly, 7 * 24 * 60 * 60 * 1000); }, ms);
    console.log(`[export-all] Weekly copies scheduled in ${Math.round(ms / 3600000)} hours`);
  } catch (err: any) {
    console.error("[export-all] Weekly scheduler setup error:", err?.message || err);
  }

  // B25 (2026-12-03): weekly check of the built-in CLIA presets against the live eCFR, Mondays 10:00 UTC (server/ecfrCliaCheck.ts).
  // Stores the comparison the study picker reads and emails info@ once per change, never a customer; never changes a preset. When
  // no comparison has been stored for a week (a new deploy, a missed Monday), it runs once two minutes after boot. Production main
  // service only, so a local or VeritaStock server never calls ecfr.gov.
  if (process.env.NODE_ENV === "production" && process.env.VITE_STOCK_DEPLOYMENT !== "true" && process.env.STOCK_DEPLOYMENT !== "true") {
    try {
      const { runWeeklyEcfrCliaCheck, weeklyCheckIsDue, WEEK_MS } = await import("./ecfrCliaCheck");
      const { db: ecfrDb } = await import("./db");
      const ecfrSqlite = (ecfrDb as any).$client;
      const runEcfr = (ranBy: string) => runWeeklyEcfrCliaCheck(ecfrSqlite, { ranBy })
        .catch((err: any) => console.error("[ecfr-clia] Run failed:", err?.message || err));
      setTimeout(() => { if (weeklyCheckIsDue(ecfrSqlite)) runEcfr("boot-catch-up"); }, 120000);
      const now = new Date();
      const next = new Date(now);
      next.setUTCHours(10, 0, 0, 0);
      next.setUTCDate(next.getUTCDate() + ((8 - next.getUTCDay()) % 7)); // next Monday (today if Monday)
      if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 7);
      const ms = next.getTime() - now.getTime();
      setTimeout(() => { runEcfr("weekly"); setInterval(() => runEcfr("weekly"), WEEK_MS); }, ms);
      console.log(`[ecfr-clia] Weekly eCFR check scheduled in ${Math.round(ms / 3600000)} hours`);
    } catch (err: any) {
      console.error("[ecfr-clia] Weekly scheduler setup error:", err?.message || err);
    }
  }

  // Hourly off-site backup at :30 past every hour (2026-10-16, Q47 = 1): at most one hour of work can be
  // lost. Kept 7 days (server/backup.ts TIER_RETENTION_DAYS); the nightly tier above is unchanged.
  try {
    const { runHourlyBackup } = await import("./backup");
    const now = new Date();
    const next = new Date(now);
    next.setUTCMinutes(30, 0, 0);
    if (next.getTime() <= now.getTime()) next.setUTCHours(next.getUTCHours() + 1);
    const msUntil = next.getTime() - now.getTime();
    setTimeout(() => {
      runHourlyBackup().catch((err) => console.error("[backup] Hourly run failed:", err?.message || err));
      setInterval(() => {
        runHourlyBackup().catch((err) => console.error("[backup] Hourly run failed:", err?.message || err));
      }, 60 * 60 * 1000);
    }, msUntil);
    console.log(`[backup] Hourly off-site backup scheduled in ${Math.round(msUntil / 60000)} minutes`);
  } catch (err: any) {
    console.error("[backup] Hourly scheduler setup error:", err.message);
  }

  // Schedule nightly VeritaMap consistency check at 04:30 UTC (after the 04:00
  // backup). Read-only: re-derives the compliance view (veritamap_tests) from
  // the instrument source of truth and emails info@ if anything has drifted, so
  // a stale complexity/specialty row can never hide until a survey. Standing
  // guard for the 2026-07-07 San Carlos incident (frozen INSERT OR IGNORE row).
  try {
    const { runNightlyVeritamapConsistency } = await import("./veritamapConsistency");
    const scheduleConsistency = () => {
      const now = new Date();
      const next = new Date(now);
      next.setUTCHours(4, 30, 0, 0);
      if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
      const msUntil = next.getTime() - now.getTime();
      setTimeout(() => {
        runNightlyVeritamapConsistency().catch((err) => console.error("[veritamap-consistency] Run failed:", err?.message || err));
        setInterval(() => {
          runNightlyVeritamapConsistency().catch((err) => console.error("[veritamap-consistency] Run failed:", err?.message || err));
        }, 24 * 60 * 60 * 1000);
      }, msUntil);
      console.log(`[veritamap-consistency] Nightly check scheduled in ${Math.round(msUntil / 60000)} minutes`);
    };
    scheduleConsistency();
  } catch (err: any) {
    console.error("[veritamap-consistency] Scheduler setup error:", err.message);
  }

  // Schedule nightly linearity-exemption drop guard at 05:00 UTC (after the
  // 04:00 snapshot the guard reads from). Read-only: compares each lab's two
  // most recent snapshots and emails info@ if a map's active-exemption count
  // fell sharply, so an exemption WIPE (San Carlos 2026-07-31 / 2026-08-01) is
  // caught the next morning instead of weeks later by the client.
  try {
    const { runNightlyExemptionGuard } = await import("./veritamapExemptionGuard");
    const scheduleExemptionGuard = () => {
      const now = new Date();
      const next = new Date(now);
      next.setUTCHours(5, 0, 0, 0);
      if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
      const msUntil = next.getTime() - now.getTime();
      setTimeout(() => {
        runNightlyExemptionGuard().catch((err) => console.error("[exemption-guard] Run failed:", err?.message || err));
        setInterval(() => {
          runNightlyExemptionGuard().catch((err) => console.error("[exemption-guard] Run failed:", err?.message || err));
        }, 24 * 60 * 60 * 1000);
      }, msUntil);
      console.log(`[exemption-guard] Nightly check scheduled in ${Math.round(msUntil / 60000)} minutes`);
    };
    scheduleExemptionGuard();
  } catch (err: any) {
    console.error("[exemption-guard] Scheduler setup error:", err.message);
  }

  // Nightly VeritaStock demo reset at 07:00 UTC (midnight America/Phoenix).
  // Restores the five San Carlos locations to the canonical baseline so the
  // self-serve demo self-heals each night. ONLY scheduled on the VeritaStock
  // deployment; resetVeritaStockDemo also hard-refuses elsewhere, so the main
  // service can never reshape its real customer labs.
  // Kill switch: setting DEMO_NIGHTLY_RESET=off freezes the demo state (the
  // nightly reset never arms), so a temporary hand-shaped demo (e.g. the
  // single-site "Pfizer Proposed" demo) persists until we deliberately
  // re-enable it. Re-enable by removing the env var and redeploying.
  const nightlyResetDisabled = process.env.DEMO_NIGHTLY_RESET === "off";
  const onStockDeployment = process.env.VITE_STOCK_DEPLOYMENT === "true" || process.env.STOCK_DEPLOYMENT === "true";
  if (onStockDeployment && nightlyResetDisabled) {
    console.log("[demo-reset] Nightly VeritaStock demo reset DISABLED via DEMO_NIGHTLY_RESET=off; demo state persists until re-enabled.");
  }
  if (onStockDeployment && !nightlyResetDisabled) {
    try {
      const { resetVeritaStockDemo } = await import("./veritastockDemoReset");
      const { db } = await import("./db");
      const runReset = () => {
        // Defense in depth: honor the kill switch at run time too, so a timer
        // that somehow armed before the env was read still no-ops.
        if (process.env.DEMO_NIGHTLY_RESET === "off") {
          console.log("[demo-reset] Skipped: DEMO_NIGHTLY_RESET=off");
          return;
        }
        try {
          const r = resetVeritaStockDemo((db as any).$client);
          console.log("[demo-reset] VeritaStock demo reset:", r.ok ? JSON.stringify(r.labs) : r.reason);
        } catch (err: any) {
          console.error("[demo-reset] Run failed:", err?.message || err);
        }
      };
      const scheduleDemoReset = () => {
        const now = new Date();
        const next = new Date(now);
        next.setUTCHours(7, 0, 0, 0);
        if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
        const msUntil = next.getTime() - now.getTime();
        setTimeout(() => {
          runReset();
          setInterval(runReset, 24 * 60 * 60 * 1000);
        }, msUntil);
        console.log(`[demo-reset] Nightly VeritaStock demo reset scheduled in ${Math.round(msUntil / 60000)} minutes`);
      };
      scheduleDemoReset();
    } catch (err: any) {
      console.error("[demo-reset] Scheduler setup error:", err.message);
    }
  }

  try {
    await registerRoutes(httpServer, app);
    console.log('[startup] registerRoutes completed successfully');
  } catch (err: any) {
    console.error('[startup] CRITICAL: registerRoutes FAILED:', err.message, err.stack);
  }

  // Sentry's Express error handler must run BEFORE our own error responder
  // so it can capture the error before we serialize it to JSON.
  if (process.env.SENTRY_DSN) {
    Sentry.setupExpressErrorHandler(app);
  }

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const message = err.message || "Internal Server Error";

    console.error("Internal Server Error:", err);

    if (res.headersSent) {
      return next(err);
    }

    return res.status(status).json({ message });
  });

  // Old /m/* URLs from a previous site version. Paths with current
  // canonical equivalents 301-redirect (preserves SEO link equity);
  // anything else under /m/* 410s so Google deindexes it. Order matters:
  // specific app.get(...) registrations win over the catch-all below.
  app.get('/m/login', (_req, res) => res.redirect(301, '/login'));
  app.get('/m/create-account', (_req, res) => res.redirect(301, '/register'));
  app.get('/m/reset', (_req, res) => res.redirect(301, '/reset-password'));
  app.get('/m', (_req, res) => res.status(410).send('Gone'));
  app.use('/m/{*path}', (_req, res) => res.status(410).send('Gone'));

  // /meet-our-team -> /team (sitemap canonical); was redirecting to / which is a soft-404 risk
  app.get('/meet-our-team', (_req, res) => res.redirect(301, '/team'));

  // /our-services -> /services (legacy marketing URL; SPA catch-all was returning soft-404)
  app.get('/our-services', (_req, res) => res.redirect(301, '/services'));

  // /operations -> /veritaassure. The 6 operations modules were folded into the
  // unified 18-module VeritaAssure suite page. 301 consolidates SEO link equity.
  app.get('/operations', (_req, res) => res.redirect(301, '/veritaassure'));

  // VeritaPolicy was renamed to VeritaDC (document control) 2026-09-23. The
  // marketing landing 301s to preserve SEO and keep old links / QR codes in
  // printed materials working. Exact-match only, so /veritapolicy-app (the app
  // route) and /api/**/veritapolicy (API) are untouched.
  app.get('/veritapolicy', (_req, res) => res.redirect(301, '/veritadc'));

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "production") {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  const port = parseInt(process.env.PORT || "5000", 10);
  httpServer.listen(
    {
      port,
      host: "0.0.0.0",
      reusePort: true,
    },
    () => {
      log(`serving on port ${port}`);
    },
  );
})();
