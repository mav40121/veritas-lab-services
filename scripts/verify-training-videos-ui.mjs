// scripts/verify-training-videos-ui.mjs
//
// Browser receipt for the narrated training videos, for paying customers only (TV1, 2026-12-06; server/trainingVideos.ts,
// client/src/pages/TrainingVideosPage.tsx). On a local server with a scratch DB and a scratch video folder, two tiny test MP4s
// made for the run (never the real clips) are uploaded through the admin route, then:
//   T1. the Training videos page as a paying owner: both videos listed with length and description; a mouse click in the
//       middle of the first video's picture starts it (currentTime advances; a large play mark shows until then), a click
//       elsewhere on the picture pauses it and another starts it again, the control bar's own button still works, and its
//       address answers 206; on a phone a tap on the picture starts it; light, dark and phone width (no sideways scroll)
//   T2. the same page as a free user: the lock and "Available on a VeritaAssure(R) subscription", a link to pricing, no video
//       element and no address in the page; light, dark and phone width
//   T3. a stream address copied into a signed-out browser opens nothing (404)
//   T4. the public /learn page lists the titles with the lock and "Subscribers watch these in the app", no video, no address
//   T5. the VeritaMap(R) module card's "Watch the full walkthrough" for the paying owner, which opens that module's video only;
//       none for the free user
//   T6. /learn signed in: a paying owner sees each title as a link to the Training videos page with a play mark and no lock
//       (still no video, address or cookie there), and selecting one opens the page; a free user still sees the locks; light,
//       dark and phone width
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
  // Real mouse clicks on the picture, the way a person starts a video (Michael 2026-12-06: "you have to click exactly on the
  // play button. With most videos on the internet you can click anywhere on them and they will start"). The receipt used to
  // call video.play() from script, which is why it never saw that.
  const state = () => p1.evaluate(() => { const v = document.querySelector("video"); return { paused: v.paused, t: Math.round(v.currentTime * 100) / 100, err: v.error ? v.error.code : null }; });
  await p1.evaluate(() => { document.querySelector("video").muted = true; });
  const box = await p1.getByTestId("training-video-player").first().boundingBox();
  const firstCard = p1.getByTestId("training-video-card").first();
  check("T1. before play, the first video shows a large play mark on its picture, with the browser's own controls off", (await firstCard.getByTestId("training-video-play-mark").isVisible().catch(() => false)) && (await p1.evaluate(() => document.querySelector("video").controls)) === false);
  await p1.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await p1.waitForTimeout(2500);
  const s1 = await state();
  check("T1. a click in the middle of the picture starts the first video, and its currentTime advances", !s1.paused && s1.t > 1 && s1.err === null, JSON.stringify(s1));
  check("T1. ... the large play mark is gone once it plays, and the browser's control bar is on", (await firstCard.getByTestId("training-video-play-mark").count()) === 0 && (await p1.evaluate(() => document.querySelector("video").controls)) === true);
  check("T1. ... and its stream address answered 206 (Range)", streamStatuses.includes(206), streamStatuses.join(","));
  await p1.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await p1.waitForTimeout(500);
  const s2 = await state();
  check("T1. a click elsewhere on the playing picture pauses it", !s1.paused && s2.paused, `${JSON.stringify(s1)} -> ${JSON.stringify(s2)}`);
  await p1.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.4);
  await p1.waitForTimeout(1200);
  const s3 = await state();
  check("T1. another click on the picture starts it again from where it stopped", !s3.paused && s3.t > s2.t, `${JSON.stringify(s2)} -> ${JSON.stringify(s3)}`);
  // The browser's own control bar along the bottom still works under the picture's click area: its play/pause button, bottom
  // left, about 43 px above the bottom edge in Chrome and Edge (the seek bar runs below it).
  await p1.mouse.move(box.x + box.width / 2, box.y + box.height - 30);
  await p1.waitForTimeout(400);
  await p1.mouse.click(box.x + 24, box.y + box.height - 43);
  await p1.waitForTimeout(500);
  const s4 = await state();
  check("T1. the control bar's own play/pause button still pauses it", !s3.paused && s4.paused, `${JSON.stringify(s3)} -> ${JSON.stringify(s4)}`);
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
  await p1m.evaluate(() => { document.querySelector("video").muted = true; });
  const mbox = await p1m.getByTestId("training-video-player").first().boundingBox();
  await p1m.touchscreen.tap(mbox.x + mbox.width / 2, mbox.y + mbox.height / 2);
  await p1m.waitForTimeout(2500);
  const m1 = await p1m.evaluate(() => { const v = document.querySelector("video"); return { paused: v.paused, t: v.currentTime }; });
  check("T1. on a phone, a tap in the middle of the picture starts the video", !m1.paused && m1.t > 1, JSON.stringify(m1));
  await p1m.evaluate(() => document.querySelector("video").pause());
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

  // ── T6: /learn signed in (Michael 2026-12-06, option 1: a subscriber read the locks as "not included") ──
  const { page: p6, ctx: c6 } = await openAs(paid.token, paid.labId, "/learn");
  const watchShown = await p6.getByTestId("learn-training-video-watch").first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
  const sec6 = p6.getByTestId("learn-training-videos");
  const watchHrefs = await p6.getByTestId("learn-training-video-watch").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
  const sec6Html = await sec6.innerHTML();
  check("T6. a signed-in subscriber on /learn sees every title as a link to the Training videos page with a play mark, and no lock", watchShown && watchHrefs.length === 2 && watchHrefs.every((h) => h === "/training-videos") && !sec6Html.includes("lucide-lock") && /lucide-(circle-play|play-circle)/.test(sec6Html), `${watchHrefs.join(",")}`);
  check("T6. ... and the note says the subscription includes them", (await sec6.innerText()).includes("Your subscription includes these: select a title to watch it"));
  check("T6. ... with still no video and no address in that section, and no video cookie set by /learn", !sec6Html.includes("<video") && !sec6Html.includes("/stream") && !(await c6.cookies()).some((c) => c.name === "vls_tv"));
  await sec6.scrollIntoViewIfNeeded();
  await shot(p6, "tv1-learn-subscriber-light.png");
  await p6.getByTestId("learn-training-video-watch").first().click();
  const landed = await p6.getByTestId("training-video-card").first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
  check("T6. ... and selecting a title opens the Training videos page with the videos", landed && new URL(p6.url()).pathname === "/training-videos", p6.url());
  const { page: p6d, ctx: c6d } = await openAs(paid.token, paid.labId, "/learn", { dark: true });
  await p6d.getByTestId("learn-training-video-watch").first().waitFor({ timeout: 15000 }).catch(() => {});
  await p6d.getByTestId("learn-training-videos").scrollIntoViewIfNeeded();
  await shot(p6d, "tv1-learn-subscriber-dark.png");
  const { page: p6m, ctx: c6m } = await openAs(paid.token, paid.labId, "/learn", { viewport: PHONE, mobile: true });
  await p6m.getByTestId("learn-training-video-watch").first().waitFor({ timeout: 15000 }).catch(() => {});
  check("T6. at phone width the subscriber's /learn has no sideways scroll", await noSideways(p6m));
  await p6m.getByTestId("learn-training-videos").scrollIntoViewIfNeeded();
  await shot(p6m, "tv1-learn-subscriber-phone.png");
  const { page: p6f, ctx: c6f } = await openAs(free.token, free.labId, "/learn");
  await p6f.getByTestId("learn-training-videos").waitFor({ timeout: 15000 });
  await p6f.waitForTimeout(1500);
  const sec6f = p6f.getByTestId("learn-training-videos");
  check("T6. a signed-in free user on /learn still sees the locks and 'Subscribers watch these in the app', no watch links", (await p6f.getByTestId("learn-training-video-watch").count()) === 0 && (await sec6f.innerHTML()).includes("lucide-lock") && (await sec6f.innerText()).includes("Subscribers watch these in the app"));

  check("no Content Security Policy refusals in any page", cspErrors.length === 0, cspErrors.join(" | ").slice(0, 300));
  for (const c of [c1, c1d, c1m, c1md, c2, c2d, c2m, c4, c4d, c4m, cso, c5, c5d, c5f, c6, c6d, c6m, c6f]) await c.close();
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
