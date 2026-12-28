// tests/integration/leadership-location.test.ts
//
// A health system's leadership location (Michael 2026-12-23, option 1; server/leadershipLocation.ts): a place in the system's
// organization where its leadership hands Veritas files (a PT provider's download for every facility), never a laboratory
// record. Scratch DB, made-up names. This pins:
//   1. the admin route: a dry run writes nothing, the real one makes one lab (no CLIA, is_leadership 1, the organization's plan,
//      owner and admins), and a second one for the same organization is refused (ALREADY_HAS_ONE)
//   2. the lab list marks it and lists it first (Michael 2026-12-28); the system overview, the organization API labs and the roll-up leave it out
//   3. no automatic membership: a facility lab's member doesn't reach it (and gets no answer from its files), a member of it
//      isn't added to the system's practice lab, and the practice sync adds nobody to it
//   4. no module runs in it: a module's lab route and an older module route aimed at it are refused (LEADERSHIP_LOCATION);
//      Members is open
//   5. shared files: upload after the no-PHI confirmation, type read from the bytes (a web page or script named .csv is
//      refused), a note that reads as patient information refused, list, download with the same bytes, one audit row per
//      upload, download and removal
//   6. who: a Staff seat uploads and downloads but removes only its own; a view-only seat reads and downloads only; Veritas
//      support reads and downloads but doesn't upload or remove; the owner removes anyone's; a reason is required and the row
//      stays with the bytes gone (410 on download)
//   7. the route answers 404 in a laboratory; the table is in the records export and has a purge rule
//   8. sharedFileFormat by bytes
// Run: npm run test:leadership-location (scratch DB_PATH)
process.env.POLICY_STORAGE_ROOT ||= ".tmp-leadership-policies";
process.env.EXPORT_ALL_DIR ||= ".tmp-leadership-exports";
import { inspectionWorld, type Login } from "./inspectionFixture";

