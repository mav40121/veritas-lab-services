// tests/integration/scan-item-files.test.ts
//
// STANDING integration test for files attached directly to a VeritaScan item (B21, Michael 2026-12-02 option 1;
// server/veritascanItemFiles.ts, shared/scanItemFiles.ts).
//   0. The old gap: an item's only way to evidence was a link; an item with nothing linked reads No Evidence on Inspection Proof.
//   1. Attach: an editor uploads one or more files after the no-patient-information confirmation; name, who and when; audit rows.
//   2. Refused uploads: no confirmation, a refused type, over the size limit, no file, an item not on the checklist. A file that
//      reads like patient information is stored with a warning.
//   3. Read and open: anyone who reads the lab's VeritaScan; a Staff login sees no coworker's name; the bytes never ride on a list.
//   4. Refusals: a view-only reviewer, a Staff login, Veritas support and another customer can't attach or remove; another lab's
//      file is not found through this lab, nor a file through the wrong item.
//   5. Remove: a reason is required (not patient information); the row stays with who, when and why, the bytes go, it stops
//      showing and no longer opens; an audit row with before and after.
//   6. Inspection Proof counts a file as evidence and keeps counting it on later scans of the lab, not in another lab.
//   7. "Download all of this lab's records" carries the row and the bytes; the per-customer delete takes them.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows and files only). Run: npm run test:scan-item-files
import { createRequire } from "node:module";

process.env.POLICY_STORAGE_ROOT ||= ".tmp-scanfiles-policies";
process.env.EXPORT_ALL_DIR ||= ".tmp-scanfiles-exports";
process.env.CUSTOMER_PURGE_ENABLED = "1";
import { inspectionWorld, type Login } from "./inspectionFixture";

const JSZip = createRequire(import.meta.url)("jszip");

