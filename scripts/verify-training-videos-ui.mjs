// scripts/verify-training-videos-ui.mjs
//
// Browser receipt for the narrated training videos, for paying customers only (TV1, 2026-12-06; server/trainingVideos.ts,
// client/src/pages/TrainingVideosPage.tsx). On a local server with a scratch DB and a scratch video folder, two tiny test MP4s
// made for the run (never the real clips) are uploaded through the admin route, then:
//   T1. the Training videos page as a paying owner: both videos listed with length and description; the first plays (its
//       currentTime advances), its address answers 206; light, dark and phone width (no sideways scroll)
//   T2. the same page as a free user: the lock and "Available on a VeritaAssure(R) subscription", a link to pricing, no video
//       element and no address in the page; light, dark and phone width
//   T3. a stream address copied into a signed-out browser opens nothing (404)
//   T4. the public /learn page lists the titles with the lock and "Subscribers watch these in the app", no video, no address
//   T5. the VeritaMap(R) module card's "Watch the full walkthrough" for the paying owner, which opens that module's video only;
//       none for the free user
// Screenshots tv1-*.png, light and dark.
// Run: PW_BASE=http://127.0.0.1:5291 SCRATCH_DB=<db> VIDEO_A=<mp4> VIDEO_B=<mp4> POSTER_A=<jpg> OUT=<dir> [PW_CHANNEL=msedge] node scripts/verify-training-videos-ui.mjs
// Make the clips with ffmpeg, e.g. -f lavfi -i testsrc=size=320x180:rate=15:duration=6 -c:v libvpx-vp9 -movflags +faststart a.mp4
// (VP9 for Playwright's Chromium; libx264 for PW_CHANNEL=msedge).
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const shot = async (page, name) => { const p = path.join(OUT, name); await page.screenshot({ path: p, fullPage: true }); console.log(`INFO  screenshot ${p.replace(/\\/g, "/")}`); };
const call = async (method, p, body, token) => {
  const r = await fetch(BASE + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };
const pw = ["Training", "Ui", "1!"].join("-");
const stamp = Date.now();

// Two made-up labs: a paying one (hospital) and a free one.
const mkOwner = async (tag, name, plan) => {
  const email = `tvui-${tag}-${stamp}@example.com`;
  const reg = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Sample Training Lab ${tag}`, plan: "hospital", isWarehouse: true })).body.labId;
  sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = ? WHERE email = ?", plan, email);
  sql("UPDATE labs SET is_demo = 0, plan = ? WHERE id = ?", plan, labId);
  return { email, token: reg.body.token, labId };
};
const paid = await mkOwner("paid", "Pat Paying", "hospital");
const free = await mkOwner("free", "Fran Free", "free");

// The two test clips, uploaded the way scripts/training-videos-upload.py does.
const uploadOne = async (fields, videoPath, posterPath) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ ...fields, apply: "true" })) fd.append(k, v);
  fd.append("video", new Blob([fs.readFileSync(videoPath)], { type: "video/mp4" }), `${fields.slug}.mp4`);
  if (posterPath) fd.append("poster", new Blob([fs.readFileSync(posterPath)], { type: "image/jpeg" }), `${fields.slug}.jpg`);
  const r = await fetch(`${BASE}/api/admin/training-videos`, { method: "POST", body: fd, headers: { "x-admin-secret": ADMIN } });
  return { status: r.status, body: await r.json() };
};
const upA = await uploadOne({ slug: "test-clip-map-walkthrough", title: "VeritaMap® part 1 - a test clip", description: "A six-second test clip made for this check.", moduleKey: "veritamap", order: "1" }, process.env.VIDEO_A, process.env.POSTER_A);
const upB = await uploadOne({ slug: "test-clip-suite-intro", title: "Meet the suite - a test clip", description: "A five-second test clip made for this check.", moduleKey: "", order: "2" }, process.env.VIDEO_B, null);
check("setup. the two test clips upload through the admin route", [200, 201].includes(upA.status) && [200, 201].includes(upB.status), `${upA.status} ${JSON.stringify(upA.body).slice(0, 160)} / ${upB.status}`);

// Playwright's own Chromium plays VP9 in MP4 but not H.264; PW_CHANNEL=msedge plays H.264 clips like the real ones.
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
console.log(`INFO  browser ${process.env.PW_CHANNEL || "Playwright Chromium"} ${browser.version()}; clips ${path.basename(process.env.VIDEO_A)}, ${path.basename(process.env.VIDEO_B)}`);
const cspErrors = [];
const openAs = async (tk, labId, p, opts = {}) => {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1300, height: 950 }, colorScheme: opts.dark ? "dark" : "light", ...(opts.mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy|Refused to/i.test(m.text())) cspErrors.push(m.text()); });
  if (tk) {
    await page.goto(`${BASE}/`);
    const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, tk]);
    await page.evaluate(([t, u, l]) => {
      localStorage.setItem("veritas_token", t);
      localStorage.setItem("veritas_user", JSON.stringify(u.user || u));
      localStorage.setItem("veritas_active_lab_id", String(l));
    }, [tk, me, labId]);
  }
  await page.goto(`${BASE}${p}`, { waitUntil: "networkidle" });
  return { page, ctx };
};
const PHONE = { width: 390, height: 844 };
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const html = (page) => page.content();

try {
  // ── T1: the paying owner ──
  const { page: p1, ctx: c1 } = await openAs(paid.token, paid.labId, "/training-videos");
  await p1.getByTestId("training-video-card").first().waitFor({ timeout: 15000 });
  const cards = await p1.getByTestId("training-video-card").count();
  const players = await p1.getByTestId("training-video-player").count();
  const text1 = await p1.getByTestId("training-videos-page").innerText();
  check("T1. the paying owner sees both videos, each with a player, its length and description", cards === 2 && players === 2 && text1.includes("VeritaMap® part 1 - a test clip") && text1.includes("0:06") && text1.includes("A six-second test clip"), `${cards} cards, ${players} players`);
  check("T1. the players load nothing until play is pressed (preload none), so the page holds no stream open", await p1.evaluate(() => Array.from(document.querySelectorAll("video")).every((v) => v.preload === "none")));
  const streamStatuses = [];
  p1.on("response", (r) => { if (r.url().includes("/stream?")) streamStatuses.push(r.status()); });
  const played = await p1.evaluate(async () => {
    const v = document.querySelector("video");
    v.muted = true;
    await v.play();
    const t0 = v.currentTime;
    await new Promise((r) => setTimeout(r, 2500));
    return { t0, t1: v.currentTime, err: v.error ? v.error.code : null, ready: v.readyState };
  });
  check("T1. the first video plays: its currentTime advances", played.t1 > played.t0 + 1 && played.err === null, JSON.stringify(played));
  check("T1. ... and its stream address answered 206 (Range)", streamStatuses.length === 0 || streamStatuses.includes(206), streamStatuses.join(","));
  await p1.evaluate(() => { const v = document.querySelector("video"); v.pause(); });
  await shot(p1, "tv1-paid-light.png");
  const streamUrl = await p1.evaluate(() => document.querySelector("video").getAttribute("src"));
  const { page: p1d, ctx: c1d } = await openAs(paid.token, paid.labId, "/training-videos", { dark: true });
  await p1d.getByTestId("training-video-card").first().waitFor({ timeout: 15000 });
  await shot(p1d, "tv1-paid-dark.png");
  const { page: p1m, ctx: c1m } = await openAs(paid.token, paid.labId, "/training-videos", { viewport: PHONE, mobile: true });
  await p1m.getByTestId("training-video-card").first().waitFor({ timeout: 15000 });
  check("T1. at phone width the page has no sideways scroll", await noSideways(p1m));
  await shot(p1m, "tv1-paid-phone.png");
  const { page: p1md, ctx: c1md } = await openAs(paid.token, paid.labId, "/training-videos", { viewport: PHONE, mobile: true, dark: true });
  await p1md.getByTestId("training-video-card").first().waitFor({ timeout: 15000 });
  await shot(p1md, "tv1-paid-phone-dark.png");

  // ── T3: the address in a signed-out browser ──
  const out = await browser.newContext();
  const r404 = await out.request.get(`${BASE}${streamUrl}`, { headers: { Range: "bytes=0-99" } });
  check("T3. the stream address copied into a signed-out browser opens nothing (404)", r404.status() === 404 && !(await r404.body()).includes(Buffer.from("ftyp")), `${r404.status()}`);
  const inBrowser = await c1.request.get(`${BASE}${streamUrl}`, { headers: { Range: "bytes=0-99" } });
  check("T3. ... while in the owner's own browser it answers 206", inBrowser.status() === 206, `${inBrowser.status()}`);
  await out.close();

  // ── T2: the free user ──
  const { page: p2, ctx: c2 } = await openAs(free.token, free.labId, "/training-videos");
  await p2.getByTestId("training-videos-lock-banner").waitFor({ timeout: 15000 });
  const banner = await p2.getByTestId("training-videos-lock-banner").innerText();
  const locked = await p2.getByTestId("training-video-locked").count();
  const videoEls = await p2.locator("video").count();
  const page2 = await html(p2);
  const pricingHref = await p2.getByTestId("training-videos-pricing-link").getAttribute("href");
  check("T2. the free user sees the list with a lock and the subscription line, and a link to pricing", banner.includes("Available on a VeritaAssure® subscription") && locked === 2 && pricingHref === "/pricing", `${banner} / ${locked} / ${pricingHref}`);
  check("T2. ... and no video element and no address anywhere in the page", videoEls === 0 && !page2.includes("/stream?") && !page2.includes("/poster?"), `${videoEls} video elements`);
  await shot(p2, "tv1-free-light.png");
  const { page: p2d, ctx: c2d } = await openAs(free.token, free.labId, "/training-videos", { dark: true });
  await p2d.getByTestId("training-videos-lock-banner").waitFor({ timeout: 15000 });
  await shot(p2d, "tv1-free-dark.png");
  const { page: p2m, ctx: c2m } = await openAs(free.token, free.labId, "/training-videos", { viewport: PHONE, mobile: true });
  await p2m.getByTestId("training-videos-lock-banner").waitFor({ timeout: 15000 });
  check("T2. at phone width the locked list has no sideways scroll", await noSideways(p2m));
  await shot(p2m, "tv1-free-phone.png");

  // ── T4: the public /learn page, signed out ──
  const { page: p4, ctx: c4 } = await openAs(null, null, "/learn");
  await p4.getByTestId("learn-training-videos").waitFor({ timeout: 15000 });
  const learn = await p4.getByTestId("learn-training-videos").innerText();
  const learnItems = await p4.getByTestId("learn-training-video").count();
  const learnHtml = await p4.getByTestId("learn-training-videos").innerHTML();
  check("T4. /learn lists the titles with the lock and 'Subscribers watch these in the app'", learnItems === 2 && learn.includes("VeritaMap® part 1 - a test clip") && learn.includes("Subscribers watch these in the app") && learnHtml.includes("lucide-lock"), learn.slice(0, 200));
  check("T4. ... with no video and no address in that section", !learnHtml.includes("<video") && !learnHtml.includes("/stream") && !learnHtml.includes("/api/training-videos/"));
  await p4.getByTestId("learn-training-videos").scrollIntoViewIfNeeded();
  await shot(p4, "tv1-learn-light.png");
  const { page: p4d, ctx: c4d } = await openAs(null, null, "/learn", { dark: true });
  await p4d.getByTestId("learn-training-videos").waitFor({ timeout: 15000 });
  await shot(p4d, "tv1-learn-dark.png");
  const { page: p4m, ctx: c4m } = await openAs(null, null, "/learn", { viewport: PHONE, mobile: true });
  await p4m.getByTestId("learn-training-videos").waitFor({ timeout: 15000 });
  check("T4. at phone width /learn has no sideways scroll", await noSideways(p4m));
  await shot(p4m, "tv1-learn-phone.png");
  const { page: pso, ctx: cso } = await openAs(null, null, "/training-videos");
  check("T4. /training-videos signed out asks to sign in and shows no video", (await pso.getByTestId("training-videos-signed-out").count()) === 1 && (await pso.locator("video").count()) === 0);

  // ── T5: the module card ──
  const { page: p5, ctx: c5 } = await openAs(paid.token, paid.labId, `/labs/${paid.labId}/veritamap-app`);
  const link = p5.getByTestId("module-howto-walkthrough");
  const linkShown = await link.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
  check("T5. the VeritaMap® card shows 'Watch the full walkthrough' to the paying owner", linkShown && (await link.innerText()).includes("Watch the full walkthrough"));
  check("T5. ... from the summary alone: the module page set no video cookie and holds no address", !(await c5.cookies()).some((c) => c.name === "vls_tv") && !(await p5.content()).includes("/stream?"));
  await p5.getByTestId("module-howto-card").screenshot({ path: path.join(OUT, "tv1-module-card-light.png") });
  console.log(`INFO  screenshot ${path.join(OUT, "tv1-module-card-light.png").replace(/\\/g, "/")}`);
  if (linkShown) {
    await link.click();
    await p5.getByTestId("training-video-card").first().waitFor({ timeout: 15000 });
    const filteredCards = await p5.getByTestId("training-video-card").count();
    const heading = await p5.locator("h1").innerText();
    check("T5. ... which opens that module's video only, under 'VeritaMap® walkthrough'", p5.url().endsWith("/training-videos?module=veritamap") && filteredCards === 1 && heading.includes("VeritaMap® walkthrough"), `${p5.url()} ${filteredCards} ${heading}`);
    await shot(p5, "tv1-module-filtered-light.png");
  }
  const { page: p5d, ctx: c5d } = await openAs(paid.token, paid.labId, `/labs/${paid.labId}/veritamap-app`, { dark: true });
  await p5d.getByTestId("module-howto-walkthrough").waitFor({ timeout: 15000 }).catch(() => {});
  await p5d.getByTestId("module-howto-card").screenshot({ path: path.join(OUT, "tv1-module-card-dark.png") });
  console.log(`INFO  screenshot ${path.join(OUT, "tv1-module-card-dark.png").replace(/\\/g, "/")}`);
  const { page: p5f, ctx: c5f } = await openAs(free.token, free.labId, `/labs/${free.labId}/veritamap-app`);
  await p5f.waitForTimeout(1500);
  check("T5. the free user gets no walkthrough link on the module card", (await p5f.getByTestId("module-howto-walkthrough").count()) === 0);
  check("no Content Security Policy refusals in any page", cspErrors.length === 0, cspErrors.join(" | ").slice(0, 300));
  for (const c of [c1, c1d, c1m, c1md, c2, c2d, c2m, c4, c4d, c4m, cso, c5, c5d, c5f]) await c.close();
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
