// server/vendorPmSigning.ts
//
// B28 (2026-12-04): a vendor's technician signs a VeritaMaintain maintenance entry through a one-time link, without a login, and the
// laboratory accepts it. Before, the vendor didn't sign in the system: a signed report was attached as a file (server/equipment.ts).
//
// Making a link (VeritaMaintain edit; never Veritas support, server/vlsSupport.ts): on a standing entry done by a vendor, for one
// technician by name and email, with the company prefilled from the entry. The app emails it from the product's usual sender, or the
// person copies it for a technician signing on the lab's tablet. The token is 32 random bytes; only its SHA-256 is stored, and the
// address is shown once, when it is made. A link works once, for VENDOR_LINK_DAYS, until it is withdrawn, and an entry has at most
// VENDOR_LINK_MAX_OPEN open at a time and VENDOR_LINKS_PER_ENTRY_EVER ever; a lab emails at most VENDOR_EMAILS_PER_LAB_PER_DAY in any
// 24 hours, since the sender serves every customer (coordinator's security review, 2026-12-04). Making, emailing, opening, signing,
// withdrawing and expiry each write an audit row. Veritas support neither makes, withdraws nor accepts (server/vlsSupport.ts). The
// vendor's address, browser and the link's email go only to readers with VeritaMaintain edit. When the person who copied a link (not
// emailed) also accepts its signature, every record of it says so (accepted_by_link_maker). One sign request per link at a time.
//
// The technician's page (/vendor-pm/<token>, client/src/pages/VendorPmSignPage.tsx) reads GET /api/public/vendor-pm/:token: the
// laboratory's name, the instrument's name, model and serial, the entry's date and type, and its checklist steps with the values the
// lab recorded. The technician signs what the lab recorded and doesn't fill in the checklist. Nothing else of the laboratory: no ids,
// no other entries, instruments, notes, people or menus. They type their name, confirm the company, tick the attestation, may attach
// the service report (PDF or image only, the same file store and checks as entry files), and sign. Stored: the typed name, company,
// the email the link went to, time, address, browser, the attestation's words, and what the page showed with its SHA-256. Signing
// spends the link; the page sends back the hash it was shown, so a record changed while it was open is refused (409) and reloaded.
//
// Public route safety: the token is the only thing read from the path (no lab or entry id); it is checked by its hash with a
// constant-time compare; a wrong or malformed token gets one answer; an expired, used or withdrawn link gets a plain message with
// nothing of the laboratory; every answer is no-store and noindex; one address gets VENDOR_PAGE_RATE_MAX requests per window, wrong
// tokens included, counted on the address Railway's edge saw (the last X-Forwarded-For entry, as server/apiV1.ts apiAddress); the
// typed name and company go through the patient information warning (shared/phiPatterns.ts), and the file through the upload check.
//
// An entry corrected after the vendor signed keeps the signature, shown as changed after the vendor signed (the standing entry's
// content no longer matches the hash), because the module corrects by adding a row rather than refusing a fix. A voided entry or a
// moved instrument closes its open links. The lab's acceptance, "Vendor PM reviewed", is the existing signature check
// (server/eSignature.ts verifySigner, purpose maintain_vendor_pm_review), by someone with VeritaMaintain edit, never Veritas support.
// A lab can require the vendor's signature before a vendor PM counts as complete (maintain_settings.require_vendor_signature, off by
// default; server/equipment.ts stillWaits and completeWaiting).
import crypto from "crypto";
import type { Express } from "express";
import { logAudit } from "./audit";
import { labLocalDate, labTimeZoneById } from "./dateLocal";
import { checkUploadedFileForPhi } from "./phiUploadCheck";
import { canonicalFormatFromMimeAndName, DOC_MIME } from "./veritapolicyApproval";
import { signerInputRefusal, signedWithValues, verifySigner } from "./eSignature";
import { detectPhi } from "../shared/phiPatterns";
import { EQUIP_EVENT_LABEL } from "../shared/equipmentPm";
import {
  VENDOR_LINK_DAYS, VENDOR_LINK_MAX_OPEN, VENDOR_LINK_TEXT, VENDOR_PAGE_RATE_MAX, VENDOR_PAGE_RATE_WINDOW_MS, VENDOR_REPORT_ACCEPT, VENDOR_REPORT_MAX_MB,
  VENDOR_REPORT_TYPES, VENDOR_TOKEN_RE, longDate, vendorAttestation, vendorSignedThrough, type SignedStep, type VendorLinkState,
  VENDOR_EMAILS_PER_LAB_PER_DAY, VENDOR_LINKS_PER_ENTRY_EVER,
} from "../shared/vendorPmSign";

type Sqlite = any;
const FRONTEND = () => process.env.FRONTEND_URL || "https://www.veritaslabservices.com";
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const REPORT_FORMATS = new Set(["pdf", "png", "jpg"]);

/** The transactional sender the invites use. Tests replace send; nothing here sends without RESEND_API_KEY. */
export const vendorPmMailer = {
  send: async (message: { to: string; subject: string; html: string }): Promise<void> => {
    if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not set");
    const { Resend } = await import("resend");
    const out: any = await new Resend(process.env.RESEND_API_KEY).emails.send({ from: "VeritaAssure® <info@veritaslabservices.com>", ...message });
    if (out?.error) throw new Error(out.error.message || "Resend refused the message");
  },
};

