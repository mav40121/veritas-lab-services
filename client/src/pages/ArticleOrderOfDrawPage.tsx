import { useSEO } from "@/hooks/useSEO";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ChevronRight } from "lucide-react";

// Order of draw (Social Media session, Michael's pick 12/21/2026, option 1). The text is the fact-checked draft word for
// word: C:\Users\veril\OneDrive - veritaslabservices com\Lab\Verita Products\Resource Articles\Order of Draw Explained (draft v1).md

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

const ORDER: Array<[string, string, string, string]> = [
  ["1", "Blood culture bottles, or the pale yellow SPS tube", "Growth medium, or SPS", "It has to stay sterile, so the needle goes here before it touches any other stopper"],
  ["2", "Light blue", "Sodium citrate", "Its anticoagulant has to be the only one in the tube, in an exact amount"],
  ["3", "Red, and gold or tiger-top", "Usually a clot activator, with or without gel", "These are meant to clot, so they go before the tubes that prevent clotting, and after blue because of the activator"],
  ["4", "Green", "Heparin", "Many laboratories measure potassium and calcium here, so it goes before EDTA"],
  ["5", "Lavender or pink", "EDTA, as a potassium salt", "It raises potassium and lowers calcium in any chemistry tube it reaches"],
  ["6", "Gray", "Sodium fluoride, often with potassium oxalate", "With potassium oxalate it adds potassium and binds calcium, and fluoride can slow the enzymes that some tests measure or depend on"],
];

const QUESTIONS: Array<[string, string]> = [
  ["Why does blue go before red and gold?", "Serum tubes usually hold a clot activator, and an activator does not belong in a clotting test."],
  ["Why does blue have to be filled to the line?", "The citrate is measured for a full tube. Too much citrate makes the clotting time falsely long."],
  ["You are using a winged set and blue is your first tube. What do you do?", "Draw a discard tube first, blue or with no additive, because the air in the tubing will leave the blue one short."],
  ["Why does green go before lavender?", "Lavender holds potassium EDTA. It raises the potassium and lowers the calcium."],
  ["The green is short and the lavender is full. What do you do?", "Send the short tube and call the laboratory, or draw another one. Never combine tubes, even two of the same color."],
  ["You drew with a syringe. What changes?", "The order matters more, not less. Use a transfer device, let the vacuum fill each tube, and never open a stopper."],
  ["You realize that you filled the lavender first. What do you do?", "Follow your procedure: tell the laboratory, or draw a new chemistry tube. Do not send it without saying so."],
];

const REFERENCES: string[] = [
  "Reneke J, et al. Am J Clin Pathol. 1998;109(6):754-757. PMID 9620035.",
  "Keppel MH, et al. Clin Chem Lab Med. 2019;57(12):1888-1896. PMID 31377734.",
  "Lima-Oliveira G, et al. Int J Lab Hematol. 2015;37(3):403-409. PMID 25308126.",
  "Raijmakers MT, et al. Am J Clin Pathol. 2010;133(2):331-335. PMID 20093244.",
  "Sulaiman RA, et al. J Clin Pathol. 2011;64(11):1019-1020. PMID 21778299.",
  "Salvagno G, et al. Clin Chem Lab Med. 2013;51(12):2281-2285. PMID 23846149.",
  "Indevuyst C, et al. Int J Lab Hematol. 2015;37(1):50-55. PMID 24712307.",
  "Bazzano G, et al. Int J Environ Res Public Health. 2021;18(4):1568. PMID 33562241.",
  "Cornes M, et al. Clin Chem Lab Med. 2017;55(1):27-31. PMID 27444170.",
  "Cornes MP, et al. Ann Clin Biochem. 2008;45(6):601-603. PMID 18768536.",
  "Cornes MP, et al. Clin Lab. 2010;56(11-12):597-599. PMID 21141447.",
  "Kalaria T, et al. Ann Clin Biochem. 2023;60(1):63-67. PMID 36200920.",
  "Woods NN, et al. Adv Health Sci Educ Theory Pract. 2007;12(4):405-415. PMID 17318360.",
  "Cheung JJH, et al. J Gen Intern Med. 2019;34(6):969-977. PMID 30937667.",
  "Simundic AM, et al. Clin Chem Lab Med. 2018;56(12):2015-2038. PMID 30004902.",
  "42 CFR 493.1242(a). Specimen submission, handling, and referral.",
];