async function main() {
  const w = await inspectionWorld("leader");
  const { A, B, ORG, OWNER, EDITOR, LEADER, SUPPORT, ADMIN_A, call, check, one, all, sqlite, base, ADMIN, login, member, seat, audits } = w;
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { purgeRule } = await import("../../server/customerPurge");
  const { organizationApiLabs } = await import("../../server/apiKeys");
  const { rollupLabsFor } = await import("../../server/rollupGroups");
  const { sharedFileFormat } = await import("../../server/leadershipLocation");
  const { syncPracticeMemberships } = await import("../../server/practiceLab");

  const admin = async (body: any) => {
    const r = await fetch(`${base}/api/admin/organizations/${ORG}/leadership-location`, { method: "POST", headers: { "Content-Type": "application/json", "x-admin-secret": ADMIN }, body: JSON.stringify(body) });
    return { s: r.status, j: await r.json().catch(() => ({})) as any };
  };

  // 1. the admin route
  const labsBefore = (one("SELECT COUNT(*) AS n FROM labs").n as number);
  const dry = await admin({ ownerUserId: OWNER.id, adminUserIds: [ADMIN_A.id], timeZone: "America/Chicago" });
  check("1a. a dry run by default, nothing written", dry.s === 200 && dry.j.dryRun === true && one("SELECT COUNT(*) AS n FROM labs").n === labsBefore, JSON.stringify(dry.j));
  const forbidden = await fetch(`${base}/api/admin/organizations/${ORG}/leadership-location`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dryRun: false }) });
  check("1b. refused without the admin header", forbidden.status === 403);
  const made = await admin({ ownerUserId: OWNER.id, adminUserIds: [ADMIN_A.id], timeZone: "America/Chicago", dryRun: false });
  const L = Number(made.j.labId);
  const lab = one("SELECT * FROM labs WHERE id = ?", L);
  check("1c. one lab made: no CLIA, is_leadership 1, in the organization, the organization's plan, America/Chicago",
    made.s === 200 && L > 0 && lab.clia_number == null && lab.is_leadership === 1 && lab.organization_id === ORG && lab.plan === "hospital" && lab.time_zone === "America/Chicago" && Number(lab.is_practice) === 0,
    JSON.stringify(made.j) + " " + JSON.stringify({ clia: lab?.clia_number, f: lab?.is_leadership, org: lab?.organization_id, plan: lab?.plan, tz: lab?.time_zone }));
  const mem = all("SELECT user_id, role, status, is_primary_lab FROM lab_members WHERE lab_id = ? ORDER BY user_id", L);
  check("1d. the owner and the named admin are its only members, neither primary", mem.length === 2 && mem.some((m: any) => m.user_id === OWNER.id && m.role === "owner") && mem.some((m: any) => m.user_id === ADMIN_A.id && m.role === "admin") && mem.every((m: any) => Number(m.is_primary_lab) === 0), JSON.stringify(mem));
  check("1e. one audit row for the making", audits("leadership_location", L).length === 1);
  const again = await admin({ ownerUserId: OWNER.id, dryRun: false });
  check("1f. a second one for the organization is refused", again.s === 409 && again.j.code === "ALREADY_HAS_ONE" && Number(again.j.labId) === L, JSON.stringify(again.j));

  // 2. listed, marked, and left out of every system-wide reader
  const me = (await call(OWNER, "GET", "/api/labs/me")).j;
  const list = Array.isArray(me) ? me : me.labs || [];
  const mine = list.find((m: any) => m.labId === L);
  // Michael 2026-12-28, option 1: listed first, ahead of the practice lab, so the system's leadership sees it easily.
  check("2a. the lab list marks it as the leadership location, not practice, and lists it first", !!mine && mine.isLeadership === true && mine.isPractice === false && list[0]?.labId === L && list.filter((m: any) => m.isLeadership).length === 1,
    JSON.stringify(list.map((m: any) => [m.labId, m.isLeadership, m.isPractice])));
  const roll = (await call(OWNER, "GET", "/api/readiness/rollup")).j;
  const rollRows = (Array.isArray(roll) ? roll : roll?.labs || []) as any[];
  check("2b. the system overview leaves it out and keeps the laboratories", rollRows.some((r: any) => Number(r.lab_id ?? r.labId) === A) && !rollRows.some((r: any) => Number(r.lab_id ?? r.labId) === L), JSON.stringify(rollRows.map((r: any) => r.lab_id ?? r.labId)));
  const apiLabs = organizationApiLabs(sqlite, ORG, () => true) as any[];
  check("2c. the organization's API labs leave it out", apiLabs.some((l: any) => Number(l.id ?? l.lab_id) === A) && !apiLabs.some((l: any) => Number(l.id ?? l.lab_id) === L), JSON.stringify(apiLabs));
  const rollup = rollupLabsFor(sqlite, OWNER.id) as any[];
  check("2d. the roll-up labs leave it out", rollup.some((l: any) => Number(l.id ?? l.lab_id) === A) && !rollup.some((l: any) => Number(l.id ?? l.lab_id) === L), JSON.stringify(rollup.map((l: any) => l.id ?? l.lab_id)));

  // 3. nobody reaches it without being put there
  const meEd = (await call(EDITOR, "GET", "/api/labs/me")).j;
  const edList = Array.isArray(meEd) ? meEd : meEd.labs || [];
  check("3a. a facility lab's member doesn't see it in their lab list", !edList.some((m: any) => m.labId === L));
  const edFiles = await call(EDITOR, "GET", `/api/labs/${L}/shared-files`);
  check("3b. and gets no answer from its files", edFiles.s === 403 || edFiles.s === 404, `${edFiles.s}`);
  // A practice lab in the same system: the leadership location's own member isn't added to it, and nobody is added to the location.
  const P = Number(sqlite.prepare("INSERT INTO labs (lab_name, owner_user_id, plan, subscription_status, subscription_expires_at, organization_id, is_practice, created_at, updated_at) VALUES ('Made-up Practice Lab', ?, 'hospital', 'active', '2099-12-31', ?, 1, ?, ?)").run(OWNER.id, ORG, w.now, w.now).lastInsertRowid);
  const LEAD_ONLY = await login("leadonly", "Lou Leadonly"); member(L, LEAD_ONLY, "admin");
  syncPracticeMemberships(sqlite, LEAD_ONLY.id);
  syncPracticeMemberships(sqlite, EDITOR.id);
  check("3c. a member only of the leadership location isn't added to the practice lab", !one("SELECT 1 AS x FROM lab_members WHERE lab_id = ? AND user_id = ? AND status = 'active'", P, LEAD_ONLY.id));
  check("3d. a facility lab's member is added to the practice lab, and to the leadership location by nothing", !!one("SELECT 1 AS x FROM lab_members WHERE lab_id = ? AND user_id = ? AND status = 'active'", P, EDITOR.id) && !one("SELECT 1 AS x FROM lab_members WHERE lab_id = ? AND user_id = ?", L, EDITOR.id));
  check("3e. the system's admin (organization admin) reaches it, as every lab of the system", (await call(LEADER, "GET", `/api/labs/${L}/shared-files`)).s === 200);

  // 4. no module runs in it
  const pt = await call(OWNER, "GET", `/api/labs/${L}/pt/events`);
  check("4a. a module's lab route is refused there, for the owner too", pt.s === 403 && pt.j?.code === "LEADERSHIP_LOCATION", `${pt.s} ${pt.text.slice(0, 160)}`);
  const ptA = await call(OWNER, "GET", `/api/labs/${A}/pt/events`);
  check("4b. the same route in a laboratory isn't refused for that reason", ptA.j?.code !== "LEADERSHIP_LOCATION", `${ptA.s}`);
  const maps = await call(OWNER, "POST", "/api/veritamap/maps", { name: "Made-up map" }, L);
  check("4c. an older module route (making a map) aimed at it by the active-lab header is refused", maps.s === 403 && maps.j?.code === "LEADERSHIP_LOCATION", `${maps.s} ${maps.text.slice(0, 160)}`);
  const mapsA = await call(OWNER, "POST", "/api/veritamap/maps", { name: "Made-up map" }, A);
  check("4d. and in a laboratory it isn't", mapsA.j?.code !== "LEADERSHIP_LOCATION", `${mapsA.s}`);
  const members = await call(OWNER, "GET", `/api/labs/${L}/members`);
  check("4e. Members is open there", members.s === 200, `${members.s}`);

  // 5. shared files
  type F = { name: string; type: string; bytes: Buffer };
  const CSV: F = { name: "made-up-pt-download.csv", type: "text/csv", bytes: Buffer.from("Facility,Event,Analyte,Result,Grade\nMade-up Hospital,CHEM-A,Potassium,5.3,Unacceptable\n") };
  const PDF: F = { name: "made-up-summary.pdf", type: "application/pdf", bytes: Buffer.from("%PDF-1.4 made-up summary") };
  const HTMLCSV: F = { name: "looks-like.csv", type: "text/csv", bytes: Buffer.from("<html><script>alert(1)</script></html>") };
  const EXE: F = { name: "tool.exe", type: "application/octet-stream", bytes: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]) };
  const send = async (who: Login, file: F | null, ack: string | null = "true", note?: string, lab = L) => {
    const fd = new FormData();
    if (ack !== null) fd.append("hipaaAcknowledged", ack);
    if (note !== undefined) fd.append("note", note);
    if (file) fd.append("file", new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
    const r = await fetch(`${base}/api/labs/${lab}/shared-files`, { method: "POST", headers: { Authorization: `Bearer ${who.token}` }, body: fd });
    const text = await r.text();
    let j: any = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const dl = async (who: Login, id: number) => {
    const r = await fetch(`${base}/api/labs/${L}/shared-files/${id}/download`, { headers: { Authorization: `Bearer ${who.token}` } });
    return { s: r.status, buf: Buffer.from(await r.arrayBuffer()), ct: r.headers.get("content-type") || "", nosniff: r.headers.get("x-content-type-options") };
  };
  const stored = () => one("SELECT COUNT(*) AS n FROM lab_shared_files").n as number;
  const n0 = stored();
  const noAck = await send(OWNER, CSV, null);
  check("5a. refused without the no-PHI confirmation", noAck.s === 400 && noAck.j?.code === "HIPAA_ACK_REQUIRED", noAck.text);
  const bad1 = await send(OWNER, HTMLCSV), bad2 = await send(OWNER, EXE);
  check("5b. a web page named .csv and a program are refused by their bytes", bad1.s === 400 && bad1.j?.code === "BAD_TYPE" && bad2.s === 400 && bad2.j?.code === "BAD_TYPE", `${bad1.text} ${bad2.text}`);
  const phiNote = await send(OWNER, CSV, "true", "DOB: 01/02/1960 for MRN 12345678");
  check("5c. a note that reads as patient information is refused", phiNote.s === 400 && phiNote.j?.code === "PHI_REFUSED", phiNote.text);
  check("5d. nothing stored by any refusal", stored() === n0);
  const up = await send(OWNER, CSV, "true", "API PT download, all facilities");
  const fileId = Number(up.j?.id);
  const row = one("SELECT * FROM lab_shared_files WHERE id = ?", fileId);
  check("5e. the owner uploads a CSV: stored with its bytes, format, size, sha-256, note and who", up.s === 201 && row && row.lab_id === L && row.file_format === "csv" && Buffer.from(row.file_data).equals(CSV.bytes) && row.file_size === CSV.bytes.length && /^[0-9a-f]{64}$/.test(row.sha256) && row.note === "API PT download, all facilities" && row.uploaded_by_user_id === OWNER.id && row.hipaa_acknowledged === 1, up.text);
  const pdfUp = await send(OWNER, PDF);
  check("5f. a PDF is taken too", pdfUp.s === 201 && pdfUp.j?.file_format === "pdf", pdfUp.text);
  const lst = await call(OWNER, "GET", `/api/labs/${L}/shared-files`);
  check("5g. the list shows both, newest first, with no bytes, and says the owner may upload and remove", lst.s === 200 && lst.j.files.length === 2 && lst.j.files[0].id === pdfUp.j.id && !("file_data" in lst.j.files[0]) && lst.j.canUpload === true && lst.j.files.every((f: any) => f.can_remove === true), JSON.stringify(lst.j).slice(0, 300));
  const got = await dl(OWNER, fileId);
  check("5h. download gives the same bytes as a CSV, never sniffed", got.s === 200 && got.buf.equals(CSV.bytes) && got.ct.startsWith("text/csv") && got.nosniff === "nosniff", `${got.s} ${got.ct}`);
  check("5i. one audit row for the upload and one for the download", audits("lab_shared_file", fileId).filter((a: any) => a.action === "create").length === 1 && audits("lab_shared_file", fileId).filter((a: any) => a.action === "download").length === 1);

  // 6. who may do what
  const STAFFL = await login("staffl", "Sam Stafflead"); member(L, STAFFL); seat(OWNER.id, STAFFL, L, { type: "staff_portal", perms: {} });
  const VIEWL = await login("viewl", "Val Viewlead"); member(L, VIEWL); seat(OWNER.id, VIEWL, L, { type: "view_only", perms: { mode: "view_all" } });
  sqlite.prepare("UPDATE labs SET vls_support_access = 1 WHERE id = ?").run(L);
  const sUp = await send(STAFFL, CSV, "true", "from the staff seat");
  const sId = Number(sUp.j?.id);
  check("6a. a Staff seat uploads and downloads", sUp.s === 201 && (await dl(STAFFL, fileId)).s === 200, sUp.text);
  const sList = await call(STAFFL, "GET", `/api/labs/${L}/shared-files`);
  check("6b. and may remove only its own", sList.j.files.find((f: any) => f.id === sId)?.can_remove === true && sList.j.files.find((f: any) => f.id === fileId)?.can_remove === false);
  const sRemoveOther = await call(STAFFL, "POST", `/api/labs/${L}/shared-files/${fileId}/remove`, { reason: "not mine" });
  check("6c. removing the owner's file is refused", sRemoveOther.s === 403 && sRemoveOther.j?.code === "NOT_YOUR_FILE", sRemoveOther.text);
  const vUp = await send(VIEWL, CSV);
  check("6d. a view-only seat doesn't upload, but reads and downloads", vUp.s === 403 && (vUp.j?.code === "VIEW_ONLY" || vUp.j?.error === "view_only_seat") && (await call(VIEWL, "GET", `/api/labs/${L}/shared-files`)).s === 200 && (await dl(VIEWL, fileId)).s === 200, vUp.text);
  const supList = await call(SUPPORT, "GET", `/api/labs/${L}/shared-files`);
  const supUp = await send(SUPPORT, CSV);
  const supRm = await call(SUPPORT, "POST", `/api/labs/${L}/shared-files/${fileId}/remove`, { reason: "support" });
  check("6e. Veritas support reads and downloads but doesn't upload or remove", supList.s === 200 && supList.j.canUpload === false && (await dl(SUPPORT, fileId)).s === 200 && supUp.s === 403 && supUp.j?.code === "VLS_SUPPORT_READ_ONLY" && supRm.s === 403, `${supList.s} ${supUp.text} ${supRm.text}`);
  const noReason = await call(OWNER, "POST", `/api/labs/${L}/shared-files/${sId}/remove`, { reason: "  " });
  check("6f. a removal needs a reason", noReason.s === 400 && noReason.j?.code === "REASON_REQUIRED", noReason.text);
  const rm = await call(OWNER, "POST", `/api/labs/${L}/shared-files/${sId}/remove`, { reason: "Uploaded twice" });
  const rmRow = one("SELECT * FROM lab_shared_files WHERE id = ?", sId);
  check("6g. the owner removes anyone's: the row stays with who, when and why, the bytes go", rm.s === 200 && rmRow.removed_at && rmRow.file_data == null && rmRow.removal_reason === "Uploaded twice" && rmRow.removed_by_user_id === OWNER.id, rm.text);
  check("6h. a removed file's download is 410, and one audit row records the removal", (await dl(OWNER, sId)).s === 410 && audits("lab_shared_file", sId).filter((a: any) => a.action === "update").length === 1);
  const again2 = await call(OWNER, "POST", `/api/labs/${L}/shared-files/${sId}/remove`, { reason: "again" });
  check("6i. a second removal is refused", again2.s === 409 && again2.j?.code === "ALREADY_REMOVED");

  // 7. only in a leadership location; export and purge
  const inLab = await call(OWNER, "GET", `/api/labs/${A}/shared-files`);
  check("7a. a laboratory has no shared files (404)", inLab.s === 404 && inLab.j?.code === "NOT_LEADERSHIP_LOCATION", `${inLab.s}`);
  const upInLab = await send(OWNER, CSV, "true", undefined, B);
  check("7b. and takes no upload", upInLab.s === 404, upInLab.text);
  check("7c. the table is in the records export, by lab, and has a purge rule", (EXPORT_TABLES as any).lab_shared_files?.scope?.kind === "lab" && !!purgeRule("lab_shared_files"));

  // 8. the type, from the bytes
  const fmt = (b: Buffer | number[], n: string) => sharedFileFormat(Buffer.isBuffer(b) ? b : Buffer.from(b), n)?.format ?? null;
  const zip = (inner: string) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(inner)]);
  const cases: Array<[string, string | null, string | null]> = [
    ["pdf", fmt(PDF.bytes, "a.pdf"), "pdf"], ["png", fmt([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1], "a.png"), "png"], ["jpg", fmt([0xff, 0xd8, 0xff, 0xe0], "a.jpg"), "jpg"],
    ["docx", fmt(zip("word/document.xml"), "a.docx"), "docx"], ["xlsx", fmt(zip("xl/workbook.xml"), "a.xlsx"), "xlsx"], ["zip", fmt(zip("export/file.csv"), "all.zip"), "zip"],
    ["xls", fmt([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0], "a.xls"), "xls"], ["ole not xls", fmt([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0], "a.doc"), null],
    ["csv", fmt(CSV.bytes, "a.csv"), "csv"], ["txt", fmt(Buffer.from("plain"), "a.txt"), "txt"], ["tsv", fmt(Buffer.from("a\tb"), "a.tsv"), "tsv"],
    ["html named csv", fmt(HTMLCSV.bytes, "a.csv"), null], ["svg named txt", fmt(Buffer.from("<svg onload=x>"), "a.txt"), null], ["html", fmt(Buffer.from("<p>x</p>"), "a.html"), null],
    ["zero byte csv", fmt(Buffer.from([0x41, 0x00, 0x42]), "a.csv"), null], ["js", fmt(Buffer.from("alert(1)"), "a.js"), null], ["exe", fmt(EXE.bytes, "a.exe"), null],
  ];
  const wrong = cases.filter(([, got, want]) => got !== want);
  check("8. each file's type comes from its bytes", wrong.length === 0, JSON.stringify(wrong));

  w.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
