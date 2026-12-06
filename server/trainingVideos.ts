// server/trainingVideos.ts
//
// The narrated training videos, for paying customers only (TV1, owner ask 2026-12-06: "we never did anything with the deeper
// videos we created. They need to be behind the paywall, but available."). Sixteen walkthrough clips, 4 to 18 MB each.
//
// Storage. The files live on the Railway volume beside the database, in TRAINING_VIDEO_ROOT (default /data/training-videos;
// tests set their own, as POLICY_STORAGE_ROOT does), never in the repo or client/public (the repo is public). The
// `training_videos` table holds one row per video: slug, title, one-line description, module key, order, duration, size,
// SHA-256, file and poster names, uploaded at. The files stay out of every off-site copy: server/backup.ts and Litestream copy
// the SQLite database only (so the rows go, the files don't), and server/fileBackup.ts copies POLICY_STORAGE_ROOT only, a
// different folder. A lost volume means uploading again from OneDrive with scripts/training-videos-upload.py.
//
// Who can watch (trainingVideoReach): a signed-in person who is the owner or an active member (admin, editor, view-only, Staff
// login) of a laboratory, or an organization owner or admin over it, whose plan is on shared/trainingVideos.ts
// TRAINING_VIDEO_PLANS (an allowlist), that is not a sample (is_demo) or retired laboratory, and whose subscription hasn't
// lapsed (a trial at its own end date, as labScopeMiddleware locks it; any other at the later of its own and its organization's,
// as labScopeMiddleware overlays it). Veritas support (users.vls_support) can, because it supports customers. A public demo
// session can't, and neither can a sign-in with no session behind it (a service token).
//
// Streaming. A <video> can't send the Authorization header, so GET /api/training-videos (signed in) gives a reader allowed to
// watch a signed address per video: HMAC-SHA256 with the server secret over the user, the video's slug, a tag of the sign-in
// session and an expiry about 4 hours on. Not one-time: a video makes many Range requests. The same answer sets an HttpOnly,
// SameSite=Strict cookie (Path=/api/training-videos) signed over the user and the session tag, so an address copied out of the
// browser that asked for it opens nothing. GET /api/training-videos/:slug/stream?t=... checks the signature, the expiry, the
// cookie, that the session is still signed in under the sign-in check's own rule (sessionAuth.ts checkSessionRow, idle limit
// included; a stream request counts as activity), and the person's paid reach again, then sends the file with Range (206),
// `Cache-Control: private, no-store`, no attachment disposition and `X-Content-Type-Options: nosniff`, through pipeline() so the
// file closes when the viewer drops the request. A wrong slug, a bad, tampered or expired address, another person's address, a
// signed-out or idle session and a person who no longer qualifies all get the one identical 404. One person holds at most
// MAX_STREAMS_PER_USER (4) video streams at once (429 with Retry-After). The module cards ask GET /api/training-videos/summary
// (can this reader watch, which modules have videos), which gives no address and no cookie. The address is masked in the
// request log (server/logRedact.ts) and in error reports (shared/sentryDataCollection.ts). No per-view logging beyond the
// normal request log. The routes stay off, with an error in the log, if the video folder overlaps a folder the document
// backup copies (backupOverlap).
//
// Admin (header `x-admin-secret` only): POST /api/admin/training-videos (multipart: one video, an optional poster, its fields;
// an MP4 by its bytes; 50 MB; a dry run unless apply is true; the same slug again replaces the file and keeps the row; one
// audit_log row per upload or replace) and GET /api/admin/training-videos (read-only: sizes and hashes).
//
// tests/integration/training-videos.test.ts pins it; scripts/verify-training-videos-ui.mjs is the browser receipt.

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { pipeline } from "stream";
import { checkSessionRow, touchSession } from "./sessionAuth";
import { defaultRoots } from "./fileBackup";
import {
  TRAINING_VIDEO_MODULE_KEYS,
  TRAINING_VIDEO_SLUG,
  isTrainingVideoPlan,
  type TrainingVideoItem,
  type TrainingVideoList,
  type TrainingVideoSummary,
} from "../shared/trainingVideos";
import { laterExpiry, orgSubscriptionExpiryForLab } from "./organizationBilling";