export default function ArticleOrderOfDrawPage() {
  useSEO({
    title: "Order of Draw Explained: Why Each Tube Goes Where It Does",
    description:
      "The order of draw, tube by tube, with the reason for each step: why blue is filled to the line, why green comes before lavender, what the studies show, and seven questions for your next phlebotomy assessment.",
  });
  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <section className="border-b border-border bg-gradient-to-br from-primary/5 via-transparent to-transparent">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12 sm:py-16">
          <div className="flex items-center gap-2 text-xs text-muted-foreground mb-4">
            <Link href="/resources" className="hover:text-primary transition-colors">Resources</Link>
            <span>/</span>
            <span>Preanalytical</span>
          </div>
          <Badge variant="outline" className="mb-4 text-primary border-primary/30 bg-primary/5">Preanalytical</Badge>
          <h1 className="font-serif text-3xl sm:text-4xl font-bold tracking-tight mb-4 leading-tight">
            Order of Draw: Teach the Why, Not the Colors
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
              Most people who collect blood learned the order of draw as a row of colors. Memorize it, repeat it, do it the same
              way every time. That works until the draw stops being ordinary: a syringe, a line, a vein that quits, a tube that
              comes up short. The card does not cover those moments, and those are the moments when specimens get contaminated.
              Someone who knows why each tube sits where it does can work out what to do. Someone who knows only the colors has
              to guess.
            </p>
          </div>

          {/* Table of contents */}
          <Card className="mb-10">
            <CardContent className="p-5">
              <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Contents</div>
              <TocLink href="#the-order">1. The order, and the reason for each tube</TocLink>
              <TocLink href="#blue">2. Blue holds an anticoagulant you can turn off</TocLink>
              <TocLink href="#red-and-gold">3. Red and gold are meant to clot</TocLink>
              <TocLink href="#green-before-lavender">4. Green goes before lavender, and lavender never goes into anything</TocLink>
              <TocLink href="#studies">5. What the studies say</TocLink>
              <TocLink href="#why-a-reason">6. Why a reason lasts longer than a list</TocLink>
              <TocLink href="#seven-questions">7. Seven questions for your next assessment</TocLink>
            </CardContent>
          </Card>

          <Section id="the-order" title="1. The order, and the reason for each tube">
            <div className="overflow-x-auto not-prose my-6">
              <table className="w-full text-sm border-collapse" data-testid="order-of-draw-table">
                <thead>
                  <tr className="border-b-2 border-primary/30">
                    <th className="text-left py-2 pr-3 font-semibold text-muted-foreground">Order</th>
                    <th className="text-left py-2 px-3 font-semibold">Tube</th>
                    <th className="text-left py-2 px-3 font-semibold">What is in it</th>
                    <th className="text-left py-2 px-3 font-semibold">Why it goes here</th>
                  </tr>
                </thead>
                <tbody>
                  {ORDER.map(([n, tube, additive, why]) => (
                    <tr key={n} className="border-b border-border align-top">
                      <td className="py-2 pr-3 font-medium">{n}</td>
                      <td className="py-2 px-3 font-medium">{tube}</td>
                      <td className="py-2 px-3">{additive}</td>
                      <td className="py-2 px-3 text-muted-foreground">{why}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>This is the order in the 2018 joint European and Latin American recommendation for venous blood sampling (reference 15).</p>
            <p>
              "Yellow" causes confusion because it names more than one tube. Gold is a serum tube with gel, and it is meant to
              clot. Pale yellow is either SPS, for blood cultures, or ACD, for certain genetic and cell studies, and neither of
              those clots. Teach the additive, not the color. For special tubes, follow your own procedure and the tube
              manufacturer's instructions.
            </p>
          </Section>

          <Section id="blue" title="2. Blue holds an anticoagulant you can turn off">
            <p>
              Citrate stops clotting by binding calcium. When the laboratory runs a PT or an aPTT, the test adds calcium back, and
              clotting starts on cue. That is the whole design, and it explains three rules at once.
            </p>
            <p>
              <strong>The fill line.</strong> The tube holds enough citrate for nine parts blood to one part citrate. In a short
              tube there is too much citrate for the plasma, it ties up the calcium the test adds, and the clotting time comes out
              falsely long. In one study of 3.2 percent citrate tubes, the aPTT was prolonged in most specimens filled to less than
              90 percent (reference 1). A very high hematocrit does the same thing in a full tube, because there is less plasma to
              share the citrate. That is why the citrate is adjusted when the hematocrit is above 55 percent.
            </p>
            <p>
              <strong>Nothing else gets in.</strong> Adding calcium does not undo heparin, which works in a different way, and EDTA
              holds calcium much more tightly than citrate does. If either one gets into the blue tube, adding calcium back no
              longer gives a clean start. Heparin does it in small amounts: in one study, coagulation results changed once
              contamination passed 5 to 100 microliters of heparinized blood (reference 2). EDTA took far more, about 29 percent of
              the tube, which is what a pour looks like, not a trace on a needle (reference 3).
            </p>
            <p>
              <strong>The air in the tubing.</strong> With a winged set, the first tube pulls in the air from the tubing and comes up
              short. If blue is the first tube, draw a discard tube first: another blue tube, or one with no additive. Do not use a
              red tube with clot activator. With a straight needle, a discard tube is not needed for a routine PT or aPTT
              (reference 4).
            </p>
          </Section>

          <Section id="red-and-gold" title="3. Red and gold are meant to clot">
            <p>
              Everything about a serum tube is built to make the blood clot. If heparin or EDTA reaches it, the clot forms slowly
              or incompletely, and strands of fibrin can block a probe or skew a result. So serum tubes go before the tubes that
              prevent clotting. They go after blue because most of them carry a clot activator, and an activator does not belong in
              a coagulation test. The measured effect of that carryover is small (reference 7), but the order costs nothing.
            </p>
          </Section>

          <Section id="green-before-lavender" title="4. Green goes before lavender, and lavender never goes into anything">
            <p>
              This is the one most often remembered backwards. EDTA does not bind potassium. It carries potassium into the tube,
              because the EDTA in a lavender tube is a potassium salt. What it binds is calcium.
            </p>
            <p>
              So when lavender reaches a chemistry tube, the potassium goes up and the calcium goes down, often with a low alkaline
              phosphatase, and with some methods a low magnesium. The familiar picture is a very high potassium beside a very low
              calcium in a patient who looks well.
            </p>
            <p>
              The version that gets missed is quieter. Suppose a 4 mL green tube is topped off with about a third of a milliliter
              from the lavender. By our arithmetic, that adds about 1.4 mmol/L of potassium. A patient whose real potassium is 2.4
              is reported at 3.8. The dangerous result now looks normal, and only the low calcium says that something is wrong.
            </p>
          </Section>

          <Section id="studies" title="5. What the studies say">
            <p>
              Someone on your staff will have read that order of draw does not matter, and that person has a point. With a closed
              collection system and a good draw, several studies found no meaningful contamination even when the order was wrong
              (references 5 to 7). A 2021 review reached the same conclusion, and also found that the order does matter with an
              open system, such as a syringe (reference 8). The European working group on the preanalytical phase looked at this
              evidence and concluded that contamination does occur when the order is not followed under less than ideal
              conditions. It still recommends the order, which is easy to follow (reference 9).
            </p>
            <p>
              Contamination is still common. In one hospital laboratory, 28 of 117 specimens with a potassium of 6.0 or higher
              contained EDTA (reference 10). In a study of five hospital laboratories, 4.1 percent of high potassiums did, and in
              the three laboratories that did not routinely test for EDTA, half of those were reported as real (reference 11). It
              comes mostly from filling tubes from a syringe in the wrong sequence, or from pouring one tube into another
              (reference 12).
            </p>
            <p>
              One laboratory changed the comment on its contaminated specimens. The new comment encouraged closed collection and
              told collectors which tubes to fill first when they used a syringe. Over the next 43 weeks, the typical weekly rate
              of contaminated specimens was 58 percent lower (reference 12).
            </p>
          </Section>

          <Section id="why-a-reason" title="6. Why a reason lasts longer than a list">
            <p>
              There is evidence for teaching this way, although it does not come from phlebotomy. In one experiment, students
              learned a set of invented diseases either as lists of features or with the cause behind each feature. A week later,
              the group that had learned the causes was right 89 percent of the time, and the group that had learned the lists was
              right 78 percent of the time (reference 13). In a trial of 66 medical students learning lumbar puncture, teaching the
              why along with the how improved their understanding, and better understanding went with better performance in a new
              situation. The same benefit was not seen for remembering the procedure (reference 14). A short tube and a full one,
              with no one to ask, is a new situation.
            </p>
          </Section>

          <Section id="seven-questions" title="7. Seven questions for your next assessment">
            <p>Put the card away and ask these. The answers matter more than the order in which someone points at the tubes.</p>
            <ol className="list-decimal pl-6 space-y-2" data-testid="seven-questions">
              {QUESTIONS.map(([q, a]) => (
                <li key={q}><strong>{q}</strong> {a}</li>
              ))}
            </ol>
            <p>
              Ask everyone who collects, not only the phlebotomists. Nurses and technicians who draw with syringes and from lines
              face the highest risk, and many of them have only ever been shown the colors.
            </p>
            <p>
              CLIA requires the laboratory to have and follow written procedures for specimen collection, and for specimen
              acceptability and rejection (42 CFR 493.1242(a)). Those procedures are a good place to write down the reasons, not
              only the sequence.
            </p>
          </Section>

          <Section id="references" title="References">
            <ol className="list-decimal pl-6 space-y-1 text-sm">
              {REFERENCES.map((r) => <li key={r}>{r}</li>)}
            </ol>
          </Section>

          {/* Bottom CTA */}
          <Card className="mt-12 border-primary/20 bg-primary/5">
            <CardContent className="p-6 sm:p-8 text-center">
              <h3 className="font-serif text-xl font-semibold mb-2">Put the why into the assessment with VeritaComp™</h3>
              <p className="text-sm text-muted-foreground max-w-xl mx-auto mb-4">
                The starting phlebotomy checklist in VeritaComp™ already includes tube selection and order of draw. Add your own
                questions, and keep each person's assessment on record. Or have a former Joint Commission laboratory surveyor
                follow a real specimen from the draw to the result in a mock inspection.
              </p>
              <div className="flex flex-wrap justify-center gap-3">
                <Button asChild className="bg-primary hover:bg-primary/90">
                  <Link href="/veritacomp">Explore VeritaComp<span aria-hidden>™</span> <ChevronRight size={14} className="ml-1" /></Link>
                </Button>
                <Button asChild variant="outline">
                  <Link href="/services">Book a mock inspection</Link>
                </Button>
              </div>
            </CardContent>
          </Card>

          <p className="text-xs text-muted-foreground italic mt-8 leading-relaxed">
            Michael Veri, MS, MBA, MLS(ASCP), CPHQ, is the founder of Veritas Lab Services and a former Joint Commission laboratory
            surveyor with more than 200 facility inspections. He is the author of Lab Management 101: A Guide to Laboratory
            Leadership. This guide is educational. It does not replace your own procedure, the tube manufacturer's instructions, or
            the CLIA regulations.
          </p>
        </div>
      </section>
    </div>
  );
}
