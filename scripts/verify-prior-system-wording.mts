// scripts/verify-prior-system-wording.mts
//
// Receipt for the prior system's name per organization (Michael 2026-12-30: "adds a Lifepoint organization setting so Lifepoint's
// labs read the proposed wording on every screen and printout. Every other lab keeps "PolicyStat"."). The shared wording functions
// in both states: the setting off (NULL, every other organization and a lab with none) gives today's text exactly; on, a PolicyStat
// record gives the approved wording; a MediaLab record reads the same either way. Pure functions, no database, no customer file.
// Run: npx tsx scripts/verify-prior-system-wording.mts

import {
  carriedOverNotice, hidesPriorSystemName, isPolicyStatSource, monthOnlyDate, monthOnlyWords, POLICYSTAT_LOAD_SUMMARY, PRIOR_SYSTEM_EXPORT_LOAD_WORDS,
  PRIOR_SYSTEM_TOKEN, PRIOR_SYSTEM_WORDS, shownChangeSummary, shownPriorSystem, shownPriorText, shownPriorValue,
} from "../shared/policyCarriedOver";
import {
  isUnstatedVersion, isUnstatedVersionLabel, nextVersionParts, shownVersionLabel, UNSTATED_VERSION_LABEL, UNSTATED_VERSION_LABEL_CARRIED, versionLabel, vLabel,
} from "../shared/policyVersion";
import { priorHiddenMark, shownAuditDetails } from "../server/priorSystemName";
import { priorHow } from "../server/policyPriorSignature";
import { buildSignatureReportRows } from "../server/policySignatureReport";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
};
const eq = (name: string, got: unknown, want: unknown) => check(name, got === want, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// The exact strings Michael approved (the brief's left and right columns).
const NOTICE_TODAY = "History carried over from the prior system (PolicyStat), with its original dates. The people in the document's own Approval Signatures table approved it in PolicyStat, not in VeritaAssure®.";
const NOTICE_HIDDEN = "History carried over from the prior system, with its original dates. The people in the document's own Approval Signatures table approved it in the prior system, not in VeritaAssure®.";
const MEDIALAB_NOTICE = "History carried over from the prior system (MediaLab), with its original dates. The people on the signature face page approved and reviewed this document in MediaLab, not in VeritaAssure®.";

// ── 1. The carried-over notice ──
eq("1a. off: the PolicyStat notice is today's, word for word", carriedOverNotice("PolicyStat", true), NOTICE_TODAY);
eq("1b. off, explicitly false: the same", carriedOverNotice("PolicyStat", true, false), NOTICE_TODAY);
eq("1c. on: the PolicyStat notice is the approved wording", carriedOverNotice("PolicyStat", true, true), NOTICE_HIDDEN);
eq("1d. on: a MediaLab record's notice is unchanged", carriedOverNotice("MediaLab", false, true), MEDIALAB_NOTICE);
eq("1e. off: a MediaLab record's notice is unchanged", carriedOverNotice("MediaLab"), MEDIALAB_NOTICE);
check("1f. on: no PolicyStat and no doubled name in the notice", !NOTICE_HIDDEN.includes("PolicyStat") && !carriedOverNotice("PolicyStat", true, true).includes("(the prior system)"));
check("1g. on, face-page form (not used by PolicyStat, kept consistent): no PolicyStat", !carriedOverNotice("PolicyStat", false, true).includes("PolicyStat") && carriedOverNotice("PolicyStat", false, true).includes("in the prior system, not in VeritaAssure®"));

// ── 2. Month-only dates ──
eq("2a. off: 05/2024 (month only, from PolicyStat)", monthOnlyDate("2024-05-01", "PolicyStat"), "05/2024 (month only, from PolicyStat)");
eq("2b. on: 05/2024 (month only, from the prior system)", monthOnlyDate("2024-05-01", "PolicyStat", true), "05/2024 (month only, from the prior system)");
eq("2c. on: a MediaLab name stays named", monthOnlyDate("2024-05-01", "MediaLab", true), "05/2024 (month only, from MediaLab)");
eq("2d. on: the words alone", monthOnlyWords("PolicyStat", true), "month only, from the prior system");
eq("2e. not a date: null in both states", monthOnlyDate("05/2024", "PolicyStat", true), null);

// ── 3. The version ──
const unstated = { version_number: 1, version_major: 0, version_minor: 0 };
const stated = { version_number: 3, version_major: 2, version_minor: 1 };
const legacy = { version_number: 2 };
eq("3a. off: No version (PolicyStat import)", versionLabel(unstated), UNSTATED_VERSION_LABEL);
eq("3b. on: No version (carried over)", versionLabel(unstated, true), "No version (carried over)");
eq("3c. the constant is the approved text", UNSTATED_VERSION_LABEL_CARRIED, "No version (carried over)");
eq("3d. on: a real version still reads 2.1", versionLabel(stated, true), "2.1");
eq("3e. on: a version from before major.minor still reads 2.0", versionLabel(legacy, true), "2.0");
eq("3f. vLabel: the carried label prints alone, no v", vLabel(UNSTATED_VERSION_LABEL_CARRIED), "No version (carried over)");
eq("3g. vLabel: the PolicyStat label prints alone, as before", vLabel(UNSTATED_VERSION_LABEL), UNSTATED_VERSION_LABEL);
eq("3h. vLabel: a real label gets its v", vLabel("2.1"), "v2.1");
check("3i. both unstated labels are unstated; a number is not", isUnstatedVersionLabel(UNSTATED_VERSION_LABEL) && isUnstatedVersionLabel(UNSTATED_VERSION_LABEL_CARRIED) && !isUnstatedVersionLabel("1.0") && !isUnstatedVersionLabel(null));
check("3j. never v1.0: the hidden label is not a number", !/^\d+\.\d+$/.test(String(versionLabel(unstated, true))) && versionLabel(unstated, true) !== "1.0");
check("3k. the version stays stored as major 0 (read as unstated), and the first VeritaDC version is still 1.0", isUnstatedVersion(unstated) && JSON.stringify(nextVersionParts([unstated], true)) === '{"major":1,"minor":0}');
eq("3l. a stored label reads as the lab reads it (on)", shownVersionLabel(UNSTATED_VERSION_LABEL, true), UNSTATED_VERSION_LABEL_CARRIED);
eq("3m. a stored label is unchanged (off)", shownVersionLabel(UNSTATED_VERSION_LABEL, false), UNSTATED_VERSION_LABEL);
eq("3n. a stored real label is unchanged (on)", shownVersionLabel("2.1", true), "2.1");

// ── 4. The name elsewhere: who is hidden, and the words ──
check("4a. PolicyStat is a PolicyStat source, case and spaces aside; MediaLab is not", isPolicyStatSource("PolicyStat") && isPolicyStatSource(" policystat ") && !isPolicyStatSource("MediaLab") && !isPolicyStatSource(null));
check("4b. hidden only with the setting AND a PolicyStat record", hidesPriorSystemName("PolicyStat", true) && !hidesPriorSystemName("PolicyStat", false) && !hidesPriorSystemName("PolicyStat", null) && !hidesPriorSystemName("MediaLab", true));
eq("4c. shownPriorSystem on", shownPriorSystem("PolicyStat", true), PRIOR_SYSTEM_WORDS);
eq("4d. shownPriorSystem off", shownPriorSystem("PolicyStat", false), "PolicyStat");
eq("4e. shownPriorSystem MediaLab on", shownPriorSystem("MediaLab", true), "MediaLab");
eq("4f. the stored load summary, as stored", POLICYSTAT_LOAD_SUMMARY, "Carried over from PolicyStat, which gives no version number");
eq("4g. change summary on", shownChangeSummary(POLICYSTAT_LOAD_SUMMARY, true), "Carried over from the prior system, which gives no version number");
eq("4h. change summary off", shownChangeSummary(POLICYSTAT_LOAD_SUMMARY, false), POLICYSTAT_LOAD_SUMMARY);
eq("4i. a MediaLab change summary on, unchanged", shownChangeSummary("Carried over from MediaLab, version 2.1", true), "Carried over from MediaLab, version 2.1");
eq("4j. priorHow on", priorHow("PolicyStat", true), "Carried over from the prior system");
eq("4k. priorHow off", priorHow("PolicyStat"), "Carried over from PolicyStat");
eq("4l. priorHow MediaLab on", priorHow("MediaLab", true), "Carried over from MediaLab");
eq("4m. the server's mark: PolicyStat on", JSON.stringify(priorHiddenMark("PolicyStat", true)), '{"prior_system_hidden":true}');
eq("4n. the server's mark: off, and MediaLab on, add no key", JSON.stringify([priorHiddenMark("PolicyStat", false), priorHiddenMark("MediaLab", true), priorHiddenMark(undefined, true)]), "[{},{},{}]");
const audit = { loaded_by: "Made Up Loader", source_system: "PolicyStat", source_version: null, version: UNSTATED_VERSION_LABEL, corrects_version_label: UNSTATED_VERSION_LABEL };
const shownAudit = shownAuditDetails(audit, true) as any;
check("4o. audit details on: the prior system, the carried label; the row itself untouched", shownAudit.source_system === PRIOR_SYSTEM_WORDS && shownAudit.version === UNSTATED_VERSION_LABEL_CARRIED && shownAudit.corrects_version_label === UNSTATED_VERSION_LABEL_CARRIED && audit.source_system === "PolicyStat", JSON.stringify(shownAudit));
check("4p. audit details off, and a MediaLab row on: as they are", shownAuditDetails(audit, false) === audit && JSON.stringify(shownAuditDetails({ source_system: "MediaLab", version: "2.1" }, true)) === '{"source_system":"MediaLab","version":"2.1"}');

// ── 5. The signature report's rows (server/policySignatureReport.ts) ──
const prior = (system: string) => ({ source_system: system, source_name: "Made Up Person", source_version: "1.0", signed_on: "2024-05-01", staff_employee_id: 1 });
const offRow = buildSignatureReportRows({ attestations: [], staffSignatures: [], priorSignatures: [prior("PolicyStat")] })[0];
const onRow = buildSignatureReportRows({ attestations: [], staffSignatures: [], priorSignatures: [prior("PolicyStat")], hidePriorName: true })[0];
const mlRow = buildSignatureReportRows({ attestations: [], staffSignatures: [], priorSignatures: [prior("MediaLab")], hidePriorName: true })[0];
check("5a. off: the row names PolicyStat as before", offRow.kind === "Carried over from PolicyStat" && offRow.note === "Signed version 1.0 in PolicyStat, the prior system, not in VeritaAssure.", JSON.stringify(offRow));
check("5b. on: the row reads the prior system, once", onRow.kind === "Carried over from the prior system" && onRow.note === "Signed version 1.0 in the prior system, not in VeritaAssure.", JSON.stringify(onRow));
check("5c. on: a MediaLab row is unchanged", mlRow.kind === "Carried over from MediaLab" && mlRow.note === "Signed version 1.0 in MediaLab, the prior system, not in VeritaAssure.", JSON.stringify(mlRow));

// ── 7. Text the load stored (REQ-209, 2026-12-31): one rule, shownPriorText, and shownPriorValue for a whole stored value ──
// Made-up values in the shape the PolicyStat load stores them (no customer's batch, lab or document).
const LOADED_BY = "Veritas Lab Services (PolicyStat export load)";
const CORRECTED_BY = "Veritas Lab Services (PolicyStat load correction)";
const BATCH = "policystat-900-2027-01-02";
eq("7a. on: loaded_by reads \"Veritas Lab Services (prior system export load)\"", shownPriorText(LOADED_BY, "PolicyStat", true), "Veritas Lab Services (prior system export load)");
eq("7b. off: loaded_by as stored", shownPriorText(LOADED_BY, "PolicyStat", false), LOADED_BY);
eq("7c. setting NULL or not given: as stored", JSON.stringify([shownPriorText(LOADED_BY, "PolicyStat", null), shownPriorText(LOADED_BY, "PolicyStat", undefined)]), JSON.stringify([LOADED_BY, LOADED_BY]));
eq("7d. on, a MediaLab record: as stored, even when its text names PolicyStat", shownPriorText(LOADED_BY, "MediaLab", true), LOADED_BY);
const CORRECTED_BY_HIDDEN = "Veritas Lab Services (prior system load correction)";
const BATCH_HIDDEN = "prior-system-900-2027-01-02";
eq("7e. on: PolicyStat before \"load\" reads \"prior system\", no \"the\" (the correction's corrected_by)", shownPriorText(CORRECTED_BY, "PolicyStat", true), CORRECTED_BY_HIDDEN);
eq("7f. on: the batch label's \"policystat-\" token reads \"prior-system-\"", shownPriorText(BATCH, "PolicyStat", true), BATCH_HIDDEN);
eq("7f2. on: the token in capitals, and inside a longer text", shownPriorText("PolicyStat-101-2026-12-28; batch policystat-7-x", "PolicyStat", true), "prior-system-101-2026-12-28; batch prior-system-7-x");
eq("7f3. on: source_kind's bare token \"policystat\" reads \"prior-system\"", shownPriorText("policystat", "PolicyStat", true), PRIOR_SYSTEM_TOKEN);
eq("7f4. on: the name \"PolicyStat\" alone is the name, not a token: \"the prior system\"", shownPriorText("PolicyStat", "PolicyStat", true), PRIOR_SYSTEM_WORDS);
eq("7f5. on: any \"PolicyStat load\", with or without a space in the name: \"prior system load\"", shownPriorText("PolicyStat load; Policy Stat load notes; POLICYSTAT LOAD", "PolicyStat", true), "prior system load; prior system load notes; prior system LOAD");
eq("7f6. on: PolicyStat before another word still reads \"the prior system\"", shownPriorText("Approved in PolicyStat; PolicyStat loader", "PolicyStat", true), "Approved in the prior system; the prior system loader");
eq("7f7. off: every one of those as stored", shownPriorText("PolicyStat-101-2026-12-28 policystat PolicyStat load", "PolicyStat", false), "PolicyStat-101-2026-12-28 policystat PolicyStat load");
eq("7g. on: \"Policy Stat\" with a space, and capitals", shownPriorText("Policy Stat export load; POLICYSTAT; Policy stat", " policystat ", true), "prior system export load; the prior system; the prior system");
eq("7h. on: the stored unstated label reads \"No version (carried over)\", never \"(the prior system import)\"", shownPriorText(`Corrects ${UNSTATED_VERSION_LABEL}`, "PolicyStat", true), `Corrects ${UNSTATED_VERSION_LABEL_CARRIED}`);
eq("7i. on: the load's change summary reads as shownChangeSummary does", shownPriorText(POLICYSTAT_LOAD_SUMMARY, "PolicyStat", true), shownChangeSummary(POLICYSTAT_LOAD_SUMMARY, true));
eq("7j. on: text with no PolicyStat is unchanged", shownPriorText("Made Up Loader", "PolicyStat", true), "Made Up Loader");
check("7k. on: null, undefined and numbers come back as they are", shownPriorText(null, "PolicyStat", true) === null && shownPriorText(undefined, "PolicyStat", true) === undefined && shownPriorText(3, "PolicyStat", true) === 3);
const twice = shownPriorText(shownPriorText(LOADED_BY, "PolicyStat", true), "PolicyStat", true);
eq("7l. worded twice reads the same as once", twice, "Veritas Lab Services (prior system export load)");
const stored = { loaded_by: LOADED_BY, source_system: "PolicyStat", source_version: null, batch: BATCH, source_kind: "policystat", file_size_bytes: 1234, signatures_in_document: true, nested: { before: { title: "Made-up Title" }, list: ["policystat", 2] } };
const storedCopy = JSON.stringify(stored);
const shownValue = shownPriorValue(stored, "PolicyStat", true) as any;
check("7m. shownPriorValue on: every text worded, keys and numbers kept, nested lists too", shownValue.loaded_by === "Veritas Lab Services (prior system export load)" && shownValue.source_system === PRIOR_SYSTEM_WORDS && shownValue.batch === BATCH_HIDDEN && shownValue.source_kind === PRIOR_SYSTEM_TOKEN && shownValue.file_size_bytes === 1234 && shownValue.signatures_in_document === true && shownValue.source_version === null && shownValue.nested.list[0] === PRIOR_SYSTEM_TOKEN && shownValue.nested.list[1] === 2 && JSON.stringify(Object.keys(shownValue)) === JSON.stringify(Object.keys(stored)), JSON.stringify(shownValue));
check("7n. shownPriorValue: the stored value is never changed, and an untouched branch is the same object", JSON.stringify(stored) === storedCopy && shownValue.nested.before === stored.nested.before);
check("7o. shownPriorValue off, and on for a MediaLab record: the same object back", shownPriorValue(stored, "PolicyStat", false) === stored && shownPriorValue(stored, "MediaLab", true) === stored);
check("7p. shownPriorValue on, nothing to word: the same object back", (() => { const v = { a: "Made Up", b: [1, "x"] }; return shownPriorValue(v, "PolicyStat", true) === v; })());
check("7q. on: no PolicyStat left anywhere in the worded value", !/policy\s?stat/i.test(JSON.stringify(shownValue)), JSON.stringify(shownValue));
// The audit trail (server/priorSystemName.ts shownAuditDetails with the document's source and the row's action).
const loadRow = { loaded_by: LOADED_BY, source_system: "PolicyStat", source_version: null, batch: BATCH, source_kind: "policystat" };
const loadShown = shownAuditDetails(loadRow, true, { sourceSystem: "PolicyStat", action: "carried_over" }) as any;
check("7r. trail on, the load's carried_over row: loaded_by, source_system, batch, source_kind worded", loadShown.loaded_by === "Veritas Lab Services (prior system export load)" && loadShown.source_system === PRIOR_SYSTEM_WORDS && loadShown.batch === BATCH_HIDDEN && loadShown.source_kind === PRIOR_SYSTEM_TOKEN && !/policy\s?stat/i.test(JSON.stringify(loadShown)), JSON.stringify(loadShown));
const corrShown = shownAuditDetails({ corrected_by: CORRECTED_BY, go: "made-up go", batch: BATCH, before: { approval_rows: 2 }, after: { approval_rows: 3 } }, true, { sourceSystem: "PolicyStat", action: "carried_corrected" }) as any;
check("7s. trail on, the correction's row: corrected_by and batch worded, counts kept", corrShown.corrected_by === CORRECTED_BY_HIDDEN && corrShown.batch === BATCH_HIDDEN && corrShown.after.approval_rows === 3, JSON.stringify(corrShown));
const sigShown = shownAuditDetails({ loaded_by: LOADED_BY, source_system: "PolicyStat", rows: 4, batch: BATCH, emails_sent: 0 }, true, { sourceSystem: "PolicyStat", action: "prior_signatures_carried_over" }) as any;
check("7t. trail on, a prior-signature load row: worded", sigShown.loaded_by === "Veritas Lab Services (prior system export load)" && sigShown.batch === BATCH_HIDDEN && sigShown.rows === 4, JSON.stringify(sigShown));
check("7u. trail off: the load row is the same object, as stored", shownAuditDetails(loadRow, false, { sourceSystem: "PolicyStat", action: "carried_over" }) === loadRow);
const mlRowShown = shownAuditDetails({ loaded_by: LOADED_BY, source_system: "MediaLab", batch: BATCH }, true, { sourceSystem: "MediaLab", action: "carried_over" }) as any;
check("7v. trail on, a MediaLab record's load row: as stored", mlRowShown.loaded_by === LOADED_BY && mlRowShown.batch === BATCH && mlRowShown.source_system === "MediaLab", JSON.stringify(mlRowShown));
const typed = { change_summary: "Made-up note naming PolicyStat", version: UNSTATED_VERSION_LABEL };
const typedShown = shownAuditDetails(typed, true, { sourceSystem: "PolicyStat", action: "new_version" }) as any;
check("7w. trail on, a row a person's action wrote: their words as typed, only the version label mapped (as before)", typedShown.change_summary === typed.change_summary && typedShown.version === UNSTATED_VERSION_LABEL_CARRIED, JSON.stringify(typedShown));
check("7x. trail on, no record given (callers from before): the load row's source_system and labels only, as before", (shownAuditDetails(loadRow, true) as any).loaded_by === LOADED_BY && (shownAuditDetails(loadRow, true) as any).source_system === PRIOR_SYSTEM_WORDS);

// ── 6. No em dash in any new customer-facing string ──
const shown = [NOTICE_HIDDEN, carriedOverNotice("PolicyStat", false, true), monthOnlyDate("2024-05-01", "PolicyStat", true), UNSTATED_VERSION_LABEL_CARRIED, shownChangeSummary(POLICYSTAT_LOAD_SUMMARY, true), priorHow("PolicyStat", true), onRow.kind, onRow.note,
  shownPriorText(LOADED_BY, "PolicyStat", true), shownPriorText(CORRECTED_BY, "PolicyStat", true), shownPriorText(BATCH, "PolicyStat", true), PRIOR_SYSTEM_EXPORT_LOAD_WORDS];
check("6a. no em dash", shown.every((s) => !String(s).includes("\u2014")));

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
