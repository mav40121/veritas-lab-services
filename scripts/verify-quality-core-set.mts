// scripts/verify-quality-core-set.mts
// Pins VeritaQA's core quality set (shared/qualityCoreSet.ts; Michael 2026-12-22, Q117 = 1): the ten indicators, their kinds
// and exclusions, that only the two researched targets are prefilled (each with its cited source), the definition text every
// laboratory's copy keeps, and the entry check (whole numbers; a percent's numerator can't exceed its denominator; a count
// is one number). Exits non-zero on any failure.
//   npx tsx scripts/verify-quality-core-set.mts
import { CORE_SET, CORE_BY_KEY, CORE_SET_DEPARTMENT, coreDefinitionText, checkCoreEntry } from "../shared/qualityCoreSet";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!ok) failures++; };

const keys = CORE_SET.map((c) => c.key);
check("ten indicators, each key once, all in the core department", CORE_SET.length === 10 && new Set(keys).size === 10 && CORE_SET.every((c) => c.department === CORE_SET_DEPARTMENT), keys.join(","));
const tats = ["tat_troponin", "tat_lactate", "tat_pt_inr", "tat_cbc"].map((k) => CORE_BY_KEY[k]);
check("the four turnarounds: percent within the laboratory's threshold, in-laboratory time only, no prefilled threshold or target",
  tats.every((c) => c && c.kind === "percent" && c.direction === "higher_is_better" && c.tat?.start === "Received in the laboratory" && c.tat?.end === "Result verified" && c.green == null && c.yellow == null && /nurse-drawn/.test(c.exclusions || "")));
const bcc = CORE_BY_KEY.bcc_rate;
check("contamination: single sets out of both, pediatric patients out of both, green 1 yellow 3 with its source",
  bcc.kind === "percent" && /Single sets .* count in neither the numerator nor the denominator/.test(bcc.exclusions || "") && /Pediatric patients are excluded from both/.test(bcc.exclusions || "") && bcc.green === 1 && bcc.yellow === 3 && bcc.sources[0]?.pmid === "39749452");
check("single-set rate: pediatric patients excluded, no prefilled target", CORE_BY_KEY.single_set_rate.green == null && /Pediatric/.test(CORE_BY_KEY.single_set_rate.exclusions || ""));
check("transfusions are a count; wastage is a percent with its denominator left to settle",
  CORE_BY_KEY.prbc_transfusions.kind === "count" && ["prbc_wastage", "plt_apheresis_wastage"].every((k) => CORE_BY_KEY[k].kind === "percent" && CORE_BY_KEY[k].green == null && CORE_BY_KEY[k].toConfirm.some((t) => /units received or units issued/.test(t))));
const ct = CORE_BY_KEY.ct_ratio;
check("C:T is a ratio, green 2.0 yellow 2.5, both sources cited", ct.kind === "ratio" && ct.green === 2 && ct.yellow === 2.5 && ct.sources.map((s) => s.pmid).join(",") === "24932853,31694644");
check("only contamination and C:T carry a prefilled target, and every prefilled one has a source",
  CORE_SET.filter((c) => c.green != null || c.yellow != null).map((c) => c.key).join(",") === "bcc_rate,ct_ratio" && CORE_SET.every((c) => (c.green == null && c.yellow == null) || c.sources.length > 0));
check("no customer is named in any definition", CORE_SET.every((c) => !/lifepoint|heywood|redington/i.test(JSON.stringify(c))));
check("no em dashes", CORE_SET.every((c) => !/\u2014/.test(JSON.stringify(c) + coreDefinitionText(c))));
const def = coreDefinitionText(bcc);
check("the kept definition says numerator, denominator, exclusions and source", /Numerator: Blood culture sets counted as contaminated\. Denominator: Blood culture sets collected\./.test(def) && /PMID 39749452/.test(def));
check("an indicator with no target says the laboratory sets it", /Target: set by the laboratory; none is prefilled\./.test(coreDefinitionText(CORE_BY_KEY.tat_cbc)));
const cases: [string, any, any, string][] = [
  ["percent 3 of 150 = 2%", bcc, { numerator: 3, denominator: 150 }, "ok:2"],
  ["percent numerator above denominator refused", bcc, { numerator: 151, denominator: 150 }, "NUMERATOR_TOO_LARGE"],
  ["a fraction refused", bcc, { numerator: 2.5, denominator: 150 }, "WHOLE_NUMBER"],
  ["a negative refused", bcc, { numerator: -1, denominator: 150 }, "WHOLE_NUMBER"],
  ["no denominator refused", bcc, { numerator: 3 }, "DENOMINATOR_REQUIRED"],
  ["denominator 0 refused", bcc, { numerator: 0, denominator: 0 }, "WHOLE_NUMBER"],
  ["no numerator refused", bcc, { denominator: 5 }, "NUMERATOR_REQUIRED"],
  ["ratio 50 crossmatched / 25 transfused = 2", ct, { numerator: 50, denominator: 25 }, "ok:2"],
  ["ratio may exceed 1", ct, { numerator: 75, denominator: 25 }, "ok:3"],
  ["count 42", CORE_BY_KEY.prbc_transfusions, { numerator: 42 }, "ok:42"],
  ["count ignores a denominator", CORE_BY_KEY.prbc_transfusions, { numerator: 42, denominator: 9 }, "ok:42"],
  ["string numbers accepted", CORE_BY_KEY.tat_cbc, { numerator: "180", denominator: "200" }, "ok:90"],
];
for (const [name, c, input, want] of cases) {
  const r = checkCoreEntry(c, input);
  const got = r.ok ? `ok:${Math.round(r.value * 1000) / 1000}` : r.code;
  check(`entry: ${name}`, got === want, got);
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
