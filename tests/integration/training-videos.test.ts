// tests/integration/training-videos.test.ts
//
// STANDING integration test for the narrated training videos, for paying customers only (TV1, 2026-12-06;
// server/trainingVideos.ts, shared/trainingVideos.ts):
//   1. The admin upload: the admin secret header only; an MP4 by its bytes (a PNG, text, a QuickTime file, a cut-off MP4 refused);
//      a dry run writes nothing; apply keeps the file and the row; the same slug replaces the file and keeps the row; unchanged
//      bytes write nothing; 50 MB; one audit row per upload or replace; the read-only admin list with sizes and hashes.
//   2. The list gives signed addresses only to a paid reader (owner, admin, editor, view-only and Staff login of a paid lab,
//      VeritaCheck Unlimited, an organization admin over a paid lab, Veritas support) and none to a free, per-study,
//      trial-expired, lapsed or sample-lab member, a public demo session, a service token or anyone signed out.
//   3. The stream: 206 for a Range request with a good address; the headers; 404, the same body, for a wrong slug, a tampered
//      or expired address, another person's address, no cookie, a signed-out session, and a person whose lab left the paid
//      plan after the address was made.
//   4. The address is masked in the request log and in error reports.
//   5. No video under client/public; the files stay out of the document backup; the table is classified for the export and purge.
//
// Boots the REAL routes against a throwaway SQLite DB and a throwaway video folder. The MP4s are a few hundred bytes made here
// (ftyp, moov/mvhd, mdat); never the real clips. Run: npm run test:training-videos

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import jwt from "jsonwebtoken";
import { createRequire } from "node:module";
import { registerRoutes } from "../../server/routes";
import { db } from "../../server/db";
import { EXPORT_TABLES } from "../../server/exportAllTables";
import { unclassifiedTables } from "../../server/exportAll";
import { purgeRule, unruledTables } from "../../server/customerPurge";
import { defaultRoots } from "../../server/fileBackup";
import { redactPath, requestLogLine } from "../../server/logRedact";
import { maskTokenInAddress } from "../../shared/sentryDataCollection";
import {
  MAX_STREAMS_PER_USER, backupOverlap, foldersOverlap, mp4Info, registerTrainingVideoRoutes, sessionTag, signAddress,
  trainingStreamStats, trainingVideoCookieValue, trainingVideoRoot,
} from "../../server/trainingVideos";
import { POLICY_STORAGE_ROOT } from "../../server/veritapolicyApproval";
import { clearPolicyCache } from "../../server/securityPolicy";
import { TRAINING_VIDEO_PLANS, TRAINING_VIDEO_TEXT } from "../../shared/trainingVideos";

(globalThis as any).require ??= createRequire(import.meta.url);
const DASHES = new RegExp(`[${String.fromCharCode(0x2014)}${String.fromCharCode(0x2013)}]`);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}

