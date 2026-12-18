// tests/integration/nys-cq.test.ts
//
// NYS CLEP PR 3 (Michael 2026-12-17, Q59 = 1): certificates of qualification under 10 NYCRR Subpart 58-6 on VeritaStaff
// (server/nysCq.ts, shared/nysCq.ts). Checks:
//   1. A CLIA laboratory: every route answers 404 NOT_NYS_LAB and writes nothing; the permit-category column is blank on every lab.
//   2. A NYS-CLEP laboratory with nothing entered: no certificates, no permit categories, no coverage, the 58-6.2(e) transition
//      notice while the lab's today is before January 1, 2027.
//   3. What a certificate must carry: a person on this lab's roster, a type, the expiration date, categories on a technical director
//      certificate only and only the 26 of 58-6.4(f), an issue date before expiration, no patient information.
//   4. Status and renewal deadline on the lab's today: 60 days for a laboratory director, 45 for a technical director.
//   5. Who: the owner, an admin and an editor add; a view-only seat, a Staff login and another customer can't; a Staff login
//      reads only their own certificates and no coverage.
//   6. Permit categories and coverage: kept in the regulation's order, an expired certificate covers nothing, an unknown
//      category is refused, an empty list clears them.
//   7. A change and a removal: audited with before and after; a removed certificate stays on file and leaves the list.
//   8. Another lab of the same owner can't reach this lab's certificate by id.
//   9. Back to CLIA: 404 again, and nothing on file was deleted.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only). Run: npm run test:nys-cq
import { inspectionWorld } from "./inspectionFixture";
import { addDays } from "../../shared/nysCq";

