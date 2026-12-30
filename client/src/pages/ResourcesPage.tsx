import { useSEO } from "@/hooks/useSEO";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Shield, ChevronRight, Clock, FlaskConical, User, Search, Download, CheckCircle2, Tag } from "lucide-react";
import { NewsletterSignup } from "@/components/NewsletterSignup";
import { teaData } from "@/lib/cliaTeaData";

const articles = [
  {
    slug: "clia-competency-element-6-problem-solving",
    title: "CLIA Competency Element 6: A Simple, Defensible Way to Assess Problem-Solving Skills",
    summary: "What CLIA requires for element 6 of personnel competency, and a quiz design that covers every test system a person performs: one question per test system or unique test, and 100% to pass.",
    category: "Personnel & Competency",
    readTime: "5 min read",
    author: "Michael Veri",
    date: "December 2026",
    tags: ["Personnel & Competency", "CLIA", "Competency Assessment", "Quizzes", "VeritaComp™"],
    featured: true,
  },
  {
    slug: "direct-indirect-sodium-explained",
    title: "Two Sodium Results, Both Correct: Direct and Indirect Sodium Explained",
    summary: "Why a chemistry analyzer and a blood gas analyzer can report different sodium results on the same patient, which patients they disagree on, why a correction has to stay on one method, and seven questions for your laboratory.",
    category: "Analytical",
    readTime: "7 min read",
    author: "Michael Veri",
    date: "December 2026",
    tags: ["Analytical", "Sodium", "Ion-Selective Electrode", "Blood Gas", "Pseudohyponatremia"],
    featured: true,
  },
  {
    slug: "order-of-draw-explained",
    title: "Order of Draw: Teach the Why, Not the Colors",
    summary: "The order of draw, tube by tube, with the reason for each step: why blue is filled to the line, why green comes before lavender, what the studies show, and seven questions for your next phlebotomy assessment.",
    category: "Preanalytical",
    readTime: "7 min read",
    author: "Michael Veri",
    date: "December 2026",
    tags: ["Preanalytical", "Order of Draw", "Phlebotomy", "Competency", "VeritaComp™"],
    featured: true,
  },
  {
    slug: "getting-started",
    title: "Getting Started with VeritaAssure®",
    summary: "A step-by-step setup path plus a getting-started checklist for every one of the eighteen modules. Check items off as you go, or print the guide.",
    category: "Getting Started",
    readTime: "Interactive checklist",
    author: "Veritas Lab Services",
    date: "October 2026",
    tags: ["Getting Started", "Onboarding", "VeritaAssure®"],
    featured: true,
  },
  {
    slug: "data-templates",
    title: "Data Templates: Send Us Your Laboratory's Information",
    summary: "Excel templates for your staff roster, instruments and test menu, equipment and maintenance, QC lots, inventory, documents, quizzes, PT enrollment and quality indicators. Fill in the ones you need and we load them into your account.",
    category: "Getting Started",
    readTime: "9 templates",
    author: "Veritas Lab Services",
    date: "December 2026",
    tags: ["Getting Started", "Onboarding", "Templates", "VeritaAssure®"],
    featured: true,
  },
  {
    slug: "clia-brochures-every-lab-leader-should-read",
    title: "The CLIA Brochures Every Lab Leader Should Read, and What Each One Is Really Telling You",
    summary: "A former surveyor's guide to the free CMS CLIA brochures every lab leader should read at least once.",
    category: "Inspection Readiness",
    readTime: "5 min read",
    author: "Michael Veri",
    date: "September 2026",
    tags: ["Inspection Readiness", "CLIA", "CMS Brochures", "Proficiency Testing", "IQCP"],
    featured: true,
  },
  {
    slug: "how-to-choose-lab-compliance-software",
    title: "How to Choose Lab Compliance Software: A 2026 Buyer's Guide",
    summary: "A former Joint Commission surveyor's six-question guide to evaluating lab compliance software for a clinical laboratory: accreditor fit, lifecycle coverage, surveyor-defensible output, PHI risk, who built it, and pricing.",
    category: "Buyer's Guide",
    readTime: "9 min read",
    author: "Michael Veri",
    date: "October 2026",
    tags: ["Buyer's Guide", "Lab Compliance Software", "Accreditation", "CLIA", "VeritaAssure®"],
    featured: true,
  },
  {
    slug: "veritacheck-vs-ep-evaluator",
    title: "VeritaCheck® vs EP Evaluator: CLIA Verification Compared",
    summary: "An honest side-by-side of VeritaCheck and EP Evaluator for CLIA performance verification: statistical study coverage, whole-menu coverage, the 42 CFR-cited report with its director signature block, delivery, and pricing, including where EP Evaluator is stronger.",
    category: "Comparison",
    readTime: "7 min read",
    author: "Michael Veri",
    date: "October 2026",
    tags: ["Comparison", "EP Evaluator", "Method Verification", "CLIA", "VeritaCheck®"],
    featured: false,
  },
  {
    slug: "post-analytical-critical-values-corrected-reports",
    title: "The Last Mile: Why a Correct Result Still Reaches the Patient Wrong",
    summary: "A former Joint Commission surveyor on the post-analytical phase: the critical value list your medical staff should own, the read-back that confirms a call was actually received, the prompt notification CLIA requires for a corrected report under 42 CFR 493.1291(k), and the autoverification rules quietly releasing results no one reads.",
    category: "Post-Analytical",
    readTime: "9 min read",
    author: "Michael Veri",
    date: "September 2026",
    tags: ["Post-Analytical", "Critical Values", "Corrected Reports", "Autoverification", "VeritaMap®"],
    featured: true,
  },
  {
    slug: "proficiency-testing-clia-pt-referral",
    title: "Proficiency Testing Under CLIA: The Rules Labs Get Wrong, and the Mistake That Ends Careers",
    summary: "A former Joint Commission surveyor on CLIA proficiency testing: what needs PT after the 2024 regulated-analyte change, how PT is graded, how to cover what PT does not with a documented twice-yearly accuracy check, and the PT referral rule that can end the laboratory director's and owner's careers.",
    category: "Proficiency Testing",
    readTime: "14 min read",
    author: "Michael Veri",
    date: "August 2026",
    tags: ["Proficiency Testing", "PT Referral", "CLIA", "Subpart I", "VeritaPT™"],
    featured: true,
  },
  {
    slug: "tjc-laboratory-inspection-what-to-expect",
    title: "The Anatomy of a Joint Commission Laboratory Survey",
    summary: "A former Joint Commission surveyor walks through a laboratory survey phase by phase: the opening, the tour, proficiency testing and license review, the records and tracers where most findings live, personnel, observed procedures, and the summation on the SAFER matrix. Then how to turn that method into a mock inspection that finds your gaps first.",
    category: "Inspection Readiness",
    readTime: "18 min read",
    author: "Michael Veri",
    date: "July 2026",
    tags: ["Inspection Readiness", "TJC", "Tracer Methodology", "Mock Inspection", "SAFER Matrix"],
    featured: true,
  },
  {
    slug: "verifying-reference-intervals",
    title: "Verifying Reference Intervals When You Cannot Establish Them: A Practical Guide for the Real-World Laboratory",
    summary: "Most reference intervals were inherited, not verified. CLIA does not require most laboratories to establish reference intervals; it requires them to verify the ones they use are appropriate for their patients. The three tiers of establish, verify, and documented review, how to define reference individuals, the CLSI EP28-A3c 20-sample verification, and re-verifying when the method changes.",
    category: "Reference Intervals",
    readTime: "10 min read",
    author: "Michael Veri",
    date: "July 2026",
    tags: ["Reference Intervals", "CLSI EP28-A3c", "CLIA", "Verification", "VeritaCheck®"],
    featured: false,
  },
  {
    slug: "quality-control-testing-into-compliance",
    title: "When Quality Control Stops Working: The Out-of-Range Result You Are Supposed to Investigate",
    summary: "A perfect QC chart is not the goal. The two ways laboratories quietly silence an out-of-range control, repeating until it passes and setting limits too wide, plus the deeper question of designing QC to each method's sigma. With the Barr testing-into-compliance line and the CLIA standards that govern corrective action.",
    category: "Quality Control",
    readTime: "11 min read",
    author: "Michael Veri",
    date: "June 2026",
    tags: ["Quality Control", "Westgard Rules", "Levey-Jennings", "CLIA", "VeritaQC™"],
    featured: false,
  },
  {
    slug: "cost-per-reportable-test-four-layer-framework",
    title: "What Your Tests Actually Cost: A Four-Layer CPRT Framework for Clinical Laboratories",
    summary: "Most labs answer the cost question with reagent cost alone. CLSI GP11-A defines a four-layer framework (reagents, labor, equipment, overhead) where each layer answers a different financial question. Here is how to match the layer to the question, how to compare configurations honestly, and what to do this quarter.",
    category: "Lab Economics",
    readTime: "12 min read",
    author: "Michael Veri",
    date: "May 2026",
    tags: ["CPRT", "CLSI GP11-A", "Lab Economics", "VeritaOps™", "CFO"],
    featured: true,
  },
  {
    slug: "why-veritacheck-vs-legacy-verification",
    title: "Why VeritaCheck® vs. Legacy Verification Software",
    summary: "Side-by-side comparison authored for lab directors evaluating a tool change. Four dimensions: cost (a published $299 first year, $499/yr after, vs. per-seat licensing with unpublished pricing), time-to-first-study, integration breadth across the VeritaAssure platform, and compliance defensibility under 42 CFR Part 493.",
    category: "Product Positioning",
    readTime: "5 min read",
    author: "Veritas Lab Services",
    date: "May 2026",
    tags: ["VeritaCheck®", "Method Verification", "CLIA", "Lab Software"],
    featured: false,
  },
  {
    slug: "manual-logs-why-most-labs-should-stop",
    title: "Manual Logs: Why We Used Them, and Why Most Labs Should Stop",
    summary: "Manual logs were invented to solve a memory problem in labs that had one or two computers. In 2026, the log is the source of the error that transcribed-result review was designed to catch. Here is when to retire it.",
    category: "Lab Operations",
    readTime: "6 min read",
    author: "Michael Veri",
    date: "May 2026",
    tags: ["Manual Logs", "LIS", "Direct Entry", "Transcription Error", "Transcription Review"],
    featured: false,
  },
  {
    slug: "how-veritaassure-trains-lab-leaders",
    title: "How VeritaAssure® Trains the Next Generation of Lab Leaders",
    summary: "Most lab directors learn compliance the hard way. VeritaAssure® changes that. Here is how the modules work as a leadership development curriculum.",
    category: "Leadership Development",
    readTime: "14 min read",
    author: "Michael Veri",
    date: "March 2026",
    tags: ["Leadership Development", "Lab Director", "CLIA", "VeritaAssure®"],
    featured: false,
  },
  {
    slug: "clia-calibration-verification-method-comparison",
    title: "CLIA Calibration Verification and Method Comparison: What Lab Managers Actually Need to Know",
    summary: "Calibration verification is an accuracy study. Correlation is a precision study. Most labs are doing both wrong. Spending money on kits they don't need and missing the TJC 6-month-plus-20-day compliance window that would eliminate the stress entirely.",
    category: "Regulatory Compliance",
    readTime: "12 min read",
    author: "Michael Veri",
    date: "March 2026",
    tags: ["CLIA", "Calibration Verification", "Method Comparison", "Compliance"],
    featured: false,
  },
  {
    slug: "ep26-reagent-lot-verification",
    title: "CLSI EP26 Reagent Lot Verification: A Working Protocol for Clinical Laboratories",
    summary: "A new reagent lot can shift your results before a single control flags it. Here is what CLSI EP26 (2nd Edition) actually asks for, how to run it, the sample count and acceptance criterion the medical director owns, and where laboratories get it wrong.",
    category: "Regulatory Compliance",
    readTime: "9 min read",
    author: "Michael Veri",
    date: "June 2026",
    tags: ["EP26", "Reagent Lot Verification", "CLIA", "Lot-to-Lot"],
    featured: false,
  },
  {
    slug: "clia-tea-what-lab-directors-dont-know",
    title: "CLIA Allowable Error (TEa): What It Is, Where to Find It, and Why Most Lab Directors Don't Know About It",
    summary: "In 200+ inspections as a Joint Commission surveyor, I regularly saw labs evaluate calibration verification against manufacturer criteria, unaware that CLIA publishes a PT acceptance limit a medical director or designee may adopt. Here's where to find it and what it was written to do.",
    category: "Regulatory Compliance",
    readTime: "10 min read",
    author: "Michael Veri",
    date: "March 2026",
    tags: ["CLIA TEa", "Allowable Error", "Calibration Verification", "CFR"],
    featured: false,
  },
  {
    slug: "calibration-verification-requirements-clia",
    title: "Calibration Verification Requirements Under CLIA: What Every Lab Director Needs to Know",
    summary: "Calibration verification is one of the most consistently cited deficiencies in CLIA and CAP inspections. This article covers what the regulation requires, when out-of-cycle verification is triggered, and what your documentation must include.",
    category: "Regulatory Compliance",
    readTime: "8 min read",
    author: "Michael Veri",
    date: "April 2026",
    tags: ["CLIA", "Calibration Verification", "42 CFR 493.1255", "Inspection"],
    featured: false,
  },
  {
    slug: "how-to-perform-method-comparison-study",
    title: "How to Perform a Method Comparison Study in Your Clinical Laboratory",
    summary: "A practical guide to running a method comparison study: specimen requirements, regression statistics, acceptance criteria, and common mistakes that lead to inspection findings.",
    category: "Method Evaluation",
    readTime: "10 min read",
    author: "Michael Veri",
    date: "April 2026",
    tags: ["Method Comparison", "Correlation", "CLSI EP09", "CAP"],
    featured: false,
  },
  {
    slug: "how-to-validate-veritacheck-clia",
    title: "How to Validate VeritaCheck® for Your Clinical Laboratory",
    summary: "A step-by-step guide to completing IQ/OQ/PQ software validation for VeritaCheck®, with a free downloadable template. Most labs finish in under two hours.",
    category: "Software Validation",
    readTime: "8 min read",
    author: "Michael Veri",
    date: "April 2026",
    tags: ["Software Validation", "IQ/OQ/PQ"],
    featured: false,
  },
  {
    slug: "precision-verification-report-interpretation-guide",
    title: "Precision Verification Report Interpretation Guide",
    summary: "How to read every field, table, and chart on a VeritaCheck® precision verification report, and how each one maps to 42 CFR §493 and CLSI EP15-A3.",
    category: "VeritaCheck® Reports",
    readTime: "8 min read",
    author: "Michael Veri",
    date: "May 2026",
    tags: ["Precision Verification", "CLSI EP15-A3", "VeritaCheck®"],
    featured: false,
  },
  {
    slug: "laboratory-inventory-management",
    title: "Laboratory Inventory Management: Stop Guessing, Start Using the Math",
    summary: "Most labs manage inventory by feel. This guide covers the reorder point formula, burn rate, lead time, safety stock, and standing order discipline - the system that prevents stockouts without overspending.",
    category: "Lab Operations",
    readTime: "10 min read",
    author: "Michael Veri",
    date: "April 2026",
    tags: ["Inventory Management", "Lab Operations", "Par Level", "Supply Chain"],
    featured: false,
  },
];

