import { useSEO } from "@/hooks/useSEO";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";

// Direct and indirect sodium (Social Media session, Michael's pick 12/28/2026, option 1). The text is the fact-checked
// draft word for word: C:\Users\veril\OneDrive - veritaslabservices com\Lab\Verita Products\Resource Articles\Direct and Indirect Sodium Explained (draft v1).md
// The draft has no closing box, so this page has none (the order of draw article's came from its own draft).

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="mb-10">
      <h2 className="font-serif text-2xl font-semibold mb-3 scroll-mt-20">{title}</h2>
      <div className="prose-styles space-y-4 text-[15px] leading-relaxed">{children}</div>
    </section>
  );
}

function TocLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} className="block py-1 text-sm text-muted-foreground hover:text-primary transition-colors">
      <span className="inline-flex items-center gap-1">{children}</span>
    </a>
  );
}

const METHODS: Array<[string, string, string]> = [
  ["Where it is used", "Most high-throughput chemistry analyzers", "Blood gas analyzers, many point-of-care devices, and some chemistry analyzers that measure undiluted sample"],
  ["What happens to the sample", "A fixed volume of plasma or serum is diluted with a fixed volume of diluent before it reaches the electrode", "The undiluted sample goes straight to the electrode"],
  ["What it reports", "Sodium per liter of plasma, calculated on the assumption that plasma has a normal water content", "Sodium in the water of the sample, reported on a plasma-equivalent scale"],
  ["Changed by the protein and lipid content of plasma", "Yes", "No"],
];

const READS_LOW_CAUSES: string[] = [
  "Triglycerides in the thousands of mg/dL, as in some patients with pancreatitis or familial hypertriglyceridemia",
  "Lipoprotein X in severe cholestasis",
  "A paraprotein, as in multiple myeloma, or a large dose of intravenous immunoglobulin",
];

const READS_HIGH_STUDIES: string[] = [
  "In one tertiary hospital, a disagreement of 4 mmol/L or more between the two methods was predicted for 25 percent of intensive care samples and 8 percent of samples hospital-wide. Almost all the intensive care disagreements, 97 percent, were in samples with low protein, where the indirect result was higher (reference 4).",
  "In 300 patients admitted to intensive care, the central laboratory sodium averaged 2.1 mmol/L more than the ICU blood gas analyzer, and the difference grew as albumin fell (reference 5).",
  "In 190 intensive care samples, 85 percent had low protein, and the indirect method misclassified the sodium in 27 percent: 19 percent looked normal when the direct result was low, and 8 percent looked high when the direct result was normal (reference 6).",
  "In another intensive care study, the indirect method gave a falsely high sodium (pseudohypernatremia) in 32 percent of patients; correcting for estimated water content brought that to 19 percent (reference 7).",
];

const LAB_STEPS: Array<[string, string]> = [
  ["Know every method in the building.", "List every analyzer and device that reports a sodium, the method each uses, and the sample type: serum, plasma or whole blood."],
  ["Compare them on the patients where they differ.", "CLIA requires a laboratory that runs the same test on different methods or instruments, or at more than one testing site, to have a system that evaluates and defines the relationship between the results twice a year (42 CFR 493.1281(a)). A comparison built only from ordinary samples will show close agreement and miss the patients who matter. Include samples with low albumin, high protein and lipemia, and define the relationship in those ranges."],
  ["Show the method on the result.", "Give direct and indirect sodium separate result codes, and make sure the report and the flowsheet show which is which. If the electronic record puts both in one row, the person calculating a correction cannot tell."],
  ["Comment when the sample is outside the method's comfort zone.", "Use the lipemia index, total protein and albumin to trigger a comment, a reflex to a direct measurement, or both. Your laboratory sets and verifies the thresholds."],
  ["Do not fix lipemia by guessing.", "Ultracentrifugation removes lipid before an indirect measurement and helps with triglycerides, though not with protein. A direct measurement avoids the problem."],
  ["Use osmolality as a check.", "A low sodium with a normal measured osmolality is a signal to look for pseudohyponatremia before anyone treats it."],
  ["Agree on one method for tracking a correction.", "Work with intensive care, nephrology and the emergency department on which method they will use from the first result to the last. Some authors recommend standardizing on direct measurement (reference 4), and measuring critically ill patients on whole blood (reference 7)."],
];

