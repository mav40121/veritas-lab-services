import { useSEO } from "@/hooks/useSEO";
import { Link } from "wouter";
import { useAuth } from "@/components/AuthContext";
import { useHiddenModules } from "@/hooks/useHiddenModules";
import { screenPathModule } from "@shared/moduleVisibility";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  FlaskConical, Map, ClipboardCheck, Award, Users, FileText,
  ChevronRight, CheckCircle2, Download, Shield, Play, CalendarDays,
  TestTubes, ClipboardList, Activity,
  BarChart3, TrendingUp, Clock, Boxes, Calculator, Gauge, Wrench, Newspaper,
} from "lucide-react";

const COMPLIANCE_MODULES = [
  {
    href: "/veritacheck",
    label: "VeritaCheck®",
    desc: "EP Study Analysis",
    detail:
      "Calibration Verification / Linearity, Correlation / Method Comparison, Precision, Reagent Lot Verification (EP26), QC Lot Verification (C24-Ed4), and Coagulation New Lot studies. CFR-cited PDF reports with signature block on page 1.",
    badge: "Live",
    badgeColor: "emerald",
    icon: FlaskConical,
    color: "text-teal-600 bg-teal-500/10 border-teal-500/20",
  },
  {
    href: "/veritamap",
    label: "VeritaMap®",
    desc: "Test Menu Regulatory Mapping",
    detail:
      "Map every instrument and analyte in your lab with CLIA complexity and specialty. More than 300 instruments and manual procedures across 18 departments. Feeds VeritaCheck® instrument selection, VeritaComp™ competency programs, and VeritaPT™ coverage.",
    badge: "Live",
    badgeColor: "emerald",
    icon: Map,
    color: "text-blue-600 bg-blue-500/10 border-blue-500/20",
  },
  {
    href: "/veritascan",
    label: "VeritaScan®",
    desc: "Inspection Readiness",
    detail:
      "173 compliance items across 10 domains aligned to TJC and CAP standards. Know exactly where you stand before a surveyor arrives. Executive summary and full PDF export.",
    badge: "Live",
    badgeColor: "emerald",
    icon: ClipboardCheck,
    color: "text-purple-600 bg-purple-500/10 border-purple-500/20",
  },
  {
    href: "/veritacomp",
    label: "VeritaComp™",
    desc: "Competency Management",
    detail:
      "Technical competency using all 6 CLIA assessment elements, plus waived and non-technical programs. Competency timelines (Initial, 6-month, Annual). Quiz engine with addendum PDF.",
    badge: "Live",
    badgeColor: "emerald",
    icon: Award,
    color: "text-amber-600 bg-amber-500/10 border-amber-500/20",
  },
  {
    href: "/veritastaff",
    label: "VeritaStaff™",
    desc: "Personnel Management",
    detail:
      "Employee roster with CLIA role assignments (LD, CC, TC, TS, GS, TP) and specialty tracking. CMS 209 Laboratory Personnel Report auto-generation. NYS additional requirements supported.",
    badge: "Live",
    badgeColor: "emerald",
    icon: Users,
    color: "text-orange-600 bg-orange-500/10 border-orange-500/20",
  },
  {
    href: "/veritalab",
    label: "VeritaLab™",
    desc: "Certificate and Accreditation Tracking",
    detail:
      "Track CLIA, CAP, TJC, ISO 15189, state licenses, lab director licenses, and vendor agreements, with COLA and others under Other. Advance email reminders at 9 months, 6 months, 3 months, 30 days, and at expiration. Document archive for certificate PDFs.",
    badge: "Live",
    badgeColor: "emerald",
    icon: FileText,
    color: "text-green-600 bg-green-500/10 border-green-500/20",
  },
  {
    href: "/veritadc",
    label: "VeritaDC™",
    formerly: "Formerly VeritaPolicy",
    desc: "Policy and Document Control",
    detail:
      "A document control system for the lab: load policies, procedures, and forms, keep version history, capture director approval, and document periodic reviews. Tracks the policies required under CLIA (42 CFR 493) and crosswalks each one to TJC and CAP; COLA and AABB citations are being verified. Mark any requirement or a whole section N/A, and enter the same policy name against every requirement it covers. Inspection-ready PDF report with a readiness score.",
    badge: "Live",
    badgeColor: "emerald",
    icon: Shield,
    color: "text-teal-600 bg-teal-500/10 border-teal-500/20",
  },
  {
    href: "/veritaqc-app",
    publicHref: "/demo/qc",
    label: "VeritaQC™",
    desc: "Daily QC + Westgard Multi-Rule Evaluator",
    detail:
      "Tech-facing daily QC entry with real-time Westgard rule evaluation (1-2s, 1-3s, 2-2s, R-4s, 4-1s, N-x bias, N-T trend). Required corrective action capture on every rejection. Daily review feed across all lots with missing-CA triage filter. Monthly review PDF with on-page-1 attestation and inline Levey-Jennings chart. Per-lab and per-analyte rule configuration (CLSI C24 supports lab-set bias and trend counts).",
    badge: "Live",
    badgeColor: "emerald",
    icon: Activity,
    color: "text-green-600 bg-green-500/10 border-green-500/20",
  },
  {
    href: "/veritatrack",
    label: "VeritaTrack™",
    desc: "Regulatory Compliance Calendar",
    detail:
      "Track every timed regulatory task: calibration verification, correlations, competency, equipment calibration, QC review, and more. One-click import of your VeritaMap® test menu. Sign-off logging with initials and dates. Excel export in a standard regulatory-calendar layout.",
    badge: "Live",
    badgeColor: "emerald",
    icon: CalendarDays,
    color: "text-indigo-600 bg-indigo-500/10 border-indigo-500/20",
  },
  {
    href: "/veritapt",
    label: "VeritaPT™",
    desc: "Proficiency Testing Tracker",
    detail:
      "Reads your VeritaMap® test menu, checks each analyte against CLIA PT requirements, and surfaces gaps, recommended programs, and current coverage. Tracks CAP, API, and WSLH enrollments. Analytes with no PT program count as coverage when you record twice-yearly accuracy verification under 42 CFR 493.1236(c), with 8 method options.",
    badge: "Live",
    badgeColor: "emerald",
    icon: TestTubes,
    color: "text-cyan-600 bg-cyan-500/10 border-cyan-500/20",
  },
  {
    href: "/veritaresponse",
    label: "VeritaResponse™",
    desc: "Post-Survey Deficiency Response",
    detail:
      "When you get cited, VeritaResponse™ replaces Word documents and email threads with one tracked finding and a due-date clock per accreditor (CMS-2567 10 days, CAP 30 days, TJC 60 days, COLA and AABB as soft targets, ISO 15189 as your accreditation body sets). Renders a CMS-2567-compatible Plan of Correction PDF with all 5 POC elements labeled. Surfaces your most recent VeritaCheck study when the finding cites a 42 CFR 493 standard, so you can show the surveyor what you had already done.",
    badge: "Live",
    badgeColor: "emerald",
    icon: ClipboardList,
    color: "text-rose-600 bg-rose-500/10 border-rose-500/20",
  },
  {
    href: "/equipment-app",
    label: "VeritaMaintain™",
    desc: "Equipment Maintenance",
    detail:
      "Track every instrument's maintenance and function-check schedule, log each event with who performed it and when, and see what is overdue at a glance. Supports the maintenance and function-check records required under CLIA 42 CFR 493.1254, with optional maintenance-due email reminders.",
    badge: "Live",
    badgeColor: "emerald",
    icon: Wrench,
    color: "text-slate-600 bg-slate-500/10 border-slate-500/20",
  },
];