// Newest article first. Derive a sortable key from each "Month YYYY" date string
// (month names do not string-sort) so the newest post is always the featured/top
// article and the list below it stays reverse-chronological, with no manual
// reordering when a new article is added. Array.sort is stable, so same-month
// articles keep their source order.
const MONTH_INDEX: Record<string, number> = {
  January: 0, February: 1, March: 2, April: 3, May: 4, June: 5,
  July: 6, August: 7, September: 8, October: 9, November: 10, December: 11,
};
function publishKey(dateStr: string): number {
  const [month, year] = dateStr.split(" ");
  return Number(year) * 12 + (MONTH_INDEX[month] ?? 0);
}
const sortedArticles = [...articles].sort((a, b) => publishKey(b.date) - publishKey(a.date));

const tools = [
  {
    slug: "clia-tea-lookup",
    title: "CLIA TEa Lookup Tool",
    description: `Search the CLIA proficiency testing acceptance limits for ${teaData.length} analytes, from 42 CFR Part 493, Subpart I. Free, no login required.`,
    badge: "Free Tool",
  },
];

const comingSoon = [
  { title: "EP15 Precision Verification: A Step-by-Step Guide for Clinical Labs", category: "EP Studies" },
  { title: "How to Run a CLIA-Compliant Method Comparison Without Commercial Kits", category: "Cost Savings" },
  { title: "The 10 Most Cited CLIA Deficiencies: and How to Fix Them Before Your Survey", category: "Inspection Readiness" },
];

