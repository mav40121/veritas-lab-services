// tests/integration/vendor-pm-signing.test.ts
//
// STANDING integration test for a vendor's technician signing a VeritaMaintain entry through a one-time link (B28, 2026-12-04;
// server/vendorPmSigning.ts, server/equipment.ts, shared/vendorPmSign.ts):
//   0. The old gap: before B28 there was no way for the vendor to sign; the public address answered nothing.
//   1. Making a link: VeritaMaintain edit only (a view-only seat, a Staff login, another customer and Veritas support refused); the
//      token stored only as its hash; the email through the mailer stub; an entry not done by a vendor refused; the open-link cap.
//   2. The page shows that entry and nothing else of the laboratory (another instrument's and entry's data absent); no-store, noindex.
//   3. A wrong, malformed, expired, withdrawn or used link is refused, with nothing of the laboratory in the answer.
//   4. Signing: the file's type and size checks, the content hash, the attestation; every field stored; the link spent.
//   5. The lab's acceptance needs the password; refusals.
//   6. The new setting keeps a vendor PM incomplete until the vendor signs; the waiting counts.
//   7. Audit rows for making, emailing, opening, signing, withdrawing, expiry, accepting.
//   8. The per-address rate limit.
//   9. A correction after signing shows as changed; the monthly review notes; the PDF; Download all records and the purge.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only; the mailer is a stub). Run: npm run test:vendor-pm-signing

import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { EXPORT_TABLES } from "../../server/exportAllTables";
import { exportContext, selectRecords, unclassifiedTables } from "../../server/exportAll";
import { purgeRule, unruledTables } from "../../server/customerPurge";
import { vendorPmMailer, vendorPageLimit } from "../../server/vendorPmSigning";
import { VENDOR_LINK_TEXT } from "../../shared/vendorPmSign";

(globalThis as any).require ??= createRequire(import.meta.url);
// An em or en dash in what a customer reads (CLAUDE.md copy rules), built from its code points so this file holds none.
const DASHES = new RegExp(`[${String.fromCharCode(0x2014)}${String.fromCharCode(0x2013)}]`);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