// ── The per-address limit on the public routes ──────────────────────────────────────────────────────
const hits = new Map<string, number[]>();
let lastPrune = 0;
/** max per window per address; ceiling: addresses held at once, beyond which a new address is refused (the map can't grow without end). */
export const vendorPageLimit = {
  max: VENDOR_PAGE_RATE_MAX, windowMs: VENDOR_PAGE_RATE_WINDOW_MS, ceiling: 10_000, pruneEveryMs: 60_000,
  reset: () => { hits.clear(); lastPrune = 0; }, size: () => hits.size,
};
/** The key an address is counted under: an IPv4 address as itself, an IPv6 address by its /64 (one household or host gets one count). */
export function addressKey(addr: string): string {
  let a = String(addr || "").trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return mapped[1];
  if (!a.includes(":")) return a || "unknown";
  const [head, tail = ""] = a.split("::");
  const h = head ? head.split(":") : [];
  const t = a.includes("::") ? (tail ? tail.split(":") : []) : [];
  const groups = a.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return `${groups.slice(0, 4).map((g) => (g || "0").replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
/** The address Railway's edge saw: the last X-Forwarded-For entry, which a caller can't write (server/apiV1.ts apiAddress). */
export function requestAddress(req: any): string {
  const raw = req?.headers?.["x-forwarded-for"];
  const parts = (Array.isArray(raw) ? raw.join(",") : String(raw ?? "")).split(",").map((s) => s.trim()).filter(Boolean);
  return (parts.length ? parts[parts.length - 1] : String(req?.socket?.remoteAddress || "")).slice(0, 64) || "unknown";
}
function rateOk(addr: string, now = Date.now()): boolean {
  const key = addressKey(addr);
  // Old addresses are dropped at most once a minute, so a flood of new ones can't make every request walk the whole map.
  if (now - lastPrune >= vendorPageLimit.pruneEveryMs) {
    lastPrune = now;
    for (const [k, v] of hits) if (!v.some((t) => now - t < vendorPageLimit.windowMs)) hits.delete(k);
  }
  const held = hits.get(key);
  // Full: an address already counted keeps its count; a new one waits until old ones age out.
  if (!held && hits.size >= vendorPageLimit.ceiling) return false;
  const recent = (held || []).filter((t) => now - t < vendorPageLimit.windowMs);
  if (recent.length >= vendorPageLimit.max) { hits.set(key, recent); return false; }
  recent.push(now);
  hits.set(key, recent);
  return true;
}

/** Link ids with a sign request in progress (server/vendorPmSigning.ts signableFirst). Exported for the test to wait on. */
const signingNow = new Set<number>();
export const vendorSigningInFlight = { has: (linkId: number) => signingNow.has(linkId), size: () => signingNow.size };

// ── Reading a link and what it signs ─────────────────────────────────────────────────────────────────

/** The link a token opens, or null. Looked up by the token's hash and compared in constant time; a malformed token does the same work. */
export function linkForToken(sqlite: Sqlite, token: string): any | null {
  const wellFormed = VENDOR_TOKEN_RE.test(token);
  const h = sha(wellFormed ? token : `malformed:${token.slice(0, 64)}`);
  const row = wellFormed ? (sqlite.prepare("SELECT * FROM equipment_vendor_sign_links WHERE token_hash = ?").get(h) as any) : null;
  const same = crypto.timingSafeEqual(Buffer.from(h, "hex"), Buffer.from(row?.token_hash && /^[0-9a-f]{64}$/.test(row.token_hash) ? row.token_hash : "0".repeat(64), "hex"));
  return wellFormed && row && same ? row : null;
}

const liveEntry = (sqlite: Sqlite, labId: number, root: number): any =>
  sqlite.prepare("SELECT * FROM equipment_maintenance_events WHERE lab_id = ? AND (id = ? OR root_event_id = ?) AND superseded_by_event_id IS NULL ORDER BY id DESC LIMIT 1").get(labId, root, root) ?? null;
const signatureOf = (sqlite: Sqlite, labId: number, root: number): any =>
  sqlite.prepare("SELECT * FROM equipment_vendor_signatures WHERE lab_id = ? AND event_id = ?").get(labId, root) ?? null;

/** What the technician is shown and signs: the instrument, the entry's date and type, and its checklist answers. Its SHA-256 is the hash. */
export function signedContent(sqlite: Sqlite, eq: any, live: any): { content: any; hash: string } {
  const root = live.root_event_id ?? live.id;
  const completions = sqlite.prepare(
    `SELECT c.id, c.checklist_version_no, s.name AS schedule_name FROM equipment_schedule_completions c LEFT JOIN equipment_schedules s ON s.id = c.schedule_id AND s.lab_id = c.lab_id
      WHERE c.lab_id = ? AND c.event_id = ? AND c.voided_at IS NULL ORDER BY c.id`
  ).all(eq.lab_id, root) as any[];
  const stepsOf = sqlite.prepare(
    "SELECT position, step_text, kind, unit, min_value, max_value, result, value, corrective_action FROM equipment_checklist_results WHERE lab_id = ? AND completion_id = ? ORDER BY position, id"
  );
  const content = {
    instrument: { name: eq.instrument_name, model: eq.model ?? null, serial_number: eq.serial_number ?? null },
    entry: { type: live.event_type, type_label: EQUIP_EVENT_LABEL[live.event_type] || live.event_type, date: live.event_date },
    // A completion with no checklist answered is the entry itself: only answered checklists are listed.
    checklists: completions.map((c) => ({
      name: c.schedule_name ?? "Checklist", version: c.checklist_version_no ?? null,
      steps: (stepsOf.all(eq.lab_id, c.id) as SignedStep[]).map((s) => ({ ...s })),
    })).filter((c) => c.steps.length > 0),
  };
  return { content, hash: sha(JSON.stringify(content)) };
}

type Resolved = { state: "ok"; eq: any; live: any } | { state: VendorLinkState };
/** Whether a link can sign now, and if so the instrument and the standing entry. */
function resolveLink(sqlite: Sqlite, link: any, nowIso: string): Resolved {
  if (link.revoked_at) return { state: "revoked" };
  if (link.spent_at) return { state: "spent" };
  if (String(link.expires_at) <= nowIso) return { state: "expired" };
  const eq = sqlite.prepare("SELECT * FROM lab_equipment WHERE id = ? AND lab_id = ?").get(link.equipment_id, link.lab_id) as any;
  const live = liveEntry(sqlite, link.lab_id, link.event_id);
  if (!eq || eq.moved_to_lab_id || !live || live.voided_at || live.carried_from_lab_id || live.by_vendor !== 1 || signatureOf(sqlite, link.lab_id, link.event_id)) return { state: "closed" };
  return { state: "ok", eq, live };
}

/**
 * Each entry's vendor signature on one instrument, by root id, as the lab's screens show it. `names` hides a coworker's name from a
 * limited Staff login; `full` (VeritaMaintain edit) adds the vendor's address, browser and the link's email, which stay on the row and
 * the audit row for everyone else.
 */
export function vendorSignaturesFor(sqlite: Sqlite, eq: any, names: (row: any) => any, full: boolean): Map<number, any> {
  const rows = sqlite.prepare("SELECT * FROM equipment_vendor_signatures WHERE lab_id = ? AND equipment_id = ? ORDER BY id").all(eq.lab_id, eq.id) as any[];
  const out = new Map<number, any>();
  for (const r of rows) {
    const live = liveEntry(sqlite, eq.lab_id, r.event_id);
    const now = live ? signedContent(sqlite, eq, live).hash : null;
    out.set(r.event_id, names(publicShape(r, now, full)));
  }
  return out;
}
function publicShape(r: any, currentHash: string | null, full: boolean) {
  return {
    id: r.id, typed_name: r.typed_name, company: r.company, link_emailed: r.link_emailed === 1,
    ...(full ? { link_email: r.link_email, ip_address: r.ip_address, user_agent: r.user_agent } : {}),
    signed_through: vendorSignedThrough(full ? r.link_email : null, r.link_emailed === 1), signed_at: r.signed_at, attestation_text: r.attestation_text,
    content_hash: r.content_hash, report_file_id: r.report_file_id,
    // A copied link's maker who then accepted its signature: not refused, said on every record of it.
    copied_and_accepted_by_same_person: r.accepted_by_link_maker === 1,
    changed_after_signing: currentHash != null && currentHash !== r.content_hash,
    accepted_at: r.accepted_at, accepted_by_user_id: r.accepted_by_user_id, accepted_by_name: r.accepted_by_name, accepted_typed_name: r.accepted_typed_name,
    accepted_signed_with: r.accepted_signed_with, accepted_signed_with_provider: r.accepted_signed_with_provider,
    changed_after_acceptance: !!r.accepted_at && currentHash != null && currentHash !== r.accepted_content_hash,
    carried_from_lab_name: r.carried_from_lab_name ?? null,
  };
}

/** One link as the lab's screen lists it: never its token or hash. */
function linkStatus(l: any, nowIso: string): string {
  return l.spent_at ? "spent" : l.revoked_at ? "revoked" : String(l.expires_at) <= nowIso ? "expired" : "open";
}

function inviteEmail(o: { labName: string; instrument: string; model: string | null; serial: string | null; type: string; date: string; url: string; expires: string; technician: string }) {
  const what = o.type === "preventive_maintenance" ? "preventive maintenance" : (EQUIP_EVENT_LABEL[o.type] || "maintenance").toLowerCase();
  const inst = [o.instrument, o.model, o.serial ? `serial ${o.serial}` : null].filter(Boolean).join(", ");
  return {
    subject: `${o.labName}: please sign the ${what} record for ${o.instrument}`,
    html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#1B2B2B">
      <h2 style="color:#01696F;margin:0 0 12px">VeritaAssure&reg;</h2>
      <p style="font-size:15px;line-height:1.6">${esc(o.technician)}, ${esc(o.labName)} asks you to sign its record of the ${esc(what)} you performed on ${esc(inst)} on ${esc(longDate(o.date))}.</p>
      <p style="font-size:14px;line-height:1.6">Open the link to read the record, attach your service report if you have one, and sign. You don't need an account.</p>
      <a href="${esc(o.url)}" style="display:inline-block;background:#01696F;color:white;padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:600;margin:12px 0">Review and sign</a>
      <p style="font-size:13px;color:#6B7280;line-height:1.6">The link works once and expires on ${esc(longDate(o.expires.slice(0, 10)))}. If you didn't do this work, don't sign; reply to the laboratory instead.</p>
      <hr style="border:none;border-top:1px solid #eee;margin:24px 0"/>
      <p style="color:#999;font-size:12px">VeritaAssure&reg; | Veritas Lab Services, LLC<br/>veritaslabservices.com</p>
    </div>`,
  };
}

