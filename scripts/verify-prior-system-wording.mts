// scripts/verify-prior-system-wording.mts
//
// Receipt for the prior system's name per organization (Michael 2026-12-30: "adds a Lifepoint organization setting so Lifepoint's
// labs read the proposed wording on every screen and printout. Every other lab keeps "PolicyStat"."). The shared wording functions
// in both states: the setting off (NULL, every other organization and a lab with none) gives today's text exactly; on, a PolicyStat
// record gives the approved wording; a MediaLab record reads the same either way. Pure functions, no database, no customer file.
// Run: npx tsx scripts/verify-prior-system-wording.mts

import {
  carriedOverNotice, hidesPriorSystemName, isPolicyStatSource, monthOnlyDate, monthOnlyWords, POLICYSTAT_LOAD_SUMMARY, PRIOR_SYSTEM_WORDS,
  shownChangeSummary, shownPriorSystem,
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

// ── 6. No em dash in any new customer-facing string ──
const shown = [NOTICE_HIDDEN, carriedOverNotice("PolicyStat", false, true), monthOnlyDate("2024-05-01", "PolicyStat", true), UNSTATED_VERSION_LABEL_CARRIED, shownChangeSummary(POLICYSTAT_LOAD_SUMMARY, true), priorHow("PolicyStat", true), onRow.kind, onRow.note];
check("6a. no em dash", shown.every((s) => !String(s).includes("\u2014")));

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
