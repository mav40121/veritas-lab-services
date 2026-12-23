// scripts/verify-seat-access-settings-ui.mjs
//
// Browser receipt (Gate 3 step 8) for B17 (2026-12-01): per-person access in a laboratory, on the Members page.
// On a local production build with a scratch DB, a made-up owner, lab, writer and manuals, written through the app's own routes
// or the scratch DB only:
//   M1. the owner opens Module access for the writer, sets VeritaMap Hidden and VeritaDC Edit in the Chemistry manual only, saves;
//       the row then says "1 module hidden" and "VeritaDC edit: 1 manual", and the seat holds what the screen chose
//   R1. the owner gives the writer the role name "Quality Manager"; the row shows it, the page says a role name is a label only,
//       and the access rights are unchanged (the writer's seat permissions are byte for byte the same)
//   W1. signed in as the writer: the menu and the All Modules page leave VeritaMap out, VeritaMap's page shows the hidden notice,
//       a VeritaDC upload into Hematology is refused with the chosen manual named, an older /api/veritamap read is refused too, and
//       the analyzer lists VeritaCheck verification and VeritaComp pick from still answer
//   V1. VeritaDC's My Documents as the writer, light and dark: a Chemistry document keeps its controls, a Hematology one shows
//       none, whole-lab settings are not offered, and the upload dialog offers only Chemistry; the owner still sees them all
//   D1. the Members page and the Module access dialog in dark mode
//   P1. the same at phone width (390 px): the dialog fits the screen, no sideways scroll inside it
// Localhost only. Screenshots go to OUT. Run (from the repo):
//   PW_BASE=http://localhost:5217 SCRATCH_DB=<scratch db> OUT=<dir> node scripts/verify-seat-access-settings-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = process.env.ADMIN_SECRET || "test-admin-secret", OUT = process.env.OUT || ".";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE || "")) { console.log(`FAIL  PW_BASE must be a localhost URL (got ${BASE})`); process.exit(1); }
if (!process.env.SCRATCH_DB) { console.log("FAIL  SCRATCH_DB is required"); process.exit(1); }
let failures = 0, passes = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (cond) passes++; else failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a).lastInsertRowid; } finally { db.close(); } };
const pw = ["Seat", "Access", "Ui", "42!"].join("-");
const stamp = Date.now();

// ── Made-up people on the scratch DB ───────────────────────────────────────────────────────────
const register = async (tag, name) => {
  const email = `b17-ui-${tag}-${stamp}@example.com`;
  const r = await call("POST", "/api/auth/register", { email, password: pw, name, hipaa_acknowledged: true });
  return { email, name, token: r.body.token, id: Number(sql("SELECT id FROM users WHERE email = ?", email)?.id) };
};
const OWNER = await register("owner", "Made-up Owner Thistle");
const WRITER = await register("writer", "Made-up Writer Marrow");
const LAB = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: OWNER.email, labName: "Made-up Access Lab", plan: "hospital" })).body.labId;
for (const u of [OWNER, WRITER]) sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1 WHERE id = ?", u.id);
sql("UPDATE users SET plan = 'hospital', seat_count = 10 WHERE id = ?", OWNER.id);
sql("UPDATE labs SET has_completed_onboarding = 1, clia_number = ? WHERE id = ?", `22D${String(stamp).slice(-7)}`, LAB);
const now = new Date().toISOString();
sql("INSERT INTO lab_members (lab_id, user_id, role, permissions_json, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', '{}', 'active', 1, ?, ?, ?)", LAB, WRITER.id, now, now, now);
const WRITER_SEAT = Number(sql("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'active', ?, ?, ?, ?)", OWNER.id, WRITER.email, WRITER.id, LAB, JSON.stringify({ mode: "edit_all" }), now, now));
const P = `/api/labs/${LAB}/veritapolicy`;
const chem = (await call("POST", `${P}/manuals`, { name: "Made-up Chemistry" }, OWNER.token)).body.id;
const hem = (await call("POST", `${P}/manuals`, { name: "Made-up Hematology" }, OWNER.token)).body.id;
check("setup: a made-up lab, a writer seat stored edit_all, two manuals", LAB > 0 && WRITER_SEAT > 0 && chem > 0 && hem > 0, JSON.stringify({ LAB, WRITER_SEAT, chem, hem }));

