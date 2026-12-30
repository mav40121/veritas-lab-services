import { useSEO } from "@/hooks/useSEO";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ChevronRight } from "lucide-react";

// Resource article: CLIA competency element 6, assessment of problem-solving skills (Michael 2026-12-30, "make an article about
// this and post it to resources"; his rule: one question per test system or unique test, and 100% to pass). Regulatory lines come
// only from 42 CFR 493.1413(b)(8)-(9) and 493.1451(b)(8)-(9) (govinfo, CFR 2023 edition) and the CMS brochure "Assessing Personnel
// Competency" (revised May 2025).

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

function IntLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link href={href} className="text-primary hover:underline">{children}</Link>;
}

function Bullets({ items }: { items: React.ReactNode[] }) {
  return (
    <ul className="list-disc pl-6 space-y-2">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

const TITLE = "CLIA Competency Element 6: A Simple, Defensible Way to Assess Problem-Solving Skills";
const DESCRIPTION =
  "What CLIA requires for element 6 of personnel competency, the assessment of problem-solving skills, and a quiz design that covers every test system: one question per test system or unique test, and 100% to pass.";

export default function ArticleCompetencyElement6Page() {
  useSEO({ title: TITLE, description: DESCRIPTION });
  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <section className="border-b border-border bg-gradient-to-br from-primary/5 via-transparent to-transparent">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12 sm:py-16">
          <div className="flex items-center gap-2 text-xs text-muted-foreground mb-4">
            <Link href="/resources" className="hover:text-primary transition-colors">Resources</Link>
            <span>/</span>
            <span>Personnel &amp; Competency</span>
          </div>
          <Badge variant="outline" className="mb-4 text-primary border-primary/30 bg-primary/5">Personnel &amp; Competency</Badge>
          <h1 className="font-serif text-3xl sm:text-4xl font-bold tracking-tight mb-4 leading-tight">{TITLE}</h1>
          <p className="text-base text-muted-foreground leading-relaxed">
            What the regulation requires for element 6, and a quiz design that covers every test system a person performs.
          </p>
          <div className="mt-4 text-xs text-muted-foreground">By Michael Veri, MS, MBA, MLS(ASCP), CPHQ · 5 min read · December 2026</div>
        </div>
      </section>

      {/* Body */}
      <section className="py-12 sm:py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6">
          {/* Lede */}
          <div className="prose-styles space-y-4 text-[15px] leading-relaxed mb-10">
            <p>
              CLIA gives element 6 five words: "Assessment of problem solving skills." It names no method, no form and no number of
              questions. That leaves room to overbuild it, or to leave it as a checkmark in a column. Here is what the regulation
              requires, and the approach I use, which covers this element every time.
            </p>
          </div>

          {/* Table of contents */}
          <Card className="mb-10">
            <CardContent className="p-5">
              <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">In this guide</div>
              <TocLink href="#requires">1. What CLIA requires</TocLink>
              <TocLink href="#rule">2. One question per test system, and 100% to pass</TocLink>
              <TocLink href="#questions">3. Write questions that test a decision</TocLink>
              <TocLink href="#document">4. What to document</TocLink>
              <TocLink href="#weaken">5. Three things that weaken element 6</TocLink>
              <TocLink href="#veritacomp">6. How VeritaComp™ handles element 6</TocLink>
            </CardContent>
          </Card>

          <Section id="requires" title="What CLIA requires">
            <Bullets
              items={[
                <>
                  Competency assessment has six required procedures, listed in 42 CFR 493.1413(b)(8) for moderate complexity testing and
                  493.1451(b)(8) for high complexity testing. They are: direct observation of routine testing; monitoring the recording
                  and reporting of results; review of worksheets, QC, PT and maintenance records; direct observation of instrument
                  maintenance and function checks; testing previously analyzed specimens, blind samples or PT samples; and, sixth,
                  assessment of problem-solving skills.
                </>,
                <>
                  Each person is assessed at least twice during their first year of testing patient specimens, then at least annually.
                  When test methodology or instrumentation changes, they are reassessed on the new method before reporting patient results.
                </>,
                <>
                  CMS's competency brochure (revised May 2025) says the six procedures apply to every test a person performs, even when
                  several tests run on one platform. It also says tests with unique aspects, such as an ammonia received on ice, should be
                  assessed on their own.
                </>,
                <>
                  The assessor matters too: the technical consultant for moderate complexity testing; the technical supervisor, or a
                  general supervisor the TS has delegated to in writing, for high complexity testing.
                </>,
              ]}
            />
          </Section>

          <Section id="rule" title="One question per test system, and 100% to pass">
            <p>
              My rule: one question for each test system or unique test the person performs, and a 100% score required to pass. That
              covers element 6.
            </p>
            <p>
              The 100% is what makes it work. Each question stands for one test system. With an 80% passing score, a tech could miss
              every question on one test system and still pass, leaving that system with no problem-solving assessment at all. At 100%,
              every test system they perform is covered. A miss doesn't fail the person; it means one test system isn't documented yet.
              Retrain on that system, retake that question, and document both.
            </p>
          </Section>

          <Section id="questions" title="Write questions that test a decision">
            <Bullets
              items={[
                <>
                  Ask what the tech would do next, not what something means. Recall: "What is the reference range for potassium?" Problem
                  solving: "A potassium result is critically high on a specimen flagged as hemolyzed. What does our procedure say to do
                  before reporting?"
                </>,
                <>
                  Take the right answer from your own procedure. The quiz checks the SOP as well as the person, and a question nobody can
                  answer from the SOP is a finding in itself.
                </>,
                <>Make the wrong choices realistic actions, the things a rushed tech might actually do.</>,
              ]}
            />
            <p>Starting points:</p>
            <Bullets
              items={[
                <>Chemistry: one QC level fails partway through a run. What happens to the patient results since the last acceptable QC?</>,
                <>Hematology: the analyzer flags platelet clumps. What do you check before reporting the count?</>,
                <>Coagulation: a citrate tube arrives underfilled. Do you run it?</>,
                <>Blood bank: the forward and reverse type do not agree. What happens next, and what can be issued in the meantime?</>,
                <>A unique test: an ammonia arrives without ice. What does the procedure require?</>,
              ]}
            />
          </Section>

          <Section id="document" title="What to document">
            <Bullets
              items={[
                <>The questions, the score, the date and who assessed it.</>,
                <>For any miss: the retraining, the retake and the result.</>,
                <>
                  The assessor's qualification for the complexity of the testing, and the written delegation where a general supervisor
                  assesses.
                </>,
              ]}
            />
          </Section>

          <Section id="weaken" title="Three things that weaken element 6">
            <Bullets
              items={[
                <>One quiz for a whole department that never touches some of the test systems people actually run.</>,
                <>Recall questions that don't ask for a decision.</>,
                <>A missed question with no record of retraining and a retake.</>,
              ]}
            />
          </Section>

          <Section id="veritacomp" title="How VeritaComp™ handles element 6">
            <p>
              In <IntLink href="/veritacomp">VeritaComp™</IntLink>, part of VeritaAssure®, a quiz belongs to a competency program and can
              cover several method groups. Set the passing score to 100% and write one question per test system. When a person's
              competency is recorded, element 6 for that method group shows a Take Quiz button. The score, pass or fail and date fill in
              element 6, and the graded quiz goes into the competency PDF. A missed quiz gets a Retake button.
            </p>
            <p>
              For the CMS brochure itself and the other CLIA brochures worth reading, see{" "}
              <IntLink href="/resources/clia-brochures-every-lab-leader-should-read">The CLIA Brochures Every Lab Leader Should Read</IntLink>.
            </p>
          </Section>

          {/* Bottom CTA */}
          <Card className="mt-12 border-primary/20 bg-primary/5">
            <CardContent className="p-6 sm:p-8 text-center">
              <h3 className="font-serif text-xl font-semibold mb-2">Competency records that hold up at survey.</h3>
              <p className="text-sm text-muted-foreground max-w-xl mx-auto mb-4">
                VeritaComp™ keeps all six elements, the quiz, the score and the retake in one competency record for each person, with a
                PDF ready when a surveyor asks.
              </p>
              <div className="flex flex-wrap justify-center gap-3">
                <Button asChild className="bg-primary hover:bg-primary/90">
                  <Link href="/veritacomp">See VeritaComp™ <ChevronRight size={14} className="ml-1" /></Link>
                </Button>
                <Button asChild variant="outline">
                  <Link href="/resources">Browse the resource library</Link>
                </Button>
              </div>
            </CardContent>
          </Card>

          <p className="text-xs text-muted-foreground italic mt-8 leading-relaxed">
            Michael Veri, MS, MBA, MLS(ASCP), CPHQ, is the founder of Veritas Lab Services and a former Joint Commission laboratory
            surveyor with more than 200 facility inspections. Sources: 42 CFR 493.1413(b)(8)-(9) and 493.1451(b)(8)-(9); CMS, Assessing
            Personnel Competency (revised May 2025). This guide summarizes them; it does not replace them.
          </p>
        </div>
      </section>
    </div>
  );
}