export const trainingVideoRoot = (): string => process.env.TRAINING_VIDEO_ROOT || "/data/training-videos";
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_POSTER_BYTES = 2 * 1024 * 1024;
export const ADDRESS_TTL_SECONDS = 4 * 60 * 60;
export const TRAINING_VIDEO_COOKIE = "vls_tv";
const COOKIE_PATH = "/api/training-videos";
/** Video streams one person may hold open at once; more answer 429 with Retry-After (posters aren't counted: small, quick). */
export const MAX_STREAMS_PER_USER = 4;
const RETRY_AFTER_SECONDS = 5;
// Stop before the volume fills: the database lives on the same volume (server/veritadcBulkLoad.ts keeps the same margin).
const MIN_FREE_BYTES = 100 * 1024 * 1024;
const NOT_FOUND = { error: "Not found" };
// An en or em dash (CLAUDE.md copy rules), built from its code points so this file holds none.
const DASH = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);

// ── The file's own bytes ─────────────────────────────────────────────────────

// ISO base media brands an MP4 player opens. QuickTime ('qt  ', a .mov) and anything else is refused.
const MP4_BRANDS = new Set(["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9", "mp41", "mp42", "avc1", "av01", "dash", "M4V "]);

export type Mp4Info = { ok: true; brand: string; durationSeconds: number | null } | { ok: false };

/**
 * An MP4 by its bytes, never its name or the browser's type: an `ftyp` box first with an MP4 brand, whole top-level boxes to
 * the last byte, and a `moov` box. The duration comes from `moov/mvhd` when it is there.
 */
export function mp4Info(buf: Buffer): Mp4Info {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return { ok: false };
  if (buf.toString("latin1", 4, 8) !== "ftyp") return { ok: false };
  const brand = buf.toString("latin1", 8, 12);
  if (!MP4_BRANDS.has(brand)) return { ok: false };
  let moov: [number, number] | null = null;
  let off = 0;
  while (off < buf.length) {
    if (off + 8 > buf.length) return { ok: false };
    let size = buf.readUInt32BE(off);
    const type = buf.toString("latin1", off + 4, off + 8);
    let header = 8;
    if (size === 1) {
      if (off + 16 > buf.length) return { ok: false };
      const big = buf.readBigUInt64BE(off + 8);
      if (big > BigInt(buf.length)) return { ok: false };
      size = Number(big);
      header = 16;
    } else if (size === 0) {
      size = buf.length - off;
    }
    if (size < header || off + size > buf.length) return { ok: false };
    if (type === "moov" && !moov) moov = [off + header, off + size];
    off += size;
  }
  if (!moov) return { ok: false };
  let durationSeconds: number | null = null;
  for (let o = moov[0]; o + 8 <= moov[1]; ) {
    const size = buf.readUInt32BE(o);
    if (size < 8 || o + size > moov[1]) break;
    if (buf.toString("latin1", o + 4, o + 8) === "mvhd") {
      const p = o + 8;
      const version = buf[p];
      if (version === 0 && p + 20 <= o + size) {
        const timescale = buf.readUInt32BE(p + 12);
        if (timescale > 0) durationSeconds = buf.readUInt32BE(p + 16) / timescale;
      } else if (version === 1 && p + 32 <= o + size) {
        const timescale = buf.readUInt32BE(p + 20);
        if (timescale > 0) durationSeconds = Number(buf.readBigUInt64BE(p + 24)) / timescale;
      }
      break;
    }
    o += size;
  }
  return { ok: true, brand, durationSeconds };
}

/** A poster image by its bytes: JPEG, PNG or WebP, else null. */
export function posterType(buf: Buffer | undefined | null): { mime: string; ext: string } | null {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}

const sha256 = (buf: Buffer) => crypto.createHash("sha256").update(buf).digest("hex");

// ── Who can watch ────────────────────────────────────────────────────────────

export type WatchReason = "veritas_support" | "paid_lab" | "demo_session" | "no_session" | "no_paid_lab" | "no_user";
export interface WatchReach { canWatch: boolean; reason: WatchReason; labId?: number }

const expired = (iso: string | null | undefined, now: number) => !!iso && Number.isFinite(Date.parse(iso)) && Date.parse(iso) <= now;