const QUESTIONS: string[] = [
  "Which analyzers and devices in your hospital report sodium, and which method does each one use?",
  "Did your last two comparison studies include samples with low albumin, high protein and lipemia?",
  "Can a physician tell from the report or the flowsheet which method produced each sodium?",
  "What happens today when a low sodium comes from a lipemic or high-protein specimen?",
  "What happens when the albumin is very low? Does anything warn that the chemistry sodium may read high?",
  "Which method does your intensive care unit use to track a hyponatremia correction, and does it ever switch partway through?",
  "When a blood gas sodium and a chemistry sodium on the same patient differ by 4 mmol/L or more, who notices, and what do they do?",
];

const REFERENCES: string[] = [
  "Chopra P, et al. Impact of total protein and triglycerides on the comparability of sodium and potassium measurements by direct and indirect ion-selective electrodes: an experimental analytical study. EJIFCC. 2026;37(4):696-709. PMID 42729988.",
  "Aziz F, et al. Pseudohyponatremia: mechanism, diagnosis, clinical associations and management. J Clin Med. 2023;12(12):4076. PMID 37373769.",
  "Dawson A, et al. Pseudohyponatremia leading to a fatal outcome in a patient with familial hypertriglyceridemia. Cureus. 2021;13(8):e17066. PMID 34522544.",
  "Dimeski G, et al. Disagreement between ion selective electrode direct and indirect sodium measurements: estimation of the problem in a tertiary referral hospital. J Crit Care. 2012;27(3):326.e9-16. PMID 22227082.",
  "Story DA, et al. The effect of albumin concentration on plasma sodium and chloride measurements in critically ill patients. Anesth Analg. 2007;104(4):893-7. PMID 17377102.",
  "Chow E, et al. Effect of low serum total protein on sodium and potassium measurement by ion-selective electrodes in critically ill patients. Br J Biomed Sci. 2008;65(3):128-31. PMID 18986099.",
  "Langelaan ML, et al. Prevalence of pseudonatremia in a clinical laboratory: role of the water content. Clin Chem Lab Med. 2017;55(4):546-553. PMID 27676606.",
  "Refardt J, et al. The challenges of sodium measurements: indirect versus direct ion-selective method. Eur J Endocrinol. 2019;181(2):193-199. PMID 31167167.",
  "Verbalis JG, et al. Diagnosis, evaluation, and treatment of hyponatremia: expert panel recommendations. Am J Med. 2013;126(10 Suppl 1):S1-42. PMID 24074529. Also: Spasovski G, et al. Clinical practice guideline on diagnosis and treatment of hyponatraemia. Eur J Endocrinol. 2014;170(3):G1-47. PMID 24569125.",
  "42 CFR 493.1281, Standard: Comparison of test results (eCFR).",
];