async function main() {
  const w = await inspectionWorld("files");
  const { A, B, X, call, check, one, all, sqlite, base } = w;
  const { OWNER, OTHER, EDITOR, SCAN_ONLY, VIEWER, STAFF, SUPPORT } = w;
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { exportContext, selectRecords, unclassifiedTables } = await import("../../server/exportAll");
  const { purgeRule, unruledTables } = await import("../../server/customerPurge");
  const { proofStatus } = await import("../../shared/scanItemFiles");

  const PDF = { name: "made-up-fire-drill.pdf", type: "application/pdf", bytes: Buffer.from("%PDF-1.4 made-up fire drill record") };
  const PNG = { name: "made-up-eyewash-tag.png", type: "image/png", bytes: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("made-up")]) };
  type F = { name: string; type: string; bytes: Buffer };
  const F_URL = (item: number, file?: number, lab = A, rest = "") => `/api/labs/${lab}/veritascan/checklist/items/${item}/files${file ? `/${file}` : ""}${rest}`;
  const send = async (who: Login, item: number, file: F | null, ack: string | null = "true", lab = A) => {
    const fd = new FormData();
    if (ack !== null) fd.append("hipaaAcknowledged", ack);
    if (file) fd.append("file", new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
    const r = await fetch(base + F_URL(item, undefined, lab), { method: "POST", headers: { Authorization: `Bearer ${who.token}` }, body: fd });
    const text = await r.text();
    let j: any = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const open = async (who: Login, item: number, file: number, lab = A) => {
    const r = await fetch(base + F_URL(item, file, lab), { headers: { Authorization: `Bearer ${who.token}` } });
    return { s: r.status, buf: Buffer.from(await r.arrayBuffer()), cd: r.headers.get("content-disposition") || "", nosniff: r.headers.get("x-content-type-options") };
  };
  const list = async (who: Login, lab = A) => call(who, "GET", `/api/labs/${lab}/veritascan/item-files`);
  const rowsOn = (rows: any[], item: number) => (rows ?? []).filter((r: any) => r.checklist_item_id === item);
  const stored = () => one("SELECT COUNT(*) AS n FROM veritascan_item_files").n as number;
  // Inspection Proof's three reads, counted by the page's own rule.
  const proof = async (who: Login, item: number, lab = A) => {
    const [cov, dc, files] = await Promise.all([
      call(who, "GET", `/api/labs/${lab}/veritascan/coverage`), call(who, "GET", `/api/labs/${lab}/veritascan/policy-links`), list(who, lab),
    ]);
    return proofStatus(rowsOn(cov.j, item), rowsOn(dc.j, item), rowsOn(files.j, item));
  };

  // ── 0. The old gap ────────────────────────────────────────────────────────
  check("0a. an item with nothing linked reads No Evidence on Inspection Proof", (await proof(VIEWER, 30)) === "red");
  check("0b. the link to a VeritaDC document still carries no file", !(sqlite.prepare("PRAGMA table_info(veritascan_item_policy_links)").all() as any[]).some((c) => /file|blob/i.test(c.name)));

  // ── 1. Attach ─────────────────────────────────────────────────────────────
  const f1 = await send(EDITOR, 30, PDF);
  const r1 = f1.j?.id ? one("SELECT * FROM veritascan_item_files WHERE id = ?", f1.j.id) : null;
  check("1a. an editor attaches a PDF to an item", f1.s === 201 && f1.j.checklist_item_id === 30 && f1.j.original_filename === PDF.name && f1.j.mime_type === "application/pdf" && f1.j.file_size === PDF.bytes.length && f1.j.phiWarning === null, f1.text);
  check("1b. stored in this lab with its bytes, who, when and the confirmation", r1?.lab_id === A && Buffer.from(r1.file_data).equals(PDF.bytes) && r1.uploaded_by_user_id === EDITOR.id && r1.uploaded_by_name === "Ed Editor" && !!r1.uploaded_at && r1.hipaa_acknowledged === 1 && !!r1.hipaa_ack_at && r1.removed_at === null);
  check("1c. the answer never carries the bytes", !("file_data" in (f1.j ?? {})));
  const f2 = await send(SCAN_ONLY, 30, PNG);
  check("1d. a second file on the same item, by someone who edits VeritaScan only", f2.s === 201 && f2.j.mime_type === "image/png" && f2.j.uploaded_by_name === "Sky Scanonly", f2.text);
  const created = w.audits("scan_item_file").filter((a) => a.action === "create");
  check("1e. each attach writes an audit row in the lab owner's trail", created.length === 2 && created.every((a) => a.module === "veritascan" && a.owner_user_id === OWNER.id) && JSON.parse(created[0].after_json).filename === PDF.name && JSON.parse(created[0].after_json).hipaa_acknowledged === true && JSON.parse(created[0].after_json).lab_id === A);

  // ── 2. Refused uploads ────────────────────────────────────────────────────
  const n0 = stored();
  const noAck = await send(EDITOR, 31, PDF, null), falseAck = await send(EDITOR, 31, PDF, "false");
  check("2a. without the no-patient-information confirmation: refused", noAck.s === 400 && noAck.j?.code === "HIPAA_ACK_REQUIRED" && falseAck.s === 400 && falseAck.j?.code === "HIPAA_ACK_REQUIRED", `${noAck.s} ${falseAck.s}`);
  const exe = await send(EDITOR, 31, { name: "report.pdf", type: "application/pdf", bytes: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 1, 2, 3]) });
  const html = await send(EDITOR, 31, { name: "x.html", type: "text/html", bytes: Buffer.from("<script>alert(1)</script>") });
  check("2b. a program named as a PDF, and a web page: refused by their bytes, with the accepted types", exe.j?.code === "BAD_TYPE" && html.j?.code === "BAD_TYPE" && /PDF, Word/.test(exe.j?.error || ""), `${exe.text} ${html.text}`);
  const big = await send(EDITOR, 31, { ...PDF, bytes: Buffer.concat([PDF.bytes, Buffer.alloc(20 * 1024 * 1024 + 1)]) });
  check("2c. over the 20 MB limit: refused", big.s === 400 && big.j?.code === "TOO_LARGE" && /20 MB/.test(big.j?.error || ""), big.text);
  check("2d. no file: refused", (await send(EDITOR, 31, null)).j?.code === "NO_FILE");
  check("2e. an item that isn't on the checklist: not found", (await send(EDITOR, 99999, PDF)).s === 404);
  check("2f. nothing was stored by any of those", stored() === n0, `${n0} ${stored()}`);
  const phi = await send(EDITOR, 32, { name: "made-up-notes.txt", type: "text/plain", bytes: Buffer.from("Patient Name: Made Up MRN: 12345678") });
  check("2g. a file that reads like patient information is stored, with a warning to the person", phi.s === 201 && /patient information/.test(phi.j?.phiWarning || ""), phi.text);

  // ── 3. Read and open ──────────────────────────────────────────────────────
  const lv = await list(VIEWER);
  check("3a. a view-only reviewer lists them: name, who and when, never the bytes", lv.s === 200 && rowsOn(lv.j, 30).map((r: any) => r.original_filename).join() === `${PDF.name},${PNG.name}` && rowsOn(lv.j, 30).every((r: any) => r.uploaded_by_name && r.uploaded_at) && !/file_data|hipaa/.test(lv.text), lv.text.slice(0, 300));
  const ov = await open(VIEWER, 30, f1.j.id);
  check("3b. and opens one: the same bytes, as an attachment, never sniffed", ov.s === 200 && ov.buf.equals(PDF.bytes) && /attachment/.test(ov.cd) && ov.nosniff === "nosniff");
  const ls = await list(STAFF), os = await open(STAFF, 30, f2.j.id);
  check("3c. a Staff login lists and opens them, without a coworker's name", ls.s === 200 && rowsOn(ls.j, 30).length === 2 && rowsOn(ls.j, 30).every((r: any) => r.uploaded_by_name === null) && !/Ed Editor|Sky Scanonly/.test(ls.text) && os.s === 200 && os.buf.equals(PNG.bytes), ls.text.slice(0, 300));
  check("3d. the editor sees who added each", rowsOn((await list(EDITOR)).j, 30).map((r: any) => r.uploaded_by_name).join() === "Ed Editor,Sky Scanonly");
  check("3e. Veritas support reads them, as it reads the rest of the scan", (await list(SUPPORT)).s === 200);

  // ── 4. Refusals ───────────────────────────────────────────────────────────
  const n1 = stored();
  for (const [who, u] of [["a view-only reviewer", VIEWER], ["a Staff login", STAFF], ["Veritas support", SUPPORT], ["another customer", OTHER]] as const) {
    const up = await send(u, 33, PDF);
    const rm = await call(u, "POST", F_URL(30, f1.j.id, A, "/remove"), { reason: "Made-up reason" });
    check(`4a. ${who} can't attach or remove`, up.s === 403 && rm.s === 403, `${up.s} ${rm.s} ${up.text.slice(0, 120)}`);
  }
  check("4b. support is refused as signing for the lab", (await send(SUPPORT, 33, PDF)).j?.code === "VLS_SUPPORT_CANNOT_SIGN");
  check("4c. another customer reads none of it", (await list(OTHER)).s === 403 && (await open(OTHER, 30, f1.j.id)).s === 403);
  const fx = await send(OTHER, 30, { ...PDF, name: "made-up-lab-x.pdf" }, "true", X);
  check("4d. the other customer attaches in their own lab", fx.s === 201 && one("SELECT lab_id FROM veritascan_item_files WHERE id = ?", fx.j?.id)?.lab_id === X, fx.text);
  check("4e. another lab's file isn't found through this lab, to open or remove", (await open(EDITOR, 30, fx.j.id)).s === 404 && (await call(EDITOR, "POST", F_URL(30, fx.j.id, A, "/remove"), { reason: "Made-up" })).s === 404);
  check("4f. nor this lab's through the other lab", (await open(OTHER, 30, f1.j.id, X)).s === 404 && (await call(OTHER, "POST", F_URL(30, f1.j.id, X, "/remove"), { reason: "Made-up" })).s === 404);
  check("4g. a file isn't found through another item", (await open(EDITOR, 31, f1.j.id)).s === 404 && (await call(EDITOR, "POST", F_URL(31, f1.j.id, A, "/remove"), { reason: "Made-up" })).s === 404);
  check("4h. each lab lists only its own", rowsOn((await list(EDITOR)).j, 30).every((r: any) => r.lab_id === A) && (await list(OTHER, X)).j.map((r: any) => r.id).join() === String(fx.j.id));
  check("4i. nothing was written by any refusal", stored() === n1 + 1 && one("SELECT COUNT(*) AS n FROM veritascan_item_files WHERE removed_at IS NOT NULL").n === 0);

  // ── 5. Remove ─────────────────────────────────────────────────────────────
  const RM = F_URL(30, f1.j.id, A, "/remove");
  check("5a. a reason is required", (await call(EDITOR, "POST", RM, {})).j?.code === "REASON_REQUIRED" && (await call(EDITOR, "POST", RM, { reason: "   " })).j?.code === "REASON_REQUIRED");
  check("5b. a reason that reads like patient information is refused", (await call(EDITOR, "POST", RM, { reason: "Wrong file, MRN 12345678" })).j?.code === "PHI_REFUSED");
  const rm = await call(SCAN_ONLY, "POST", RM, { reason: "Made-up: the drill record for the wrong year" });
  const after = one("SELECT * FROM veritascan_item_files WHERE id = ?", f1.j.id);
  check("5c. an editor removes it: the row stays with who, when and why, the bytes go", rm.s === 200 && !!after.removed_at && after.removed_by_user_id === SCAN_ONLY.id && after.removed_by_name === "Sky Scanonly" && after.removal_reason === "Made-up: the drill record for the wrong year" && after.file_data === null && after.original_filename === PDF.name, rm.text);
  check("5d. it stops showing and no longer opens", rowsOn((await list(VIEWER)).j, 30).map((r: any) => r.id).join() === String(f2.j.id) && (await open(EDITOR, 30, f1.j.id)).s === 410);
  const ra = w.audits("scan_item_file", f1.j.id).find((a) => a.action === "update");
  check("5e. the removal writes the audit row, with what it was and why", !!ra && ra.user_id === SCAN_ONLY.id && ra.owner_user_id === OWNER.id && JSON.parse(ra.before_json).filename === PDF.name && JSON.parse(ra.after_json).reason === "Made-up: the drill record for the wrong year" && JSON.parse(ra.after_json).removed === true);
  check("5f. removing it again: refused", (await call(EDITOR, "POST", RM, { reason: "Again" })).j?.code === "ALREADY_REMOVED");

  // ── 6. Inspection Proof ───────────────────────────────────────────────────
  check("6a. an item with an attached file counts as having evidence", (await proof(VIEWER, 30)) === "green" && (await proof(STAFF, 30)) === "green");
  const only = await send(EDITOR, 40, PDF);
  check("6b. a file on its own covers an item that had none", only.s === 201 && (await proof(VIEWER, 40)) === "green");
  check("6c. a file never hides a document past its review date", proofStatus([{ review_due_date: "2020-01-01" }], [], [{}]) === "amber" && proofStatus([], [{ state: "not_approved" }], [{}]) === "amber" && proofStatus([], [], []) === "red");
  const later = await w.newScan(EDITOR, A, "Made-up next year's scan");
  const laterItems = await call(EDITOR, "GET", `/api/labs/${A}/veritascan/scans/${later}/items`);
  check("6d. it carries to a later scan of the lab, as linked evidence does", !!later && laterItems.s === 200 && (await proof(EDITOR, 40)) === "green" && rowsOn((await list(EDITOR)).j, 40).length === 1);
  check("6e. and not into another lab of the same system", (await list(OWNER, B)).j.length === 0 && (await proof(OWNER, 40, B)) === "red");
  await call(EDITOR, "POST", F_URL(40, only.j.id, A, "/remove"), { reason: "Made-up: attached to the wrong item" });
  check("6f. removing the item's only file takes the evidence away", (await proof(VIEWER, 40)) === "red");

  // ── 7. The records export and the per-customer delete ─────────────────────
  check("7a. the table is in the export, by lab, and has a purge rule", (EXPORT_TABLES as any).veritascan_item_files?.scope.kind === "lab" && purgeRule("veritascan_item_files")?.kind === "delete" && unclassifiedTables(sqlite).length === 0 && unruledTables(sqlite).length === 0, [...unclassifiedTables(sqlite), ...unruledTables(sqlite)].join(", "));
  const recA = selectRecords(sqlite, "veritascan_item_files", exportContext(sqlite, A)!)!, recX = selectRecords(sqlite, "veritascan_item_files", exportContext(sqlite, X)!)!;
  check("7b. each lab's records hand back its own rows, removed ones included, and no other's", recA.rows.length === one("SELECT COUNT(*) AS n FROM veritascan_item_files WHERE lab_id = ?", A).n && recA.rows.length >= 4 && recA.rows.every((r: any) => r.lab_id === A) && recX.rows.length === 1 && recX.rows[0].lab_id === X);
  const start = await call(OWNER, "POST", `/api/labs/${A}/export-all`, {});
  let ready: any = null;
  for (let i = 0; i < 480 && !ready; i++) {
    const st = await call(OWNER, "GET", `/api/labs/${A}/export-all`);
    if (st.j?.job?.status === "running") { await new Promise((r) => setTimeout(r, 500)); continue; }
    ready = st.j?.ready?.[0] ?? { none: true, body: st.text.slice(0, 200) };
  }
  const tok = ready?.id ? await call(OWNER, "POST", `/api/labs/${A}/export-all/${ready.id}/download-token`, {}) : null;
  const zip = tok?.j?.url ? await JSZip.loadAsync(Buffer.from(await (await fetch(base + tok.j.url)).arrayBuffer())) : null;
  const names = zip ? Object.keys(zip.files) : [];
  const png = names.find((n) => n.startsWith("Files/VeritaScan/veritascan_item_files/") && n.endsWith(PNG.name));
  const json = zip?.file("Records/JSON/veritascan_item_files.json") ? JSON.parse(await zip.file("Records/JSON/veritascan_item_files.json").async("string")) : [];
  check("7c. Download all of this lab's records carries the file's bytes and its row", !!png && (await zip.file(png).async("nodebuffer")).equals(PNG.bytes) && json.some((r: any) => r.id === f2.j.id && r.original_filename === PNG.name && /^See Files\/VeritaScan\//.test(String(r.file_data))) && !names.some((n) => n.includes("made-up-lab-x")), `${start.s} ${JSON.stringify(ready).slice(0, 200)} ${names.filter((n) => n.includes("VeritaScan")).join(" | ")}`);
  const purge = async (body: any) => { const r = await fetch(`${base}/api/admin/customer-purge`, { method: "POST", headers: { "Content-Type": "application/json", "x-admin-secret": w.ADMIN }, body: JSON.stringify(body) }); return { s: r.status, j: (await r.json()) as any }; };
  const dry = await purge({ ownerUserId: OTHER.id });
  const plan = dry.j.plan ?? dry.j;
  check("7d. the per-customer delete plans the other customer's file rows", dry.s === 200 && plan.rowsByTable?.veritascan_item_files === 1, JSON.stringify(dry.j).slice(0, 300));
  const aBefore = one("SELECT COUNT(*) AS n FROM veritascan_item_files WHERE lab_id = ?", A).n;
  const done = await purge({ ownerUserId: OTHER.id, dryRun: false, confirm: plan.confirmPhrase, expectedTotal: plan.totalRows });
  check("7e. and deletes them, bytes and all, leaving this lab's", done.s === 200 && one("SELECT COUNT(*) AS n FROM veritascan_item_files WHERE lab_id = ?", X).n === 0 && one("SELECT COUNT(*) AS n FROM veritascan_item_files WHERE id = ?", fx.j.id).n === 0 && one("SELECT COUNT(*) AS n FROM veritascan_item_files WHERE lab_id = ?", A).n === aBefore, `${done.s} ${JSON.stringify(done.j).slice(0, 300)}`);
  void all;

  w.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
