// scripts/verify-veritadc-no-approval-types-ui.mjs
//
// Browser receipt for VeritaDC document types that need no approval (Michael 2026-12-23, option 1; server/policyNoApproval.ts,
// shared/policyDocTypes.ts). On a local production build with a scratch DB, a made-up owner and made-up documents:
//   N1. My Documents says "Upload Document" (not "Upload Policy")
//   N2. the upload dialog is titled "Upload a document"; under Document type and Review interval it says "Needs approval once
//       before it's current" (No type) and the interval's none choice reads "No periodic re-review (still approved once)"
//   N3. the Document types dialog has an Approval column: Policy, Procedure, IQCP and Other read "Always"; Form's switch turns it
//       to Not needed and the server stores it
//   N4. with Form picked, the upload dialog says "Current on upload: Form needs no approval in this lab" and the none choice
//       reads "No periodic re-review"; uploading a form makes it current at once, and its row says
//       "Current without approval (type needs none): loaded by Riley Owner on <date>"
//   N5. a form uploaded as a draft before the setting shows Make current; clicking it makes it current with the same line
//   N6. Submit for review on a procedure: the workflow names say the step count once ("(1 step)", "(2 steps)") and the dialog
//       says "moves from Draft to In review"
//   N7. dark mode and a 390 px phone on the list
// Run: PW_BASE=http://localhost:5349 SCRATCH_DB=<db> OUT=<dir> node scripts/verify-veritadc-no-approval-types-ui.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const Database = require("better-sqlite3");
const BASE = process.env.PW_BASE, ADMIN = "test-admin-secret", OUT = process.env.OUT || ".";
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const sql = (q, ...a) => { const db = new Database(process.env.SCRATCH_DB); try { return /^\s*select/i.test(q) ? db.prepare(q).get(...a) : db.prepare(q).run(...a); } finally { db.close(); } };
const pw = ["No", "Approval", "77!"].join("-");

const email = `noappr-owner-${Date.now()}@example.com`;
const owner = await call("POST", "/api/auth/register", { email, password: pw, name: "Riley Owner", hipaa_acknowledged: true });
const token = owner.body.token;
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: "No Approval Test Lab", plan: "hospital" })).body.labId;
sql("UPDATE users SET has_completed_onboarding = 1, onboarding_seen = 1, plan = 'hospital', email_verification_pending = 0 WHERE email = ?", email);
sql("UPDATE labs SET has_completed_onboarding = 1 WHERE id = ?", labId);
const apiUpload = async (title, docType) => {
  const fd = new FormData();
  fd.append("file", new Blob([Buffer.from(`Made-up ${title}\n`)], { type: "text/plain" }), "made-up.txt");
  fd.append("title", title);
  if (docType) fd.append("doc_type", docType);
  return (await fetch(`${BASE}/api/labs/${labId}/veritapolicy/documents`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd })).json();
};
// Before the setting: a form that stays a draft (N5) and a procedure (N6).
const earlyForm = await apiUpload("Specimen Requisition Form (made-up, uploaded before)", "form");
await apiUpload("Gram Stain Procedure (made-up)", "procedure");
const fileForUpload = `${OUT}/made-up-form.txt`;
require("node:fs").writeFileSync(fileForUpload, "Made-up blank form for the upload receipt\n");

const browser = await chromium.launch();
const open = async (colorScheme = "light", width = 1300) => {
  const page = await (await browser.newContext({ viewport: { width, height: 950 }, colorScheme })).newPage();
  await page.goto(`${BASE}/`);
  const me = await page.evaluate(async ([b, tk]) => (await fetch(`${b}/api/auth/me`, { headers: { Authorization: `Bearer ${tk}` } })).json(), [BASE, token]);
  await page.evaluate(([tk, u, l]) => { localStorage.setItem("veritas_token", tk); localStorage.setItem("veritas_user", JSON.stringify(u.user || u)); localStorage.setItem("veritas_active_lab_id", String(l)); }, [token, me, labId]);
  await page.goto(`${BASE}/labs/${labId}/veritapolicy-app/my-policies`, { waitUntil: "networkidle" });
  await page.getByTestId("doc-types-open").waitFor({ timeout: 20000 }).catch(() => {});
  return page;
};
const page = await open();