export default function ArticleDirectIndirectSodiumPage() {
  useSEO({
    title: "Direct vs Indirect Sodium: Why the Chemistry and Blood Gas Analyzers Disagree",
    description:
      "Why a chemistry analyzer and a blood gas analyzer can report different sodium results on the same patient, which patients they disagree on, why a correction has to stay on one method, and seven questions for your laboratory.",
  });
  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <section className="border-b border-border bg-gradient-to-br from-primary/5 via-transparent to-transparent">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12 sm:py-16">
          <div className="flex items-center gap-2 text-xs text-muted-foreground mb-4">
            <Link href="/resources" className="hover:text-primary transition-colors">Resources</Link>
            <span>/</span>
            <span>Analytical</span>
          </div>
          <Badge variant="outline" className="mb-4 text-primary border-primary/30 bg-primary/5">Analytical</Badge>
          <h1 className="font-serif text-3xl sm:text-4xl font-bold tracking-tight mb-4 leading-tight">
            Two Sodium Results, Both Correct: Direct and Indirect Sodium Explained
          </h1>
          <div className="mt-4 text-xs text-muted-foreground">By Michael Veri, MS, MBA, MLS(ASCP), CPHQ · 7 min read · December 2026</div>
        </div>
      </section>

      {/* Body */}
      <section className="py-12 sm:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6">
          {/* Lede */}
          <div className="prose-styles space-y-4 text-[15px] leading-relaxed mb-10">
            <p>
              Most hospitals report sodium from at least two kinds of analyzers. The chemistry analyzers in the main laboratory
              run it on every basic panel. The blood gas analyzers in the emergency department, intensive care and the operating
              rooms run it on whole blood. On most patients the two agree within a few mmol/L, and nobody thinks about which one
              produced the number. On some patients they disagree by 4, 8 or more, and both analyzers are working correctly. They
              are measuring sodium in two different ways, and the difference shows up in exactly the patients whose sodium
              matters most.
            </p>
          </div>

          {/* Table of contents */}
          <Card className="mb-10">
            <CardContent className="p-5">
              <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Contents</div>
              <TocLink href="#two-ways">1. Two ways to measure sodium</TocLink>
              <TocLink href="#dilution">2. Why the dilution step matters</TocLink>
              <TocLink href="#reads-low">3. When the chemistry analyzer reads low</TocLink>
              <TocLink href="#reads-high">4. When the chemistry analyzer reads high</TocLink>
              <TocLink href="#ordinary-patients">5. Even ordinary patients differ a little</TocLink>
              <TocLink href="#correction">6. The correction problem</TocLink>
              <TocLink href="#what-the-lab-can-do">7. What the laboratory can do</TocLink>
              <TocLink href="#seven-questions">8. Seven questions for your laboratory</TocLink>
            </CardContent>
          </Card>

          <Section id="two-ways" title="1. Two ways to measure sodium">
            <div className="overflow-x-auto not-prose my-6">
              <table className="w-full text-sm border-collapse" data-testid="sodium-methods-table">
                <thead>
                  <tr className="border-b-2 border-primary/30">
                    <th className="text-left py-2 pr-3 font-semibold text-muted-foreground" aria-hidden="true"></th>
                    <th className="text-left py-2 px-3 font-semibold">Indirect method</th>
                    <th className="text-left py-2 px-3 font-semibold">Direct method</th>
                  </tr>
                </thead>
                <tbody>
                  {METHODS.map(([label, indirect, direct]) => (
                    <tr key={label} className="border-b border-border align-top">
                      <td className="py-2 pr-3 font-medium">{label}</td>
                      <td className="py-2 px-3">{indirect}</td>
                      <td className="py-2 px-3">{direct}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              Both methods use an ion-selective electrode. The difference is the dilution step. Check your own analyzers: the
              method is in the package insert and the operator's manual, and it is not always what the type of analyzer suggests.
            </p>
          </Section>

          <Section id="dilution" title="2. Why the dilution step matters">
            <p>
              Sodium is dissolved only in the water of plasma. Normally about 93 percent of plasma is water; the rest is protein
              and lipid. An indirect method measures the sodium in a diluted, fixed volume of plasma and multiplies back, which
              works only if that volume holds the usual amount of water. A direct method measures sodium in the water itself, so
              it does not care how much of the plasma is water.
            </p>
            <p>
              When something takes up more of the plasma than usual, there is less water in each milliliter, and an indirect
              method reports less sodium than the patient has. When there is less protein than usual, there is more water in each
              milliliter, and an indirect method reports more. This is often called the electrolyte exclusion effect.
            </p>
          </Section>

          <Section id="reads-low" title="3. When the chemistry analyzer reads low">
            <p>Very high lipids or very high protein lower the water content of plasma, and the indirect sodium reads low. The common causes:</p>
            <ul className="list-disc pl-6 space-y-2">
              {READS_LOW_CAUSES.map((c) => <li key={c}>{c}</li>)}
            </ul>
            <p>
              In an experimental study that added albumin, lipid emulsion or both to pooled serum, the indirect sodium fell by up
              to 10 percent when total protein was above 13 g/dL, and fell markedly when triglycerides were above 2,000 mg/dL.
              With both raised together, the two effects added up (reference 1).
            </p>
            <p>
              The result is pseudohyponatremia: a low reported sodium in a patient whose sodium in plasma water is normal. The
              patient has no water shift into the brain and no symptoms from the sodium, and the measured osmolality is normal. It
              needs no treatment, and treating it can do harm (reference 2). In one published case, a 26-year-old man with
              familial hypertriglyceridemia and pancreatitis was given hypertonic saline for a low sodium that turned out to be a
              measurement artifact, and he died (reference 3).
            </p>
            <p>
              Clues at the bench: milky or turbid serum, a high lipemia index, a very high total protein or globulin, an unusually
              low anion gap, or a low sodium beside a normal measured osmolality. A direct sodium on a blood gas analyzer will show
              the patient's true sodium.
            </p>
          </Section>

          <Section id="reads-high" title="4. When the chemistry analyzer reads high">
            <p>
              Low protein raises the water content of plasma, and the indirect sodium reads high. Low albumin is common in
              intensive care, liver disease, malnutrition and nephrotic syndrome, so this direction is far more common than the
              first.
            </p>
            <ul className="list-disc pl-6 space-y-2">
              {READS_HIGH_STUDIES.map((s) => <li key={s}>{s}</li>)}
            </ul>
            <p>
              Two things can go wrong. A true low sodium can be reported as normal (pseudonormonatremia), and a normal sodium can
              be reported as high (pseudohypernatremia), which can lead to free water or hypotonic fluid the patient does not need.
            </p>
          </Section>

          <Section id="ordinary-patients" title="5. Even ordinary patients differ a little">
            <p>
              The methods are not interchangeable even when protein is normal. In 140 patients and 91 healthy volunteers who were
              not acutely ill, with sodium measured by both methods at the same time (878 measurements), the indirect method
              averaged 1.9 mmol/L higher than the direct method, and the gap widened as sodium rose. The authors concluded that in
              critical situations the same method should be used throughout, to avoid decisions driven by the difference between
              methods (reference 8). Whole blood and plasma also differ on a direct analyzer: in one study, direct sodium on lithium
              heparin plasma ran about 3 mmol/L higher than on whole blood (reference 7).
            </p>
          </Section>

          <Section id="correction" title="6. The correction problem">
            <p>
              Many sodium decisions are about a rate, not a value. Severe chronic hyponatremia has to be corrected slowly. In
              patients at high risk of osmotic demyelination, such as those with alcohol use disorder, malnutrition, low
              potassium, advanced liver disease or a sodium of 105 or less, the 2013 US expert panel sets the limit at 8 mmol/L in
              any 24 hours. The 2014 European guideline uses 10 mmol/L in the first 24 hours and 8 in each 24 hours after that,
              with no separate limit for high-risk patients (reference 9). Hypernatremia is also lowered on a schedule.
            </p>
            <p>
              A rate is the difference between two results, so both results have to come from the same method. Suppose a
              patient's first sodium comes from the chemistry analyzer and reads 116, and her albumin is 1.8. The team then
              follows her on the ICU blood gas analyzer, and 24 hours later it reads 124. That looks like a rise of 8. If a blood
              gas drawn at the start had read 112, the true rise was 12, well past the limit. Mixing methods can also make a safe
              correction look too fast, and lead a team to give water or desmopressin to undo a correction that never needed
              undoing.
            </p>
            <p>The error is about the size of the safety margin, which is why it matters.</p>
          </Section>

          <Section id="what-the-lab-can-do" title="7. What the laboratory can do">
            <ul className="list-disc pl-6 space-y-2" data-testid="lab-steps">
              {LAB_STEPS.map(([lead, rest]) => (
                <li key={lead}><strong>{lead}</strong> {rest}</li>
              ))}
            </ul>
          </Section>

          <Section id="seven-questions" title="8. Seven questions for your laboratory">
            <ol className="list-decimal pl-6 space-y-2" data-testid="seven-questions">
              {QUESTIONS.map((q) => <li key={q}>{q}</li>)}
            </ol>
          </Section>

          <Section id="references" title="References">
            <ol className="list-decimal pl-6 space-y-1 text-sm">
              {REFERENCES.map((r) => <li key={r}>{r}</li>)}
            </ol>
          </Section>
        </div>
      </section>
    </div>
  );
}