// A tiny MP4 made here: ftyp, moov with an mvhd of the given length, and an mdat of made-up bytes.
const box = (type: string, payload: Buffer) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + payload.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, payload]);
};
function makeMp4(seconds: number, fill: number, brand = "isom", mdatBytes = 4000): Buffer {
  const ftyp = box("ftyp", Buffer.concat([Buffer.from(brand, "latin1"), Buffer.from([0, 0, 2, 0]), Buffer.from("isomiso2mp41", "latin1")]));
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12); // timescale
  mvhd.writeUInt32BE(Math.round(seconds * 1000), 16); // duration
  const moov = box("moov", box("mvhd", mvhd));
  const mdat = box("mdat", Buffer.alloc(mdatBytes, fill));
  return Buffer.concat([ftyp, moov, mdat]);
}
const waitFor = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return cond();
};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9])]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)]);
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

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
  const PW = ["Training", "video", "1!"].join("-");
  const now = new Date().toISOString();
  const ROOT = trainingVideoRoot();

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
  const upload = async (fields: Record<string, string>, files: { video?: Buffer; poster?: Buffer }, headers: Record<string, string> = { "x-admin-secret": ADMIN }) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    if (files.video) fd.append("video", new Blob([new Uint8Array(files.video)], { type: "video/mp4" }), "made-up.mp4");
    if (files.poster) fd.append("poster", new Blob([new Uint8Array(files.poster)], { type: "image/jpeg" }), "made-up.jpg");
    const r = await fetch(`${base}/api/admin/training-videos`, { method: "POST", body: fd, headers });
    const text = await r.text();
    let json: any = {};
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, body: json, text };
  };
  const register = async (tag: string, name: string) => {
    const email = `tv-${tag}-${Date.now()}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    return { email, token: reg.body.token as string, userId: Number(reg.body.user?.id ?? reg.body.id) };
  };
  const relogin = async (email: string) => (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string;
  const mkLab = async (tag: string, plan = "hospital") => {
    const u = await register(tag, `Owner ${tag}`);
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: u.email, labName: `Training Video Lab ${tag}`, plan: plan === "hospital" ? "hospital" : "clinic", isWarehouse: true });
    const labId = prov.body.labId as number;
    sqlite.prepare("UPDATE labs SET is_demo = 0, plan = ? WHERE id = ?").run(plan, labId);
    return { ...u, labId };
  };
  const addPerson = async (labId: number, ownerId: number, tag: string, kind: "editor" | "viewer" | "staff" | "admin") => {
    const u = await register(tag, `Made ${tag}`);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, ?, 'active', 1, ?, ?, ?)")
      .run(labId, u.userId, kind === "admin" ? "admin" : "staff", now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(labId, u.userId);
    if (kind === "staff") {
      const sl = (sqlite.prepare("SELECT id FROM staff_labs WHERE tier2_lab_id = ?").get(labId) as any)?.id
        ?? Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000000', ?, ?, ?)").run(ownerId, labId, now, now).lastInsertRowid);
      const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, labId, ownerId, tag, now, now).lastInsertRowid);
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`)
        .run(ownerId, u.email, u.userId, labId, emp, now, now);
    } else if (kind !== "admin") {
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`)
        .run(ownerId, u.email, u.userId, now, now, kind === "editor" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `tv-${tag}-${Date.now()}`, labId, kind === "viewer" ? "view_only" : "active");
    }
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(u.userId);
    return { ...u, token: await relogin(u.email) };
  };
  const audits = () => sqlite.prepare("SELECT * FROM audit_log WHERE module = 'training_videos' ORDER BY id").all() as any[];
  const filesOnDisk = () => (fs.existsSync(ROOT) ? fs.readdirSync(ROOT).filter((f) => !f.includes(".tmp-")) : []);
  const list = (token: string) => call("GET", "/api/training-videos", undefined, token);
  const cookieOf = (r: { headers: Headers }) => (r.headers.get("set-cookie") || "").split(";")[0];
  const stream = async (url: string, cookie: string | null, headers: Record<string, string> = {}) => {
    const r = await fetch(base + url, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, buf, text: buf.toString("utf8"), headers: r.headers };
  };

  try {
    const CLIP_A = makeMp4(6, 0x41);
    const CLIP_B = makeMp4(5, 0x42);
    const CLIP_A2 = makeMp4(7, 0x43);
    check("setup. the made-up MP4s read as MP4s with their length", mp4Info(CLIP_A).ok && (mp4Info(CLIP_A) as any).durationSeconds === 6 && (mp4Info(CLIP_B) as any).durationSeconds === 5);
    const fieldsA = { slug: "made-up-walkthrough-one", title: "VeritaMap® part 1 - a made-up walkthrough", description: "A made-up first video.", moduleKey: "veritamap", order: "1" };
    const fieldsB = { slug: "made-up-walkthrough-two", title: "Meet the made-up suite", description: "A made-up second video.", moduleKey: "", order: "2" };

    // ── 1. Admin upload ──
    const noHeader = await upload({ ...fieldsA, apply: "true" }, { video: CLIP_A }, {});
    const wrongHeader = await upload({ ...fieldsA, apply: "true" }, { video: CLIP_A }, { "x-admin-secret": "not-the-secret" });
    const secretInBody = await upload({ ...fieldsA, apply: "true", secret: ADMIN }, { video: CLIP_A }, {});
    check("1a. the upload needs the admin secret header (none, a wrong one, or the secret in the body: 403)", noHeader.status === 403 && wrongHeader.status === 403 && secretInBody.status === 403, `${noHeader.status}/${wrongHeader.status}/${secretInBody.status}`);
    const asPng = await upload({ ...fieldsA, apply: "true" }, { video: PNG });
    const asText = await upload({ ...fieldsA, apply: "true" }, { video: Buffer.from("not a video at all, just made-up text in a file called .mp4") });
    const asMov = await upload({ ...fieldsA, apply: "true" }, { video: makeMp4(3, 1, "qt  ") });
    const cutOff = await upload({ ...fieldsA, apply: "true" }, { video: CLIP_A.subarray(0, CLIP_A.length - 100) });
    check("1b. bytes that aren't an MP4 are refused by their contents (a PNG, text, a QuickTime file, a cut-off MP4)", [asPng, asText, asMov, cutOff].every((r) => r.status === 400 && r.body.code === "NOT_MP4"), [asPng, asText, asMov, cutOff].map((r) => `${r.status} ${r.body.code}`).join(" | "));
    check("1b. ... and nothing was kept", filesOnDisk().length === 0 && (sqlite.prepare("SELECT COUNT(*) AS n FROM training_videos").get() as any).n === 0 && audits().length === 0);
    const dry = await upload(fieldsA, { video: CLIP_A });
    check("1c. without apply it is a dry run: the plan and the hash, nothing written", dry.status === 200 && dry.body.dryRun === true && dry.body.action === "create" && dry.body.video.sha256 === sha(CLIP_A) && dry.body.durationFromFile === 6 && filesOnDisk().length === 0 && audits().length === 0, dry.text.slice(0, 200));
    const badSlug = await upload({ ...fieldsA, slug: "Bad Slug!", apply: "true" }, { video: CLIP_A });
    const dashTitle = await upload({ ...fieldsA, title: `Made-up ${String.fromCharCode(0x2014)} title`, apply: "true" }, { video: CLIP_A });
    const badModule = await upload({ ...fieldsA, moduleKey: "not-a-module", apply: "true" }, { video: CLIP_A });
    const badPoster = await upload({ ...fieldsA, apply: "true" }, { video: CLIP_A, poster: Buffer.from("not an image, made-up text") });
    check("1d. a bad slug, a dash in the title, an unknown module and a poster that isn't an image are refused", badSlug.status === 400 && dashTitle.status === 400 && badModule.status === 400 && badPoster.status === 400 && badPoster.body.code === "BAD_POSTER" && filesOnDisk().length === 0, `${badSlug.status}/${dashTitle.status}/${badModule.status}/${badPoster.status}`);
    const big = Buffer.concat([CLIP_A, Buffer.alloc(50 * 1024 * 1024 + 1 - CLIP_A.length)]);
    const tooBig = await upload({ ...fieldsA, apply: "true" }, { video: big });
    check("1e. a file over 50 MB is refused (413) and nothing is kept", tooBig.status === 413 && tooBig.body.code === "TOO_LARGE" && filesOnDisk().length === 0, `${tooBig.status} ${tooBig.text.slice(0, 120)}`);
    const upA = await upload({ ...fieldsA, apply: "true" }, { video: CLIP_A, poster: JPEG });
    const upB = await upload({ ...fieldsB, apply: "true", durationSeconds: "5.2" }, { video: CLIP_B });
    const rowA = sqlite.prepare("SELECT * FROM training_videos WHERE slug = ?").get(fieldsA.slug) as any;
    const fileA = path.join(ROOT, rowA?.file_name || "x");
    check("1f. apply keeps the file on the volume and the row (size, SHA-256, length from the file, poster)", upA.status === 201 && upB.status === 201 && !!rowA && rowA.size_bytes === CLIP_A.length && rowA.sha256 === sha(CLIP_A)
      && rowA.duration_seconds === 6 && rowA.poster_type === "image/jpeg" && fs.existsSync(fileA) && sha(fs.readFileSync(fileA)) === sha(CLIP_A), upA.text.slice(0, 200));
    check("1f. ... the length the script read (OpenCV) is kept when sent", (sqlite.prepare("SELECT duration_seconds AS d FROM training_videos WHERE slug = ?").get(fieldsB.slug) as any).d === 5.2);
    check("1f. ... one audit row each (Veritas, user 0)", audits().length === 2 && audits().every((a) => a.action === "create" && a.user_id === 0 && a.entity_type === "training_video"));
    const again = await upload({ ...fieldsA, apply: "true" }, { video: CLIP_A });
    check("1g. the same file again changes nothing and writes no audit row", again.status === 200 && again.body.action === "unchanged" && audits().length === 2, again.text.slice(0, 160));
    const replaced = await upload({ ...fieldsA, apply: "true", description: "A made-up first video, cut again." }, { video: CLIP_A2 });
    const rowA2 = sqlite.prepare("SELECT * FROM training_videos WHERE slug = ?").get(fieldsA.slug) as any;
    const replaceAudit = audits()[2];
    check("1h. the same slug again replaces the file and keeps the row (same id, poster kept, old file gone)", replaced.status === 200 && replaced.body.action === "replace" && rowA2.id === rowA.id && rowA2.sha256 === sha(CLIP_A2)
      && rowA2.poster_file === rowA.poster_file && !fs.existsSync(fileA) && fs.existsSync(path.join(ROOT, rowA2.file_name)) && (sqlite.prepare("SELECT COUNT(*) AS n FROM training_videos").get() as any).n === 2, replaced.text.slice(0, 200));
    check("1h. ... with one audit row holding before and after", audits().length === 3 && replaceAudit.action === "update" && JSON.parse(replaceAudit.before_json).sha256 === sha(CLIP_A) && JSON.parse(replaceAudit.after_json).sha256 === sha(CLIP_A2));
    const adminList = await call("GET", "/api/admin/training-videos?verify=1", undefined, undefined, { "x-admin-secret": ADMIN });
    const adminNo = await call("GET", "/api/admin/training-videos", undefined, undefined, {});
    check("1i. the admin list is read-only with sizes and hashes, each file on the volume and matching", adminNo.status === 403 && adminList.status === 200 && adminList.body.count === 2
      && adminList.body.videos.every((v: any) => v.onDisk.exists && v.onDisk.sha256Matches === true && /^[0-9a-f]{64}$/.test(v.sha256) && v.sizeBytes > 0), adminList.text.slice(0, 200));

    // ── 2. Who gets addresses ──
    const A = await mkLab("paid");
    const editor = await addPerson(A.labId, A.userId, "editor", "editor");
    const viewer = await addPerson(A.labId, A.userId, "viewer", "viewer");
    const staff = await addPerson(A.labId, A.userId, "staff", "staff");
    const admin = await addPerson(A.labId, A.userId, "admin", "admin");
    const V = await mkLab("vconly", "veritacheck_only");
    const free = await register("free", "Free Person");
    const P = await mkLab("perstudy", "per_study");
    const T = await mkLab("trial");
    sqlite.prepare("UPDATE labs SET is_trial = 1, subscription_expires_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", T.labId);
    const Lapsed = await mkLab("lapsed");
    sqlite.prepare("UPDATE labs SET subscription_expires_at = ? WHERE id = ?").run("2025-06-01T00:00:00.000Z", Lapsed.labId);
    const Sample = await mkLab("sample");
    sqlite.prepare("UPDATE labs SET is_demo = 1 WHERE id = ?").run(Sample.labId);
    const support = await register("support", "Veritas Support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);
    const O = await mkLab("orglab");
    const org = Number(sqlite.prepare("INSERT INTO organizations (name, billing_owner_user_id) VALUES ('Made-up System', ?)").run(O.userId).lastInsertRowid);
    sqlite.prepare("UPDATE labs SET organization_id = ? WHERE id = ?").run(org, O.labId);
    const orgAdmin = await register("orgadmin", "Org Admin");
    sqlite.prepare("INSERT INTO organization_members (organization_id, user_id, org_role, status) VALUES (?, ?, 'org_admin', 'active')").run(org, orgAdmin.userId);
    const demoToken = jwt.sign({ userId: A.userId, isDemo: true }, process.env.JWT_SECRET!, { expiresIn: "1h" });
    const svcToken = jwt.sign({ userId: A.userId, svc: true }, process.env.JWT_SECRET!, { expiresIn: "1h" });

    const paid = [["owner", A.token], ["admin", admin.token], ["editor", editor.token], ["view-only", viewer.token], ["Staff login", staff.token], ["VeritaCheck Unlimited", V.token], ["organization admin", orgAdmin.token], ["Veritas support", support.token]] as const;
    const paidLists: Record<string, any> = {};
    for (const [who, tk] of paid) {
      const r = await list(tk);
      paidLists[who] = r;
      check(`2a. a paid reader gets an address for every video: ${who}`, r.status === 200 && r.body.canWatch === true && r.body.videos.length === 2 && r.body.videos.every((v: any) => /^\/api\/training-videos\/[a-z0-9-]+\/stream\?t=/.test(v.streamUrl))
        && /HttpOnly/.test(r.headers.get("set-cookie") || "") && /SameSite=Strict/.test(r.headers.get("set-cookie") || "") && (r.headers.get("cache-control") || "").includes("no-store"), `${r.status} ${r.text.slice(0, 160)}`);
    }
    check("2a. the poster address comes with a video that has one, none without", !!paidLists.owner.body.videos.find((v: any) => v.slug === fieldsA.slug).posterUrl && paidLists.owner.body.videos.find((v: any) => v.slug === fieldsB.slug).posterUrl === null);
    const unpaid = [["free", free.token], ["per-study", P.token], ["trial-expired", T.token], ["lapsed subscription", Lapsed.token], ["sample (demo) lab", Sample.token], ["public demo session", demoToken], ["service token", svcToken]] as const;
    for (const [who, tk] of unpaid) {
      const r = await list(tk);
      check(`2b. no address and no cookie: ${who}`, r.status === 200 && r.body.canWatch === false && r.body.videos.length === 2 && !r.text.includes("/stream") && !r.text.includes("/poster") && !r.headers.get("set-cookie"), `${r.status} ${r.text.slice(0, 160)}`);
    }
    const signedOut = await call("GET", "/api/training-videos");
    check("2c. signed out: 401, no list", signedOut.status === 401 && !signedOut.text.includes("made-up-walkthrough"));
    const pub = await call("GET", "/api/public/training-videos");
    check("2d. the public list (for /learn) has titles and lengths, and no address and no slug", pub.status === 200 && pub.body.videos.length === 2 && pub.body.videos[0].title === fieldsA.title && pub.body.videos[0].durationSeconds === 7
      && !pub.text.includes("/stream") && !pub.text.includes("slug") && !pub.text.includes(".mp4"), pub.text.slice(0, 200));
    check("2e. the plan list is an allowlist: free and per_study aren't on it, the suite plans and VeritaCheck Unlimited are", !TRAINING_VIDEO_PLANS.includes("free") && !TRAINING_VIDEO_PLANS.includes("per_study") && ["clinic", "community", "hospital", "large_hospital", "enterprise", "veritacheck_only"].every((p) => TRAINING_VIDEO_PLANS.includes(p)));
    check("2f. the words on the screens carry no em or en dash and the registered mark on VeritaAssure", Object.values(TRAINING_VIDEO_TEXT).every((t) => !DASHES.test(t)) && TRAINING_VIDEO_TEXT.locked.includes("VeritaAssure®"));

    // ── 3. The stream ──
    const own = paidLists.owner;
    const ownCookie = cookieOf(own);
    const vA = own.body.videos.find((v: any) => v.slug === fieldsA.slug);
    const vB = own.body.videos.find((v: any) => v.slug === fieldsB.slug);
    const ranged = await stream(vA.streamUrl, ownCookie, { Range: "bytes=0-99" });
    check("3a. a Range request with a good address answers 206 with those bytes", ranged.status === 206 && ranged.buf.length === 100 && ranged.buf.equals(CLIP_A2.subarray(0, 100)) && ranged.headers.get("content-range") === `bytes 0-99/${CLIP_A2.length}`, `${ranged.status} ${ranged.headers.get("content-range")}`);
    check("3a. ... private, no-store; nosniff; video/mp4; no Content-Disposition", ranged.headers.get("cache-control") === "private, no-store" && ranged.headers.get("x-content-type-options") === "nosniff"
      && ranged.headers.get("content-type") === "video/mp4" && !ranged.headers.get("content-disposition") && ranged.headers.get("accept-ranges") === "bytes");
    const whole = await stream(vA.streamUrl, ownCookie);
    const tail = await stream(vA.streamUrl, ownCookie, { Range: "bytes=-50" });
    const past = await stream(vA.streamUrl, ownCookie, { Range: `bytes=${CLIP_A2.length + 10}-` });
    check("3b. no Range gives the whole file; a suffix range the last bytes; a range past the end 416", whole.status === 200 && sha(whole.buf) === sha(CLIP_A2) && tail.status === 206 && tail.buf.equals(CLIP_A2.subarray(CLIP_A2.length - 50)) && past.status === 416, `${whole.status}/${tail.status}/${past.status}`);
    const poster = await stream(vA.posterUrl, ownCookie);
    check("3c. the poster opens on the same address", poster.status === 200 && poster.headers.get("content-type") === "image/jpeg" && poster.buf.equals(JPEG) && poster.headers.get("cache-control") === "private, no-store");
    const supportList = paidLists["Veritas support"];
    const supportPlay = await stream(supportList.body.videos[0].streamUrl, cookieOf(supportList), { Range: "bytes=0-9" });
    const staffList = paidLists["Staff login"];
    const staffPlay = await stream(staffList.body.videos[0].streamUrl, cookieOf(staffList), { Range: "bytes=0-9" });
    check("3d. Veritas support and a Staff login play too", supportPlay.status === 206 && staffPlay.status === 206, `${supportPlay.status}/${staffPlay.status}`);

    const notFound = await stream("/api/training-videos/no-such-video/stream?t=1.2.3.4", ownCookie);
    const NF = notFound.text;
    const tokenA = new URL(base + vA.streamUrl).searchParams.get("t")!;
    const [uid, exp, tag, sig] = tokenA.split(".");
    const flip = (s: string) => s.slice(0, -1) + (s.endsWith("A") ? "B" : "A");
    const cases: Array<[string, string, string | null]> = [
      ["a wrong slug (another video's name with this address)", `/api/training-videos/${fieldsB.slug}/stream?t=${encodeURIComponent(tokenA)}`, ownCookie],
      ["a slug that doesn't exist", `/api/training-videos/no-such-video/stream?t=${encodeURIComponent(tokenA)}`, ownCookie],
      ["a tampered signature", `/api/training-videos/${fieldsA.slug}/stream?t=${encodeURIComponent([uid, exp, tag, flip(sig)].join("."))}`, ownCookie],
      ["a tampered person", `/api/training-videos/${fieldsA.slug}/stream?t=${encodeURIComponent([editor.userId, exp, tag, sig].join("."))}`, ownCookie],
      ["a tampered expiry", `/api/training-videos/${fieldsA.slug}/stream?t=${encodeURIComponent([uid, Number(exp) + 3600, tag, sig].join("."))}`, ownCookie],
      ["an expired address (signed right, an hour ago)", `/api/training-videos/${fieldsA.slug}/stream?t=${encodeURIComponent(signAddress(A.userId, fieldsA.slug, tag, Math.floor(Date.now() / 1000) - 3600))}`, ownCookie],
      ["no address", `/api/training-videos/${fieldsA.slug}/stream`, ownCookie],
      ["the address with no cookie (copied out of the browser, or signed out)", vA.streamUrl, null],
      ["another person's address with their own cookie", vA.streamUrl, cookieOf(paidLists.editor)],
      ["a made-up cookie", vA.streamUrl, `vls_tv=${A.userId}.${tag}.${flip(sig)}`],
      ["the poster with another person's cookie", vA.posterUrl, cookieOf(paidLists.editor)],
      ["a poster for a video with none", `/api/training-videos/${fieldsB.slug}/poster?t=${new URL(base + vB.streamUrl).searchParams.get("t")}`, ownCookie],
    ];
    for (const [why, url, cookie] of cases) {
      const r = await stream(url, cookie, { Range: "bytes=0-99" });
      check(`3e. 404, the same body: ${why}`, r.status === 404 && r.text === NF && r.headers.get("cache-control") === "private, no-store", `${r.status} ${r.text.slice(0, 80)}`);
    }
    // A person whose lab left the paid plan after the address was made.
    const vList = paidLists["VeritaCheck Unlimited"];
    const vUrl = vList.body.videos[0].streamUrl;
    const vCookie = cookieOf(vList);
    const before = await stream(vUrl, vCookie, { Range: "bytes=0-9" });
    sqlite.prepare("UPDATE labs SET plan = 'free' WHERE id = ?").run(V.labId);
    const afterFree = await stream(vUrl, vCookie, { Range: "bytes=0-9" });
    const relist = await list(V.token);
    check("3f. a lab that leaves the paid plan: its address stops (404, the same body) and the list has no addresses", before.status === 206 && afterFree.status === 404 && afterFree.text === NF && relist.body.canWatch === false && !relist.text.includes("/stream"), `${before.status}/${afterFree.status}`);
    // A session that signs out.
    const edList = paidLists.editor;
    const edBefore = await stream(edList.body.videos[0].streamUrl, cookieOf(edList), { Range: "bytes=0-9" });
    await call("POST", "/api/auth/logout", {}, editor.token);
    const edAfter = await stream(edList.body.videos[0].streamUrl, cookieOf(edList), { Range: "bytes=0-9" });
    check("3g. signing out stops the addresses that session was given (404, the same body)", edBefore.status === 206 && edAfter.status === 404 && edAfter.text === NF, `${edBefore.status}/${edAfter.status}`);
    // A lab member who leaves.
    const vwList = paidLists["view-only"];
    sqlite.prepare("UPDATE lab_members SET status = 'inactive' WHERE lab_id = ? AND user_id = ?").run(A.labId, viewer.userId);
    const vwAfter = await stream(vwList.body.videos[0].streamUrl, cookieOf(vwList), { Range: "bytes=0-9" });
    check("3h. a member taken off the paid lab can't play their address any more", vwAfter.status === 404 && vwAfter.text === NF);
    check("3i. nothing per view was logged (no audit rows beyond the uploads)", audits().length === 3);

    // ── 4. Masking ──
    const fullUrl = vA.streamUrl as string;
    const t = new URL(base + fullUrl).searchParams.get("t")!;
    check("4a. the request log never holds the address (it logs the path; a full address is masked too)", !requestLogLine("GET", new URL(base + fullUrl).pathname, 206, 3).includes(t) && !redactPath(fullUrl).includes(t) && redactPath(fullUrl).endsWith("/stream?[REDACTED]"));
    check("4b. error reports mask the address (shared/sentryDataCollection.ts)", !maskTokenInAddress(`https://www.example.com${fullUrl}`).includes(sig) && maskTokenInAddress(`https://www.example.com${fullUrl}`).endsWith("/stream?[REDACTED]") && maskTokenInAddress("https://x/training-videos?module=veritamap") === "https://x/training-videos?module=veritamap");

    // ── 5. Where the files are, and are not ──
    const publicDir = path.join(process.cwd(), "client", "public");
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    const publicFiles = walk(publicDir).map((f) => path.relative(publicDir, f).replace(/\\/g, "/"));
    const uploadedHashes = new Set([sha(CLIP_A), sha(CLIP_A2), sha(CLIP_B)]);
    check("5a. no video and no stream route under client/public: no training-videos path, every MP4 is one of the public tutorials", publicFiles.length > 0 && !publicFiles.some((f) => /training-videos/i.test(f)) && publicFiles.filter((f) => /\.mp4$/i.test(f)).every((f) => f.startsWith("tutorials/"))
      && !publicFiles.filter((f) => /\.mp4$/i.test(f)).some((f) => uploadedHashes.has(sha(fs.readFileSync(path.join(publicDir, f))))));
    const resolved = path.resolve(ROOT);
    check("5b. the document backup (server/fileBackup.ts) doesn't take the video folder", defaultRoots().every((r) => { const d = path.resolve(r.dir); return d !== resolved && !resolved.startsWith(d + path.sep) && !d.startsWith(resolved + path.sep); }));
    check("5c. the table is classified: left out of Download all records, kept by the customer purge", EXPORT_TABLES.training_videos?.scope.kind === "exclude" && purgeRule("training_videos")?.kind === "retain" && unclassifiedTables(sqlite).length === 0 && unruledTables(sqlite).length === 0, [...unclassifiedTables(sqlite), ...unruledTables(sqlite)].join(", "));

    // ── 6. Security review 2026-12-06, item 1: a dropped request closes its file ──
    const BIG = makeMp4(12, 0x44, "isom", 8 * 1024 * 1024);
    const upBig = await upload({ slug: "made-up-long-walkthrough", title: "A made-up long walkthrough", description: "Eight made-up megabytes.", moduleKey: "veritacheck", order: "3", apply: "true" }, { video: BIG });
    const l6 = await list(A.token);
    const ck6 = cookieOf(l6);
    const bigUrl = l6.body.videos.find((v: any) => v.slug === "made-up-long-walkthrough").streamUrl as string;
    check("6. setup: an 8 MB made-up video, no stream or file open yet", upBig.status === 201 && trainingStreamStats().open === 0 && trainingStreamStats().filesOpen === 0, `${upBig.status} ${JSON.stringify(trainingStreamStats())}`);
    const hold = async (url: string, cookie: string) => {
      const ac = new AbortController();
      const r = await fetch(base + url, { headers: { Cookie: cookie, Range: "bytes=0-" }, signal: ac.signal });
      return { status: r.status, headers: r.headers, abort: () => ac.abort(), read: () => r.arrayBuffer() };
    };
    const h1 = await hold(bigUrl, ck6);
    const heldOne = await waitFor(() => trainingStreamStats().open === 1 && trainingStreamStats().filesOpen === 1);
    check("6a. while the viewer holds a ranged request, one stream and one file are open", h1.status === 206 && heldOne, `${h1.status} ${JSON.stringify(trainingStreamStats())}`);
    h1.abort();
    const closedOne = await waitFor(() => trainingStreamStats().open === 0 && trainingStreamStats().filesOpen === 0);
    check("6b. the viewer drops it (a seek, a cut-off preload, a page left): the file closes and the count is back to 0", closedOne, JSON.stringify(trainingStreamStats()));
    const fullBig = Buffer.from(await (await fetch(base + bigUrl, { headers: { Cookie: ck6 } })).arrayBuffer());
    const posterRead = await stream(vA.posterUrl, ownCookie);
    check("6c. a request read to its end, and a poster, close their files too", sha(fullBig) === sha(BIG) && posterRead.status === 200 && await waitFor(() => trainingStreamStats().filesOpen === 0 && trainingStreamStats().open === 0), JSON.stringify(trainingStreamStats()));

    // ── 7. Item 3: at most four video streams per person ──
    const held: Array<Awaited<ReturnType<typeof hold>>> = [];
    for (let i = 0; i < MAX_STREAMS_PER_USER; i++) held.push(await hold(bigUrl, ck6));
    const four = await waitFor(() => trainingStreamStats().byUser[String(A.userId)] === 4);
    const fifth = await stream(bigUrl, ck6, { Range: "bytes=0-99" });
    check("7a. four streams open; the fifth is refused with 429 and Retry-After", MAX_STREAMS_PER_USER === 4 && held.every((h) => h.status === 206) && four && fifth.status === 429 && fifth.headers.get("retry-after") === "5" && JSON.parse(fifth.text).code === "TOO_MANY_STREAMS", `${held.map((h) => h.status)} ${fifth.status} ${fifth.headers.get("retry-after")}`);
    const adminSeatList = paidLists.admin;
    const otherPerson = await stream(adminSeatList.body.videos[0].streamUrl, cookieOf(adminSeatList), { Range: "bytes=0-9" });
    check("7b. the cap is per person: someone else in the lab still plays", otherPerson.status === 206, `${otherPerson.status}`);
    held[0].abort();
    const freed = await waitFor(() => trainingStreamStats().byUser[String(A.userId)] === 3);
    const sixth = await stream(bigUrl, ck6, { Range: "bytes=0-99" });
    check("7c. closing one frees a slot: the next request plays", freed && sixth.status === 206 && sixth.buf.length === 100, `${freed} ${sixth.status}`);
    for (const h of held.slice(1)) h.abort();
    check("7d. all closed: no stream and no file left open", await waitFor(() => trainingStreamStats().open === 0 && trainingStreamStats().filesOpen === 0), JSON.stringify(trainingStreamStats()));

    // ── 8. Item 2: the sign-in check's idle rule, and watching counts as activity ──
    sqlite.prepare("INSERT OR REPLACE INTO system_security_settings (owner_user_id, idle_minutes, require_symbol, updated_at) VALUES (?, 15, 0, ?)").run(A.userId, now);
    clearPolicyCache();
    const idler = await addPerson(A.labId, A.userId, "idler", "editor");
    const idlerList = await list(idler.token);
    sqlite.prepare("UPDATE user_sessions SET last_active = ? WHERE user_id = ? AND is_active = 1").run(new Date(Date.now() - 20 * 60_000).toISOString(), idler.userId);
    const idleTry = await stream(idlerList.body.videos[0].streamUrl, cookieOf(idlerList), { Range: "bytes=0-9" });
    const idleRow = sqlite.prepare("SELECT is_active, ended_reason FROM user_sessions WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(idler.userId) as any;
    check("8a. a session idle past the lab's limit (15 minutes) gets the same 404, and is ended as the sign-in check ends it", idlerList.body.canWatch === true && idleTry.status === 404 && idleTry.text === NF && idleRow.is_active === 0 && idleRow.ended_reason === "idle", `${idleTry.status} ${JSON.stringify(idleRow)}`);
    const watcher = await addPerson(A.labId, A.userId, "watcher", "editor");
    const wSid = (jwt.decode(watcher.token) as any).sid as string;
    const wTag = sessionTag(wSid);
    const tenAgo = new Date(Date.now() - 10 * 60_000).toISOString();
    sqlite.prepare("UPDATE user_sessions SET last_active = ? WHERE session_token = ?").run(tenAgo, wSid);
    const wUrl = `/api/training-videos/${fieldsA.slug}/stream?t=${encodeURIComponent(signAddress(watcher.userId, fieldsA.slug, wTag, Math.floor(Date.now() / 1000) + 600))}`;
    const wPlay = await stream(wUrl, `vls_tv=${trainingVideoCookieValue(watcher.userId, wTag)}`, { Range: "bytes=0-9" });
    const wLast = Date.parse((sqlite.prepare("SELECT last_active FROM user_sessions WHERE session_token = ?").get(wSid) as any).last_active);
    check("8b. within the limit it plays, and the stream request counts as activity (last_active moves to now)", wPlay.status === 206 && Date.now() - wLast < 10_000, `${wPlay.status} ${new Date(wLast).toISOString()}`);
    sqlite.prepare("DELETE FROM system_security_settings WHERE owner_user_id = ?").run(A.userId);
    clearPolicyCache();

    // ── 9. Item 5: the module cards' summary carries no address and sets no cookie ──
    const sumPaid = await call("GET", "/api/training-videos/summary", undefined, A.token);
    const sumFree = await call("GET", "/api/training-videos/summary", undefined, free.token);
    const sumOut = await call("GET", "/api/training-videos/summary");
    check("9a. a paid reader's summary: can watch, which modules have videos; no cookie, no address, no slug", sumPaid.status === 200 && sumPaid.body.canWatch === true && sumPaid.body.modules.includes("veritamap") && sumPaid.body.modules.includes("veritacheck")
      && !sumPaid.headers.get("set-cookie") && !sumPaid.text.includes("/stream") && !sumPaid.text.includes("t=") && !sumPaid.text.includes("made-up-walkthrough") && (sumPaid.headers.get("cache-control") || "").includes("no-store"), sumPaid.text);
    check("9b. a free reader's summary says no, with no cookie; signed out is 401", sumFree.status === 200 && sumFree.body.canWatch === false && !sumFree.headers.get("set-cookie") && sumOut.status === 401, `${sumFree.text} ${sumOut.status}`);

    // ── 10. Item 6: the video folder may never overlap the document backup's ──
    const policyAbs = path.resolve(POLICY_STORAGE_ROOT);
    check("10a. the overlap rule: inside, containing and the same folder overlap; siblings don't", foldersOverlap(path.join(policyAbs, "videos"), policyAbs) && foldersOverlap(path.dirname(policyAbs), policyAbs) && foldersOverlap(policyAbs, policyAbs)
      && !foldersOverlap(path.join(path.dirname(policyAbs), "training-videos"), policyAbs) && !foldersOverlap(policyAbs + "-videos", policyAbs) && backupOverlap() === null);
    const savedRoot = process.env.TRAINING_VIDEO_ROOT;
    const savedErr = console.error;
    for (const [why, root] of [["the video folder inside the policy folder", path.join(policyAbs, "training-videos")], ["the policy folder inside the video folder", path.dirname(policyAbs)]] as const) {
      const errs: string[] = [];
      console.error = (...a: any[]) => { errs.push(a.join(" ")); };
      process.env.TRAINING_VIDEO_ROOT = root;
      const app2 = express();
      let registered: boolean;
      try {
        registered = registerTrainingVideoRoutes(app2, { sqlite: () => sqlite, authMiddleware: (_q: any, _s: any, n: any) => n(), adminSecret: ADMIN });
      } finally {
        console.error = savedErr;
        if (savedRoot === undefined) delete process.env.TRAINING_VIDEO_ROOT; else process.env.TRAINING_VIDEO_ROOT = savedRoot;
      }
      const paths = ((app2 as any).router?.stack || []).map((l: any) => String(l.route?.path || "")).filter((p: string) => p.includes("training-videos"));
      check(`10b. refused at startup, every video route left off and an error logged: ${why}`, registered === false && paths.length === 0 && errs.some((e) => e.includes("overlaps the document backup folder")), `${registered} ${paths.join(",")} ${errs.join(" | ")}`);
    }
    const app3 = express();
    const okApart = registerTrainingVideoRoutes(app3, { sqlite: () => sqlite, authMiddleware: (_q: any, _s: any, n: any) => n(), adminSecret: ADMIN });
    check("10c. control: a folder apart from it registers the routes", okApart === true && ((app3 as any).router?.stack || []).some((l: any) => String(l.route?.path || "") === "/api/training-videos/:slug/stream"));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