// N1
const uploadBtn = page.getByRole("button", { name: /Upload Document/ }).first();
check("N1. My Documents says Upload Document, and no Upload Policy button is left",
  (await uploadBtn.count()) === 1 && (await page.getByRole("button", { name: /Upload Policy/ }).count()) === 0);

// N2
await uploadBtn.click();
await page.getByTestId("upload-approval-hint").waitFor({ timeout: 8000 }).catch(() => {});
const title2 = await page.getByRole("dialog").getByRole("heading").first().textContent().catch(() => "");
const hintNone = (await page.getByTestId("upload-approval-hint").textContent().catch(() => "")) || "";
const intervalTrigger = page.getByRole("dialog").locator("button[role=combobox]").filter({ hasText: /months|re-review/ }).first();
await intervalTrigger.click().catch(() => {});
const noneOptNoType = (await page.getByRole("option", { name: /No periodic re-review/ }).first().textContent().catch(() => "")) || "";
await page.keyboard.press("Escape");
check("N2. the dialog is \"Upload a document\" and says \"Needs approval once before it's current\" for No type",
  /Upload a document/.test(title2 || "") && hintNone.trim() === "Needs approval once before it's current", `${title2} | ${hintNone}`);
check("N2. the none interval reads \"No periodic re-review (still approved once)\"", noneOptNoType.trim() === "No periodic re-review (still approved once)", noneOptNoType);
await page.screenshot({ path: `${OUT}/noappr-upload-needs-approval.png` });
await page.keyboard.press("Escape");
await page.getByTestId("upload-approval-hint").waitFor({ state: "detached", timeout: 8000 }).catch(() => {});