async function main() {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Vendor", "sign", "28!"].join("-");
  const now = new Date().toISOString();
  const mails: any[] = [];
  vendorPmMailer.send = async (m: any) => { mails.push(m); };
  const call = async (method: string, p: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
    const r = await fetch(base + p, {
      method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any = {};
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, body: json, text, headers: r.headers };
  };
  const PDF = { name: "made-up-service-report.pdf", type: "application/pdf", bytes: Buffer.from("%PDF-1.4 made-up vendor service report") };
  const sign = async (token: string, fields: Record<string, string>, file?: { name: string; type: string; bytes: Buffer }, headers: Record<string, string> = {}) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    if (file) fd.append("file", new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
    const r = await fetch(`${base}/api/public/vendor-pm/${token}/sign`, { method: "POST", body: fd, headers: { "User-Agent": "MadeUpPhone/1.0", ...headers } });
    const text = await r.text();
    let json: any = {};
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, body: json, text };
  };
  const page = (token: string, headers: Record<string, string> = {}) => call("GET", `/api/public/vendor-pm/${token}`, undefined, undefined, { "User-Agent": "MadeUpPhone/1.0", ...headers });
  const mkLab = async (tag: string) => {
    const email = `vpm-${tag}-${Date.now()}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Vendor Sign Lab ${tag}`, plan: "hospital", isWarehouse: true });
    return { email, token: reg.body.token as string, labId: prov.body.labId as number, userId: Number(reg.body.user?.id ?? reg.body.id), name: `Owner ${tag}` };
  };

  try {
    const A = await mkLab("a");
    const X = await mkLab("x");
    sqlite.prepare("UPDATE labs SET is_demo = 0 WHERE id IN (?, ?)").run(A.labId, X.labId);
    const LAB_NAME = (sqlite.prepare("SELECT lab_name FROM labs WHERE id = ?").get(A.labId) as any).lab_name as string;
    const addPerson = async (tag: string, kind: "editor" | "staff" | "viewer", name: string) => {
      const email = `vpm-${tag}-${Date.now()}@example.com`;
      const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
      const userId = Number(reg.body.user?.id ?? reg.body.id);
      sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?, 'staff','active',1,?,?,?)").run(A.labId, userId, now, now, now);
      sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(A.labId, userId);
      if (kind === "staff") {
        const sl = (sqlite.prepare("SELECT id FROM staff_labs WHERE tier2_lab_id = ?").get(A.labId) as any)?.id
          ?? Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000000', ?, ?, ?)").run(A.userId, A.labId, now, now).lastInsertRowid);
        const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, A.labId, A.userId, tag, now, now).lastInsertRowid);
        sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`).run(A.userId, email, userId, A.labId, emp, now, now);
      } else {
        sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'active')`)
          .run(A.userId, email, userId, now, now, kind === "editor" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `vpm-${tag}-${Date.now()}`, A.labId);
      }
      sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
      const login = await call("POST", "/api/auth/login", { email, password: PW });
      return { email, userId, token: login.body.token as string, name };
    };
    const editor = await addPerson("editor", "editor", "Edie Editor");
    const staff = await addPerson("staff", "staff", "Stan Stafford");
    const viewer = await addPerson("viewer", "viewer", "Vera Viewer");
    const support = await mkLab("support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);
    const L = `/api/labs/${A.labId}`;
    const audits = (entity: string, id?: number) => sqlite.prepare(`SELECT * FROM audit_log WHERE module = 'veritamaintain' AND entity_type = ?${id != null ? " AND entity_id = ?" : ""} ORDER BY id`).all(...(id != null ? [entity, String(id)] : [entity])) as any[];
    const due = (id: number) => (sqlite.prepare("SELECT next_due_date FROM lab_equipment WHERE id = ?").get(id) as any).next_due_date;
    const evRow = (id: number) => sqlite.prepare("SELECT * FROM equipment_maintenance_events WHERE id = ?").get(id) as any;

    // Two instruments: the one the vendor signs for, and another whose data must never show on the vendor's page.
    const an = (await call("POST", `${L}/equipment`, { instrument_name: "Made-up chemistry analyzer", manufacturer: "Made-up Mfr", model: "MU-5000", serial_number: "SN-SIGN-111", pm_interval_days: 180, next_due_date: "2026-12-01" }, A.token)).body.id as number;
    const other = (await call("POST", `${L}/equipment`, { instrument_name: "Other hidden centrifuge", model: "HIDDEN-MODEL", serial_number: "OTHER-SERIAL-999", pm_interval_days: 365, next_due_date: "2027-03-01" }, A.token)).body.id as number;
    const otherEv = (await call("POST", `${L}/equipment/${other}/events`, { event_type: "repair", event_date: "2026-11-02", by_vendor: true, vendor_company: "Hidden Co", notes: "HIDDEN-NOTE-XYZ" }, A.token)).body.event_id as number;
    // The analyzer's PM has a checklist the lab answers, done by a vendor.
    const primary = (await call("GET", `${L}/equipment`, undefined, A.token)).body.find((e: any) => e.id === an).schedules.find((s: any) => s.is_primary).id as number;
    const cl = (await call("PUT", `${L}/equipment/${an}/schedules/${primary}/checklist`, { steps: [{ step_text: "Replaced the lamp", kind: "check" }, { step_text: "Cuvette temperature", kind: "value", unit: "C", min_value: 36, max_value: 38 }] }, editor.token)).body.checklist;
    const pmDone = await call("POST", `${L}/equipment/${an}/schedules/${primary}/complete`, {
      done_on: "2026-12-01", version_id: cl.version_id, answers: [{ step_id: cl.steps[0].id, result: "pass" }, { step_id: cl.steps[1].id, value: 37.1 }],
      by_vendor: true, vendor_company: "Made-up Service Co", vendor_technician: "Tess Technician", notes: "INTERNAL-NOTE-ABC",
    }, editor.token);
    const E1 = pmDone.body.event_id as number;
    check("setup. a vendor PM with a checklist is logged", pmDone.status === 201 && !!E1 && evRow(E1).by_vendor === 1, JSON.stringify(pmDone.body).slice(0, 200));
    const notVendor = (await call("POST", `${L}/equipment/${an}/events`, { event_type: "calibration", event_date: "2026-11-20" }, A.token)).body.event_id as number;

    // ── 0. The old gap ──
    const LINKS = (ev: number, eq = an) => `${L}/equipment/${eq}/events/${ev}/vendor-links`;
    check("0. the signature is new: no entry had a vendor signature until a link is made", (sqlite.prepare("SELECT COUNT(*) AS n FROM equipment_vendor_signatures").get() as any).n === 0);

    // ── 1. Making a link ──
    for (const [who, tok] of [["a view-only seat", viewer.token], ["a Staff login", staff.token], ["another customer", X.token]] as const) {
      const r = await call("POST", LINKS(E1), { technician_name: "Tess Technician", technician_email: "tess@example.com" }, tok);
      check(`1. ${who} can't make a link`, r.status === 403 || r.status === 404, `${r.status} ${r.text.slice(0, 120)}`);
    }
    const sup = await call("POST", LINKS(E1), { technician_name: "Tess Technician", technician_email: "tess@example.com" }, support.token);
    check("1. Veritas support can't make a link", sup.status === 403 && sup.body.code === "VLS_SUPPORT_CANNOT_SIGN", `${sup.status} ${sup.text.slice(0, 120)}`);
    check("1. ... and none was made by any of them", (sqlite.prepare("SELECT COUNT(*) AS n FROM equipment_vendor_sign_links").get() as any).n === 0);
    check("1. an entry not done by a vendor can't get one", (await call("POST", LINKS(notVendor), { technician_name: "Tess Technician", technician_email: "tess@example.com" }, editor.token)).body.code === "NOT_BY_VENDOR");
    check("1. the technician's name and email are needed", (await call("POST", LINKS(E1), { technician_email: "tess@example.com" }, editor.token)).body.code === "NAME_REQUIRED" && (await call("POST", LINKS(E1), { technician_name: "Tess Technician", technician_email: "nope" }, editor.token)).body.code === "EMAIL_REQUIRED");
    const made = await call("POST", LINKS(E1), { technician_name: "Tess Technician", technician_email: "Tess@Example.com", send_email: true }, editor.token);
    const url = String(made.body.url || "");
    const T1 = url.split("/vendor-pm/")[1] || "";
    check("1. an editor makes a link: the address carries a 43-character token, no lab or entry id", made.status === 201 && /^[A-Za-z0-9_-]{43}$/.test(T1) && !url.includes(`/labs/`) && !url.includes(String(A.labId) + "/"), url);
    check("1. the link's company is prefilled from the entry", (sqlite.prepare("SELECT company FROM equipment_vendor_sign_links WHERE id = ?").get(made.body.id) as any).company === "Made-up Service Co");
    const linkRow = sqlite.prepare("SELECT * FROM equipment_vendor_sign_links WHERE id = ?").get(made.body.id) as any;
    check("1. the token is stored only as its SHA-256", linkRow.token_hash === crypto.createHash("sha256").update(T1).digest("hex") && !JSON.stringify(linkRow).includes(T1));
    const auditText = JSON.stringify(sqlite.prepare("SELECT before_json, after_json, entity_label FROM audit_log").all());
    check("1. ... and it is in no audit row", !auditText.includes(T1));
    check("1. the email went to the technician through the mailer stub, with the link, the lab's name and the instrument", mails.length === 1 && mails[0].to === "tess@example.com" && mails[0].html.includes(url) && mails[0].html.includes("Made-up chemistry analyzer") && mails[0].subject.includes(LAB_NAME) && made.body.emailed === true);
    check("1. the email says the link works once and expires", /works once and expires on/.test(mails[0].html) && !DASHES.test(mails[0].html + mails[0].subject));
    const list = await call("GET", LINKS(E1), undefined, editor.token);
    check("1. the lab's list shows the link without its token or hash", list.status === 200 && list.body.links.length === 1 && list.body.links[0].status === "open" && !list.text.includes(T1) && !list.text.includes(linkRow.token_hash) && !("token_hash" in list.body.links[0]));
    check("1. a Staff login and a view-only seat don't read the list", (await call("GET", LINKS(E1), undefined, staff.token)).status === 403 && (await call("GET", LINKS(E1), undefined, viewer.token)).status === 403);
    const copied = await call("POST", LINKS(E1), { technician_name: "Tess Technician", technician_email: "tess@example.com", send_email: false }, editor.token);
    const T2 = String(copied.body.url).split("/vendor-pm/")[1];
    check("1. a link to copy for the lab's tablet sends nothing", copied.status === 201 && copied.body.emailed === false && mails.length === 1);
    const third = await call("POST", LINKS(E1), { technician_name: "Third Tech", technician_email: "third@example.com" }, editor.token);
    const cap = await call("POST", LINKS(E1), { technician_name: "Fourth Tech", technician_email: "fourth@example.com" }, editor.token);
    check("1. at most 3 open links on one entry", third.status === 201 && cap.status === 409 && cap.body.code === "TOO_MANY_OPEN_LINKS");

    // ── 2. The page ──
    const p1 = await page(T1);
    check("2. the link opens the page", p1.status === 200 && p1.body.lab_name === LAB_NAME && p1.body.instrument.name === "Made-up chemistry analyzer" && p1.body.instrument.model === "MU-5000" && p1.body.instrument.serial_number === "SN-SIGN-111", p1.text.slice(0, 300));
    check("2. ... with the entry's date and type and its checklist steps and values", p1.body.entry.date === "2026-12-01" && p1.body.entry.type === "preventive_maintenance" && p1.body.checklists[0].steps.length === 2 && p1.body.checklists[0].steps[1].value === 37.1 && p1.body.checklists[0].steps[0].result === "pass");
    check("2. the technician signs what the lab recorded; the checklist isn't theirs to fill in", p1.body.vendor_fills_checklist === false);
    check("2. the attestation names the date", p1.body.attestation === "I performed the preventive maintenance described above on December 1, 2026, and the record is accurate.", p1.body.attestation);
    const leaks = ["OTHER-SERIAL-999", "HIDDEN-MODEL", "Other hidden centrifuge", "HIDDEN-NOTE-XYZ", "Hidden Co", "INTERNAL-NOTE-ABC", "Edie Editor", editor.email, A.email, "Owner a", "Made-up Mfr", linkRow.token_hash];
    check("2. nothing else of the laboratory: no other instrument or entry, no notes, no people, no hash", leaks.every((s) => !p1.text.includes(s)), leaks.filter((s) => p1.text.includes(s)).join(", "));
    const keys = JSON.stringify(Object.keys(p1.body)) + JSON.stringify(Object.keys(p1.body.entry)) + JSON.stringify(Object.keys(p1.body.instrument));
    check("2. no lab, instrument, entry or link id in the answer", !/"(lab_id|id|equipment_id|event_id|link_id|labId)"/.test(keys) && !p1.text.includes(`"lab_id"`), keys);
    check("2. no-store and noindex", (p1.headers.get("cache-control") || "").includes("no-store") && (p1.headers.get("x-robots-tag") || "").includes("noindex"));
    check("2. opening is counted and audited", (sqlite.prepare("SELECT open_count, first_opened_at FROM equipment_vendor_sign_links WHERE id = ?").get(made.body.id) as any).open_count === 1 && audits("vendor_sign_link", made.body.id).some((r) => JSON.parse(r.after_json || "{}").opened === true && r.user_id === 0));

    // ── 3. Wrong, expired, withdrawn ──
    const wrong = await page(crypto.randomBytes(32).toString("base64url"));
    const malformed = await page("not-a-real-token");
    check("3. a wrong token gets one answer, and a malformed one the same", wrong.status === 404 && malformed.status === 404 && wrong.text === malformed.text && wrong.body.error === VENDOR_LINK_TEXT.not_active, `${wrong.status} ${wrong.text} | ${malformed.text}`);
    const wrongSign = await sign(crypto.randomBytes(32).toString("base64url"), { typed_name: "Mallory", company: "X", attest: "true", content_hash: "0".repeat(64) }, PDF);
    check("3. signing with a wrong token gets the same answer, before any file is read, and stores nothing", wrongSign.status === 404 && wrongSign.text === wrong.text && !sqlite.prepare("SELECT 1 FROM equipment_files WHERE original_filename = ? AND uploaded_by_user_id IS NULL").get(PDF.name));
    const exp = await call("POST", LINKS(E1), { technician_name: "Late Tech", technician_email: "late@example.com" }, editor.token);
    check("3. (a withdrawn link frees a place under the cap)", exp.status === 409);
    await call("POST", `${LINKS(E1)}/${third.body.id}/revoke`, {}, editor.token);
    const rv = await page(String(third.body.url).split("/vendor-pm/")[1]);
    check("3. a withdrawn link gets a plain message with nothing of the laboratory", rv.status === 410 && rv.body.code === "REVOKED" && rv.body.error === VENDOR_LINK_TEXT.revoked && !rv.text.includes(LAB_NAME) && !rv.text.includes("analyzer"));
    check("3. withdrawing is audited", audits("vendor_sign_link", third.body.id).some((r) => JSON.parse(r.after_json || "{}").revoked === true && r.user_id === editor.userId));
    const late = await call("POST", LINKS(E1), { technician_name: "Late Tech", technician_email: "late@example.com" }, editor.token);
    const TL = String(late.body.url).split("/vendor-pm/")[1];
    sqlite.prepare("UPDATE equipment_vendor_sign_links SET expires_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", late.body.id);
    const ex1 = await page(TL);
    const ex2 = await sign(TL, { typed_name: "Late Tech", company: "Made-up Service Co", attest: "true", content_hash: p1.body.content_hash });
    check("3. an expired link is refused, to read and to sign, with nothing of the laboratory", ex1.status === 410 && ex1.body.code === "EXPIRED" && ex2.status === 410 && !ex1.text.includes(LAB_NAME));
    check("3. expiry is audited once", audits("vendor_sign_link", late.body.id).filter((r) => JSON.parse(r.after_json || "{}").expired === true).length === 1);
    check("3. a link's age is 7 days", Math.abs(Date.parse(linkRow.expires_at) - Date.parse(linkRow.created_at) - 7 * 86400000) < 5000);

    // ── 4. Signing ──
    const H = p1.body.content_hash as string;
    const good = { typed_name: "Tess Technician", company: "Made-up Service Co", attest: "true", content_hash: H };
    const badType = await sign(T1, good, { name: "report.pdf", type: "application/pdf", bytes: Buffer.from("this is plain text, not a PDF") });
    check("4. a file that isn't a PDF or an image is refused by its bytes", badType.status === 400 && badType.body.code === "BAD_TYPE", badType.text);
    const docx = await sign(T1, good, { name: "report.txt", type: "text/plain", bytes: Buffer.from("plain text report") });
    check("4. a text file is refused too (PDF or image only)", docx.status === 400 && docx.body.code === "BAD_TYPE");
    const big = await sign(T1, good, { name: "big.pdf", type: "application/pdf", bytes: Buffer.concat([Buffer.from("%PDF-1.4 "), Buffer.alloc(21 * 1024 * 1024, 32)]) });
    check("4. a file over 20 MB is refused", big.status === 400 && big.body.code === "TOO_LARGE", big.text);
    check("4. the attestation must be ticked", (await sign(T1, { ...good, attest: "" })).body.code === "ATTESTATION_REQUIRED");
    check("4. a name is needed", (await sign(T1, { ...good, typed_name: "T" })).body.code === "NAME_REQUIRED");
    check("4. a page from before a change is refused", (await sign(T1, { ...good, content_hash: "0".repeat(64) })).body.code === "CHANGED");
    check("4. none of those spent the link or stored anything", !(sqlite.prepare("SELECT spent_at FROM equipment_vendor_sign_links WHERE id = ?").get(made.body.id) as any).spent_at && (sqlite.prepare("SELECT COUNT(*) AS n FROM equipment_vendor_signatures").get() as any).n === 0 && (sqlite.prepare("SELECT COUNT(*) AS n FROM equipment_files WHERE event_id = ?").get(E1) as any).n === 0);
    const signed = await sign(T1, good, PDF, { "X-Forwarded-For": "198.51.100.7, 203.0.113.9" });
    const sig = sqlite.prepare("SELECT * FROM equipment_vendor_signatures WHERE event_id = ?").get(E1) as any;
    check("4. the technician signs", signed.status === 201 && signed.body.ok === true && !!sig, signed.text);
    check("4. stored: typed name, company, the email the link went to, time, address, browser, attestation", sig.typed_name === "Tess Technician" && sig.company === "Made-up Service Co" && sig.link_email === "tess@example.com" && sig.link_emailed === 1
      && !!sig.signed_at && sig.ip_address === "203.0.113.9" && sig.user_agent === "MadeUpPhone/1.0" && sig.attestation_text === p1.body.attestation, JSON.stringify(sig).slice(0, 400));
    check("4. ... and a hash of the content signed, which is what the page showed", sig.content_hash === H && crypto.createHash("sha256").update(sig.content_json).digest("hex") === H && JSON.parse(sig.content_json).instrument.serial_number === "SN-SIGN-111");
    const vf = sqlite.prepare("SELECT * FROM equipment_files WHERE id = ?").get(sig.report_file_id) as any;
    check("4. the service report is in the entry's file store as the vendor report", !!vf && vf.kind === "vendor_report" && vf.event_id === E1 && vf.lab_id === A.labId && vf.uploaded_by_user_id === null && Buffer.from(vf.file_data).equals(PDF.bytes) && evRow(E1).vendor_report_attached === 1);
    check("4. signing spent the link", !!(sqlite.prepare("SELECT spent_at FROM equipment_vendor_sign_links WHERE id = ?").get(made.body.id) as any).spent_at);
    const again = await sign(T1, good);
    const reopen = await page(T1);
    check("4. a spent link is refused, to sign and to read", again.status === 410 && again.body.code === "SPENT" && reopen.status === 410 && reopen.body.code === "SPENT" && !reopen.text.includes(LAB_NAME));
    const t2 = await page(T2);
    check("4. the entry's other open links stop working once it is signed", t2.status === 410 && t2.body.code === "CLOSED");
    check("4. no new link on a signed entry", (await call("POST", LINKS(E1), { technician_name: "Again", technician_email: "again@example.com" }, editor.token)).body.code === "ALREADY_SIGNED");
    const sAudit = audits("vendor_pm_signature", sig.id);
    check("4. signing is audited, by the vendor (no account), with the address", sAudit.length === 1 && sAudit[0].user_id === 0 && sAudit[0].ip_address === "203.0.113.9" && JSON.parse(sAudit[0].after_json).typed_name === "Tess Technician");

    // ── 5. The lab's acceptance ──
    const ACC = `${L}/equipment/${an}/events/${E1}/vendor-signature/accept`;
    for (const [who, tok] of [["a view-only seat", viewer.token], ["a Staff login", staff.token], ["another customer", X.token]] as const) {
      const r = await call("POST", ACC, { typed_signature: "Some One", password: PW }, tok);
      check(`5. ${who} can't accept`, r.status === 403 || r.status === 404, `${r.status}`);
    }
    check("5. Veritas support can't accept", (await call("POST", ACC, { typed_signature: "Support Person", password: PW }, support.token)).body.code === "VLS_SUPPORT_CANNOT_SIGN");
    check("5. acceptance needs the password", (await call("POST", ACC, { typed_signature: "Edie Editor" }, editor.token)).status === 400);
    const wrongPw = await call("POST", ACC, { typed_signature: "Edie Editor", password: "wrong-password" }, editor.token);
    check("5. a wrong password is refused and nothing is recorded", wrongPw.status === 401 && !(sqlite.prepare("SELECT accepted_at FROM equipment_vendor_signatures WHERE id = ?").get(sig.id) as any).accepted_at);
    const acc = await call("POST", ACC, { typed_signature: "Edie Editor", password: PW }, editor.token);
    const sig2 = sqlite.prepare("SELECT * FROM equipment_vendor_signatures WHERE id = ?").get(sig.id) as any;
    check("5. the editor signs Vendor PM reviewed with name and password", acc.status === 200 && sig2.accepted_by_user_id === editor.userId && sig2.accepted_typed_name === "Edie Editor" && sig2.accepted_signed_with === "password" && sig2.accepted_content_hash === H);
    check("5. only once", (await call("POST", ACC, { typed_signature: "Edie Editor", password: PW }, editor.token)).body.code === "ALREADY_ACCEPTED");
    check("5. acceptance is audited", audits("vendor_pm_signature", sig.id).some((r) => r.user_id === editor.userId && JSON.parse(r.after_json).accepted === true));
    const hist = (await call("GET", `${L}/equipment/${an}/events`, undefined, A.token)).body.find((e: any) => e.id === E1);
    check("5. the entry shows the vendor's signature and the lab's review", hist.vendor_signature?.typed_name === "Tess Technician" && hist.vendor_signature.signed_through === "Signed through a one-time link sent to tess@example.com" && hist.vendor_signature.accepted_typed_name === "Edie Editor" && hist.vendor_signature.changed_after_signing === false);
    const staffHist = (await call("GET", `${L}/equipment/${an}/events`, undefined, staff.token)).body.find((e: any) => e.id === E1);
    check("5. a limited Staff login sees the vendor's signature but not the coworker who accepted it", staffHist.vendor_signature?.typed_name === "Tess Technician" && staffHist.vendor_signature.accepted_typed_name === null && staffHist.vendor_signature.accepted_by_name === null && !JSON.stringify(staffHist).includes("Edie Editor"));

    // ── 6. The new setting ──
    check("6. off by default", (await call("GET", `${L}/equipment-settings`, undefined, A.token)).body.require_vendor_signature === false);
    check("6. a view-only seat can't turn it on", (await call("PUT", `${L}/equipment-settings`, { require_vendor_signature: true }, viewer.token)).status === 403);
    const on = await call("PUT", `${L}/equipment-settings`, { require_vendor_signature: true }, editor.token);
    check("6. an editor turns it on, audited", on.status === 200 && on.body.require_vendor_signature === true && audits("maintain_settings").some((r) => JSON.parse(r.after_json).require_vendor_signature === true));
    const pm2 = (await call("POST", `${L}/equipment`, { instrument_name: "Made-up hematology analyzer", model: "HM-1", serial_number: "SN-SIGN-222", pm_interval_days: 90, next_due_date: "2026-12-10" }, A.token)).body.id as number;
    const w = await call("POST", `${L}/equipment/${pm2}/events`, { event_type: "preventive_maintenance", event_date: "2026-12-02", by_vendor: true, vendor_company: "Made-up Service Co", vendor_technician: "Tess Technician" }, staff.token);
    const E2 = w.body.event_id as number;
    check("6. a vendor PM waits for the vendor's signature: not complete, due date unchanged", evRow(E2).pm_complete === 0 && due(pm2) === "2026-12-10" && w.body.awaiting_vendor_report_event === true);
    const listed = (await call("GET", `${L}/equipment`, undefined, A.token)).body.find((e: any) => e.id === pm2);
    check("6. the waiting counts show it waiting on the vendor's signature", listed.awaiting_vendor_signature === 1 && listed.awaiting_vendor_report === 1);
    const h2 = (await call("GET", `${L}/equipment/${pm2}/events`, undefined, A.token)).body.find((e: any) => e.id === E2);
    check("6. the entry says what it waits for", JSON.stringify(h2.waiting_on) === JSON.stringify(["signature"]));
    const nonPm = await call("POST", `${L}/equipment/${pm2}/events`, { event_type: "repair", event_date: "2026-12-02", by_vendor: true }, A.token);
    check("6. a vendor repair that doesn't complete PM doesn't wait", evRow(nonPm.body.event_id).pm_complete === null);
    const l2 = await call("POST", `${L}/equipment/${pm2}/events/${E2}/vendor-links`, { technician_name: "Tess Technician", technician_email: "tess@example.com" }, editor.token);
    const T3 = String(l2.body.url).split("/vendor-pm/")[1];
    const p3 = await page(T3);
    check("6. this page has no checklist and shows the other instrument only", p3.status === 200 && p3.body.checklists.length === 0 && p3.body.instrument.serial_number === "SN-SIGN-222" && !p3.text.includes("SN-SIGN-111"));
    const s3 = await sign(T3, { typed_name: "Tess Technician", company: "DOB: 01/02/1960", attest: "true", content_hash: p3.body.content_hash });
    check("6. once the vendor signs, the PM counts as complete and the due date moves", s3.status === 201 && evRow(E2).pm_complete === 1 && due(pm2) === "2027-03-02", `${s3.status} ${evRow(E2).pm_complete} ${due(pm2)}`);
    check("6. typed words that look like patient information get the warning (never a block)", s3.status === 201 && /patient information/.test(s3.body.phiWarning || "") && !!(sqlite.prepare("SELECT phi_flags FROM equipment_vendor_signatures WHERE event_id = ?").get(E2) as any).phi_flags);
    check("6. the count clears", (await call("GET", `${L}/equipment`, undefined, A.token)).body.find((e: any) => e.id === pm2).awaiting_vendor_signature === 0);
    // Both settings on: the signature alone isn't enough, the report completes it.
    await call("PUT", `${L}/equipment-settings`, { require_vendor_report: true }, editor.token);
    const w4 = await call("POST", `${L}/equipment/${pm2}/events`, { event_type: "preventive_maintenance", event_date: "2026-12-03", by_vendor: true, vendor_company: "Made-up Service Co" }, A.token);
    const E4 = w4.body.event_id as number;
    const l4 = await call("POST", `${L}/equipment/${pm2}/events/${E4}/vendor-links`, { technician_name: "Tess Technician", technician_email: "tess@example.com" }, editor.token);
    const T4 = String(l4.body.url).split("/vendor-pm/")[1];
    const s4 = await sign(T4, { typed_name: "Tess Technician", company: "Made-up Service Co", attest: "true", content_hash: (await page(T4)).body.content_hash });
    check("6. with a report required too, signing without one keeps it waiting for the report", s4.status === 201 && evRow(E4).pm_complete === 0 && JSON.stringify((await call("GET", `${L}/equipment/${pm2}/events`, undefined, A.token)).body.find((e: any) => e.id === E4).waiting_on) === JSON.stringify(["report"]));
    const fd = new FormData(); fd.append("kind", "vendor_report"); fd.append("file", new Blob([new Uint8Array(PDF.bytes)], { type: "application/pdf" }), "later.pdf");
    const att = await fetch(`${base}${L}/equipment/${pm2}/events/${E4}/files`, { method: "POST", headers: { Authorization: `Bearer ${A.token}` }, body: fd });
    check("6. ... and the report completes it", att.status === 201 && evRow(E4).pm_complete === 1);
    // A report alone, with the signature required, waits for the signature.
    const w5 = await call("POST", `${L}/equipment/${pm2}/events`, { event_type: "preventive_maintenance", event_date: "2026-12-04", by_vendor: true }, A.token);
    const fd5 = new FormData(); fd5.append("kind", "vendor_report"); fd5.append("file", new Blob([new Uint8Array(PDF.bytes)], { type: "application/pdf" }), "only-report.pdf");
    await fetch(`${base}${L}/equipment/${pm2}/events/${w5.body.event_id}/files`, { method: "POST", headers: { Authorization: `Bearer ${A.token}` }, body: fd5 });
    check("6. a report alone doesn't complete a PM that needs the vendor's signature", evRow(w5.body.event_id).pm_complete === 0);
    await call("PUT", `${L}/equipment-settings`, { require_vendor_report: false, require_vendor_signature: false }, editor.token);

    // ── 7. Audit rows ──
    check("7. making, emailing, opening, signing, withdrawing, expiry and accepting each wrote a row", audits("vendor_sign_link", made.body.id).some((r) => r.action === "create") && audits("vendor_sign_link_email", made.body.id).length === 1
      && audits("vendor_sign_link").some((r) => JSON.parse(r.after_json || "{}").opened) && audits("vendor_pm_signature").length >= 3 && audits("vendor_sign_link").some((r) => JSON.parse(r.after_json || "{}").revoked)
      && audits("vendor_sign_link").some((r) => JSON.parse(r.after_json || "{}").expired) && audits("vendor_pm_signature").some((r) => JSON.parse(r.after_json || "{}").accepted));

    // ── 8. The per-address rate limit ──
    vendorPageLimit.reset();
    vendorPageLimit.max = 5;
    const burst: number[] = [];
    for (let i = 0; i < 6; i++) burst.push((await page(crypto.randomBytes(32).toString("base64url"), { "X-Forwarded-For": "192.0.2.50" })).status);
    const elsewhere = await page(crypto.randomBytes(32).toString("base64url"), { "X-Forwarded-For": "192.0.2.51" });
    const spoof = await page(crypto.randomBytes(32).toString("base64url"), { "X-Forwarded-For": "10.9.9.9, 192.0.2.50" });
    check("8. one address gets 5 tries, wrong tokens included, then 429", burst.slice(0, 5).every((s) => s === 404) && burst[5] === 429, burst.join(","));
    check("8. another address isn't held back, and a made-up first X-Forwarded-For entry doesn't get around it", elsewhere.status === 404 && spoof.status === 429);
    vendorPageLimit.max = 30;
    vendorPageLimit.reset();

    // ── 9. After signing; the review; the PDF; the export ──
    const corr = await call("POST", `${L}/equipment/${an}/events/${E1}/correct`, { reason: "Wrong date typed", event_date: "2026-11-30" }, editor.token);
    const after = (await call("GET", `${L}/equipment/${an}/events`, undefined, A.token)).body.find((e: any) => e.id === corr.body.event_id);
    check("9. a correction after signing keeps the signature and shows the entry changed after the vendor signed", corr.status === 200 && after?.vendor_signature?.typed_name === "Tess Technician" && after.vendor_signature.changed_after_signing === true && after.vendor_signature.changed_after_acceptance === true);
    const review = await call("GET", `${L}/maintain-reviews?month=2026-12`, undefined, A.token);
    const item = review.body.items?.find((i: any) => i.type === "equipment" && i.id === pm2);
    check("9. the monthly review notes the vendor's signatures", !!item && item.notes.some((n: string) => /signed by the vendor through a one-time link/.test(n)), JSON.stringify(item?.notes));
    const xlsx = await fetch(`${base}${L}/maintain-reviews/report.xlsx?month=2026-12`, { headers: { Authorization: `Bearer ${A.token}` } });
    const ExcelJS = createRequire(import.meta.url)("exceljs");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await xlsx.arrayBuffer()));
    const sheet = wb.getWorksheet("Equipment Entries");
    const cells: string[] = [];
    sheet?.eachRow((row: any) => row.eachCell((c: any) => cells.push(String(c.value ?? ""))));
    check("9. the review workbook shows the signature and how it came", cells.some((c) => c.includes("Tess Technician, Made-up Service Co") && c.includes("one-time link made for tess@example.com, copied by the laboratory rather than emailed")) && cells.includes("Lab review of the vendor signature") && cells.includes("Not yet reviewed"), cells.filter((c) => /Tess/.test(c)).join(" | "));
    const pdf = await fetch(`${base}${L}/equipment/${an}/events/${corr.body.event_id}/pdf`, { headers: { Authorization: `Bearer ${A.token}` } });
    const pdfBuf = Buffer.from(await pdf.arrayBuffer());
    check("9. the entry's PDF downloads", pdf.status === 200 && (pdf.headers.get("content-type") || "").includes("application/pdf") && pdfBuf.subarray(0, 5).toString() === "%PDF-", `${pdf.status} ${pdfBuf.subarray(0, 80).toString()}`);
    const { buildMaintainEventHTML } = await import("../../server/maintainEventPdf");
    const html = buildMaintainEventHTML({ lab: { name: LAB_NAME, clia: null }, made: "2026-12-04", equipment: { instrument_name: "X" }, entry: evRow(corr.body.event_id), checklists: [], files: [], signature: after.vendor_signature, when: (s) => String(s ?? "") });
    check("9. the PDF carries the vendor's signature, how it came, the lab's review and the change", html.includes("Tess Technician") && html.includes("one-time link sent to tess@example.com") && html.includes("Vendor PM reviewed by") && html.includes("corrected after the vendor signed") && !DASHES.test(html));
    check("9. the PDF is refused to another customer", (await fetch(`${base}${L}/equipment/${an}/events/${E1}/pdf`, { headers: { Authorization: `Bearer ${X.token}` } })).status !== 200);
    const TABLES = ["equipment_vendor_sign_links", "equipment_vendor_signatures"];
    check("9. both new tables are classified for Download all records and have a purge rule", unclassifiedTables(sqlite).length === 0 && unruledTables(sqlite).length === 0 && TABLES.every((t) => !!EXPORT_TABLES[t] && purgeRule(t)?.kind === "delete"), [...unclassifiedTables(sqlite), ...unruledTables(sqlite)].join(", "));
    const rowsFor = (t: string, lab: number) => selectRecords(sqlite, t, exportContext(sqlite, lab)!)!.rows as any[];
    const exLinks = rowsFor("equipment_vendor_sign_links", A.labId);
    check("9. Download all records takes the signatures and the links, and never a token hash", rowsFor("equipment_vendor_signatures", A.labId).length >= 3 && exLinks.length >= 4 && exLinks.every((r) => !("token_hash" in r)) && rowsFor("equipment_vendor_signatures", X.labId).length === 0);
    check("9. the other instrument's entry was never touched", !sqlite.prepare("SELECT 1 FROM equipment_vendor_signatures WHERE event_id = ?").get(otherEv));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