// ── Browser ──────────────────────────────────────────────────────────────────────────────────
let browser;
try { browser = await chromium.launch(); } catch (e) { console.log(`INFO  bundled Chromium didn't start (${String(e.message || e).split("\n")[0]}); using channel chrome`); browser = await chromium.launch({ channel: "chrome" }); }
const openAs = async (u, path, colorScheme = "light", viewport = { width: 1280, height: 950 }) => {
  const ctx = await browser.newContext({ viewport, colorScheme });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, t]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })).json(), [BASE, u.token]);
  await page.evaluate(([t, usr, l]) => { localStorage.setItem("veritas_token", t); localStorage.setItem("veritas_user", JSON.stringify(usr.user || usr)); localStorage.setItem("veritas_active_lab_id", String(l)); if (usr?.id) localStorage.setItem(`onboarding_dismissed_${usr.id}`, "1"); }, [u.token, me, LAB]);
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return page;
};
const writerRow = (page) => page.locator("tr", { hasText: WRITER.email }).first();
const memberId = Number(sql("SELECT id FROM lab_members WHERE lab_id = ? AND user_id = ?", LAB, WRITER.id)?.id);

// M1. Module access, as the owner
{
  const mem = await openAs(OWNER, `/labs/${LAB}/members`);
  await writerRow(mem).waitFor({ timeout: 25000 }).catch(() => {});
  await mem.getByTestId(`access-${memberId}`).click();
  const dlg = mem.getByTestId("access-dialog");
  await dlg.waitFor({ timeout: 10000 }).catch(() => {});
  check("M1a. the writer's row has Module access and it opens fifteen modules with View, Edit and Hidden", (await dlg.locator("[data-testid^='access-row-']").count()) === 15
    && await dlg.getByTestId("access-veritamap-hidden").isVisible().catch(() => false));
  await dlg.getByTestId("access-veritamap-hidden").click();
  await dlg.getByTestId("access-dc-chosen").click();
  await dlg.getByTestId(`access-dc-manual-${chem}`).waitFor({ timeout: 10000 }).catch(() => {});
  check("M1b. VeritaDC at Edit offers Every manual or chosen manuals, listing the lab's manuals", await dlg.getByTestId(`access-dc-manual-${hem}`).isVisible().catch(() => false));
  check("M1c. Save waits until a manual is chosen", await dlg.getByTestId("access-save").isDisabled().catch(() => false));
  await dlg.getByTestId(`access-dc-manual-${chem}`).check();
  await dlg.screenshot({ path: `${OUT}/module-access-dialog-light.png` });
  await dlg.getByTestId("access-save").click();
  await mem.getByTestId(`hidden-count-${memberId}`).waitFor({ timeout: 10000 }).catch(() => {});
  const stored = JSON.parse(sql("SELECT permissions FROM user_seats WHERE id = ?", WRITER_SEAT)?.permissions || "{}");
  check("M1d. saved: the seat stays Edit all with VeritaMap hidden and VeritaDC limited to Chemistry",
    stored.mode === "edit_all" && stored.overrides?.veritamap === "hidden" && JSON.stringify(stored.dcManuals) === JSON.stringify([chem]), JSON.stringify(stored));
  const rowText = (await writerRow(mem).innerText().catch(() => "")).replace(/\s+/g, " ");
  check("M1e. the row says 1 module hidden and VeritaDC edit: 1 manual", /1 module hidden/.test(rowText) && /VeritaDC™ edit: 1 manual/.test(rowText), rowText);

  // R1. Role name
  const before = sql("SELECT permissions FROM user_seats WHERE id = ?", WRITER_SEAT)?.permissions;
  await mem.getByTestId(`role-name-${memberId}`).click();
  await mem.getByTestId(`role-name-input-${memberId}`).fill("Quality Manager");
  await mem.getByTestId(`role-name-save-${memberId}`).click();
  await mem.getByTestId(`role-name-shown-${memberId}`).waitFor({ timeout: 10000 }).catch(() => {});
  check("R1a. the row shows the role name", ((await mem.getByTestId(`role-name-shown-${memberId}`).innerText().catch(() => "")) || "").includes("Quality Manager"));
  check("R1b. the page says a role name is a label only", /gives or takes away no access/.test(await mem.getByTestId("role-name-note").innerText().catch(() => "")));
  check("R1c. the writer's access is byte for byte unchanged by the role name", sql("SELECT permissions FROM user_seats WHERE id = ?", WRITER_SEAT)?.permissions === before);
  await writerRow(mem).locator("xpath=ancestor::table[1]").screenshot({ path: `${OUT}/members-table-light.png` });
  await mem.screenshot({ path: `${OUT}/members-page-light.png`, fullPage: false });
  await mem.context().close();
}