// N3
await page.getByTestId("doc-types-open").click();
await page.getByTestId("doc-types-table").waitFor({ timeout: 10000 }).catch(() => {});
const always = await page.locator('[data-testid^="doc-type-approval-always-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid").replace("doc-type-approval-always-", "")).sort());
await page.getByTestId("doc-type-approval-form").click();
await page.waitForTimeout(1200);
const formRule = ((await call("GET", `/api/labs/${labId}/veritapolicy/doc-types`, undefined, token)).body.types || []).find((t) => t.doc_type === "form");
const formWord = (await page.getByTestId("doc-type-approval-word-form").textContent().catch(() => "")) || "";
check("N3. Policy, Procedure, IQCP and Other read Always; Form's switch turns approval off and the server stores it",
  JSON.stringify(always) === JSON.stringify(["iqcp", "other", "policy", "procedure"]) && formRule?.requires_approval === false && formWord.trim() === "Not needed",
  JSON.stringify({ always, formRule: formRule?.requires_approval, formWord }));
await page.screenshot({ path: `${OUT}/noappr-doc-types-dialog.png` });
await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
await page.getByTestId("doc-types-table").waitFor({ state: "detached", timeout: 8000 }).catch(() => {});

// N4
await page.getByRole("button", { name: /Upload Document/ }).first().click();
await page.getByTestId("upload-doc-type").click();
await page.getByRole("option", { name: "Form", exact: true }).click();
const hintForm = (await page.getByTestId("upload-approval-hint").textContent().catch(() => "")) || "";
const intervalTrigger2 = page.getByRole("dialog").locator("button[role=combobox]").filter({ hasText: /months|re-review/ }).first();
await intervalTrigger2.click().catch(() => {});
const noneOptForm = (await page.getByRole("option", { name: /No periodic re-review/ }).first().textContent().catch(() => "")) || "";
await page.keyboard.press("Escape");
check("N4. with Form picked it says \"Current on upload: Form needs no approval in this lab\" and \"No periodic re-review\"",
  hintForm.trim() === "Current on upload: Form needs no approval in this lab" && noneOptForm.trim() === "No periodic re-review", `${hintForm} | ${noneOptForm}`);
await page.getByRole("dialog").locator('input[type="file"]').setInputFiles(fileForUpload);
await page.getByRole("dialog").getByPlaceholder("e.g., Specimen Rejection Criteria").fill("Blood Bank Requisition Form (made-up)");
await page.screenshot({ path: `${OUT}/noappr-upload-current-on-upload.png` });
await page.getByRole("dialog").getByRole("button", { name: "Upload", exact: true }).click();
await page.waitForTimeout(2500);
const uploaded = sql("SELECT d.id, d.status, v.no_approval_at FROM policy_documents d JOIN policy_versions v ON v.id = d.current_version_id WHERE d.lab_id = ? AND d.title = ?", labId, "Blood Bank Requisition Form (made-up)");
const lineN4 = uploaded ? ((await page.getByTestId(`doc-no-approval-line-${uploaded.id}`).textContent().catch(() => "")) || "") : "";
check("N4. the uploaded form is current at once, and its row says who loaded it",
  uploaded?.status === "approved" && !!uploaded?.no_approval_at && /^Current without approval \(type needs none\): loaded by Riley Owner on \d{1,2}\/\d{1,2}\/\d{4}$/.test(lineN4.trim()),
  `${JSON.stringify(uploaded)} | ${lineN4}`);
await page.screenshot({ path: `${OUT}/noappr-list-current.png`, fullPage: true });

// N5
const makeBtn = page.getByTestId(`btn-make-current-${earlyForm.id}`);
const hadButton = (await makeBtn.count()) === 1;
if (hadButton) await makeBtn.click();
await page.waitForTimeout(2000);
const early = sql("SELECT d.status, v.no_approval_at FROM policy_documents d JOIN policy_versions v ON v.id = d.approved_version_id WHERE d.id = ?", earlyForm.id);
const lineN5 = (await page.getByTestId(`doc-no-approval-line-${earlyForm.id}`).textContent().catch(() => "")) || "";
check("N5. the form uploaded before the setting shows Make current, and clicking it makes it current with the same line",
  hadButton && early?.status === "approved" && !!early?.no_approval_at && /^Current without approval \(type needs none\): loaded by Riley Owner on /.test(lineN5.trim()),
  `${hadButton} ${JSON.stringify(early)} | ${lineN5}`);
await page.screenshot({ path: `${OUT}/noappr-make-current.png`, fullPage: true });

// N6
const procRow = page.locator("tr").filter({ hasText: "Gram Stain Procedure (made-up)" }).first();
check("N6. a procedure draft has no Make current", (await procRow.locator('[data-testid^="btn-make-current-"]').count()) === 0);
await procRow.getByRole("button", { name: /Submit/ }).first().click();
await page.getByRole("dialog").getByText(/moves from/).waitFor({ timeout: 8000 }).catch(() => {});
await page.waitForTimeout(800);
const dialogText = (await page.getByRole("dialog").textContent().catch(() => "")) || "";
await page.screenshot({ path: `${OUT}/noappr-submit-dialog.png` });
await page.getByRole("dialog").locator("button[role=combobox]").first().click().catch(() => {});
const options = await page.getByRole("option").allTextContents().catch(() => []);
check("N6. Submit for review says \"moves from Draft to In review\" and each workflow says its step count once",
  /moves from Draft to In review/.test(dialogText) && !/in_review/.test(dialogText) && options.length >= 2
    && options.every((o) => (o.match(/\(\d+ steps?\)/g) || []).length === 1 && !/\(2 step\)/.test(o) && !/\(1 steps\)/.test(o)),
  JSON.stringify(options));
await page.screenshot({ path: `${OUT}/noappr-submit-workflows.png` });
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");

// N7
const dark = await open("dark");
await dark.screenshot({ path: `${OUT}/noappr-list-dark.png`, fullPage: true });
check("N7. dark mode: the list renders with the line", (await dark.getByTestId(`doc-no-approval-line-${earlyForm.id}`).count()) === 1);
const phone = await open("light", 390);
await phone.screenshot({ path: `${OUT}/noappr-list-390.png`, fullPage: true });
const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check("N7. a 390 px phone: the list renders, the Upload Document button is there", (await phone.getByRole("button", { name: /Upload Document/ }).count()) >= 1, `page overflow ${overflow}px`);

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