const OPERATIONS_MODULES = [
  {
    href: "/calculator",
    label: "VeritaBench™",
    desc: "Free quick benchmarking tool",
    detail:
      "One-page benchmarking against published productivity targets. Free. No sign-in. A quick pulse check on whether your lab's productive hours per billable test fall inside, above, or below the benchmark for your facility type.",
    badge: "Live",
    badgeColor: "emerald",
    icon: BarChart3,
    color: "text-teal-600 bg-teal-500/10 border-teal-500/20",
  },
  {
    href: "/veritabench",
    label: "VeritaPace™",
    desc: "Monthly data and trends",
    detail:
      "Month-over-month productivity tracking with billable tests, productive hours, FTE, overtime, and trend lines. Built for lab managers who report up to the C-suite on operational performance.",
    badge: "Live",
    badgeColor: "emerald",
    icon: TrendingUp,
    color: "text-blue-600 bg-blue-500/10 border-blue-500/20",
  },
  {
    href: "/veritabench/staffing",
    publicHref: "/demo/operations",
    label: "VeritaShift™",
    desc: "By-hour demand analysis",
    detail:
      "Hour-by-hour workload analysis for shift design and FTE planning. Shows where staffed capacity matches demand and where the gaps are. Useful for justifying coverage decisions to administration.",
    badge: "Live",
    badgeColor: "emerald",
    icon: Clock,
    color: "text-purple-600 bg-purple-500/10 border-purple-500/20",
  },
  {
    href: "/veritabench/pi",
    label: "VeritaQA™",
    desc: "Department quality metrics",
    detail:
      "Performance Improvement dashboard for department-level quality indicators. Track metric trends, targets, and corrective actions. Designed to support your PI program without the spreadsheet burden.",
    badge: "Live",
    badgeColor: "emerald",
    icon: Gauge,
    color: "text-amber-600 bg-amber-500/10 border-amber-500/20",
  },
  {
    href: "/veritastock",
    label: "VeritaStock™",
    desc: "Reagent and supply tracking",
    detail:
      "Lot tracking, expiration alerts, calculated par levels, FIFO rotation prompts, and burn-rate-based reorder triggers. Built to replace the spreadsheets most labs use today for inventory.",
    badge: "Live",
    badgeColor: "emerald",
    icon: Boxes,
    color: "text-orange-600 bg-orange-500/10 border-orange-500/20",
  },
  {
    href: "/veritaops-app",
    publicHref: "/demo/cprt",
    label: "VeritaOps™",
    desc: "Cost per reportable test (CPRT)",
    detail:
      "Layered cost-per-reportable-test calculator: reagents and supplies, plus staff time, with capital depreciation and overhead as opt-in layers. Built on CLSI GP11-A cost accounting principles. Answers the build vs buy and charge-master questions with transparent math the laboratory director can defend.",
    badge: "Live",
    badgeColor: "emerald",
    icon: Calculator,
    color: "text-teal-600 bg-teal-500/10 border-teal-500/20",
  },
];