// W1. As the writer
{
  const home = await openAs(WRITER, `/veritaassure`, "light", { width: 1800, height: 950 }); // wide enough for the desktop menu
  await home.waitForTimeout(800);
  // The module tiles are in the page's main content; the site footer's product links are the marketing pages, alike for everyone.
  const tiles = await home.locator("main a[href='/veritamap'], main a[href='/veritacheck']").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  check("W1a. the All Modules page lists VeritaCheck but not VeritaMap", tiles.includes("/veritacheck") && !tiles.includes("/veritamap"), JSON.stringify(tiles));
  await home.locator("header").getByRole("button", { name: /VeritaAssure/ }).first().click().catch(() => {});
  await home.getByTestId("nav-modules-grid").waitFor({ timeout: 5000 }).catch(() => {});
  const menu = await home.getByTestId("nav-modules-grid").innerText().catch(() => "");
  await home.screenshot({ path: `${OUT}/writer-menu-light.png` });
  check("W1d. the VeritaAssure menu lists VeritaCheck but not VeritaMap", /VeritaCheck/.test(menu) && !/VeritaMap/.test(menu), menu.replace(/\s+/g, " ").slice(0, 200));
  await home.screenshot({ path: `${OUT}/writer-all-modules-light.png` });
  await home.context().close();
  const vm = await openAs(WRITER, `/labs/${LAB}/veritamap-app`);
  await vm.getByTestId("module-hidden-notice").waitFor({ timeout: 15000 }).catch(() => {});
  check("W1b. VeritaMap's page shows the hidden notice", /VeritaMap® is hidden for you/.test(await vm.getByTestId("module-hidden-notice").innerText().catch(() => "")));
  await vm.screenshot({ path: `${OUT}/writer-veritamap-hidden-light.png` });
  const up = await vm.evaluate(async ([b, t, l, m]) => {
    const fd = new FormData(); fd.append("file", new Blob(["Made-up text\n"], { type: "text/plain" }), "made-up.txt"); fd.append("manual_id", String(m));
    const r = await fetch(`${b}/api/labs/${l}/veritapolicy/documents`, { method: "POST", headers: { Authorization: `Bearer ${t}` }, body: fd });
    return { s: r.status, j: await r.json().catch(() => ({})) };
  }, [BASE, WRITER.token, LAB, hem]);
  check("W1c. a VeritaDC upload into Hematology is refused, naming Chemistry", up.s === 403 && up.j.code === "MANUAL_NOT_ALLOWED" && /Made-up Chemistry/.test(up.j.error || ""), JSON.stringify(up));
  const older = await call("GET", "/api/veritamap/labwide", undefined, WRITER.token);
  check("W1e. the older /api/veritamap/labwide route is refused for the writer too (403 MODULE_HIDDEN)", older.status === 403 && older.body.code === "MODULE_HIDDEN", JSON.stringify(older));
  const pickerMaps = await call("GET", "/api/veritamap/maps", undefined, WRITER.token);
  const pickerLab = await call("GET", `/api/labs/${LAB}/veritamap/maps`, undefined, WRITER.token);
  check("W1f. the analyzer lists VeritaCheck verification and VeritaComp pick from still answer (the lab route and its older twin)", pickerMaps.status === 200 && pickerLab.status === 200, `${pickerMaps.status} ${pickerLab.status}`);
  await vm.context().close();
}