async function main() {
  const w = await inspectionWorld("nyscq");
  const { A, B, call, check, sqlite, roster, one, all, audits, seed, staffEmp } = w;
  const { OWNER, OTHER, EDITOR, VIEWER, STAFF, ADMIN_A } = w;
  const regime = (lab: number, r: string) => sqlite.prepare("UPDATE labs SET primary_regime = ? WHERE id = ?").run(r, lab);
  const url = (lab: number, rest = "") => `/api/labs/${lab}/nys-cq${rest}`;
  const certCount = () => Number(one("SELECT COUNT(*) AS n FROM nys_cq_certificates").n);

  const ld = roster("Lena", "Director");
  const td1 = roster("Theo", "Chemist");
  const td2 = roster("Tara", "Banker");
  const staffLabB = seed("staff_labs", { user_id: OWNER.id, tier2_lab_id: B, lab_name: "Made-up Lab B" });
  const inB = seed("staff_employees", { user_id: OWNER.id, lab_id: staffLabB, tier2_lab_id: B, first_name: "Bea", last_name: "Elsewhere", status: "active" });

  // ── 1. A CLIA laboratory ──────────────────────────────────────────────────────────────────────────────────────────────
  regime(A, "CLIA");
  const g1 = await call(OWNER, "GET", url(A));
  const p1 = await call(OWNER, "POST", url(A, "/certificates"), { staff_employee_id: ld, cq_type: "LD", expiration_date: "2028-01-31" });
  const c1 = await call(OWNER, "PUT", url(A, "/permit-categories"), { categories: ["15"] });
  check("1a. CLIA lab: the panel's read answers 404 NOT_NYS_LAB", g1.s === 404 && g1.j?.code === "NOT_NYS_LAB", `${g1.s} ${JSON.stringify(g1.j)}`);
  check("1b. CLIA lab: adding a certificate and entering permit categories answer 404 and write nothing", p1.s === 404 && c1.s === 404 && certCount() === 0
    && one("SELECT nys_permit_categories AS c FROM labs WHERE id = ?", A).c == null, `${p1.s} ${c1.s}`);
  check("1c. the permit-category column is blank on every lab (never defaulted)", all("SELECT nys_permit_categories AS c FROM labs").every((r) => r.c == null));

  // ── 2. A NYS-CLEP laboratory with nothing entered ─────────────────────────────────────────────────────────────────────
  regime(A, "NYS-CLEP");
  const g2 = await call(OWNER, "GET", url(A));
  const today: string = g2.j?.today;
  check("2a. NYS lab: 200 with no certificates, no permit categories and no coverage", g2.s === 200 && Array.isArray(g2.j.certificates) && g2.j.certificates.length === 0
    && g2.j.permitCategories === null && g2.j.coverage === null && g2.j.ownOnly === false, `${g2.s} ${JSON.stringify(g2.j)}`);
  check("2b. the 58-6.2(e) transition shows exactly while the lab's today is before January 1, 2027",
    /^\d{4}-\d{2}-\d{2}$/.test(today) && g2.j.transition.open === (today < "2027-01-01") && g2.j.transition.ends === "2027-01-01" && /58-6\.2\(e\)/.test(g2.j.transition.text), JSON.stringify(g2.j.transition));

  // ── 3. What a certificate must carry ──────────────────────────────────────────────────────────────────────────────────
  const exp = (days: number) => addDays(today, days);
  const post = (who: any, body: any) => call(who, "POST", url(A, "/certificates"), body);
  const refused = async (name: string, body: any, code: string, status = 400) => {
    const r = await post(OWNER, body);
    check(name, r.s === status && r.j?.code === code, `${r.s} ${JSON.stringify(r.j)}`);
  };
  await refused("3a. no person: 400 EMPLOYEE_REQUIRED", { cq_type: "LD", expiration_date: exp(400) }, "EMPLOYEE_REQUIRED");
  await refused("3b. no type: 400 BAD_CQ_TYPE", { staff_employee_id: ld, cq_type: "AD", expiration_date: exp(400) }, "BAD_CQ_TYPE");
  await refused("3c. no expiration date: 400 EXPIRATION_REQUIRED", { staff_employee_id: ld, cq_type: "LD" }, "EXPIRATION_REQUIRED");
  await refused("3d. an impossible date: 400 EXPIRATION_REQUIRED", { staff_employee_id: ld, cq_type: "LD", expiration_date: "2027-02-30" }, "EXPIRATION_REQUIRED");
  await refused("3e. issued on or after expiration: 400 BAD_DATES", { staff_employee_id: ld, cq_type: "LD", issued_date: exp(400), expiration_date: exp(400) }, "BAD_DATES");
  await refused("3f. a technical director certificate with no category: 400 CATEGORY_REQUIRED", { staff_employee_id: td1, cq_type: "TD", expiration_date: exp(400) }, "CATEGORY_REQUIRED");
  await refused("3g. a laboratory director certificate with a category: 400 LD_NO_CATEGORIES", { staff_employee_id: ld, cq_type: "LD", expiration_date: exp(400), categories: ["15"] }, "LD_NO_CATEGORIES");
  await refused("3h. a category that isn't one of the 26: 400 BAD_CATEGORY", { staff_employee_id: td1, cq_type: "TD", expiration_date: exp(400), categories: ["15", "27"] }, "BAD_CATEGORY");
  await refused("3i. a person on another lab's roster: 404 EMPLOYEE_NOT_IN_LAB", { staff_employee_id: inB, cq_type: "LD", expiration_date: exp(400) }, "EMPLOYEE_NOT_IN_LAB", 404);
  await refused("3j. patient information in the notes: 400 PHI_REFUSED", { staff_employee_id: ld, cq_type: "LD", expiration_date: exp(400), notes: "MRN 12345678" }, "PHI_REFUSED");
  check("3k. nothing refused was stored", certCount() === 0, String(certCount()));

  // ── 4. Status and renewal deadline ────────────────────────────────────────────────────────────────────────────────────
  const rLd = await post(OWNER, { staff_employee_id: ld, cq_type: "LD", certificate_number: "MADE-UP-LD-1", issued_date: exp(-300), expiration_date: exp(400) });
  const rTd1 = await post(OWNER, { staff_employee_id: td1, cq_type: "TD", expiration_date: exp(100), categories: ["15", "6"] });
  const rTd2 = await post(OWNER, { staff_employee_id: td2, cq_type: "TD", expiration_date: exp(-1), categories: ["20"] });
  const rLate = await post(ADMIN_A, { staff_employee_id: td2, cq_type: "TD", expiration_date: exp(30), categories: ["25"] });
  check("4a. the owner and an admin add certificates (201)", [rLd, rTd1, rTd2, rLate].every((r) => r.s === 201), [rLd, rTd1, rTd2, rLate].map((r) => `${r.s} ${r.j?.code ?? ""}`).join(", "));
  check("4b. laboratory director: renewal deadline 60 days before expiration, Current with it more than 90 days off",
    rLd.j?.renewal_deadline === exp(340) && rLd.j?.status === "current" && rLd.j?.renewal_citation === "10 NYCRR 58-6.2(c)" && rLd.j?.categories?.length === 0, JSON.stringify(rLd.j));
  check("4c. technical director: renewal deadline 45 days before expiration, Renewal due with it 55 days off; categories in the regulation's order",
    rTd1.j?.renewal_deadline === exp(55) && rTd1.j?.status === "renewal_due" && rTd1.j?.renewal_citation === "10 NYCRR 58-6.4(d)"
    && JSON.stringify(rTd1.j?.categories?.map((c: any) => c.key)) === '["6","15"]' && rTd1.j.categories[1].name === "Hematology", JSON.stringify(rTd1.j));
  check("4d. past its expiration date: Expired", rTd2.j?.status === "expired" && rTd2.j?.status_label === "Expired", JSON.stringify(rTd2.j));
  check("4e. inside the 45 days before expiration: Renewal deadline passed", rLate.j?.status === "renewal_deadline_passed" && rLate.j?.renewal_deadline === exp(-15), JSON.stringify(rLate.j));
  check("4f. each add wrote one audit row (veritastaff, nys_cq_certificate, create)", [rLd, rTd1, rTd2, rLate].every((r) => {
    const a = audits("nys_cq_certificate", r.j.id); return a.length === 1 && a[0].module === "veritastaff" && a[0].action === "create";
  }));

  // ── 5. Who ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const byViewer = await post(VIEWER, { staff_employee_id: ld, cq_type: "LD", expiration_date: exp(400) });
  const byStaff = await post(STAFF, { staff_employee_id: staffEmp, cq_type: "LD", expiration_date: exp(400) });
  const byOther = await call(OTHER, "GET", url(A));
  const byEditor = await post(EDITOR, { staff_employee_id: staffEmp, cq_type: "TD", expiration_date: exp(500), categories: ["11"] });
  check("5a. a view-only seat and a Staff login can't add (403); another customer can't read (403 or 404)",
    byViewer.s === 403 && byStaff.s === 403 && [403, 404].includes(byOther.s), `${byViewer.s} ${byStaff.s} ${byOther.s}`);
  check("5b. an editor with VeritaStaff edit adds (201)", byEditor.s === 201, `${byEditor.s} ${JSON.stringify(byEditor.j)}`);
  const viewerRead = await call(VIEWER, "GET", url(A));
  check("5c. a view-only seat reads every certificate", viewerRead.s === 200 && viewerRead.j.certificates.length === 5 && viewerRead.j.ownOnly === false, `${viewerRead.s} ${viewerRead.j?.certificates?.length}`);
  const staffRead = await call(STAFF, "GET", url(A));
  check("5d. a Staff login reads only their own certificate, with no permit categories or coverage",
    staffRead.s === 200 && staffRead.j.ownOnly === true && staffRead.j.certificates.length === 1 && staffRead.j.certificates[0].staff_employee_id === staffEmp
    && staffRead.j.permitCategories === null && staffRead.j.coverage === null, `${staffRead.s} ${JSON.stringify(staffRead.j)}`);

  // ── 6. Permit categories and coverage ─────────────────────────────────────────────────────────────────────────────────
  const badCat = await call(OWNER, "PUT", url(A, "/permit-categories"), { categories: ["15", "27"] });
  check("6a. an unknown category is refused and nothing stored", badCat.s === 400 && badCat.j?.code === "BAD_CATEGORY" && one("SELECT nys_permit_categories AS c FROM labs WHERE id = ?", A).c == null, `${badCat.s}`);
  const setCat = await call(OWNER, "PUT", url(A, "/permit-categories"), { categories: ["25", "15", "20", "6", "15"] });
  check("6b. stored in the regulation's order with no repeats", setCat.s === 200 && JSON.stringify(setCat.j.permitCategories) === '["6","15","20","25"]', JSON.stringify(setCat.j));
  const cov = (await call(OWNER, "GET", url(A))).j.coverage as any[];
  const covOf = (k: string) => cov.find((c) => c.key === k);
  check("6c. coverage: categories 6 and 15 held by the chemist's certificate (Renewal due)",
    covOf("6")?.holders.length === 1 && covOf("6").holders[0].staff_employee_id === td1 && covOf("6").holders[0].status === "renewal_due" && covOf("15")?.holders[0]?.employee_name === "Theo Chemist", JSON.stringify(cov));
  check("6d. coverage: an expired certificate covers nothing (20 is empty)", covOf("20")?.holders.length === 0, JSON.stringify(covOf("20")));
  check("6e. coverage: a certificate past its renewal deadline but not expired still counts (25)", covOf("25")?.holders.length === 1 && covOf("25").holders[0].status === "renewal_deadline_passed", JSON.stringify(covOf("25")));
  check("6f. coverage lists only the permit's categories (11, held by the editor's entry, isn't on the permit)", cov.length === 4 && !covOf("11"));
  const catAudit = audits("nys_permit_categories");
  check("6g. each permit-category change wrote an audit row with before and after", catAudit.length === 1 && JSON.parse(catAudit[0].after_json).categories.join(",") === "6,15,20,25" && JSON.parse(catAudit[0].before_json).categories === null, JSON.stringify(catAudit));
  const viewerCat = await call(VIEWER, "PUT", url(A, "/permit-categories"), { categories: ["1"] });
  check("6h. a view-only seat can't change the permit categories", viewerCat.s === 403, `${viewerCat.s}`);
  const clearCat = await call(OWNER, "PUT", url(A, "/permit-categories"), { categories: [] });
  const afterClear = (await call(OWNER, "GET", url(A))).j;
  check("6i. an empty list clears them: not entered, no coverage", clearCat.s === 200 && clearCat.j.permitCategories === null && afterClear.permitCategories === null && afterClear.coverage === null);
  await call(OWNER, "PUT", url(A, "/permit-categories"), { categories: ["6", "15", "20", "25"] });

  // ── 7. A change and a removal ─────────────────────────────────────────────────────────────────────────────────────────
  const renewed = await call(OWNER, "PUT", url(A, `/certificates/${rTd1.j.id}`), { expiration_date: exp(730), issued_date: today });
  check("7a. a renewal entered as a change: Current, categories kept", renewed.s === 200 && renewed.j.status === "current" && renewed.j.expiration_date === exp(730)
    && JSON.stringify(renewed.j.categories.map((c: any) => c.key)) === '["6","15"]', `${renewed.s} ${JSON.stringify(renewed.j)}`);
  const upd = audits("nys_cq_certificate", rTd1.j.id);
  check("7b. the change wrote an update audit row with the dates before and after", upd.length === 2 && upd[1].action === "update"
    && JSON.parse(upd[1].before_json).expiration_date === exp(100) && JSON.parse(upd[1].after_json).expiration_date === exp(730), JSON.stringify(upd.map((a) => a.action)));
  const badChange = await call(OWNER, "PUT", url(A, `/certificates/${rLd.j.id}`), { categories: ["15"] });
  check("7c. a change is checked as a whole (a laboratory director certificate can't gain a category)", badChange.s === 400 && badChange.j?.code === "LD_NO_CATEGORIES", `${badChange.s}`);
  const noReason = await call(OWNER, "POST", url(A, `/certificates/${rTd2.j.id}/remove`), { reason: "  " });
  check("7d. removing needs a reason", noReason.s === 400 && noReason.j?.code === "REASON_REQUIRED", `${noReason.s}`);
  const viewerRemove = await call(VIEWER, "POST", url(A, `/certificates/${rTd2.j.id}/remove`), { reason: "Made-up reason" });
  check("7e. a view-only seat can't remove", viewerRemove.s === 403, `${viewerRemove.s}`);
  const removed = await call(OWNER, "POST", url(A, `/certificates/${rTd2.j.id}/remove`), { reason: "Made-up: entered twice" });
  const kept = one("SELECT * FROM nys_cq_certificates WHERE id = ?", rTd2.j.id);
  const list7 = (await call(OWNER, "GET", url(A))).j.certificates as any[];
  check("7f. removed: the row stays with who, when and why, and leaves the list", removed.s === 200 && kept && kept.removed_at && kept.removed_by_user_id === OWNER.id
    && kept.removed_reason === "Made-up: entered twice" && !list7.some((c) => c.id === rTd2.j.id) && list7.length === 4, `${removed.s} ${JSON.stringify(kept)}`);
  const delAudit = audits("nys_cq_certificate", rTd2.j.id);
  check("7g. the removal wrote a delete audit row", delAudit.length === 2 && delAudit[1].action === "delete" && JSON.parse(delAudit[1].after_json).removed_reason === "Made-up: entered twice");
  const again = await call(OWNER, "POST", url(A, `/certificates/${rTd2.j.id}/remove`), { reason: "again" });
  const changeRemoved = await call(OWNER, "PUT", url(A, `/certificates/${rTd2.j.id}`), { notes: "x" });
  check("7h. a removed certificate can't be removed or changed again (404)", again.s === 404 && changeRemoved.s === 404, `${again.s} ${changeRemoved.s}`);

  // ── 8. Another lab of the same owner ──────────────────────────────────────────────────────────────────────────────────
  const fromB = await call(OWNER, "PUT", url(B, `/certificates/${rLd.j.id}`), { notes: "x" });
  check("8a. lab B (CLIA) can't reach lab A's certificate: 404 NOT_NYS_LAB", fromB.s === 404 && fromB.j?.code === "NOT_NYS_LAB", `${fromB.s} ${JSON.stringify(fromB.j)}`);
  regime(B, "NYS-CLEP");
  const fromB2 = await call(OWNER, "PUT", url(B, `/certificates/${rLd.j.id}`), { notes: "x" });
  const removeFromB = await call(OWNER, "POST", url(B, `/certificates/${rLd.j.id}/remove`), { reason: "x" });
  const listB = await call(OWNER, "GET", url(B));
  check("8b. lab B (NYS) can't change, remove or list lab A's certificate (404 NOT_FOUND, empty list)", fromB2.s === 404 && fromB2.j?.code === "NOT_FOUND" && removeFromB.s === 404
    && listB.s === 200 && listB.j.certificates.length === 0 && one("SELECT notes FROM nys_cq_certificates WHERE id = ?", rLd.j.id).notes == null, `${fromB2.s} ${removeFromB.s} ${listB.s}`);
  regime(B, "CLIA");

  // ── 9. Back to CLIA ───────────────────────────────────────────────────────────────────────────────────────────────────
  const before9 = certCount();
  regime(A, "CLIA");
  const g9 = await call(OWNER, "GET", url(A));
  check("9a. lab A back to CLIA: 404 NOT_NYS_LAB, and every certificate row is still on file", g9.s === 404 && g9.j?.code === "NOT_NYS_LAB" && certCount() === before9 && before9 === 5, `${g9.s} ${before9}`);

  w.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