const DOWNLOADS = [
  {
    title: "VeritaCheck® CLSI Compliance Matrix",
    desc: "One-page landscape reference. Maps the core VeritaCheck® verification study types to the CLSI guidelines and 42 CFR Part 493 sections they support, with CAP and TJC references.",
    badge: "Free Download",
    url: "/api/downloads/clsi-compliance-matrix",
    filename: "VeritaCheck_CLSI_Compliance_Matrix.pdf",
    icon: Shield,
  },
  {
    title: "VeritaCheck® Software Validation Template",
    desc: "4-page fillable template. A structured workflow to document your lab's functional check of VeritaCheck® before placing it into service.",
    badge: "Free Download",
    url: "/api/downloads/software-validation-template",
    filename: "VeritaCheck_Software_Validation_Template.pdf",
    icon: CheckCircle2,
  },
];

function BadgePill({ label, color }: { label: string; color: string }) {
  return (
    <span
      className={`text-[9px] font-semibold border rounded px-1.5 py-0.5 leading-none ${
        color === "emerald"
          ? "bg-emerald-500/15 text-emerald-600 border-emerald-500/25"
          : "bg-amber-500/15 text-amber-600 border-amber-500/25"
      }`}
    >
      {label}
    </span>
  );
}

// Features that come with every suite plan and aren't modules (Michael 2026-11-12, Q297 = 1: the digest stays a feature,
// with a tile here so it can be found). Signed in, the tile opens the digest in the active lab (the bare /digest route
// resolves it); signed out, it goes to pricing, since the digest has no public page.
const INCLUDED_FEATURES = [
  {
    href: "/digest",
    publicHref: "/pricing",
    label: "Compliance Digest",
    desc: "Monthly or Quarterly Compliance Summary",
    detail:
      "One summary of the lab's compliance status each month or quarter, built from the numbers each module already shows: competency, proficiency testing, certificates, policies, QC, equipment, inventory, open findings and new tests added. Each lab picks the frequency, sections and audience, and whether staff acknowledge it. A draft is ready when the period ends, a lab leader publishes it, and the PDF can carry a medical director or designee review box.",
    badge: "Included",
    badgeColor: "emerald",
    icon: Newspaper,
    color: "text-teal-600 bg-teal-500/10 border-teal-500/20",
  },
];