/** Whether this person may watch. Asked when the list is made and again on every stream request. */
export function trainingVideoReach(sqlite: any, userId: number, opts: { isDemo?: boolean; now?: number } = {}): WatchReach {
  if (opts.isDemo) return { canWatch: false, reason: "demo_session" };
  const user = sqlite.prepare("SELECT id, vls_support FROM users WHERE id = ?").get(userId) as { id: number; vls_support?: number } | undefined;
  if (!user) return { canWatch: false, reason: "no_user" };
  if (Number(user.vls_support) === 1) return { canWatch: true, reason: "veritas_support" };
  const cols = `l.id, l.plan, l.is_trial, l.is_demo, l.retired_at, l.subscription_expires_at, ou.plan AS owner_plan, ou.subscription_expires_at AS owner_expires_at`;
  const mine = `l.owner_user_id = ? OR EXISTS (SELECT 1 FROM lab_members lm WHERE lm.lab_id = l.id AND lm.user_id = ? AND lm.status = 'active')`;
  let labs: any[];
  try {
    labs = sqlite.prepare(
      `SELECT ${cols} FROM labs l LEFT JOIN users ou ON ou.id = l.owner_user_id
        WHERE ${mine}
           OR (l.organization_id IS NOT NULL AND EXISTS (SELECT 1 FROM organization_members om WHERE om.organization_id = l.organization_id
                 AND om.user_id = ? AND om.status = 'active' AND om.org_role IN ('org_owner', 'org_admin')))`,
    ).all(userId, userId, userId);
  } catch {
    labs = sqlite.prepare(`SELECT ${cols} FROM labs l LEFT JOIN users ou ON ou.id = l.owner_user_id WHERE ${mine}`).all(userId, userId);
  }
  const now = opts.now ?? Date.now();
  for (const l of labs) {
    // The lab's own plan; a lab row from before labs carried one goes by its owner's (the owner's plan through the lab).
    const plan = l.plan ?? l.owner_plan;
    if (!isTrainingVideoPlan(plan)) continue;
    if (Number(l.is_demo) === 1 || l.retired_at) continue;
    const own = l.plan != null ? l.subscription_expires_at : (l.subscription_expires_at ?? l.owner_expires_at);
    if (Number(l.is_trial) === 1 ? expired(own, now) : expired(laterExpiry(own, orgSubscriptionExpiryForLab(sqlite, l.id)), now)) continue;
    return { canWatch: true, reason: "paid_lab", labId: l.id };
  }
  return { canWatch: false, reason: "no_paid_lab" };
}

// ── The signed address and its cookie ────────────────────────────────────────

const secret = (): string => {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error("JWT_SECRET is not set");
  return s;
};
const mac = (text: string) => crypto.createHmac("sha256", secret()).update(text).digest("base64url");
const sameText = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
/** A short tag of the sign-in session (its id never leaves the server). */
export const sessionTag = (sid: string) => crypto.createHash("sha256").update(`training-video-session|${sid}`).digest("hex").slice(0, 20);

/** `<user>.<expiry>.<session tag>.<signature>`; the slug is signed in and comes from the path. */
export function signAddress(userId: number, slug: string, tag: string, exp: number): string {
  return `${userId}.${exp}.${tag}.${mac(`training-video|v1|${userId}|${slug}|${tag}|${exp}`)}`;
}

export function readAddress(token: unknown, slug: string, now = Date.now()): { userId: number; tag: string; exp: number } | null {
  if (typeof token !== "string" || token.length > 200) return null;
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [u, e, tag, sig] = parts;
  if (!/^\d{1,12}$/.test(u) || !/^\d{1,12}$/.test(e) || !/^[0-9a-f]{20}$/.test(tag)) return null;
  const userId = Number(u);
  const exp = Number(e);
  if (!sameText(sig, mac(`training-video|v1|${userId}|${slug}|${tag}|${exp}`))) return null;
  if (exp * 1000 <= now) return null;
  return { userId, tag, exp };
}

const cookieValue = (userId: number, tag: string) => `${userId}.${tag}.${mac(`training-video-cookie|v1|${userId}|${tag}`)}`;
/** The cookie's value for a person and session tag (the list sets it; exported for the integration test). */
export const trainingVideoCookieValue = cookieValue;

function readCookie(req: any): string | null {
  const raw = String(req.headers?.cookie || "");
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === TRAINING_VIDEO_COOKIE) return part.slice(i + 1).trim();
  }
  return null;
}