export function registerVendorPmRoutes(app: Express, deps: {
  read: any[]; setup: any[]; sqlite: () => Sqlite;
  equipmentIn: (req: any) => any; notFound: (res: any) => any; movedAway: (res: any, eq: any) => any; eventIn: (req: any, eq: any) => any;
  rootOf: (ev: any) => number; liveOf: (labId: number, root: number) => any;
  audit: (req: any, action: any, entityType: string, entityId: number, label: string, before: any, after: any) => any;
  namesFor: (req: any) => (row: any) => any; userName: (userId: number) => string | null; text: (v: any, max: number) => string | null; truthy: (v: any) => boolean;
  completeWaiting: (eq: any, root: number, now: string) => any;
  hasModuleEditAccess: (labId: number, userId: number, module: string) => boolean;
  licenseCtxFromReq?: (req: any, productName?: string) => any;
}) {
  const { read, setup, sqlite, equipmentIn, notFound, movedAway, eventIn, rootOf, liveOf, audit, namesFor, userName, text, truthy, completeWaiting } = deps;
  const multer = require("multer"); // same CJS load as the entry file upload
  const uploadOne = multer({ storage: multer.memoryStorage(), limits: { fileSize: VENDOR_REPORT_MAX_MB * 1024 * 1024, files: 1, fields: 10, fieldSize: 64 * 1024 } }).single("file");
  const edit = [...read, (req: any, res: any, next: any) => (deps.hasModuleEditAccess(req.scope.labId, req.userId, "veritamaintain") ? next() : res.status(403).json({ error: "You need VeritaMaintain edit access for this.", code: "MODULE_EDIT_REQUIRED" }))];
  const noSupport = (req: any, res: any, what: string): boolean => {
    if (!req.scope?.viaVlsSupport) return false;
    res.status(403).json({ error: `Veritas support can't ${what}. That belongs to the lab's own staff.`, code: "VLS_SUPPORT_CANNOT_SIGN" });
    return true;
  };
  const ownerOf = (labId: number): number | undefined => (sqlite().prepare("SELECT owner_user_id FROM labs WHERE id = ?").get(labId) as any)?.owner_user_id ?? undefined;
  const labNameOf = (labId: number): string => (sqlite().prepare("SELECT lab_name FROM labs WHERE id = ?").get(labId) as any)?.lab_name || "The laboratory";
  // A vendor's action has no account: user 0, as the system's own rows, with who it was in the row.
  const vendorAudit = (link: any, action: "create" | "update", entityType: string, entityId: number, label: string, after: any, ip: string) => logAudit({
    userId: 0, ownerUserId: ownerOf(link.lab_id), module: "veritamaintain", action, entityType, entityId, entityLabel: label,
    after: { ...after, actor: "vendor technician through a one-time link", link_id: link.id, lab_id: link.lab_id }, ipAddress: ip,
  });
  /** The first time anything finds a link past its date, the expiry is written down once. */
  const noteExpiry = (link: any, ip: string | null) => {
    const r = sqlite().prepare("UPDATE equipment_vendor_sign_links SET expiry_noted_at = ? WHERE id = ? AND expiry_noted_at IS NULL AND spent_at IS NULL AND revoked_at IS NULL").run(new Date().toISOString(), link.id);
    if (Number(r?.changes || 0) === 1) vendorAudit(link, "update", "vendor_sign_link", link.id, `Vendor signing link expired`, { expired: true, expires_at: link.expires_at }, ip ?? "");
  };

  // The entry named in the path, resolved to its standing row: 404 when it isn't on this instrument.
  const entryFor = (req: any, res: any): { eq: any; root: number; live: any } | null => {
    const eq = equipmentIn(req);
    if (!eq) { notFound(res); return null; }
    const ev = eventIn(req, eq);
    if (!ev) { res.status(404).json({ error: "That entry isn't on this instrument" }); return null; }
    const root = rootOf(ev);
    return { eq, root, live: liveOf(eq.lab_id, root) ?? ev };
  };

  // ── The lab's side ────────────────────────────────────────────────────────────────────────────────

  // The entry's links, newest first, with their state. Never a token: the address is shown once, when made.
  app.get("/api/labs/:labId/equipment/:id/events/:eventId/vendor-links", ...edit, (req: any, res: any) => {
    const e = entryFor(req, res);
    if (!e) return;
    const now = new Date().toISOString();
    const rows = sqlite().prepare("SELECT * FROM equipment_vendor_sign_links WHERE lab_id = ? AND event_id = ? ORDER BY id DESC").all(e.eq.lab_id, e.root) as any[];
    for (const l of rows) if (linkStatus(l, now) === "expired") noteExpiry(l, req.ip);
    res.json({
      links: rows.map((l) => ({
        id: l.id, technician_name: l.technician_name, technician_email: l.technician_email, company: l.company, created_at: l.created_at, created_by_name: l.created_by_name,
        expires_at: l.expires_at, emailed_at: l.emailed_at, email_error: l.email_error, first_opened_at: l.first_opened_at, open_count: l.open_count,
        spent_at: l.spent_at, revoked_at: l.revoked_at, revoked_by_name: l.revoked_by_name, status: linkStatus(l, now),
      })),
      max_open: VENDOR_LINK_MAX_OPEN, link_days: VENDOR_LINK_DAYS,
    });
  });

  // Make a link: { technician_name, technician_email, company?, send_email? }. The address comes back once.
  app.post("/api/labs/:labId/equipment/:id/events/:eventId/vendor-links", ...setup, async (req: any, res: any) => {
    if (noSupport(req, res, "make a vendor signing link")) return;
    const e = entryFor(req, res);
    if (!e) return;
    const { eq, root, live } = e;
    if (eq.moved_to_lab_id) return movedAway(res, eq);
    if (live.carried_from_lab_id) return res.status(409).json({ error: "That entry came from another lab and is read-only", code: "CARRIED_READ_ONLY" });
    if (live.voided_at) return res.status(409).json({ error: "That entry is voided", code: "ALREADY_VOIDED" });
    if (live.by_vendor !== 1) return res.status(409).json({ error: "Only an entry done by a vendor can be signed by the vendor. Correct the entry to say a vendor did it first.", code: "NOT_BY_VENDOR" });
    if (signatureOf(sqlite(), eq.lab_id, root)) return res.status(409).json({ error: "The vendor already signed this entry.", code: "ALREADY_SIGNED" });
    const b = req.body || {};
    const technician = text(b.technician_name, 200);
    const email = text(b.technician_email, 254)?.toLowerCase() ?? null;
    const company = text(b.company, 200) ?? live.vendor_company ?? null;
    if (!technician || technician.length < 2) return res.status(400).json({ error: "Enter the technician's name", code: "NAME_REQUIRED" });
    if (!email || !EMAIL_RE.test(email)) return res.status(400).json({ error: "Enter the technician's email address", code: "EMAIL_REQUIRED" });
    const nowIso = new Date().toISOString();
    const made = sqlite().prepare("SELECT * FROM equipment_vendor_sign_links WHERE lab_id = ? AND event_id = ?").all(eq.lab_id, root) as any[];
    // Ever made on this entry, withdrawn and expired ones counted, so make-and-withdraw can't loop (the email volume review, 2026-12-04).
    if (made.length >= VENDOR_LINKS_PER_ENTRY_EVER) {
      return res.status(409).json({ error: `This entry has had ${VENDOR_LINKS_PER_ENTRY_EVER} signing links, the most one entry can have. Contact Veritas support if the vendor still needs to sign it.`, code: "LINK_CAP" });
    }
    if (made.filter((l) => linkStatus(l, nowIso) === "open").length >= VENDOR_LINK_MAX_OPEN) {
      return res.status(409).json({ error: `This entry already has ${VENDOR_LINK_MAX_OPEN} open links. Withdraw one first.`, code: "TOO_MANY_OPEN_LINKS" });
    }
    // The product's sender serves every customer: a lab emails at most VENDOR_EMAILS_PER_LAB_PER_DAY links in any 24 hours (sent or tried).
    if (truthy(b.send_email)) {
      const since = new Date(Date.now() - 86400000).toISOString();
      const sent = Number((sqlite().prepare(
        "SELECT COUNT(*) AS n FROM equipment_vendor_sign_links WHERE lab_id = ? AND (emailed_at > ? OR (email_error IS NOT NULL AND created_at > ?))"
      ).get(eq.lab_id, since, since) as any).n);
      if (sent >= VENDOR_EMAILS_PER_LAB_PER_DAY) {
        return res.status(409).json({ error: `This lab has emailed ${VENDOR_EMAILS_PER_LAB_PER_DAY} signing links in the last 24 hours, the most a day. Make the link without email and copy it, or email it tomorrow.`, code: "EMAIL_CAP" });
      }
    }
    const token = crypto.randomBytes(32).toString("base64url");
    const expires = new Date(Date.now() + VENDOR_LINK_DAYS * 86400000).toISOString();
    const byName = userName(req.userId);
    const id = Number(sqlite().prepare(
      `INSERT INTO equipment_vendor_sign_links (lab_id, equipment_id, event_id, token_hash, technician_name, technician_email, company, created_by_user_id, created_by_name, created_at, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(eq.lab_id, eq.id, root, sha(token), technician, email, company, req.userId, byName, nowIso, expires).lastInsertRowid);
    const url = `${FRONTEND()}/vendor-pm/${token}`;
    const label = `${eq.instrument_name}: ${EQUIP_EVENT_LABEL[live.event_type] || live.event_type} ${live.event_date}`;
    audit(req, "create", "vendor_sign_link", id, `${label}: signing link for ${technician}`, null, { event_id: root, equipment_id: eq.id, technician_name: technician, technician_email: email, company, expires_at: expires });
    let emailed = false;
    let emailError: string | null = null;
    if (truthy(b.send_email)) {
      try {
        await vendorPmMailer.send({ to: email, ...inviteEmail({ labName: labNameOf(eq.lab_id), instrument: eq.instrument_name, model: eq.model ?? null, serial: eq.serial_number ?? null, type: live.event_type, date: live.event_date, url, expires, technician }) });
        emailed = true;
        sqlite().prepare("UPDATE equipment_vendor_sign_links SET emailed_at = ? WHERE id = ?").run(new Date().toISOString(), id);
        audit(req, "create", "vendor_sign_link_email", id, `${label}: signing link emailed to ${email}`, null, { link_id: id, to: email });
      } catch (err: any) {
        emailError = "The email could not be sent. Copy the link and send it another way.";
        sqlite().prepare("UPDATE equipment_vendor_sign_links SET email_error = ? WHERE id = ?").run(String(err?.message || "send failed").slice(0, 300), id);
      }
    }
    res.status(201).json({ id, url, expires_at: expires, emailed, email_error: emailError });
  });

  // Withdraw a link. Keeps the row.
  app.post("/api/labs/:labId/equipment/:id/events/:eventId/vendor-links/:linkId/revoke", ...setup, (req: any, res: any) => {
    const e = entryFor(req, res);
    if (!e) return;
    const link = sqlite().prepare("SELECT * FROM equipment_vendor_sign_links WHERE id = ? AND lab_id = ? AND event_id = ?").get(Number(req.params.linkId), e.eq.lab_id, e.root) as any;
    if (!link) return res.status(404).json({ error: "That link isn't on this entry" });
    if (link.spent_at) return res.status(409).json({ error: "That link was already used to sign", code: "ALREADY_SPENT" });
    if (link.revoked_at) return res.json({ ok: true, already_revoked: true });
    const now = new Date().toISOString();
    sqlite().prepare("UPDATE equipment_vendor_sign_links SET revoked_at = ?, revoked_by_user_id = ?, revoked_by_name = ? WHERE id = ?").run(now, req.userId, userName(req.userId), link.id);
    audit(req, "update", "vendor_sign_link", link.id, `${e.eq.instrument_name}: signing link for ${link.technician_name} withdrawn`, { status: linkStatus(link, now) }, { revoked: true, event_id: e.root });
    res.json({ ok: true });
  });

  // The lab accepts the vendor's signature: "Vendor PM reviewed", with the person's own password or hospital sign-in.
  app.post("/api/labs/:labId/equipment/:id/events/:eventId/vendor-signature/accept", ...setup, async (req: any, res: any) => {
    if (noSupport(req, res, "accept a vendor's signature")) return;
    const e = entryFor(req, res);
    if (!e) return;
    if (e.eq.moved_to_lab_id) return movedAway(res, e.eq);
    const sig = signatureOf(sqlite(), e.eq.lab_id, e.root);
    if (!sig) return res.status(409).json({ error: "The vendor hasn't signed this entry yet", code: "NOT_SIGNED" });
    if (sig.carried_from_lab_id) return res.status(409).json({ error: "That signature came from another lab and is read-only", code: "CARRIED_READ_ONLY" });
    if (sig.accepted_at) return res.status(409).json({ error: "The vendor's signature was already reviewed", code: "ALREADY_ACCEPTED" });
    const typed = String(req.body?.typed_signature || "").trim();
    if (typed.length > 200) return res.status(400).json({ error: "The typed name is too long" });
    const input = { typedName: typed, password: req.body?.password, ssoProof: req.body?.sso_proof, purpose: "maintain_vendor_pm_review" as const };
    const missing = signerInputRefusal(input);
    if (missing) return res.status(missing.status).json(missing.body);
    // The address Railway's edge saw, never the first X-Forwarded-For entry a caller can write.
    const addr = requestAddress(req);
    const signer = await verifySigner(sqlite(), req.userId, input, { ip: addr });
    if (!signer.ok) return res.status(signer.status).json(signer.body);
    const [signedWith, provider] = signedWithValues(signer.signedWith);
    const now = new Date().toISOString();
    const hash = signedContent(sqlite(), e.eq, e.live).hash;
    // A link copied (not emailed) by the person now accepting its signature: they could have signed it themselves. Not refused; said.
    const link = sig.link_id ? (sqlite().prepare("SELECT created_by_user_id, emailed_at FROM equipment_vendor_sign_links WHERE id = ? AND lab_id = ?").get(sig.link_id, e.eq.lab_id) as any) : null;
    const sameMaker = !!link && !link.emailed_at && Number(link.created_by_user_id) === Number(req.userId) ? 1 : 0;
    const r = sqlite().prepare(
      `UPDATE equipment_vendor_signatures SET accepted_at = ?, accepted_by_user_id = ?, accepted_by_name = ?, accepted_typed_name = ?, accepted_content_hash = ?, accepted_signed_with = ?,
         accepted_signed_with_provider = ?, accepted_ip = ?, accepted_user_agent = ?, accepted_by_link_maker = ? WHERE id = ? AND accepted_at IS NULL`
    ).run(now, req.userId, userName(req.userId), typed, hash, signedWith, provider, addr, String(req.headers["user-agent"] || "").slice(0, 500) || null, sameMaker, sig.id);
    if (Number(r?.changes || 0) !== 1) return res.status(409).json({ error: "Someone just reviewed it. Reload to see it.", code: "ALREADY_ACCEPTED" });
    audit(req, "update", "vendor_pm_signature", sig.id, `${e.eq.instrument_name}: vendor PM reviewed`, { accepted: false }, {
      accepted: true, typed_name: typed, signed_with: signedWith, event_id: e.root, content_hash: hash, changed_after_vendor_signed: hash !== sig.content_hash,
      copied_and_accepted_by_same_person: sameMaker === 1,
    });
    res.json({ ok: true, accepted_at: now });
  });

  // The entry as a PDF, with the vendor's signature and the lab's review (server/maintainEventPdf.ts). Anyone who reads the record;
  // a limited Staff login sees no coworker's name, as on screen.
  app.get("/api/labs/:labId/equipment/:id/events/:eventId/pdf", ...read, async (req: any, res: any) => {
    const e = entryFor(req, res);
    if (!e) return;
    const { eq, root, live } = e;
    const names = namesFor(req);
    const tz = labTimeZoneById(sqlite(), eq.lab_id);
    const when = (iso: string | null | undefined) => (iso ? labLocalDate(iso, true, tz) : "");
    const lab = sqlite().prepare("SELECT lab_name, clia_number FROM labs WHERE id = ?").get(eq.lab_id) as any;
    const { content } = signedContent(sqlite(), eq, live);
    const files = (sqlite().prepare("SELECT kind, original_filename, uploaded_by_user_id, uploaded_by_name, uploaded_at, removed_at FROM equipment_files WHERE lab_id = ? AND event_id = ? ORDER BY id").all(eq.lab_id, root) as any[]).map(names);
    const sig = vendorSignaturesFor(sqlite(), eq, names, deps.hasModuleEditAccess(eq.lab_id, req.userId, "veritamaintain")).get(root) ?? null;
    const { generateMaintainEventPDF } = await import("./maintainEventPdf");
    const pdf = await generateMaintainEventPDF({
      lab: { name: lab?.lab_name ?? null, clia: lab?.clia_number ?? null }, made: labLocalDate(new Date().toISOString(), false, tz),
      equipment: eq, entry: names(live), checklists: content.checklists, files, signature: sig, when,
    }, deps.licenseCtxFromReq?.(req, "VeritaMaintain™"));
    const safe = `${eq.instrument_name} ${live.event_date}`.replace(/[^A-Za-z0-9._ -]+/g, "_").replace(/\s+/g, "_").slice(0, 80);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="VeritaMaintain_Entry_${safe}.pdf"`);
    res.send(pdf);
  });

  // ── The technician's side: no login, the token is the only key ─────────────────────────────────────

  const publicHeaders = (res: any) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
  };
  const limited = (req: any, res: any, next: any) => {
    publicHeaders(res);
    if (!rateOk(requestAddress(req))) return res.status(429).json({ error: VENDOR_LINK_TEXT.rate, code: "RATE_LIMITED" });
    next();
  };
  const refuse = (res: any, state: VendorLinkState) => res.status(state === "not_active" ? 404 : 410).json({ error: VENDOR_LINK_TEXT[state], code: state.toUpperCase() });
  /** The link and what it can sign now, or the answer already sent. */
  const open = (req: any, res: any): { link: any; eq: any; live: any } | null => {
    const link = linkForToken(sqlite(), String(req.params.token || ""));
    if (!link) { refuse(res, "not_active"); return null; }
    const r = resolveLink(sqlite(), link, new Date().toISOString());
    if (r.state !== "ok") {
      if (r.state === "expired") noteExpiry(link, requestAddress(req));
      refuse(res, r.state);
      return null;
    }
    return { link, eq: r.eq, live: r.live };
  };

  app.get("/api/public/vendor-pm/:token", limited, (req: any, res: any) => {
    const o = open(req, res);
    if (!o) return;
    const { link, eq, live } = o;
    const now = new Date().toISOString();
    sqlite().prepare("UPDATE equipment_vendor_sign_links SET open_count = open_count + 1, first_opened_at = COALESCE(first_opened_at, ?), last_opened_at = ? WHERE id = ?").run(now, now, link.id);
    vendorAudit(link, "update", "vendor_sign_link", link.id, `Vendor signing link opened`, { opened: true, user_agent: String(req.headers["user-agent"] || "").slice(0, 200) }, requestAddress(req));
    const { content, hash } = signedContent(sqlite(), eq, live);
    res.json({
      lab_name: labNameOf(eq.lab_id),
      ...content,
      technician_name: link.technician_name,
      company: link.company ?? live.vendor_company ?? "",
      attestation: vendorAttestation(live.event_type, live.event_date),
      content_hash: hash,
      expires_at: link.expires_at,
      // The technician signs what the laboratory recorded; the checklist is filled in by the laboratory.
      vendor_fills_checklist: false,
      report: { accept: VENDOR_REPORT_ACCEPT, types: VENDOR_REPORT_TYPES, max_mb: VENDOR_REPORT_MAX_MB },
    });
  });

  const upload = (req: any, res: any, next: any) => uploadOne(req, res, (err: any) => {
    if (err) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? `The file is too large (the limit is ${VENDOR_REPORT_MAX_MB} MB).` : "Upload failed.", code: err.code === "LIMIT_FILE_SIZE" ? "TOO_LARGE" : "UPLOAD_FAILED" });
    next();
  });

  // A link that can't sign is refused before any file is read, so a wrong token can't make the server hold an upload.
  // One sign at a time per link: a second request while one is still uploading is refused, so one link can't hold many uploads at once.
  const signableFirst = (req: any, res: any, next: any) => {
    const o = open(req, res);
    if (!o) return;
    const id = Number(o.link.id);
    if (signingNow.has(id)) return res.status(409).json({ error: "This link is already signing. Wait a moment, then reload the page.", code: "SIGNING_IN_PROGRESS" });
    signingNow.add(id);
    let freed = false;
    const free = () => { if (!freed) { freed = true; signingNow.delete(id); } };
    res.on("finish", free);
    res.on("close", free);
    next();
  };

  // Sign. Multipart: typed_name, company, attest, content_hash, and the service report as file (optional).
  app.post("/api/public/vendor-pm/:token/sign", limited, signableFirst, upload, async (req: any, res: any) => {
    const o = open(req, res);
    if (!o) return;
    const { link, eq, live } = o;
    const b = req.body || {};
    const typed = text(b.typed_name, 200);
    const company = text(b.company, 200);
    if (!typed || typed.length < 2) return res.status(400).json({ error: "Type your full name to sign.", code: "NAME_REQUIRED" });
    if (!company) return res.status(400).json({ error: "Enter your company.", code: "COMPANY_REQUIRED" });
    if (!truthy(b.attest)) return res.status(400).json({ error: "Tick the statement to sign.", code: "ATTESTATION_REQUIRED" });
    const { content, hash } = signedContent(sqlite(), eq, live);
    if (String(b.content_hash || "") !== hash) return res.status(409).json({ error: VENDOR_LINK_TEXT.changed, code: "CHANGED" });
    const file = req.file?.buffer?.length ? req.file : null;
    let format: string | null = null;
    if (file) {
      format = canonicalFormatFromMimeAndName(String(file.mimetype || ""), String(file.originalname || ""), file.buffer);
      if (!format || !REPORT_FORMATS.has(format)) return res.status(400).json({ error: `That file type isn't accepted. Use a ${VENDOR_REPORT_TYPES}.`, code: "BAD_TYPE" });
    }
    const phi = detectPhi(`${typed}\n${company}`);
    const ip = requestAddress(req);
    const ua = String(req.headers["user-agent"] || "").slice(0, 500) || null;
    const attestation = vendorAttestation(live.event_type, live.event_date);
    const root = link.event_id;
    const now = new Date().toISOString();
    let sigId = 0;
    let fileId: number | null = null;
    let completed: any = null;
    try {
      sqlite().transaction(() => {
        // Signing spends the link, once: a second press, a second tab or a withdrawal a moment ago loses here.
        const spent = sqlite().prepare("UPDATE equipment_vendor_sign_links SET spent_at = ? WHERE id = ? AND spent_at IS NULL AND revoked_at IS NULL AND expires_at > ?").run(now, link.id, now);
        if (Number(spent?.changes || 0) !== 1) throw Object.assign(new Error("spent"), { state: "spent" });
        if (file) {
          const name = String(file.originalname || "service-report").replace(/[\r\n"]/g, "").slice(0, 200);
          fileId = Number(sqlite().prepare(
            "INSERT INTO equipment_files (lab_id, equipment_id, event_id, kind, original_filename, mime_type, file_size, file_data, uploaded_by_user_id, uploaded_by_name, uploaded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
          ).run(eq.lab_id, eq.id, root, "vendor_report", name, (DOC_MIME as any)[format!], file.buffer.length, file.buffer, null, `${typed} (${company}), vendor, through a one-time link`, now).lastInsertRowid);
          sqlite().prepare("UPDATE equipment_maintenance_events SET vendor_report_attached = 1 WHERE id = ?").run(live.id);
        }
        sigId = Number(sqlite().prepare(
          `INSERT INTO equipment_vendor_signatures (lab_id, equipment_id, event_id, signed_event_id, link_id, typed_name, company, link_email, link_emailed, attestation_text, content_hash, content_json,
             report_file_id, ip_address, user_agent, signed_at, phi_flags) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).run(eq.lab_id, eq.id, root, live.id, link.id, typed, company, link.technician_email, link.emailed_at ? 1 : 0, attestation, hash, JSON.stringify(content), fileId, ip, ua, now, phi.length ? phi.join(", ") : null).lastInsertRowid);
        completed = completeWaiting(eq, root, now);
      })();
    } catch (err: any) {
      if (err?.state === "spent" || /UNIQUE/.test(String(err?.message || ""))) return refuse(res, "spent");
      throw err;
    }
    vendorAudit(link, "create", "vendor_pm_signature", sigId, `${eq.instrument_name}: ${EQUIP_EVENT_LABEL[live.event_type] || live.event_type} ${live.event_date} signed by the vendor`, {
      event_id: root, typed_name: typed, company, link_email: link.technician_email, attestation, content_hash: hash, report_file_id: fileId, user_agent: ua, pm_completed: completed,
      ...(phi.length ? { phi_warning: phi } : {}),
    }, ip);
    if (fileId) vendorAudit(link, "create", "equipment_file", fileId, `${eq.instrument_name}: Vendor report ${file!.originalname}`, { equipment_id: eq.id, event_id: root, kind: "vendor_report", size: file!.buffer.length }, ip);
    // PHI guard (Q56 item 4): warn, never block. The typed words and the file.
    const fileWarning = file ? (await checkUploadedFileForPhi(file)).message : null;
    const phiWarning = [phi.length ? `Your name or company looks like it holds patient information (${phi.join(", ").toLowerCase()}). Tell the laboratory so it can be corrected.` : null, fileWarning].filter(Boolean).join(" ") || null;
    res.status(201).json({ ok: true, signed_at: now, phiWarning });
  });
}