function ModuleGrid({ modules }: { modules: typeof COMPLIANCE_MODULES }) {
  // A module with no public page has a publicHref: logged-out visitors go to its
  // demo instead of landing on the app's sign-in gate.
  const { isLoggedIn } = useAuth();
  // B17: a module hidden for this person in their lab isn't listed (shared/moduleVisibility.ts).
  const hidden = useHiddenModules();
  return (
    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
      {modules.filter(({ href }: any) => !hidden.has(screenPathModule(href) ?? "")).map(({ href, publicHref, label, desc, detail, badge, badgeColor, icon: Icon, color, formerly }: any) => (
        <Link key={href} href={!isLoggedIn && publicHref ? publicHref : href}>
          <Card className="h-full hover:border-primary/40 hover:shadow-md transition-all cursor-pointer group">
            <CardContent className="p-5">
              <div className="flex items-start justify-between mb-3">
                <div className={`w-10 h-10 rounded-lg flex items-center justify-center border ${color}`}>
                  <Icon size={18} />
                </div>
                <BadgePill label={badge} color={badgeColor} />
              </div>
              <div className="font-semibold text-sm group-hover:text-primary transition-colors mb-0.5">
                {label}
              </div>
              {formerly && (
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground/70 mb-0.5">{formerly}</div>
              )}
              <div className="text-xs text-muted-foreground font-medium mb-2">{desc}</div>
              <p className="text-xs text-muted-foreground leading-relaxed">{detail}</p>
              <div className="mt-3 flex items-center gap-1 text-xs text-primary font-medium">
                Learn more <ChevronRight size={11} />
              </div>
            </CardContent>
          </Card>
        </Link>
      ))}
    </div>
  );
}