function isHttps(req: any): boolean {
  return !!req.secure || String(req.headers?.["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
}

/**
 * The session the address was made for, while it is still signed in under the same rule as every signed-in request
 * (server/sessionAuth.ts checkSessionRow: active, and not idle past the owner's limit, which ends it). Null otherwise.
 */
function liveSession(sqlite: any, userId: number, tag: string): string | null {
  const rows = sqlite.prepare("SELECT session_token FROM user_sessions WHERE user_id = ? AND is_active = 1").all(userId) as { session_token: string }[];
  const sid = rows.find((r) => !!r.session_token && sessionTag(r.session_token) === tag)?.session_token;
  if (!sid) return null;
  return checkSessionRow(sqlite, userId, sid).ok ? sid : null;
}

// ── Rows ─────────────────────────────────────────────────────────────────────

type Row = {
  id: number; slug: string; title: string; description: string | null; module_key: string | null; sort_order: number;
  duration_seconds: number | null; size_bytes: number; sha256: string; file_name: string; poster_file: string | null;
  poster_sha256: string | null; poster_type: string | null; uploaded_at: string;
};

const allRows = (sqlite: any): Row[] => sqlite.prepare("SELECT * FROM training_videos ORDER BY sort_order, id").all() as Row[];
const rowBySlug = (sqlite: any, slug: string): Row | undefined =>
  TRAINING_VIDEO_SLUG.test(slug) ? (sqlite.prepare("SELECT * FROM training_videos WHERE slug = ?").get(slug) as Row | undefined) : undefined;

/** A stored name inside the root, never a path out of it. */
function storedPath(name: string | null | undefined): string | null {
  if (!name || !/^[a-z0-9-]+\.(mp4|jpg|png|webp)$/.test(name)) return null;
  return path.join(trainingVideoRoot(), name);
}

const publicItem = (r: Row): TrainingVideoItem => ({
  title: r.title,
  description: r.description,
  moduleKey: r.module_key,
  order: r.sort_order,
  durationSeconds: r.duration_seconds,
});

// ── The file, with Range ─────────────────────────────────────────────────────

// Open video streams per person (the cap), and every file this module has open (so a test can see each one closed).
const openStreams = new Map<number, number>();
const openFiles = new Set<fs.ReadStream>();
export function trainingStreamStats(): { open: number; byUser: Record<string, number>; filesOpen: number } {
  let open = 0;
  const byUser: Record<string, number> = {};
  openStreams.forEach((n, u) => { open += n; byUser[String(u)] = n; });
  return { open, byUser, filesOpen: openFiles.size };
}
const openFor = (userId: number) => openStreams.get(userId) || 0;

/**
 * Sends the file (or one byte range of it). pipeline() closes the file whenever the response ends, finished or not (a
 * viewer seeking, a preload cut short, a page left), so no file handle outlives its request. `countFor` is the person
 * a video stream counts against; null for a poster.
 */
function sendStored(req: any, res: any, file: string, mime: string, countFor: number | null): void {
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    res.status(404).json(NOT_FOUND);
    return;
  }
  res.setHeader("Content-Type", mime);
  res.setHeader("Accept-Ranges", "bytes");
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = String(req.headers?.range || "");
  // One byte range, the form a <video> sends. Several ranges, or another unit, get the whole file (a server may ignore Range).
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (m && (m[1] !== "" || m[2] !== "")) {
    if (m[1] === "") {
      const suffix = Number(m[2]);
      start = Math.max(0, size - suffix);
    } else {
      start = Number(m[1]);
      if (m[2] !== "") end = Math.min(Number(m[2]), size - 1);
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
      res.setHeader("Content-Range", `bytes */${size}`);
      res.status(416).end();
      return;
    }
    status = 206;
    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  res.setHeader("Content-Length", String(end - start + 1));
  res.status(status);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, { start, end });
  stream.on("open", () => openFiles.add(stream));
  stream.on("close", () => openFiles.delete(stream));
  if (countFor != null) openStreams.set(countFor, openFor(countFor) + 1);
  let released = false;
  pipeline(stream, res, () => {
    if (released) return;
    released = true;
    if (!stream.destroyed) stream.destroy();
    if (countFor != null) {
      const n = openFor(countFor) - 1;
      if (n > 0) openStreams.set(countFor, n);
      else openStreams.delete(countFor);
    }
  });
}

function noStore(res: any): void {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
}

// ── Upload ───────────────────────────────────────────────────────────────────

type UploadFields = {
  slug: string; title: string; description: string | null; moduleKey: string | null; order: number; durationSeconds: number | null; apply: boolean;
};

export function readUploadFields(body: any): { ok: true; value: UploadFields } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const text = (v: unknown) => (v == null ? "" : String(v)).trim();
  const slug = text(body?.slug);
  if (!slug || slug.length > 80 || !TRAINING_VIDEO_SLUG.test(slug)) problems.push("slug: lower-case words joined by hyphens, up to 80 characters");
  const title = text(body?.title);
  if (!title || title.length > 200 || /[\r\n]/.test(title)) problems.push("title: required, one line, up to 200 characters");
  if (DASH.test(title)) problems.push("title: no em or en dash (copy rule)");
  const description = text(body?.description) || null;
  if (description && (description.length > 300 || /[\r\n]/.test(description))) problems.push("description: one line, up to 300 characters");
  if (description && DASH.test(description)) problems.push("description: no em or en dash (copy rule)");
  const moduleKey = text(body?.moduleKey) || null;
  if (moduleKey && !TRAINING_VIDEO_MODULE_KEYS.includes(moduleKey)) problems.push("moduleKey: a module key, or blank");
  const orderText = text(body?.order);
  const order = orderText === "" ? 0 : Number(orderText);
  if (!Number.isInteger(order) || order < 0 || order > 9999) problems.push("order: a whole number 0 to 9999");
  const durText = text(body?.durationSeconds);
  const durationSeconds = durText === "" ? null : Number(durText);
  if (durationSeconds != null && (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 36000)) problems.push("durationSeconds: seconds, more than 0");
  const apply = body?.apply === true || text(body?.apply) === "true";
  if (problems.length) return { ok: false, problems };
  return { ok: true, value: { slug, title, description, moduleKey, order, durationSeconds: durationSeconds == null ? null : Math.round(durationSeconds * 100) / 100, apply } };
}