// V1. VeritaDC's My Documents as the writer limited to Chemistry: a Chemistry document keeps its controls, a Hematology one shows
// none (submit, rename, move, archive, new version, approve, reject), settings that cover the whole lab are gone, and a new
// document can go only into Chemistry. The owner, beside it, sees the Hematology controls.
{
  const upload = async (title, manual) => {
    const fd = new FormData(); fd.append("file", new Blob([`Made-up procedure ${title}\n`], { type: "text/plain" }), "made-up.txt"); fd.append("title", title); fd.append("manual_id", String(manual));
    const r = await fetch(`${BASE}${P}/documents`, { method: "POST", headers: { Authorization: `Bearer ${OWNER.token}` }, body: fd });
    return (await r.json().catch(() => ({}))).id;
  };
  const chemDoc = await upload("Made-up Glucose procedure", chem), hemDoc = await upload("Made-up CBC procedure", hem);
  check("V1. setup: a draft document in each manual", chemDoc > 0 && hemDoc > 0, JSON.stringify({ chemDoc, hemDoc }));
  const ARCHIVE = 'button[title="Archive (retire from the active list)"]', MOVE = 'button[title="Move to a different manual"]', RENAME = 'button[title="Rename / edit metadata"]';
  for (const mode of ["light", "dark"]) {
    const dc = await openAs(WRITER, `/labs/${LAB}/veritapolicy-app/my-policies`, mode);
    const chemRow = dc.locator("tr", { hasText: "Made-up Glucose procedure" }).first(), hemRow = dc.locator("tr", { hasText: "Made-up CBC procedure" }).first();
    await chemRow.waitFor({ timeout: 25000 }).catch(() => {});
    const shown = async (row, sel) => (await row.locator(sel).count()) > 0 && await row.locator(sel).first().isVisible().catch(() => false);
    const submitIn = async (row) => await row.getByRole("button", { name: /Submit/ }).first().isVisible().catch(() => false);
    check(`V1a. ${mode}: the Chemistry document shows submit, rename, move and archive`, await submitIn(chemRow) && await shown(chemRow, RENAME) && await shown(chemRow, MOVE) && await shown(chemRow, ARCHIVE));
    check(`V1b. ${mode}: the Hematology document shows none of them, and still opens`, !(await submitIn(hemRow)) && !(await shown(hemRow, RENAME)) && !(await shown(hemRow, MOVE)) && !(await shown(hemRow, ARCHIVE))
      && await hemRow.getByRole("button", { name: /View/ }).first().isVisible().catch(() => false));
    const gone = async (id) => !(await dc.getByTestId(id).isVisible().catch(() => false));
    check(`V1c. ${mode}: settings that cover the whole lab (read-and-sign for the lab, document types, approval routes) are not offered; Upload Policy is`,
      await gone("readsign-open") && await gone("doc-types-open") && await gone("approval-steps-button") && await dc.getByRole("button", { name: /Upload Document/ }).first().isVisible().catch(() => false));
    await dc.screenshot({ path: `${OUT}/veritadc-limited-${mode}.png`, fullPage: true });
    if (mode === "light") {
      await dc.getByRole("button", { name: /Upload Document/ }).first().click();
      await dc.getByTestId("upload-manual").click();
      const options = await dc.getByRole("option").allInnerTexts().catch(() => []);
      check("V1d. the upload dialog's manual list offers Chemistry and not Hematology", options.some((o) => /Made-up Chemistry/.test(o)) && !options.some((o) => /Made-up Hematology/.test(o)), JSON.stringify(options));
      await dc.screenshot({ path: `${OUT}/veritadc-limited-upload-${mode}.png` });
    }
    await dc.context().close();
  }
  const own = await openAs(OWNER, `/labs/${LAB}/veritapolicy-app/my-policies`);
  const ownHem = own.locator("tr", { hasText: "Made-up CBC procedure" }).first();
  await ownHem.waitFor({ timeout: 25000 }).catch(() => {});
  check("V1e. the owner still sees the Hematology document's controls", (await ownHem.locator(ARCHIVE).count()) > 0 && await ownHem.locator(ARCHIVE).first().isVisible().catch(() => false));
  await own.context().close();
}

// D1 and P1. Dark mode, and phone width
for (const [tag, scheme, viewport] of [["dark", "dark", { width: 1280, height: 950 }], ["phone-light", "light", { width: 390, height: 844 }], ["phone-dark", "dark", { width: 390, height: 844 }]]) {
  const mem = await openAs(OWNER, `/labs/${LAB}/members`, scheme, viewport);
  await writerRow(mem).waitFor({ timeout: 25000 }).catch(() => {});
  if (scheme === "dark") check(`D1. ${tag}: the page follows the system setting`, await mem.evaluate(() => document.documentElement.classList.contains("dark")));
  await mem.screenshot({ path: `${OUT}/members-page-${tag}.png` });
  await mem.getByTestId(`access-${memberId}`).scrollIntoViewIfNeeded().catch(() => {});
  await mem.getByTestId(`access-${memberId}`).click();
  const dlg = mem.getByTestId("access-dialog");
  await dlg.getByTestId(`access-dc-manual-${chem}`).waitFor({ timeout: 10000 }).catch(() => {});
  const fit = await dlg.evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, vw: window.innerWidth, inner: el.scrollWidth <= el.clientWidth + 1 }; });
  check(`${tag === "dark" ? "D1" : "P1"}. ${tag}: the Module access dialog opens with the limit shown and fits the screen`,
    await dlg.getByTestId(`access-dc-manual-${chem}`).isChecked().catch(() => false) && fit.left >= 0 && fit.right <= fit.vw + 1 && fit.inner, JSON.stringify(fit));
  await dlg.screenshot({ path: `${OUT}/module-access-dialog-${tag}.png` });
  await mem.context().close();
}

await browser.close();
console.log(failures === 0 ? `\nALL PASS (${passes})` : `\n${failures} FAILURE(S), ${passes} pass`);
process.exit(failures === 0 ? 0 : 1);