export default function VeritaAssurePage() {
    const { isLoggedIn } = useAuth();
    useSEO({ title: "VeritaAssure® | Lab Compliance Software Suite for Clinical Laboratories", description: "The complete laboratory compliance platform. VeritaCheck®, VeritaMap®, VeritaScan®, VeritaTrack™, VeritaDC™, and more, built by a former Joint Commission surveyor with 200+ facility inspections." });
return (
    <div className="min-h-screen bg-background">

      {/* Hero */}
      <section className="border-b border-border bg-gradient-to-br from-primary/10 via-primary/4 to-transparent">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-16 sm:py-20">
          <Badge
            variant="outline"
            className="mb-4 text-primary border-primary/30 bg-primary/5 font-medium"
          >
            The Complete Suite
          </Badge>
          <h1 className="font-serif text-4xl sm:text-5xl font-bold tracking-tight mb-4 leading-tight">
            VeritaAssure&#174;
          </h1>
          <p className="text-xl text-primary font-semibold mb-3">
            Confidence and clarity for lab compliance and operations.
          </p>
          <p className="text-muted-foreground text-lg max-w-2xl leading-relaxed mb-8">
            VeritaAssure&#174; is the integrated laboratory platform from Veritas Lab Services, LLC:
            eighteen modules across two streams. Twelve compliance modules (performance verification,
            inspection readiness, test menu mapping, competency, personnel, policy, QC, and equipment maintenance) and six
            operations modules (productivity benchmarking, staffing, quality metrics, cost per reportable test,
            and inventory). Built by a former TJC laboratory surveyor with 200+ facility inspections.
            Browser-based. No desktop software. No installation.
          </p>
          {!isLoggedIn && (
            <div className="flex flex-wrap gap-3">
              <Button asChild size="lg" className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold">
                <Link href="/demo">
                  <Play size={15} className="mr-1.5" /> View Live Demo
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link href="/login">
                  Get Started <ChevronRight size={14} className="ml-1" />
                </Link>
              </Button>
            </div>
          )}
        </div>
      </section>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-14 space-y-16">

        {/* Module Grid — all eighteen modules, two streams under one suite */}
        <section>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-2">
            Compliance
          </div>
          <p className="text-sm text-muted-foreground mb-6 max-w-2xl">
            Twelve modules for staying inspection-ready: performance verification, test menu mapping,
            competency, personnel, policy, QC, equipment maintenance, and more.
          </p>
          <ModuleGrid modules={COMPLIANCE_MODULES} />
        </section>

        {/* Operations stream */}
        <section>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-2">
            Operations
          </div>
          <p className="text-sm text-muted-foreground mb-6 max-w-2xl">
            Six modules for when the question is not whether the lab is compliant, but whether the lab is
            running well: benchmarking, staffing, quality metrics, cost per reportable test, and inventory.
          </p>
          <ModuleGrid modules={OPERATIONS_MODULES} />
        </section>

        {/* Included with every suite plan: features, not modules (Q297 = 1) */}
        <section data-testid="included-features">
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-2">
            Included in every plan
          </div>
          <p className="text-sm text-muted-foreground mb-6 max-w-2xl">
            Part of every Clinic, Community, Hospital and System plan, at no added cost. These work across the
            modules above rather than being modules of their own.
          </p>
          <ModuleGrid modules={INCLUDED_FEATURES as typeof COMPLIANCE_MODULES} />
        </section>

        {/* Free Downloads */}
        <section>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-2">
            Free Downloads
          </div>
          <p className="text-sm text-muted-foreground mb-5 max-w-2xl">
            Two documents to help your lab review and deploy VeritaCheck&#174; for compliance documentation.
            No login required.
          </p>
          <div className="grid sm:grid-cols-2 gap-4">
            {DOWNLOADS.map(({ title, desc, badge, url, filename, icon: Icon }) => (
              <Card key={title} className="border-primary/20 hover:border-primary/40 hover:shadow-md transition-all group">
                <CardContent className="p-5">
                  <div className="flex items-start gap-3 mb-3">
                    <div className="w-10 h-10 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
                      <Icon size={18} className="text-primary" />
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5">
                        {badge}
                      </span>
                    </div>
                  </div>
                  <div className="font-semibold text-sm mb-2 group-hover:text-primary transition-colors">
                    {title}
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed mb-4">{desc}</p>
                  <a
                    href={url}
                    download={filename}
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:text-primary/80 transition-colors"
                  >
                    <Download size={13} /> Download PDF
                  </a>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        {/* Pricing Summary - hidden for paid users */}
        {!isLoggedIn && (
          <section>
            <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-2">
              Pricing
            </div>
            <p className="text-sm text-muted-foreground mb-5 max-w-2xl">
              Plans are available for labs of all sizes, from Certificate of Waiver clinics to large hospital systems.
              You choose your tier by the number of active seats you need. No setup fees. Cancel anytime.
            </p>
            <div className="mt-2 text-center">
              <Button asChild variant="default" size="sm">
                <Link href="/pricing">
                  View full pricing and feature comparison <ChevronRight size={13} className="ml-1" />
                </Link>
              </Button>
            </div>
          </section>
        )}

        {/* Why VeritaAssure */}
        <section className="rounded-2xl border border-border bg-card p-8">
          <h2 className="font-serif text-2xl font-bold mb-4">Why VeritaAssure&#174;</h2>
          <div className="grid sm:grid-cols-2 gap-x-10 gap-y-3">
            {[
              "Fewer surprises during inspections: know your status before a surveyor arrives.",
              "Clear guidance on regulatory questions aligned to CLIA, CAP, COLA, TJC, and FDA.",
              "Stronger quality systems with structured documentation at every step.",
              "Communicate clear, data-driven assurance to hospital leadership.",
              "Built by a former TJC laboratory surveyor with 200+ facility inspections.",
              "3-5x less expensive than leading desktop verification tools.",
              "No installation, no desktop software: runs in any browser.",
              "CLIA number in the PDF report header, once it is on your account.",
            ].map((item) => (
              <div key={item} className="flex items-start gap-2">
                <CheckCircle2 size={15} className="text-primary mt-0.5 shrink-0" />
                <span className="text-sm text-muted-foreground leading-relaxed">{item}</span>
              </div>
            ))}
          </div>
        </section>

        {/* CTA */}
        <section className="rounded-2xl bg-primary text-primary-foreground p-10 text-center">
          <FlaskConical size={30} className="mx-auto mb-3 opacity-80" />
          <h2 className="font-serif text-2xl font-bold mb-3">
            Ready to see VeritaAssure&#174; in action?
          </h2>
          <p className="text-primary-foreground/80 text-sm max-w-md mx-auto mb-6">
            The live demo runs the core compliance suite (VeritaCheck®, VeritaScan®, VeritaMap®, and VeritaComp™) with sample data for a demonstration lab and generates actual PDF reports. No login required.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Button asChild size="lg" className="bg-white text-primary hover:bg-white/90 font-semibold">
              <Link href="/demo">
                <Play size={15} className="mr-1.5" /> View Live Demo
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="border-white/30 text-white hover:bg-white/10">
              <Link href="/login">
                Create Free Account <ChevronRight size={14} className="ml-1" />
              </Link>
            </Button>
          </div>
        </section>

      </div>
    </div>
  );
}