export default function ResourcesPage() {

    useSEO({ title: "Resources | CLIA Compliance Guides for Clinical Laboratories", description: "Free guides and articles on CLIA compliance, performance verification, calibration verification, proficiency testing, and laboratory inspection preparation." });
return (
    <div className="min-h-screen bg-background">

      {/* Hero */}
      <section className="border-b border-border bg-gradient-to-br from-primary/8 via-transparent to-transparent">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-14 sm:py-20">
          <Badge variant="outline" className="mb-4 text-primary border-primary/30 bg-primary/5 font-medium">
            Resources
          </Badge>
          <h1 className="font-serif text-3xl sm:text-4xl font-bold tracking-tight mb-4 leading-tight">
            Clinical Laboratory Knowledge Base
          </h1>
          <p className="text-muted-foreground text-lg max-w-2xl leading-relaxed">
            Practical, regulation-backed guidance for lab directors and managers, written by a former Joint Commission Surveyor with 200+ facility inspections. No filler, no generic advice.
          </p>
        </div>
      </section>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 space-y-14">

        {/* Featured article */}
        <section>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-4">Latest Article</div>
          {sortedArticles.slice(0, 1).map(article => (
            <Link key={article.slug} href={`/resources/${article.slug}`}>
              <Card className="border-primary/20 hover:border-primary/40 hover:shadow-md transition-all cursor-pointer group">
                <CardContent className="p-6 sm:p-8">
                  <div className="flex flex-wrap gap-2 mb-3">
                    <Badge variant="outline" className="text-primary border-primary/30 bg-primary/5 text-xs">{article.category}</Badge>
                    {article.tags.slice(1).map(tag => (
                      <Badge key={tag} variant="outline" className="text-muted-foreground text-xs">{tag}</Badge>
                    ))}
                  </div>
                  <h2 className="font-serif text-xl sm:text-2xl font-bold mb-3 group-hover:text-primary transition-colors leading-tight">
                    {article.title}
                  </h2>
                  <p className="text-muted-foreground leading-relaxed mb-4 text-sm sm:text-base">
                    {article.summary}
                  </p>
                  <div className="flex items-center justify-between flex-wrap gap-3">
                    <div className="flex items-center gap-4 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1"><User size={12} /> {article.author}</span>
                      <span className="flex items-center gap-1"><Clock size={12} /> {article.readTime}</span>
                      <span>{article.date}</span>
                    </div>
                    <Button size="sm" className="bg-primary text-primary-foreground text-xs">
                      Read Article <ChevronRight size={12} className="ml-1" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </section>

        {/* Free Downloads */}
        <section>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-4">Free Downloads</div>
          <div className="grid sm:grid-cols-2 gap-3">
            {[
              {
                title: "VeritaCheck® CLSI Compliance Matrix",
                desc: "One-page landscape reference mapping the core VeritaCheck® verification study types to CLSI, CLIA (42 CFR), CAP, and TJC standards.",
                url: "/api/downloads/clsi-compliance-matrix",
                filename: "VeritaCheck_CLSI_Compliance_Matrix.pdf",
                icon: Shield,
              },
              {
                title: "VeritaCheck® Software Validation Template",
                desc: "4-page fillable template to document your laboratory's review and director approval of VeritaCheck® before placing it into service.",
                url: "/api/downloads/software-validation-template",
                filename: "VeritaCheck_Software_Validation_Template.pdf",
                icon: CheckCircle2,
              },
              {
                title: "Specimen Tube Labeling Guide",
                desc: "One-page visual guide to labeling specimen tubes the right way: the barcode-scannable 'best dressed' tube plus the eight most common errors that stall analyzers and slow turnaround. Print it and post it at every collection and accessioning station.",
                url: "/api/downloads/specimen-tube-labeling-guide",
                filename: "Specimen_Tube_Labeling_Guide.pdf",
                icon: Tag,
              },
            ].map(({ title, desc, url, filename, icon: Icon }) => (
              <Card key={title} className="border-primary/20 hover:border-primary/40 hover:shadow-md transition-all group">
                <CardContent className="p-5">
                  <div className="flex items-start gap-3 mb-3">
                    <div className="w-9 h-9 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
                      <Icon size={16} className="text-primary" />
                    </div>
                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5 mt-0.5">
                      Free Download
                    </span>
                  </div>
                  <div className="font-semibold text-sm mb-1.5 group-hover:text-primary transition-colors">{title}</div>
                  <p className="text-xs text-muted-foreground leading-relaxed mb-3">{desc}</p>
                  <a
                    href={url}
                    download={filename}
                    className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:text-primary/80 transition-colors"
                  >
                    <Download size={13} /> Download PDF
                  </a>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        {/* Tools */}
        <section>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-4">Free Tools</div>
          <div className="grid sm:grid-cols-2 gap-3">
            {tools.map(({ slug, title, description, badge }) => (
              <Link key={slug} href={`/resources/${slug}`}>
                <Card className="hover:border-primary/40 hover:shadow-md transition-all cursor-pointer group h-full">
                  <CardContent className="p-5">
                    <div className="flex items-start gap-3">
                      <div className="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                        <Search size={16} className="text-primary" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2 mb-1">
                          <span className="font-semibold text-sm group-hover:text-primary transition-colors">{title}</span>
                          <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5">{badge}</span>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">{description}</p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </Link>
            ))}
          </div>
        </section>

        {/* Second article */}
        {sortedArticles.slice(1).map(article => (
          <Link key={article.slug} href={`/resources/${article.slug}`}>
            <Card className="hover:border-primary/30 hover:shadow-sm transition-all cursor-pointer group">
              <CardContent className="p-5 sm:p-6">
                <div className="flex flex-wrap gap-2 mb-2">
                  <Badge variant="outline" className="text-primary border-primary/30 bg-primary/5 text-xs">{article.category}</Badge>
                </div>
                <h3 className="font-serif text-lg font-bold mb-2 group-hover:text-primary transition-colors leading-tight">{article.title}</h3>
                <p className="text-muted-foreground text-sm leading-relaxed mb-3">{article.summary}</p>
                <div className="flex items-center gap-4 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1"><User size={11} /> {article.author}</span>
                  <span className="flex items-center gap-1"><Clock size={11} /> {article.readTime}</span>
                  <span>{article.date}</span>
                </div>
              </CardContent>
            </Card>
          </Link>
        ))}

        {/* Coming soon */}
        <section>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-4">Coming Soon</div>
          <div className="grid sm:grid-cols-2 gap-3">
            {comingSoon.map(({ title, category }) => (
              <Card key={title} className="border-dashed border-border opacity-70">
                <CardContent className="p-4">
                  <Badge variant="outline" className="text-muted-foreground text-xs mb-2">{category}</Badge>
                  <p className="text-sm font-medium text-muted-foreground">{title}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        {/* Newsletter */}
        <NewsletterSignup variant="card" source="resources-page" />

        {/* CTA */}
        <section className="rounded-2xl bg-primary text-primary-foreground p-8 text-center">
          <FlaskConical size={28} className="mx-auto mb-3 opacity-80" />
          <h2 className="font-serif text-xl font-bold mb-2">Put the knowledge to work.</h2>
          <p className="text-primary-foreground/80 text-sm max-w-md mx-auto mb-5">
            VeritaCheck® runs the studies described in these articles automatically: calibration verification, method comparison, and EP15 precision verification, with CFR-cited PDF reports.
          </p>
          <Button asChild size="lg" className="bg-white text-primary hover:bg-white/90 font-semibold">
            <Link href="/veritacheck">Run a Free Study <ChevronRight size={15} className="ml-1" /></Link>
          </Button>
        </section>

      </div>
    </div>
  );
}
