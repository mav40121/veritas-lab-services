// scripts/verify-censored-outside-limit.mts
// Math receipt for M1 (Michael 2026-12-23, option 1; shared/censoredLimit.ts): a censored result whose bound can't fall within
// its level's limit fails that level whatever the censoring setting; one that could still be within follows the setting.
// Known inputs from Michael's two examples plus every edge of the rule. Run: npx tsx scripts/verify-censored-outside-limit.mts
import { levelAllowance, censoredCannotBeWithin, censoredReason, calVerCensoredFails, linearityCensoredFails, censoredFailSentence } from "../shared/censoredLimit";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`); if (!cond) failures++; };
const below = (v: number) => ({ censored: true, censor_direction: "below", censor_value: v });
const above = (v: number) => ({ censored: true, censor_direction: "above", censor_value: v });

// Michael's example 1: "<17" at expected 120 with ±4 mmol/L (units) -> limit 116 to 124.
const a1 = levelAllowance(120, 4, false, null);
check("1. units: ±4 mmol/L at 120 allows 4", a1 === 4);
check("1. \"<17\" at 120 can't be within 116 to 124", censoredCannotBeWithin(below(17), 120, a1) === true);
check("1. reason reads \"<17 cannot be within 116 to 124\"", censoredReason(below(17) as any, 120, a1) === "<17 cannot be within 116 to 124");
check("1. \"<116\" (bound on the low limit) can't be within", censoredCannotBeWithin(below(116), 120, a1) === true);
check("1. \"<117\" could be within (116 to 117): follows the setting", censoredCannotBeWithin(below(117), 120, a1) === false);
check("1. \">124\" (bound on the high limit) can't be within", censoredCannotBeWithin(above(124), 120, a1) === true);
check("1. \">123.9\" could be within: follows the setting", censoredCannotBeWithin(above(123.9), 120, a1) === false);

// Michael's example 2: ">500" at expected 300 with ±10% -> limit 270 to 330.
const a2 = levelAllowance(300, 0.1, true, null);
check("2. percent: ±10% at 300 allows 30", Math.abs(a2 - 30) < 1e-9);
check("2. \">500\" at 300 can't be within 270 to 330", censoredCannotBeWithin(above(500), 300, a2) === true && censoredReason(above(500) as any, 300, a2) === ">500 cannot be within 270 to 330");
check("2. \">329\" could be within: follows the setting", censoredCannotBeWithin(above(329), 300, a2) === false);
check("2. \"<280\" could be within: follows the setting", censoredCannotBeWithin(below(280), 300, a2) === false);

// The floor: 5% at 2 with a floor of 0.5 allows 0.5 (the greater), so 1.5 to 2.5.
const a3 = levelAllowance(2, 0.05, true, 0.5);
check("3. floor: the greater of 5% (0.1) and 0.5 is 0.5", a3 === 0.5);
check("3. \"<1.5\" can't be within 1.5 to 2.5; \"<1.6\" could", censoredCannotBeWithin(below(1.5), 2, a3) === true && censoredCannotBeWithin(below(1.6), 2, a3) === false);
check("3. a plain number is never caught", censoredCannotBeWithin(17, 120, a1) === false && censoredCannotBeWithin(null, 120, a1) === false);

// Calibration verification data points as saved.
const dp = [
  { level: 1, expectedValue: 120, instrumentValues: { A: 120, B: below(17) } },
  { level: 2, expectedValue: 130, instrumentValues: { A: above(118), B: 129 } },
  { level: 3, expectedValue: 140, excluded: true, instrumentValues: { A: below(10), B: 141 } },
];
const cv = calVerCensoredFails(dp, ["A", "B"], 4, false, null);
check("4. cal ver: only L1 analyzer B fails (L2's \">118\" at 130 could be within; excluded L3 left out)", cv.length === 1 && cv[0].level === 1 && cv[0].analyzer === "B" && cv[0].bound === 17, JSON.stringify(cv));
check("4. the summary sentence names the level, analyzer and reason", censoredFailSentence(cv).includes("L1 (B): <17 cannot be within 116 to 124") && censoredFailSentence([]) === "");

// Linearity levels as saved.
const lin = { levels: [
  { name: "L1", assigned_value: 0, replicates: [below(5)] },
  { name: "L2", assigned_value: 50, replicates: [48, below(40)] },
  { name: "L3", assigned_value: 100, replicates: [above(95)] },
] };
const lf = linearityCensoredFails(lin, 0.1, true, null);
check("5. linearity: L2's \"<40\" at 50 ±10% fails; assigned 0 not judged; L3's \">95\" could be within", lf.length === 1 && lf[0].level === "L2" && lf[0].reason === "<40 cannot be within 45 to 55", JSON.stringify(lf));

console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