function volumeFree(dir: string): number | null {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

function writeAtomically(file: string, buf: Buffer): void {
  const tmp = `${file}.tmp-${crypto.randomBytes(6).toString("hex")}`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
}

const summary = (r: Partial<Row> & { slug: string }) => ({
  slug: r.slug, title: r.title, description: r.description ?? null, moduleKey: r.module_key ?? null, order: r.sort_order,
  durationSeconds: r.duration_seconds ?? null, sizeBytes: r.size_bytes, sha256: r.sha256, file: r.file_name,
  poster: r.poster_file ? { file: r.poster_file, type: r.poster_type, sha256: r.poster_sha256 } : null, uploadedAt: r.uploaded_at,
});

export async function uploadTrainingVideo(
  sqlite: any,
  fields: UploadFields,
  files: { video?: { buffer: Buffer; size: number }; poster?: { buffer: Buffer; size: number } },
  ip: string | null,
): Promise<{ status: number; body: any }> {
  const fail = (status: number, code: string, error: string) => ({ status, body: { code, error, slug: fields.slug } });
  const video = files.video;
  if (!video) return fail(400, "NO_VIDEO", "The video file is missing.");
  const info = mp4Info(video.buffer);
  if (!info.ok) return fail(400, "NOT_MP4", "That file isn't an MP4 video (checked by its contents).");
  let poster: { buffer: Buffer; mime: string; ext: string; sha: string } | null = null;
  if (files.poster) {
    if (files.poster.size > MAX_POSTER_BYTES) return fail(413, "POSTER_TOO_LARGE", "The poster image is over 2 MB.");
    const t = posterType(files.poster.buffer);
    if (!t) return fail(400, "BAD_POSTER", "The poster must be a JPEG, PNG or WebP image (checked by its contents).");
    poster = { buffer: files.poster.buffer, mime: t.mime, ext: t.ext, sha: sha256(files.poster.buffer) };
  }
  const hash = sha256(video.buffer);
  const before = sqlite.prepare("SELECT * FROM training_videos WHERE slug = ?").get(fields.slug) as Row | undefined;
  const next: Row = {
    id: before?.id ?? 0,
    slug: fields.slug,
    title: fields.title,
    description: fields.description,
    module_key: fields.moduleKey,
    sort_order: fields.order,
    duration_seconds: fields.durationSeconds ?? (info.durationSeconds != null ? Math.round(info.durationSeconds * 100) / 100 : null),
    size_bytes: video.size,
    sha256: hash,
    file_name: `${fields.slug}-${hash.slice(0, 16)}.mp4`,
    poster_file: poster ? `${fields.slug}-${poster.sha.slice(0, 16)}.${poster.ext}` : before?.poster_file ?? null,
    poster_sha256: poster ? poster.sha : before?.poster_sha256 ?? null,
    poster_type: poster ? poster.mime : before?.poster_type ?? null,
    uploaded_at: new Date().toISOString(),
  };
  const same = (k: keyof Row) => before && before[k] === next[k];
  const unchanged = !!before && (["title", "description", "module_key", "sort_order", "duration_seconds", "sha256", "poster_sha256"] as const).every(same);
  const action = !before ? "create" : unchanged ? "unchanged" : "replace";
  const report = {
    action,
    video: summary({ ...next, uploaded_at: unchanged ? before!.uploaded_at : next.uploaded_at }),
    brand: info.brand,
    durationFromFile: info.durationSeconds != null ? Math.round(info.durationSeconds * 100) / 100 : null,
  };
  if (!fields.apply) return { status: 200, body: { dryRun: true, ...report } };
  if (unchanged) return { status: 200, body: { dryRun: false, ...report } };

  const root = trainingVideoRoot();
  const incoming = video.size + (poster?.buffer.length ?? 0);
  const free = volumeFree(root);
  if (free != null && free - incoming < MIN_FREE_BYTES) {
    return fail(507, "VOLUME_LOW", "Not enough room on the volume. Nothing was written.");
  }
  const videoPath = storedPath(next.file_name)!;
  const posterPath = poster ? storedPath(next.poster_file)! : null;
  const written: string[] = [];
  try {
    if (!fs.existsSync(videoPath)) { writeAtomically(videoPath, video.buffer); written.push(videoPath); }
    if (poster && posterPath && !fs.existsSync(posterPath)) { writeAtomically(posterPath, poster.buffer); written.push(posterPath); }
    const after = summary(next);
    sqlite.transaction(() => {
      if (before) {
        sqlite.prepare(
          `UPDATE training_videos SET title = ?, description = ?, module_key = ?, sort_order = ?, duration_seconds = ?, size_bytes = ?, sha256 = ?,
                  file_name = ?, poster_file = ?, poster_sha256 = ?, poster_type = ?, uploaded_at = ? WHERE id = ?`,
        ).run(next.title, next.description, next.module_key, next.sort_order, next.duration_seconds, next.size_bytes, next.sha256,
          next.file_name, next.poster_file, next.poster_sha256, next.poster_type, next.uploaded_at, before.id);
      } else {
        next.id = Number(sqlite.prepare(
          `INSERT INTO training_videos (slug, title, description, module_key, sort_order, duration_seconds, size_bytes, sha256, file_name,
                                        poster_file, poster_sha256, poster_type, uploaded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(next.slug, next.title, next.description, next.module_key, next.sort_order, next.duration_seconds, next.size_bytes, next.sha256,
          next.file_name, next.poster_file, next.poster_sha256, next.poster_type, next.uploaded_at).lastInsertRowid);
      }
      // One audit row per upload or replace (Veritas, user 0; ids, sizes and hashes, no person).
      sqlite.prepare(
        `INSERT INTO audit_log (user_id, owner_user_id, module, action, entity_type, entity_id, entity_label, before_json, after_json, ip_address, created_at)
         VALUES (0, 0, 'training_videos', ?, 'training_video', ?, ?, ?, ?, ?, ?)`,
      ).run(before ? "update" : "create", next.slug, next.title, before ? JSON.stringify(summary(before)) : null, JSON.stringify(after), ip, next.uploaded_at);
    })();
  } catch (err: any) {
    for (const f of written) { try { fs.unlinkSync(f); } catch {} }
    return fail(500, "WRITE_FAILED", `Nothing was kept: ${String(err?.message || err).slice(0, 200)}`);
  }
  // The replaced files go once the row points at the new ones.
  if (before) {
    for (const old of [before.file_name, before.poster_file]) {
      const p = storedPath(old);
      if (p && old !== next.file_name && old !== next.poster_file) { try { fs.unlinkSync(p); } catch {} }
    }
  }
  return { status: before ? 200 : 201, body: { dryRun: false, ...report, video: summary(next) } };
}

// ── The folder and the document backup ───────────────────────────────────────

const norm = (p: string) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
/** Whether one folder is the other or lies inside it. */
export function foldersOverlap(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  const inside = (p: string, q: string) => p === q || p.startsWith(q.endsWith(path.sep) ? q : q + path.sep);
  return inside(x, y) || inside(y, x);
}
/** The document backup folder the video folder overlaps (server/fileBackup.ts defaultRoots), or null when they are apart. */
export function backupOverlap(root: string = trainingVideoRoot()): string | null {
  for (const r of defaultRoots()) if (foldersOverlap(root, r.dir)) return r.dir;
  return null;
}

// ── Routes ───────────────────────────────────────────────────────────────────

/**
 * Registers the routes, or none of them when the video folder overlaps a folder the nightly document backup copies off-site
 * (POLICY_STORAGE_ROOT inside it, or it inside POLICY_STORAGE_ROOT): the videos must never leave the volume that way. Says so
 * in the log and returns false then.
 */
export function registerTrainingVideoRoutes(app: any, deps: { sqlite: () => any; authMiddleware: any; adminSecret: string | undefined }): boolean {
  const clash = backupOverlap();
  if (clash) {
    console.error(`[training-videos] ERROR: the video folder (${trainingVideoRoot()}) overlaps the document backup folder (${clash}); the training video routes are off. Set TRAINING_VIDEO_ROOT to a folder apart from it.`);
    return false;
  }
  const upload = require("multer")({
    storage: require("multer").memoryStorage(),
    limits: { fileSize: MAX_VIDEO_BYTES, files: 2, fields: 20 },
  });
  const adminOnly = (req: any, res: any, next: any) => {
    const given = req.headers["x-admin-secret"];
    if (!deps.adminSecret || typeof given !== "string" || !sameText(given, deps.adminSecret)) return res.status(403).json({ error: "Forbidden" });
    next();
  };

  // POST /api/admin/training-videos: one video, an optional poster and its fields. The admin check runs before the file is read.
  app.post("/api/admin/training-videos", adminOnly, (req: any, res: any) => {
    upload.fields([{ name: "video", maxCount: 1 }, { name: "poster", maxCount: 1 }])(req, res, async (err: any) => {
      if (err) {
        // Read and drop the rest of the upload, so the answer reaches the sender instead of a closed connection.
        try { req.unpipe?.(); req.resume?.(); } catch {}
        const tooLarge = err?.code === "LIMIT_FILE_SIZE";
        return res.status(tooLarge ? 413 : 400).json({ code: tooLarge ? "TOO_LARGE" : "BAD_UPLOAD", error: tooLarge ? "A file is over the 50 MB limit." : "The upload couldn't be read." });
      }
      const fields = readUploadFields(req.body);
      if (!fields.ok) return res.status(400).json({ code: "BAD_FIELDS", error: "A field is missing or has a bad value.", problems: fields.problems });
      const f = req.files || {};
      const out = await uploadTrainingVideo(deps.sqlite(), fields.value, { video: f.video?.[0], poster: f.poster?.[0] }, req.ip || null);
      res.status(out.status).json(out.body);
    });
  });

  // GET /api/admin/training-videos: read-only; sizes and hashes, and whether each file is on the volume (?verify=1 hashes it).
  app.get("/api/admin/training-videos", adminOnly, (req: any, res: any) => {
    const verify = String(req.query?.verify || "") === "1";
    const rows = allRows(deps.sqlite()).map((r) => {
      const p = storedPath(r.file_name);
      let onDisk: { exists: boolean; sizeBytes?: number; sha256Matches?: boolean } = { exists: false };
      try {
        const st = fs.statSync(p!);
        onDisk = { exists: true, sizeBytes: st.size };
        if (verify) onDisk.sha256Matches = sha256(fs.readFileSync(p!)) === r.sha256;
      } catch {}
      return { ...summary(r), onDisk };
    });
    res.json({ root: trainingVideoRoot(), count: rows.length, totalBytes: rows.reduce((n, r) => n + (r.sizeBytes || 0), 0), videos: rows });
  });

  // GET /api/public/training-videos: the titles for the public /learn page. No address, no slug, no file.
  app.get("/api/public/training-videos", (_req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ videos: allRows(deps.sqlite()).map(publicItem) });
  });

  const reachFor = (sqlite: any, req: any): WatchReach => {
    const reach = trainingVideoReach(sqlite, Number(req.userId), { isDemo: !!req.isDemo });
    return reach.canWatch && !req.sessionSid ? { canWatch: false, reason: "no_session" } : reach;
  };

  // GET /api/training-videos/summary (signed in): whether this reader can watch and which modules have a video, for the
  // module cards. No address and no cookie: only the Training videos page asks for those.
  app.get("/api/training-videos/summary", deps.authMiddleware, (req: any, res: any) => {
    const sqlite = deps.sqlite();
    noStore(res);
    const modules = Array.from(new Set(allRows(sqlite).map((r) => r.module_key).filter((k): k is string => !!k)));
    const body: TrainingVideoSummary = { canWatch: reachFor(sqlite, req).canWatch, modules };
    res.json(body);
  });

  // GET /api/training-videos (signed in): the list, and for a reader allowed to watch, the signed addresses and the cookie.
  app.get("/api/training-videos", deps.authMiddleware, (req: any, res: any) => {
    const sqlite = deps.sqlite();
    noStore(res);
    const reach = reachFor(sqlite, req);
    const rows = allRows(sqlite);
    if (!reach.canWatch) {
      const body: TrainingVideoList = { canWatch: false, videos: rows.map((r) => ({ slug: r.slug, ...publicItem(r) })) };
      return res.json(body);
    }
    const userId = Number(req.userId);
    const tag = sessionTag(String(req.sessionSid));
    const exp = Math.floor(Date.now() / 1000) + ADDRESS_TTL_SECONDS;
    const secure = isHttps(req) ? "; Secure" : "";
    res.setHeader("Set-Cookie", `${TRAINING_VIDEO_COOKIE}=${cookieValue(userId, tag)}; Path=${COOKIE_PATH}; Max-Age=${ADDRESS_TTL_SECONDS}; HttpOnly; SameSite=Strict${secure}`);
    const body: TrainingVideoList = {
      canWatch: true,
      expiresAt: new Date(exp * 1000).toISOString(),
      videos: rows.map((r) => {
        const t = encodeURIComponent(signAddress(userId, r.slug, tag, exp));
        return {
          slug: r.slug,
          ...publicItem(r),
          streamUrl: `/api/training-videos/${r.slug}/stream?t=${t}`,
          posterUrl: r.poster_file ? `/api/training-videos/${r.slug}/poster?t=${t}` : null,
        };
      }),
    };
    res.json(body);
  });

  /** The row the address opens and whose it is, or null for every reason it doesn't (all answered with the same 404). */
  const opened = (req: any): { row: Row; userId: number } | null => {
    const sqlite = deps.sqlite();
    const slug = String(req.params.slug || "");
    const addr = readAddress(req.query?.t, slug);
    if (!addr) return null;
    const cookie = readCookie(req);
    if (!cookie || !sameText(cookie, cookieValue(addr.userId, addr.tag))) return null;
    const sid = liveSession(sqlite, addr.userId, addr.tag);
    if (!sid) return null;
    if (!trainingVideoReach(sqlite, addr.userId).canWatch) return null;
    const row = rowBySlug(sqlite, slug);
    if (!row) return null;
    // Watching counts as activity, as any signed-in request does (stamped at most once a minute).
    touchSession(sqlite, sid);
    return { row, userId: addr.userId };
  };

  // GET /api/training-videos/:slug/stream?t=...: the video, with Range. No Content-Disposition, so it plays and never downloads.
  app.get("/api/training-videos/:slug/stream", (req: any, res: any) => {
    noStore(res);
    const got = opened(req);
    const file = got ? storedPath(got.row.file_name) : null;
    if (!got || !file) return res.status(404).json(NOT_FOUND);
    if (req.method !== "HEAD" && openFor(got.userId) >= MAX_STREAMS_PER_USER) {
      res.setHeader("Retry-After", String(RETRY_AFTER_SECONDS));
      return res.status(429).json({ error: "Too many videos are open at once. Close one and try again.", code: "TOO_MANY_STREAMS" });
    }
    sendStored(req, res, file, "video/mp4", got.userId);
  });

  // GET /api/training-videos/:slug/poster?t=...: the poster frame, on the same address.
  app.get("/api/training-videos/:slug/poster", (req: any, res: any) => {
    noStore(res);
    const got = opened(req);
    const file = got ? storedPath(got.row.poster_file) : null;
    if (!got || !file || !got.row.poster_type) return res.status(404).json(NOT_FOUND);
    sendStored(req, res, file, got.row.poster_type, null);
  });
  return true;
}
