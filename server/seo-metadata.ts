import {
  TEA_ARTICLE_FAQ,
  CALVER_ARTICLE_FAQ,
  EP26_ARTICLE_FAQ,
  QC_ARTICLE_FAQ,
  TEA_LOOKUP_FAQ,
  CALVER_REQ_FAQ,
  METHODCOMP_FAQ,
  PRECISION_FAQ,
  TJC_INSPECTION_FAQ,
  MOCK_INSPECTION_FAQ,
  CHOOSE_SOFTWARE_FAQ,
  EPEVAL_COMPARE_FAQ,
  CPRT_FAQ,
  MANUAL_LOGS_FAQ,
  REFINT_ARTICLE_FAQ,
  FAQ_CATEGORIES,
  flattenFaq,
  type FaqQA,
} from "../client/src/lib/faqContent";

export interface SEOMetadata {
  title: string;
  description: string;
  // Optional per-route social share image (absolute URL). When set, static.ts
  // overrides og:image + twitter:image for this route; otherwise the default
  // /og-image.png from client/index.html is used.
  ogImage?: string;
  // Optional per-route structured data (JSON-LD). When present, static.ts
  // injects it as one or more <script type="application/ld+json"> blocks into
  // the served HTML, alongside the site-wide @graph already in index.html.
  // Reference the existing Organization node via {"@id": ".../#organization"}
  // for publisher. A route may supply a single object or an array of objects
  // (e.g. Article + FAQPage + DefinedTerm on the same page).
  jsonLd?: Record<string, unknown> | Record<string, unknown>[];
}

const BASE_URL = "https://www.veritaslabservices.com";

// FAQPage JSON-LD from a list of visible Q&A. The questions/answers are the
// SAME objects the page renders (imported from client/src/lib/faqContent), so
// the structured data is verbatim-identical to the on-page FAQ by construction,
// as Google's FAQ policy and the honest-content rule require.
function faqPageJsonLd(items: FaqQA[]): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((it) => ({
      "@type": "Question",
      name: it.q,
      acceptedAnswer: { "@type": "Answer", text: it.a },
    })),
  };
}

// DefinedTerm JSON-LD for a glossary term the site authoritatively defines.
// inDefinedTermSet points at the page that defines the term, so AI answer
// engines can anchor a citation to that URL.
// termId (e.g. "term-tracer-methodology") gives the term a stable @id fragment on
// the site's canonical origin so an Article node can reference it by @id via
// `about`. Omit it for terms nothing else needs to reference.
function definedTermJsonLd(name: string, description: string, pagePath: string, termId?: string): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "DefinedTerm",
    ...(termId ? { "@id": `${BASE_URL}/#${termId}` } : {}),
    name,
    description,
    inDefinedTermSet: `${BASE_URL}${pagePath}`,
  };
}

// Article JSON-LD for a resource article. Mirrors the shape of the existing
// hand-authored Article nodes (EP26, TEa, QC). articleBody is composed from the
// article's own headline lede, key takeaways, and section headings, copied
// verbatim from the rendered page, so the body signal is faithful with zero
// drift and no fabricated content. An articleBody set here is never replaced:
// enrichArticleBodies() SEEDS its composition from this text and appends the
// page's FAQ and HowTo after it, so the authored prose stays intact and stays
// first. That pass is additive only.
function articleJsonLd(opts: {
  headline: string;
  description: string;
  articleBody: string;
  path: string;
  datePublished: string;
  dateModified?: string;
  // about / mentions connect an Article into the entity graph. `about` points at
  // the DefinedTerm @ids the article authoritatively defines; `mentions` at the
  // product @ids it legitimately touches. Pass only where the prose earns them,
  // never to stuff keywords. isPartOf is added to every article (all resolve to
  // the single #website node in the global @graph).
  about?: Array<Record<string, unknown>>;
  mentions?: Array<Record<string, unknown>>;
}): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: opts.headline,
    description: opts.description,
    articleBody: opts.articleBody,
    image: `${BASE_URL}/og-image.png`,
    // Reference the single authoritative author entity (Person node in the
    // global @graph in client/index.html), rather than an inline Person, so
    // every article resolves to the same author identity for E-E-A-T / GEO.
    author: { "@id": `${BASE_URL}/#michael-veri` },
    publisher: { "@id": `${BASE_URL}/#organization` },
    datePublished: opts.datePublished,
    dateModified: opts.dateModified ?? opts.datePublished,
    inLanguage: "en-US",
    isPartOf: { "@id": `${BASE_URL}/#website` },
    ...(opts.about ? { about: opts.about } : {}),
    ...(opts.mentions ? { mentions: opts.mentions } : {}),
    mainEntityOfPage: `${BASE_URL}${opts.path}`,
  };
}

export const seoMetadataMap: Record<string, SEOMetadata> = {
  "/": {
    title: "VeritaAssure\u00AE Lab Compliance Software | Veritas Lab Services",
    description: "VeritaAssure\u00AE is the all-in-one compliance platform for clinical laboratories. Performance verification, inspection readiness, PT, competency tracking.",
  },
  "/veritaassure": {
    title: "VeritaAssure\u00AE | Lab Compliance Software Suite for Clinical Laboratories",
    description: "The complete laboratory compliance platform. VeritaCheck®, VeritaMap®, VeritaScan®, VeritaTrack™, VeritaDC™, and more, built by a former Joint Commission surveyor with 200+ facility inspections.",
  },
  "/pricing": {
    title: "Pricing | VeritaAssure\u00AE Lab Compliance Software",
    description: "Simple annual pricing for clinical laboratory compliance software. Plans for individual labs, community hospitals, regional hospitals, and multi-lab health systems.",
  },
  "/services": {
    title: "Services | Veritas Lab Services Laboratory Consulting",
    description: "Laboratory consulting led by Michael Veri, MS, MBA, MLS(ASCP), CPHQ, a former TJC Laboratory Surveyor. Mock inspections, productivity analysis, director coverage, and leadership coaching.",
  },
  "/contact": {
    title: "Contact | Veritas Lab Services",
    description: "Get in touch with Veritas Lab Services. Questions about VeritaAssure\u00AE, laboratory consulting, or scheduling a demo.",
  },
  "/team": {
    title: "Our Team | Veritas Lab Services",
    description: "Meet the Veritas Lab Services team: founder Michael Veri, MS, MBA, MLS(ASCP), CPHQ, a former Joint Commission surveyor, and David McCormick.",
  },
  "/faq": {
    title: "FAQ | VeritaAssure\u00AE Lab Compliance Software",
    description: "Frequently asked questions about VeritaAssure\u00AE, CLIA compliance software, performance verification, and laboratory inspection readiness tools.",
    jsonLd: faqPageJsonLd(flattenFaq(FAQ_CATEGORIES)),
  },
  "/getting-started": {
    title: "Getting Started | VeritaAssure\u00AE Lab Compliance Software",
    description: "Get started with VeritaAssure\u00AE. Follow the step-by-step onboarding guide to set up your laboratory compliance platform.",
  },
  "/book": {
    title: "Lab Management 101: A Guide to Laboratory Leadership | Veritas Lab Services",
    description: "Lab Management 101 by Michael Veri, MS, MBA, MLS(ASCP), CPHQ: the forthcoming guide to laboratory leadership. Join the notification list.",
  },
  "/demo": {
    title: "Demo | VeritaAssure\u00AE Lab Compliance & Operations Software",
    description: "Explore VeritaAssure\u00AE in action. Choose from operations tools (productivity, staffing) or the full compliance suite (performance verification, inspection readiness, competency tracking).",
    ogImage: `${BASE_URL}/demo-og.png`,
  },
  "/demo/operations": {
    title: "Operations Demo - Lab Productivity & Staffing Tools | VeritaAssure\u00AE",
    description: "See the operations modules in action. Interactive VeritaBench\u2122 scorecard, VeritaPace\u2122 monthly tracking, VeritaShift\u2122 by-hour staffing, VeritaStock\u2122 inventory, and VeritaOps\u2122 cost per reportable test.",
    ogImage: `${BASE_URL}/demo-og.png`,
  },
  "/demo/compliance": {
    title: "Compliance Suite Demo | VeritaAssure\u00AE Lab Compliance Software",
    description: "Try the VeritaAssure\u00AE compliance demo. Explore VeritaCheck® performance verification, VeritaScan® inspection readiness, VeritaMap® test menu mapping, and VeritaComp™ competency tracking.",
    ogImage: `${BASE_URL}/demo-og.png`,
  },
  "/roadmap": {
    title: "Product Roadmap | VeritaAssure\u00AE Lab Compliance Software",
    description: "See what is coming next for VeritaAssure\u00AE. Upcoming features for clinical laboratory compliance, quality management, and accreditation readiness.",
  },
  "/veritacheck": {
    title: "VeritaCheck\u00AE Performance Verification | CLIA Calibration Verification and Method Comparison",
    description: "Run CLIA Calibration Verification / Linearity, Correlation / Method Comparison, and CLSI EP15 precision studies, and generate surveyor-ready, CFR-cited PDF reports, inside the VeritaAssure compliance platform. Built by a former Joint Commission surveyor.",
  },
  "/veritascan": {
    title: "VeritaScan® | Laboratory Inspection Readiness Checklist Software",
    description: "173-item TJC-standard inspection checklist for clinical laboratories. Track your readiness, identify gaps, and walk into every survey prepared.",
  },
  "/veritamap": {
    title: "VeritaMap® | Clinical Laboratory Test Menu Mapping Software",
    description: "Map your complete laboratory test menu with instrument assignments, reference ranges, and critical values. Built for CLIA compliance and accreditation surveys.",
  },
  "/veritacomp": {
    title: "VeritaComp™ | Laboratory Competency Assessment Software",
    description: "Manage the six CLIA competency elements for every lab employee. Track assessments, generate PDF documentation, and stay survey-ready year-round.",
  },
  "/veritastaff": {
    title: "VeritaStaff™ | Laboratory Staff Roster and HR Compliance Software",
    description: "Maintain your laboratory staff roster with credentials, training records, and compliance tracking. Stay organized for Joint Commission and CLIA surveys.",
  },
  "/veritapt": {
    title: "VeritaPT\u2122 | Proficiency Testing Gap Analyzer for Clinical Labs",
    description: "Identify PT coverage gaps in your laboratory test menu. See which analytes need a PT program or alternative assessment.",
  },
  "/veritalab": {
    title: "VeritaLab™ | Laboratory Certificate and Document Storage Software",
    description: "Centralized storage for laboratory accreditation certificates, licenses, and compliance documents. Never scramble for paperwork during a survey again.",
  },
  "/veritadc": {
    title: "VeritaDC™ | Laboratory Document Control Software",
    description: "Document control for clinical laboratories: manage policies, procedures, and forms with version history, director approval, and periodic reviews. Crosswalks required policies to CLIA and your accreditor, and stays survey-ready.",
  },
  "/veritapolicy": {
    title: "VeritaDC™ | Laboratory Document Control Software",
    description: "Document control for clinical laboratories: manage policies, procedures, and forms with version history, director approval, and periodic reviews. Crosswalks required policies to CLIA and your accreditor, and stays survey-ready.",
  },
  "/resources": {
    title: "Resources | CLIA Compliance Guides for Clinical Laboratories",
    description: "Free guides and articles on CLIA compliance, performance verification, calibration verification, proficiency testing, and laboratory inspection preparation.",
  },
  "/resources/clia-calibration-verification-method-comparison": {
    title: "CLIA Calibration Verification and Method Comparison Guide | Veritas Lab Services",
    description: "A complete guide to CLIA calibration verification and method comparison requirements for clinical laboratories, including documentation and frequency requirements.",
    jsonLd: [
      articleJsonLd({
        headline: "CLIA Calibration Verification and Method Comparison: What Lab Managers Actually Need to Know",
        description: "A complete guide to CLIA calibration verification and method comparison requirements for clinical laboratories, including documentation and frequency requirements.",
        articleBody: "Most labs are spending money on kits they don't need, performing studies on instruments that don't require them, and missing the 20-day window the TJC standard allows on its six-month interval, which takes much of the stress out of the deadline. Here's how to fix all three. Calibration verification is an accuracy study: it measures correctness, not consistency. Correlation/method comparison studies are precision studies: they measure reproducibility across methods. Waived tests (unless the manufacturer's instructions require it) and factory-calibrated instruments do NOT require calibration verification. Both requirements can often be satisfied simultaneously using the same specimens. For a TJC-accredited lab, the window is six months PLUS twenty days. I count it from the director sign-off date, not the data collection date; that is my reading, not wording in the standard. Sections: Why This Matters; Precision vs. Accuracy: The Foundation Everything Else Rests On; What Is Calibration Verification Under CLIA?; What Is a Correlation / Method Comparison Study?; The Efficiency Play: Run Both Studies Simultaneously; The TJC Six-Month-Plus-Twenty-Day Window: The Most Underused Compliance Tool; Designing an Efficient Compliance Program; Frequently Asked Questions; Conclusion.",
        path: "/resources/clia-calibration-verification-method-comparison",
        datePublished: "2026-04-30",
      }),
      faqPageJsonLd(CALVER_ARTICLE_FAQ),
      definedTermJsonLd(
        "Calibration Verification",
        "Calibration verification is an accuracy study: it measures correctness, not consistency.",
        "/resources/clia-calibration-verification-method-comparison",
      ),
    ],
  },
  "/resources/verifying-reference-intervals": {
    title: "How to Verify Reference Intervals Under CLIA: A Practical Guide",
    description: "CLIA requires most laboratories to verify, not establish, reference intervals. The three tiers of establish, verify, and documented review, how to define reference individuals, the CLSI EP28-A3c 20-sample verification, and re-verifying when the method changes.",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "Article",
        headline: "Verifying Reference Intervals When You Cannot Establish Them: A Practical Guide for the Real-World Laboratory",
        description: "CLIA requires most laboratories to verify, not establish, reference intervals. How to run the CLSI EP28-A3c 20-sample verification, defend a documented review when you cannot recruit 20, and re-verify when the method changes.",
        image: `${BASE_URL}/og-image.png`,
        author: {
          "@type": "Person",
          name: "Michael Veri",
          jobTitle: "Owner, Veritas Lab Services, LLC",
          url: `${BASE_URL}/team`,
        },
        publisher: { "@id": `${BASE_URL}/#organization` },
        datePublished: "2026-07-05",
        dateModified: "2026-07-05",
        mainEntityOfPage: `${BASE_URL}/resources/verifying-reference-intervals`,
      },
      {
        "@context": "https://schema.org",
        "@type": "HowTo",
        name: "How to verify a reference interval under CLSI EP28-A3c",
        description: "The 20-sample procedure for verifying that a manufacturer's or published reference interval is appropriate for your laboratory's patient population.",
        step: [
          { "@type": "HowToStep", name: "Define your reference individuals", text: "Set written inclusion and exclusion criteria before you begin: age range and sex distribution for the analyte, a health-status screen, medication and condition exclusions, and fasting status where required." },
          { "@type": "HowToStep", name: "Test twenty reference individuals", text: "Measure twenty qualified reference individuals from your own patient population on your own method." },
          { "@type": "HowToStep", name: "Compare against the proposed interval", text: "Count how many of the twenty results fall outside the reference interval you intend to adopt." },
          { "@type": "HowToStep", name: "Apply the acceptance criterion", text: "If no more than two of the twenty fall outside, the interval is verified for your population. If three or four fall outside, test a second group of twenty." },
          { "@type": "HowToStep", name: "Escalate on repeated failure", text: "If more fall outside, or the second group also fails, adopt a different published interval or, occasionally, establish your own." },
          { "@type": "HowToStep", name: "Re-verify when the method changes", text: "When the analyzer, platform, reagent formulation, or measurement principle changes, re-verify the interval; the prior verification no longer holds." },
        ],
      },
      definedTermJsonLd(
        "Reference Interval Verification",
        "Reference interval verification is the process by which a clinical laboratory confirms that a manufacturer's or published reference interval is appropriate for its own patient population, most commonly by testing 20 reference individuals and accepting the interval if no more than two fall outside it, per CLSI EP28-A3c and 42 CFR 493.1253.",
        "/resources/verifying-reference-intervals",
      ),
      faqPageJsonLd(REFINT_ARTICLE_FAQ),
    ],
  },
  "/resources/post-analytical-critical-values-corrected-reports": {
    title: "Critical Values and Corrected Reports: The Post-Analytical Last Mile",
    description:
      "A former Joint Commission surveyor on the post-analytical last mile: the critical value list your medical staff should own, read-back that confirms delivery, and the prompt notification CLIA requires for a corrected report under 42 CFR 493.1291(k).",
    jsonLd: articleJsonLd({
      headline: "The Last Mile: Why a Correct Result Still Reaches the Patient Wrong",
      description:
        "A former Joint Commission surveyor on the post-analytical last mile: the critical value list your medical staff should own, read-back that confirms delivery, and the prompt notification CLIA requires for a corrected report under 42 CFR 493.1291(k).",
      articleBody:
        "A laboratory measures its success by the accuracy of the number; a patient experiences it as whether the right clinician acted on the right number in time. The post-analytical last mile is the least-watched phase in most laboratories because it happens after the part the lab controls, and it is where a correct result still reaches the patient wrong. The critical value list is a medical decision, not a laboratory one: the thresholds belong to your medical executive committee, and CLIA requires the laboratory to immediately alert the responsible clinician to imminently life-threatening results, or panic or alert values (42 CFR 493.1291(g)). Calling is not the same as reaching; the read-back confirms a specific licensed person received and repeated the value, and the number that matters is the tail, not the average callback. When an error in a reported result is detected, 42 CFR 493.1291(k) requires you to notify the person who ordered or used the result, not merely to issue an amended report, because the harm is already at the bedside. Autoverification is a quality-control decision, not a default: rules written once and never revisited release today's results on yesterday's assumptions. The last mile stays broken because it is measured by documentation, and an audit that confirms a call was logged does not confirm anyone received it. Sections: The critical value list nobody chose; The call that was made but not received; The correction that never reached the care; The result that left without a human; Why the last mile stays broken.",
      path: "/resources/post-analytical-critical-values-corrected-reports",
      datePublished: "2026-09-10",
    }),
  },
  "/resources/order-of-draw-explained": {
    title: "Order of Draw Explained: Why Each Tube Goes Where It Does",
    description:
      "The order of draw, tube by tube, with the reason for each step: why blue is filled to the line, why green comes before lavender, what the studies show, and seven questions for your next phlebotomy assessment.",
    jsonLd: articleJsonLd({
      headline: "Order of Draw: Teach the Why, Not the Colors",
      description:
        "The order of draw, tube by tube, with the reason for each step: why blue is filled to the line, why green comes before lavender, what the studies show, and seven questions for your next phlebotomy assessment.",
      articleBody:
        "Most people who collect blood learned the order of draw as a row of colors. Memorize it, repeat it, do it the same way every time. That works until the draw stops being ordinary: a syringe, a line, a vein that quits, a tube that comes up short. The card does not cover those moments, and those are the moments when specimens get contaminated. Someone who knows why each tube sits where it does can work out what to do. Someone who knows only the colors has to guess.",
      path: "/resources/order-of-draw-explained",
      datePublished: "2026-12-21",
    }),
  },
  "/resources/direct-indirect-sodium-explained": {
    title: "Direct vs Indirect Sodium: Why the Chemistry and Blood Gas Analyzers Disagree",
    description:
      "Why a chemistry analyzer and a blood gas analyzer can report different sodium results on the same patient, which patients they disagree on, why a correction has to stay on one method, and seven questions for your laboratory.",
    jsonLd: articleJsonLd({
      headline: "Two Sodium Results, Both Correct: Direct and Indirect Sodium Explained",
      description:
        "Why a chemistry analyzer and a blood gas analyzer can report different sodium results on the same patient, which patients they disagree on, why a correction has to stay on one method, and seven questions for your laboratory.",
      articleBody:
        "Most hospitals report sodium from at least two kinds of analyzers. The chemistry analyzers in the main laboratory run it on every basic panel. The blood gas analyzers in the emergency department, intensive care and the operating rooms run it on whole blood. On most patients the two agree within a few mmol/L, and nobody thinks about which one produced the number. On some patients they disagree by 4, 8 or more, and both analyzers are working correctly. They are measuring sodium in two different ways, and the difference shows up in exactly the patients whose sodium matters most.",
      path: "/resources/direct-indirect-sodium-explained",
      datePublished: "2026-12-28",
    }),
  },
  "/resources/clia-competency-element-6-problem-solving": {
    title: "CLIA Competency Element 6: How to Assess Problem-Solving Skills",
    description:
      "What CLIA requires for element 6 of personnel competency, the assessment of problem-solving skills, and a quiz design that covers every test system: one question per test system or unique test, and 100% to pass.",
    jsonLd: articleJsonLd({
      headline: "CLIA Competency Element 6: A Simple, Defensible Way to Assess Problem-Solving Skills",
      description:
        "What CLIA requires for element 6 of personnel competency, the assessment of problem-solving skills, and a quiz design that covers every test system: one question per test system or unique test, and 100% to pass.",
      articleBody:
        "CLIA gives element 6 five words: Assessment of problem solving skills. It names no method, no form and no number of questions. Competency assessment has six required procedures, listed in 42 CFR 493.1413(b)(8) for moderate complexity testing and 493.1451(b)(8) for high complexity testing; the sixth is the assessment of problem-solving skills. Each person is assessed at least twice during their first year of testing patient specimens, then at least annually, and again on a new method before reporting patient results. CMS's competency brochure says the six procedures apply to every test a person performs, even when several tests run on one platform. The rule: one question for each test system or unique test the person performs, and a 100% score required to pass, so every test system is covered; a miss means retraining on that system, a retake and documentation of both. Write questions that ask for a decision, answered from the laboratory's own procedures, and document the questions, score, date, assessor and any retraining and retake.",
      path: "/resources/clia-competency-element-6-problem-solving",
      datePublished: "2026-12-30",
    }),
  },
  "/resources/proficiency-testing-clia-pt-referral": {
    title: "Proficiency Testing Under CLIA: The Rules Labs Get Wrong, and the Mistake That Ends Careers",
    description:
      "A former Joint Commission surveyor on CLIA proficiency testing: what needs PT after the 2024 regulated-analyte change, how PT is graded, how to cover what PT does not, and the PT referral rule that carries the most severe consequences in CLIA.",
    jsonLd: articleJsonLd({
      headline: "Proficiency Testing Under CLIA: The Rules Labs Get Wrong, and the Mistake That Ends Careers",
      description:
        "A former Joint Commission surveyor on CLIA proficiency testing: what needs PT after the 2024 regulated-analyte change, how PT is graded, how to cover what PT does not, and the PT referral rule that carries the most severe consequences in CLIA.",
      articleBody:
        "What actually needs proficiency testing after the 2024 regulated-analyte change, how PT is graded, how to cover what PT does not, and the referral rule that carries the most severe consequences in CLIA. PT is required only for the regulated analytes named in Subpart I of the CLIA regulations; waived tests and nonwaived analytes not on the Subpart I list do not require PT, but CLIA still requires you to verify the accuracy of any test you perform at least twice a year, typically through a documented split-sample comparison reviewed by the laboratory director or designee. PT covers the primary method for an analyte, not the second analyzer next to it; that backup instrument still has to be shown to produce comparable results at least twice a year under the instrument comparison requirement at 42 CFR 493.1281. Each event delivers five samples per analyte, and satisfactory performance is 80 percent for most analytes, while ABO and Rh typing, unexpected antibody detection, and compatibility testing require 100 percent; a clerical or transcription error is graded as a wrong result, so CLIA grades the number you reported, not the number you produced. Test PT samples the way you test patients, and never refer a PT sample to another laboratory or discuss it before the reporting deadline: PT referral is the mistake that ends the laboratory director's and owner's careers. Sections: Start here: the list changed in 2024; What PT actually checks; Misunderstanding one: not every nonwaived test needs PT; The coverage trap: PT covers the primary method, not the instrument next to it; Enrollment rules that quietly cause findings; How PT is graded, and why a perfect run can still fail; Test PT the way you test patients, until the exact moment you would not; The mistake that ends careers: PT referral; When you must verify a regulated analyte yourself; After the results, even a passing score is not the finish line; Keep the record a surveyor will actually ask for; The part that actually causes the gap: coverage; References.",
      path: "/resources/proficiency-testing-clia-pt-referral",
      datePublished: "2026-08-23",
    }),
  },
  "/resources/clia-brochures-every-lab-leader-should-read": {
    title: "The CLIA Brochures Every Lab Leader Should Read, and What Each One Is Really Telling You",
    description:
      "A former Joint Commission surveyor's guide to the free CMS CLIA brochures, what each covers, the requirement behind it, and why it matters, from proficiency testing and personnel competency to calibration verification and IQCP.",
    jsonLd: articleJsonLd({
      headline: "The CLIA Brochures Every Lab Leader Should Read, and What Each One Is Really Telling You",
      description:
        "A former Joint Commission surveyor's guide to the free CMS CLIA brochures, what each covers, the requirement behind it, and why it matters, from proficiency testing and personnel competency to calibration verification and IQCP.",
      articleBody:
        "CMS publishes a small library of free CLIA brochures that state each requirement in plain language. Verification of Performance Specifications: before patient testing on an unmodified, FDA-cleared method, verify accuracy, precision, reportable range, and that reference intervals are appropriate for your patients (42 CFR 493.1253). Calibration and Calibration Verification: confirm accuracy across the full reportable range at least every six months, and after a complete change of reagents, major maintenance or repair, or when controls trend (42 CFR 493.1255). Proficiency Testing and PT Referral: test PT like patient samples by routine staff, and never refer a PT sample to another laboratory or report another laboratory's results before the event close date (42 CFR 493.801(b)(5)); a repeat referral or reporting another lab's results can revoke the certificate for at least a year and bar the owner and operator, while other improper referrals draw a civil money penalty, a directed plan of correction, and required retraining (42 CFR 493.1840). Assessing Personnel Competency: the six procedures of 42 CFR 493.1235, all six where relevant, not the convenient two. Laboratory Director Responsibilities, Developing an Individualized Quality Control Plan (risk assessment, quality control plan, and quality assessment), Laboratory Complaints, and CLIA Certification (certificate of waiver, provider-performed microscopy, compliance, or accreditation) round out the set. Every brochure is free on the CMS CLIA resources page.",
      path: "/resources/clia-brochures-every-lab-leader-should-read",
      datePublished: "2026-09-23",
    }),
  },
  "/resources/ep26-reagent-lot-verification": {
    title: "CLSI EP26 Reagent Lot Verification: Protocol and How-To Guide",
    description: "How to verify a new reagent lot under CLSI EP26 (2nd edition): sample count, acceptance criteria, and documentation. Free lot verification log template.",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "Article",
        headline: "CLSI EP26 Reagent Lot Verification: A Working Protocol for Clinical Laboratories",
        description: "How to verify a new reagent lot under CLSI EP26 (2nd edition): sample count, acceptance criteria, and documentation. Free lot verification log template.",
        image: `${BASE_URL}/og-image.png`,
        author: {
          "@type": "Person",
          name: "Michael Veri",
          jobTitle: "Owner, Veritas Lab Services, LLC",
          url: `${BASE_URL}/team`,
        },
        publisher: { "@id": `${BASE_URL}/#organization` },
        datePublished: "2026-06-16",
        dateModified: "2026-11-09",
        mainEntityOfPage: `${BASE_URL}/resources/ep26-reagent-lot-verification`,
      },
      {
        "@context": "https://schema.org",
        "@type": "HowTo",
        name: "How to verify a new reagent lot under CLSI EP26",
        description: "The step-by-step protocol for reagent lot-to-lot verification: select patient samples, run both lots, calculate the difference, compare against the acceptance criterion your medical director or designee adopted, and document the determination.",
        step: [
          { "@type": "HowToStep", name: "Select patient samples", text: "Choose patient samples that span the analytical measuring range, including values near medical decision points. The medical director or designee sets the count; many laboratories use a minimum near 20." },
          { "@type": "HowToStep", name: "Run each sample on both lots", text: "Test every selected sample on the current reagent lot and the new lot in the same run, under the same conditions, so the lot is the only variable." },
          { "@type": "HowToStep", name: "Calculate the per-specimen difference", text: "For each sample, compute the percent difference between the new lot result and the current lot result." },
          { "@type": "HowToStep", name: "Compare against the acceptance criterion", text: "Evaluate the differences against your pre-defined limit. The criterion is the medical director or designee's decision, and it should rest on clinical need." },
          { "@type": "HowToStep", name: "Accept or investigate", text: "Accept the lot if it meets the criterion. If it does not, treat it as an investigation rather than an automatic rejection." },
          { "@type": "HowToStep", name: "Document and sign off", text: "Record the data, the criterion, the determination, and the medical director or designee approval." },
        ],
      },
      faqPageJsonLd(EP26_ARTICLE_FAQ),
      definedTermJsonLd(
        "CLSI EP26",
        "CLSI EP26, 2nd Edition (User Evaluation of Acceptability of a Reagent Lot Change, 2022) is the consensus guideline for evaluating whether a new reagent lot differs meaningfully from the current lot, using patient samples tested on both the current and new lot. It replaced the 2013 first edition (EP26-A).",
        "/resources/ep26-reagent-lot-verification",
      ),
    ],
  },
  "/resources/clia-tea-what-lab-directors-dont-know": {
    title: "CLIA Total Allowable Error (TEa): 2026 Limits by Specialty",
    description: "The 2026 CLIA total allowable error (TEa) limits for every regulated analyte, by specialty, with 42 CFR §493 citations. Free printable PDF table.",
    jsonLd: [{
      "@context": "https://schema.org",
      "@type": "Article",
      headline: "CLIA Allowable Error (TEa): What It Is, Where to Find It, and Why Most Lab Directors Don't Know About It",
      description: "The 2026 CLIA total allowable error (TEa) limits for every regulated analyte, by specialty, with 42 CFR §493 citations. Free printable PDF table.",
      image: `${BASE_URL}/og-image.png`,
      author: {
        "@type": "Person",
        name: "Michael Veri",
        jobTitle: "Owner, Veritas Lab Services, LLC",
        url: `${BASE_URL}/team`,
      },
      publisher: { "@id": `${BASE_URL}/#organization` },
      datePublished: "2026-03-01",
      dateModified: "2026-11-09",
      mainEntityOfPage: `${BASE_URL}/resources/clia-tea-what-lab-directors-dont-know`,
    },
    faqPageJsonLd(TEA_ARTICLE_FAQ),
    definedTermJsonLd(
      "CLIA Total Allowable Error (TEa)",
      "CLIA TEa (Total Allowable Error) is the maximum permissible difference between a laboratory's result and the target value for a given analyte on proficiency testing, as defined in 42 CFR Part 493.",
      "/resources/clia-tea-what-lab-directors-dont-know",
    ),
    ],
  },
  "/resources/quality-control-testing-into-compliance": {
    title: "Out-of-Range QC: Investigate, Don't Repeat Into Compliance",
    description: "What to do when a control is out of range: investigate for an assignable cause, document the corrective action, and why repeating a control until it passes is testing into compliance. From a former laboratory surveyor.",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "Article",
        headline: "When Quality Control Stops Working: The Out-of-Range Result You Are Supposed to Investigate",
        description: "What to do when a control is out of range: investigate for an assignable cause, document the corrective action, and why repeating a control until it passes is testing into compliance.",
        image: `${BASE_URL}/og-image.png`,
        author: {
          "@type": "Person",
          name: "Michael Veri",
          jobTitle: "Owner, Veritas Lab Services, LLC",
          url: `${BASE_URL}/team`,
        },
        publisher: { "@id": `${BASE_URL}/#organization` },
        datePublished: "2026-06-26",
        dateModified: "2026-06-26",
        mainEntityOfPage: `${BASE_URL}/resources/quality-control-testing-into-compliance`,
      },
      {
        "@context": "https://schema.org",
        "@type": "HowTo",
        name: "How to respond to an out-of-control quality control result",
        description: "The defensible response when a control falls outside the laboratory's acceptability limits: hold patient results, investigate for an assignable cause, correct and confirm, or treat an unexplained failure as a real signal.",
        step: [
          { "@type": "HowToStep", name: "Hold patient results", text: "Do not report patient results from the affected run." },
          { "@type": "HowToStep", name: "Investigate for an assignable cause", text: "Work a consistent checklist: control material integrity and expiration, reagent lot and expiration, calibration status, instrument maintenance and function, operator technique, and environmental conditions." },
          { "@type": "HowToStep", name: "Correct and confirm", text: "If an assignable cause is found and corrected, document the cause and the corrective action, then rerun controls to confirm the system is back in control before resuming patient testing." },
          { "@type": "HowToStep", name: "Treat an unexplained failure as a real signal", text: "If no assignable cause is found, do not keep repeating until a passing value appears. Move to broader troubleshooting, recalibration, or manufacturer support, and review patient results from the affected period as needed." },
        ],
      },
      faqPageJsonLd(QC_ARTICLE_FAQ),
      definedTermJsonLd(
        "Testing into compliance",
        "Testing into compliance is retesting or repeating a result until it falls within range without finding and documenting an assignable cause for the original failure. The standard was set in United States v. Barr Laboratories (1993).",
        "/resources/quality-control-testing-into-compliance",
      ),
      definedTermJsonLd(
        "Sigma metric",
        "A method's sigma metric is its total allowable error, minus bias, divided by imprecision. A higher sigma means a method needs less quality control to stay safe; a lower sigma needs multirule designs and tighter review.",
        "/resources/quality-control-testing-into-compliance",
      ),
      definedTermJsonLd(
        "Assignable cause",
        "An assignable cause is a specific, identifiable reason a control or test result fell outside expectations, such as a degraded control vial, a reagent or calibration problem, an instrument fault, an operator technique error, or an environmental condition.",
        "/resources/quality-control-testing-into-compliance",
      ),
    ],
  },
  "/resources/how-veritaassure-trains-lab-leaders": {
    title: "How VeritaAssure\u00AE Trains Lab Leaders | Veritas Lab Services",
    description: "How VeritaAssure\u00AE helps laboratory leaders build compliance knowledge and stay current with CLIA, Joint Commission, and COLA requirements.",
    jsonLd: articleJsonLd({
      headline: "How VeritaAssure\u00AE Trains the Next Generation of Lab Leaders",
      description: "How VeritaAssure\u00AE helps laboratory leaders build compliance knowledge and stay current with CLIA, Joint Commission, and COLA requirements.",
      articleBody: "Most lab directors learn compliance the hard way: the first time a surveyor walks in and asks for documentation they don't have. There is no formal curriculum for laboratory leadership. You earn a degree in laboratory science, pass your boards, work the bench for years, and then one day you are handed keys to a department with CLIA obligations, accreditation requirements, and a staff looking to you for direction. Nobody teaches you how to manage a calibration verification program. Nobody explains what a surveyor actually looks for when they pull your competency records. You figure it out, sometimes with the help of a mentor, sometimes the hard way. VeritaAssure\u00AE was built to change that. Each VeritaAssure\u00AE module teaches the regulatory framework it operates within, not just how to fill out forms. New directors can build institutional knowledge in their first 90 days using a structured five-module path. Health systems can use VeritaAssure\u00AE as a shared training environment across multiple labs and supervisors. Lab Management 101 (the book, coming soon) and VeritaAssure\u00AE (the software) are designed to work as one leadership curriculum. The documentation produced during training is real and audit-ready, not a separate exercise. Sections: The Gap Between Bench Competence and Leadership Competence; Why Software Can Teach; The Curriculum Nobody Offers; Lab Management 101 and the Full Picture; A Practical Development Path; Built for the Leaders Who Come Next.",
      path: "/resources/how-veritaassure-trains-lab-leaders",
      datePublished: "2026-04-25",
    }),
  },
  "/resources/calibration-verification-requirements-clia": {
    title: "Calibration Verification Requirements Under CLIA | Veritas Lab Services",
    description: "Detailed breakdown of CLIA calibration verification requirements including frequency, documentation, acceptable performance criteria, and common surveyor findings.",
    jsonLd: articleJsonLd({
      headline: "Calibration Verification Requirements Under CLIA: What Every Lab Director Needs to Know",
      description: "Detailed breakdown of CLIA calibration verification requirements including frequency, documentation, acceptable performance criteria, and common surveyor findings.",
      articleBody: "Calibration verification is one of the most consistently cited deficiencies in CLIA and CAP laboratory inspections. This article covers what the regulation requires and what your records need to show. Calibration verification must be performed at least every six months for applicable quantitative non-waived test systems, with exceptions CMS lists. Several events trigger out-of-cycle verification beyond the standard schedule. Documentation completeness is the most common inspection finding, not whether the verification was performed. VeritaCheck® automates calculations, applies acceptance criteria, and generates inspector-ready PDF reports. Sections: What the Regulation Requires; When You Must Verify Beyond the Six-Month Cycle; What Analytes Require It; What Your Documentation Must Include; Common Inspection Findings; A More Efficient Approach.",
      path: "/resources/calibration-verification-requirements-clia",
      datePublished: "2026-04-25",
    }),
  },
  "/resources/how-to-perform-method-comparison-study": {
    title: "How to Perform a Method Comparison Study (Clinical Lab, CLIA)",
    description: "How to run a method comparison study under CLIA: when it is required, how many specimens, and how to judge bias against your criterion. Free Excel worksheet.",
    jsonLd: articleJsonLd({
      headline: "How to Perform a Method Comparison Study in Your Clinical Laboratory",
      description: "How to run a method comparison study under CLIA: when it is required, how many specimens, and how to judge bias against your criterion. Free Excel worksheet.",
      articleBody: "A method comparison study, also called a Correlation study, is required twice a year when your laboratory runs the same test on different instruments or methods (42 CFR 493.1281(a)). It is also a common way to verify accuracy when a new test method goes in (42 CFR 493.1253(b)(1)(i)(A)), and TJC requires one when a method is replaced. Done correctly, it provides documented evidence that the new method produces results comparable to your existing method across the full analytical range. Done incorrectly or incompletely, it is a finding waiting to appear on your CAP or TJC inspection report. CLIA requires method comparison twice a year when two instruments or methods run the same test. It is also a common way to verify accuracy at introduction, and TJC requires one when a method is replaced. CLSI EP09c suggests about 40 patient specimens spanning the measuring range; CLIA and TJC set no minimum, and the laboratory director decides. Define your acceptance criteria before running the study, not after. VeritaCheck® handles regression calculations and generates an inspector-ready report automatically. Sections: When a Method Comparison Is Required; Specimen Requirements; Running the Study; What Pass or Fail Means; Common Mistakes; Documentation for Your Inspection File.",
      path: "/resources/how-to-perform-method-comparison-study",
      datePublished: "2026-04-25",
      dateModified: "2026-11-09",
    }),
  },
  "/resources/tjc-laboratory-inspection-what-to-expect": {
    title: "Laboratory Mock Inspection: A Joint Commission Survey Walkthrough",
    description: "Rehearse a Joint Commission lab survey before it is real. A former TJC surveyor (200+ inspections) walks each phase. Free mock inspection checklist (PDF).",
    jsonLd: articleJsonLd({
      headline: "The Anatomy of a Joint Commission Laboratory Survey",
      description: "Rehearse a Joint Commission lab survey before it is real. A former TJC surveyor (200+ inspections) walks each phase. Free mock inspection checklist (PDF).",
      articleBody: "A former surveyor walks through the survey, phase by phase, and shows how to turn it into a mock inspection that finds your gaps first. Sections: Key takeaways; What the survey actually is; The survey, phase by phase; How to run your own mock inspection; From finding to corrective action; Frequently asked questions; About the author.",
      path: "/resources/tjc-laboratory-inspection-what-to-expect",
      datePublished: "2026-07-20",
      dateModified: "2026-11-09",
      about: [
        { "@id": `${BASE_URL}/#term-laboratory-mock-inspection` },
        { "@id": `${BASE_URL}/#term-tracer-methodology` },
      ],
      mentions: [
        { "@id": `${BASE_URL}/#veritascan` },
        { "@id": `${BASE_URL}/#veritacheck` },
      ],
    }),
  },
  "/resources/getting-started": {
    title: "Getting Started with VeritaAssure®: Setup and Per-Module Checklists",
    description: "A step-by-step guide to set up a laboratory on VeritaAssure®: the system onboarding path plus a getting-started checklist for all eighteen modules. Printable, with progress you can check off.",
  },
  "/resources/data-templates": {
    title: "Data Templates for VeritaAssure: Staff, Instruments, Test Menu, Equipment and More",
    description: "Free Excel templates for sending your laboratory's staff roster, instruments and test menu, equipment and maintenance, QC lots, inventory, documents, quizzes, PT enrollment and quality indicators to Veritas Lab Services to load into VeritaAssure.",
  },
  "/resources/veritacheck-vs-ep-evaluator": {
    title: "VeritaCheck® vs EP Evaluator: CLIA Verification Compared",
    description: "How VeritaCheck® and EP Evaluator compare for CLIA performance verification: statistical study coverage, 42 CFR citation, whole-menu coverage, reporting, and pricing. An honest side-by-side from a former Joint Commission surveyor.",
    jsonLd: articleJsonLd({
      headline: "VeritaCheck vs EP Evaluator: CLIA Verification Compared",
      description: "How VeritaCheck® and EP Evaluator compare for CLIA performance verification: statistical study coverage, 42 CFR citation, whole-menu coverage, reporting, and pricing. An honest side-by-side from a former Joint Commission surveyor.",
      articleBody: "EP Evaluator, by Data Innovations, is the long-established statistical engine many laboratories use for performance verification. VeritaCheck is the verification module inside VeritaAssure. Both run the CLSI studies a CLIA laboratory needs, calibration verification and linearity, precision, and method comparison, and both evaluate results against total allowable error and CLIA proficiency testing limits. They differ in what happens around the statistics. EP Evaluator has the broader pure-statistics library, roughly thirty modules, and goes deeper on advanced statistics than VeritaCheck's fourteen study types. VeritaCheck is built around the survey: it sits on the VeritaMap whole-lab menu and reports, per analyte and instrument, what is covered, what needs review, what is missing, and what is exempt; EP Evaluator's public materials show no test-menu coverage view. Each VeritaCheck study produces a report that states the regulatory determination, cites the exact 42 CFR section inline, and carries a laboratory director or designee signature block on the results page. VeritaCheck is included in the Clinic, Community, and Hospital plans at published prices; EP Evaluator is sold by subscription, and its product page lists no price. Sections: what they share; where EP Evaluator is stronger; where VeritaCheck is different; comparison; which to choose; frequently asked questions.",
      path: "/resources/veritacheck-vs-ep-evaluator",
      datePublished: "2026-10-06",
    }),
  },
  "/resources/how-to-choose-lab-compliance-software": {
    title: "Best Lab Compliance Software? How to Choose (2026 Buyer's Guide)",
    description: "A former Joint Commission surveyor's six-question guide to evaluating lab compliance software for a clinical laboratory: accreditor fit, lifecycle coverage, surveyor-defensible output, PHI risk, who built it, and pricing.",
    jsonLd: articleJsonLd({
      headline: "Best Lab Compliance Software? How to Choose (2026 Buyer's Guide)",
      description: "A former Joint Commission surveyor's six-question guide to evaluating lab compliance software for a clinical laboratory: accreditor fit, lifecycle coverage, surveyor-defensible output, PHI risk, who built it, and pricing.",
      articleBody: "Lab compliance software helps a clinical laboratory document and maintain what CLIA and its accreditor expect: performance verification, proficiency testing, quality control, competency, policies, personnel, and inspection readiness. Choosing one is less about counting features than about one question: will its output hold up in front of a surveyor. Evaluate six things. Does it match your accreditor, crosswalked to CLIA plus TJC, CAP, or COLA, not a generic checklist. Does it cover the whole compliance lifecycle or just one piece. Will its outputs survive a surveyor, stating the regulatory determination, citing the 42 CFR Part 493 section, and carrying a director signature block on the page with the results. Does it store protected health information, adding a HIPAA surface you may not need. Who built it, and have they conducted surveys. How does it price, and can you try it on transparent published pricing with a real free trial. Sections: six questions to ask; the kinds of tools you will find; where VeritaAssure fits; frequently asked questions.",
      path: "/resources/how-to-choose-lab-compliance-software",
      datePublished: "2026-10-01",
    }),
  },
  "/resources/how-to-validate-veritacheck-clia": {
    title: "How to Validate VeritaCheck\u00AE in Your Laboratory | Veritas Lab Services",
    description: "Software validation documentation for VeritaCheck\u00AE: how to document that the tool performs as intended in your laboratory with an IQ/OQ/PQ record.",
    jsonLd: articleJsonLd({
      headline: "How to Validate VeritaCheck\u00AE for Your Clinical Laboratory: A Step-by-Step Guide for Lab Directors",
      description: "Software validation documentation for VeritaCheck\u00AE: how to document that the tool performs as intended in your laboratory with an IQ/OQ/PQ record.",
      articleBody: "If you are preparing to use VeritaCheck\u00AE in your clinical laboratory, your first question should be: do we have a validation record on file? For a lab whose accreditor or quality system expects one, the answer needs to be yes before you run a single study through any software tool. The good news is that validating VeritaCheck\u00AE is straightforward, and most labs can complete it in under two hours. 42 CFR Part 493 does not name software validation. Your accreditor may ask for it: CAP GEN.43022 covers testing laboratory computer programs at installation and after changes, with director or designee approval. Your laboratory director or designee decides the scope. The appropriate framework is IQ/OQ/PQ: Installation Qualification, Operational Qualification, Performance Qualification. Most labs complete the full process in under two hours. A free Software Validation Record template is available at www.veritaslabservices.com. Sections: Why Document Software Validation; What Validating VeritaCheck\u00AE Actually Means; Step-by-Step Validation Process; The Software Validation Template; How Long Does It Take?; What to Keep on File.",
      path: "/resources/how-to-validate-veritacheck-clia",
      datePublished: "2026-05-17",
    }),
  },
  "/resources/laboratory-inventory-management": {
    title: "Laboratory Inventory Management Best Practices | Veritas Lab Services",
    description: "Laboratory inventory management guide covering reagent tracking, expiration monitoring, and compliance documentation for CLIA and accreditation surveys.",
    jsonLd: articleJsonLd({
      headline: "Laboratory Inventory Management: Stop Guessing, Start Using the Math",
      description: "Laboratory inventory management guide covering reagent tracking, expiration monitoring, and compliance documentation for CLIA and accreditation surveys.",
      articleBody: "Most labs manage inventory by feel. They order when something looks low, stock extra because they are nervous, and scramble when a standing order misses a delivery. There is a better way - and the formulas are not complicated. The reorder point formula is built to prevent stockouts - it tells you exactly when to order, not when you feel like ordering. Burn rate is not static - it must be reviewed monthly or your reorder points become meaningless. Standing orders are a tool, not a strategy - they need quarterly review or they silently drift out of alignment. Safety stock is a deliberate cushion, not a guess - 3 days is a common starting point for routine items, 5 to 7 days for critical reagents or unreliable vendors. Overstocking is not safe - it ties up budget and creates expiration risk. CLIA requires sufficient, in-date reagents and supplies - gut feel is hard to defend when a surveyor asks how you ensure it. Sections: Why This Is a Quality Issue, Not Just a Logistics Issue; The Core Concepts; The Reorder Point: When to Order; How Much to Order; Building the System: What Every Lab Needs; Quick Reference; Glossary.",
      path: "/resources/laboratory-inventory-management",
      datePublished: "2026-05-10",
    }),
  },
  "/resources/clia-tea-lookup": {
    title: "CLIA TEa Lookup Tool | Total Allowable Error by Analyte | Veritas Lab Services",
    description: "Look up CLIA proficiency testing limits by analyte (42 CFR 493, Subpart I), for labs that enter them as TEa in Data Innovations' EP Evaluator or VeritaCheck®.",
  },
  "/calculator": {
    title: "VeritaBench\u2122 | Free Lab Productivity Scorecard | VeritaAssure\u00AE",
    description: "Free VeritaBench\u2122 productivity tool. Enter monthly billable tests and productive hours to score your lab against community hospital, large trauma center, and reference lab ranges.",
  },
  "/veritabench": {
    title: "VeritaPace\u2122 | Monthly Lab Productivity Tracker | VeritaAssure\u00AE",
    description: "Track monthly lab productivity with VeritaPace\u2122. Productive hours per billable test against facility-type ranges, FTE and overtime analysis, and year-over-year trend. Included with VeritaAssure\u00AE Suite plans.",
  },
  "/veritabench/staffing": {
    title: "VeritaShift\u2122 | By-Hour Lab Staffing Analyzer | VeritaAssure\u00AE",
    description: "Analyze by-hour staffing demand against actual coverage with VeritaShift\u2122. Identify overstaffed and understaffed periods in your clinical laboratory. Included with VeritaAssure\u00AE Suite plans.",
  },
  "/veritabench/pi": {
    title: "VeritaQA\u2122 | Lab Quality Metrics Dashboard | VeritaAssure\u00AE",
    description: "Track department-level laboratory quality metrics with VeritaQA\u2122. Performance improvement dashboards with starter metrics drawn from CAP, TJC, CLSI, and AABB sources. Included with VeritaAssure\u00AE Suite plans.",
  },
  "/veritastock": {
    title: "VeritaStock\u2122 | Laboratory Inventory & Reagent Management | VeritaAssure\u00AE",
    description: "Track reagent and supply inventory with burn rate calculations, automated par levels, and expiration alerts for your clinical laboratory. Included with VeritaAssure\u00AE Suite plans.",
  },
  "/veritatrack": {
    title: "VeritaTrack\u2122 | Laboratory Regulatory Compliance Calendar & Sign-off",
    description: "Track every timed regulatory task across your lab: calibration verification, correlations, competency, equipment calibration, and QC review. Due-date alerts, full sign-off history, and Excel export. Included with VeritaAssure\u00AE Suite plans.",
  },
  "/veritatrack-app": {
    title: "VeritaTrack\u2122 App | Regulatory Calendar and Sign-off | VeritaAssure\u00AE",
    description: "Regulatory calendar with sign-off, due-date alerts, and Excel export for your clinical laboratory.",
  },
  "/study-guide": {
    title: "Study Guide | VeritaAssure\u00AE Lab Compliance Software",
    description: "Comprehensive guide to running studies in VeritaAssure\u00AE. Step-by-step instructions for performance verification, calibration verification, and EP studies.",
  },
  "/terms": {
    title: "Terms of Service | Veritas Lab Services",
    description: "Terms of service for Veritas Lab Services and the VeritaAssure\u00AE laboratory compliance software platform.",
  },
  "/privacy": {
    title: "Privacy Policy | Veritas Lab Services",
    description: "Privacy policy for Veritas Lab Services and the VeritaAssure\u00AE laboratory compliance software platform.",
  },
  "/trust": {
    title: "Trust & Security | Veritas Lab Services",
    description: "How VeritaAssure\u00AE protects your laboratory data: hosting, encryption, multi-lab isolation, PHI-free design, subprocessors, and HIPAA BAA availability.",
  },
  "/security": {
    title: "Trust & Security | Veritas Lab Services",
    description: "How VeritaAssure\u00AE protects your laboratory data: hosting, encryption, multi-lab isolation, PHI-free design, subprocessors, and HIPAA BAA availability.",
  },
  "/book/scoping-call": {
    title: "Book a 50-Minute Scoping Call | Veritas Lab Services",
    description: "Schedule a no-cost 50-minute scoping call with Michael Veri to confirm engagement fit, scope, and price before any paper changes hands.",
  },
  "/founding-labs": {
    title: "Founding Labs | VeritaAssure\u00AE Founding Lab Program",
    description: "The charter customers of VeritaAssure\u00AE. Founding labs share their experience on reference calls with laboratories evaluating the platform. Apply to join the Founding Lab Program.",
  },
  "/founding-lab/apply": {
    title: "Founding Lab Program Application | VeritaAssure\u00AE",
    description: "Apply to the VeritaAssure\u00AE Founding Lab Program. Locked rate, annual at-will mutual renewal, priority support Year 1, and named recognition.",
  },
  "/demo/cprt": {
    title: "VeritaOps\u2122 CPRT Demo: Cost Per Reportable Test",
    description: "Interactive demo of the CPRT (Cost-Per-Reportable-Test) four-layer framework built on CLSI GP11-A. Lab director and CFO perspective in one workspace.",
  },
  "/demo/qc": {
    title: "VeritaQC\u2122 Demo: Westgard QC + Monthly Attestation",
    description: "Walkthrough of VeritaQC\u2122: daily QC entry, Westgard rule evaluation, corrective action capture, and monthly review attestation. Phase 1 preview.",
  },
  "/resources/manual-logs-why-most-labs-should-stop": {
    title: "Manual Logs: Why Most Labs Should Stop | Veritas Lab Services",
    description: "Manual logs were invented to solve a memory problem in labs that had one or two computers. In 2026, the log is the source of the error that transcribed-result review was designed to catch. Here is when to retire it.",
    jsonLd: articleJsonLd({
      headline: "Manual Logs: Why We Used Them, and Why Most Labs Should Stop",
      description: "Manual logs were invented to solve a memory problem in labs that had one or two computers. In 2026, the log is the source of the error that transcribed-result review was designed to catch. Here is when to retire it.",
      articleBody: "Manual logs are one of those things in the laboratory that everyone uses, nobody questions, and almost nobody could explain the original reason for. They are a fix for a problem most modern labs no longer have. Manual logs exist to solve a memory problem from an era when computers were scarce in the lab. Every time a result moves from the bench to a log to the computer, a new error mode is introduced: the transcription event. Review of transcribed results, which some laboratories set at 24 hours by policy, exists specifically to catch the errors the log itself creates. In a modern lab with a computer on every counter, direct entry from the analyzer to the LIS removes both the walk that created the memory risk and the copy from log to computer. Removing the log removes the administrative review burden that comes with it. Sections: Why the manual log exists; The hidden cost of the log; What changed; What direct entry buys you; When the log still earns its place.",
      path: "/resources/manual-logs-why-most-labs-should-stop",
      datePublished: "2026-05-13",
    }),
  },
  "/resources/precision-verification-report-interpretation-guide": {
    title: "Interpret EP15 Precision Reports | Veritas Lab Services",
    description: "How to interpret EP15-A3 precision verification reports for CLIA compliance: SD, CV, total imprecision, and what surveyors look for in your documentation.",
    jsonLd: articleJsonLd({
      headline: "Precision Verification Report Interpretation Guide",
      description: "How to interpret EP15-A3 precision verification reports for CLIA compliance: SD, CV, total imprecision, and what surveyors look for in your documentation.",
      articleBody: "How to read every field, table, and chart on a VeritaCheck\u00AE precision verification report, and how each one maps to 42 CFR §493 and CLSI EP15-A3. Sections: Why precision verification is required; What the simple precision study does; Statistical definitions; Advanced (EP15) mode and ANOVA components; Precision verification goal modes; Pass, Fail, and Uncertain; Reading the VeritaCheck\u00AE report; References.",
      path: "/resources/precision-verification-report-interpretation-guide",
      datePublished: "2026-05-20",
    }),
  },
  "/resources/cost-per-reportable-test-four-layer-framework": {
    title: "Cost Per Reportable Test: The Four-Layer CPRT Framework",
    description: "Calculate your true cost per reportable test with a four-layer model: reagents, labor, equipment, and overhead, built on CLSI GP11-A. Free PDF of the framework.",
    jsonLd: articleJsonLd({
      headline: "What Your Tests Actually Cost: A Four-Layer CPRT Framework for Clinical Laboratories",
      description: "Calculate your true cost per reportable test with a four-layer model: reagents, labor, equipment, and overhead, built on CLSI GP11-A. Free PDF of the framework.",
      articleBody: "The CLSI GP11-A four-layer framework for cost-per-reportable-test, which question each layer answers, the discipline required to compare two configurations honestly, and the moves a laboratory director can make this quarter. In twenty-three years of clinical laboratory work and more than two hundred inspections with The Joint Commission, the single most common pattern I have seen at the intersection of the lab director's office and the CFO's office is this. When finance asks what a test costs, the laboratory gives a number that does not match the question being asked. The number is usually right. The question being answered is the wrong one. The decision that follows is made on a wrong premise. The clinical laboratory industry has had a defensible framework for cost-per-reportable-test (CPRT) since the late 1990s, in the form of NCCLS document GP11-A, later continued under CLSI. The framework separates the cost of a single reportable result into four layers, each of which answers a different financial question. The framework is conceptually unchanged in the years since. It is also rarely operationalized inside the laboratories that need it most. This article walks through the four layers, the question each one answers, the discipline required to compare two configurations honestly, and the specific operational moves a laboratory director can make this quarter to put the framework in front of a finance team. Sections: 1. Why most laboratories cannot answer the cost question well; 2. The four-layer model from CLSI GP11-A; 3. Matching the layer to the question; 4. Worked example: sodium under two configurations; 5. What to do this quarter; 6. The CLIA context; 7. Closing: VeritaOps™ and the next step.",
      path: "/resources/cost-per-reportable-test-four-layer-framework",
      datePublished: "2026-05-28",
      dateModified: "2026-11-09",
    }),
  },
  "/resources/why-veritacheck-vs-legacy-verification": {
    title: "VeritaCheck\u00AE vs Legacy Verification | Veritas Lab Services",
    description: "How VeritaCheck\u00AE improves on legacy EP15, EP09, calibration verification, and method comparison workflows. CFR-cited PDF output, director sign-off.",
    jsonLd: articleJsonLd({
      headline: "Why VeritaCheck\u00AE vs. Legacy Verification Software",
      description: "How VeritaCheck\u00AE improves on legacy EP15, EP09, calibration verification, and method comparison workflows. CFR-cited PDF output, director sign-off.",
      articleBody: "A side-by-side comparison authored for lab directors evaluating a tool change. Four dimensions: cost, time-to-first-study, integration breadth, and compliance defensibility. Most clinical laboratories that run method verification studies today use a legacy desktop verification tool that has been the de facto standard for the better part of two decades. The tool works. It is also installed Windows software, priced for an era before browser-based clinical software, with its statistics kept apart from the rest of the laboratory's compliance records. VeritaCheck\u00AE is a browser-based alternative that produces the verification studies most CLIA laboratories need, under the CLSI standards the page names, at a cost that is closer to a consumer SaaS subscription than a per-seat enterprise license, integrated into a broader VeritaAssure\u00AE platform that handles policy, mapping, competency, lab certificates, and cost-per-reportable-test in one login. This page lays out the four dimensions a lab director should compare before switching. Sections: When to switch.",
      path: "/resources/why-veritacheck-vs-legacy-verification",
      datePublished: "2026-06-14",
    }),
  },
};

// AI answer engines and Google read Article.articleBody as the article's body
// text. Our Article nodes carried headline + description but no articleBody, so
// the substance sat only in the sibling FAQPage/HowTo nodes. This pass composes
// an articleBody for every Article node from its own description plus the Q&A and
// step text already present on the same page (imported verbatim from faqContent),
// so the body signal is faithful to the rendered page with zero drift.
// Idempotency guard. MODULE SCOPE ON PURPOSE, and load-bearing: the old
// `if (article.articleBody) continue` was quietly doing two jobs. Besides
// protecting authored bodies it also made this pass idempotent, because after one
// run every composed node HAS an articleBody and a second run short-circuits on
// its own output. The seed below removes that property: a second run would seed
// from the already-composed body and append the FAQ again, silently doubling it
// (measured: 158 -> 259 chars, question present 2x). There is one call site today
// (module load), so that is not a live bug; it becomes one the moment this module
// is imported twice, a test re-invokes the pass, or someone adds a second call.
// Do not delete this without restoring some other guard.
const enrichedArticles = new WeakSet<object>();

// Exported for scripts/verify-article-body-composition.mts, which drives it over
// synthetic maps to exercise every branch and calls it three times to prove the
// guard above actually holds.
export function enrichArticleBodies(map: Record<string, SEOMetadata>): void {
  for (const meta of Object.values(map)) {
    const blocks = Array.isArray(meta.jsonLd) ? meta.jsonLd : meta.jsonLd ? [meta.jsonLd] : [];
    const article = blocks.find((b) => (b as any)?.["@type"] === "Article") as any;
    if (!article) continue;
    if (enrichedArticles.has(article)) continue;
    enrichedArticles.add(article);
    // Was `if (!article || article.articleBody) continue`. A hand-authored body is
    // verbatim page text (see articleJsonLd above) and must never be discarded, so
    // it now SEEDS the composition instead of suppressing it. This pass is
    // ADDITIVE ONLY: it may add text to an articleBody, never remove or replace it.
    // Deleting the authored bodies instead would have gutted the four articles that
    // have no FAQ and no HowTo, where composition falls through to description
    // alone: 923 -> 155, 1003 -> 151, 1016 -> 152, 1450 -> 138.
    const parts: string[] = [];
    const authored = typeof article.articleBody === "string" ? article.articleBody.trim() : "";
    if (authored) parts.push(authored);
    else if (typeof article.description === "string") parts.push(article.description);
    const faq = blocks.find((b) => (b as any)?.["@type"] === "FAQPage") as any;
    if (faq && Array.isArray(faq.mainEntity)) {
      for (const q of faq.mainEntity) {
        if (q?.name && q?.acceptedAnswer?.text) parts.push(`${q.name} ${q.acceptedAnswer.text}`);
      }
    }
    const howto = blocks.find((b) => (b as any)?.["@type"] === "HowTo") as any;
    if (howto && Array.isArray(howto.step)) {
      for (const s of howto.step) {
        // Take BOTH halves. A HowToStep's `name` is a short label ("Test twenty
        // reference individuals") and its `text` is the actual instruction. The
        // prior `name || text` took the label and discarded the instruction on
        // every step that had a name, which is every step we author, so the
        // substantive half of every HowTo never reached articleBody.
        const name = s?.name ? String(s.name) : "";
        const text = s?.text ? String(s.text) : "";
        if (name) parts.push(name);
        if (text && text !== name) parts.push(text);
      }
    }
    const body = parts.join(" ").replace(/\s+/g, " ").trim();
    if (body) article.articleBody = body;
  }
}
// HowTo nodes composed from the approved FAQ text for the routes that warrant a
// procedural block. Modeled on the EP26 HowTo shape.
const methodComparisonHowTo: Record<string, unknown> = {
  "@context": "https://schema.org",
  "@type": "HowTo",
  name: "How to perform a method comparison study in a clinical laboratory",
  description: "Running a correlation and method comparison study under CLSI EP09c and interpreting the result against your laboratory's acceptance criteria.",
  step: [
    { "@type": "HowToStep", name: "Confirm a study is required", text: "CLIA requires a method comparison twice a year when two instruments or methods run the same test (42 CFR 493.1281(a)). It is also a common way to verify accuracy when a new analyzer or reagent system goes into service, and TJC requires one when a method is replaced." },
    { "@type": "HowToStep", name: "Collect the specimens", text: "CLSI EP09c suggests about 40 patient specimens spanning the full analytical measurement range, deliberately collected at low, mid, and high concentrations. CLIA and TJC set no minimum; the laboratory director decides. Fresh patient samples reflect the actual matrix; QC materials do not." },
    { "@type": "HowToStep", name: "Set acceptance criteria in advance", text: "Define acceptable limits for slope, intercept, and bias before running the study, with bias at medical decision points within your laboratory's total allowable error specification." },
    { "@type": "HowToStep", name: "Run both methods and calculate the statistics", text: "Test each specimen on both methods and calculate slope, y-intercept, Pearson correlation coefficient, and bias at decision points using Deming or Passing-Bablok regression, which accounts for error in both methods." },
    { "@type": "HowToStep", name: "Determine pass or fail and document", text: "Compare the results to the pre-defined criteria, record the determination for the inspection file, and have the medical director or designee review it. CLSI EP09c is the reference protocol." },
  ],
};
const mockInspectionHowTo: Record<string, unknown> = {
  "@context": "https://schema.org",
  "@type": "HowTo",
  name: "How to run your own laboratory mock inspection",
  description: "Rehearsing a Joint Commission laboratory survey on your own laboratory by following the same method: scope, tour, PT records, records review, tracers, personnel, observed procedures, and a SAFER-scored findings list.",
  step: [
    { "@type": "HowToStep", name: "Open with an honest description of your own scope", text: "Open with an honest description of your own scope, from memory, and check it against reality." },
    { "@type": "HowToStep", name: "Tour for the testing you do not know about", text: "Tour for the testing you do not know about, waived testing included, and find the unregistered device." },
    { "@type": "HowToStep", name: "Assign an independent reviewer", text: "Assign an independent reviewer, someone who does not run the area, because you cannot find the gap in a system you built." },
    { "@type": "HowToStep", name: "Work your PT records for the imperfect passing scores", text: "Work your PT records for the imperfect passing scores, and confirm your director file and reference-lab contracts are current." },
    { "@type": "HowToStep", name: "Sample three or four months of QC", text: "Sample three or four months of QC, maintenance, and temperatures, and ask whether your monthly review would truly have caught what is in them. Confirm your reagent water is tested, and check the eyewash, the safety shower, and PPE at the bench." },
    { "@type": "HowToStep", name: "Run tracers from the patient record outward", text: "Run tracers from the patient record outward, across every department, and follow a critical value all the way to the provider notification." },
    { "@type": "HowToStep", name: "Pull the personnel files your tracers named", text: "Pull the personnel files your tracers named, and check competency, the job-description match, and primary-source-verified credentials." },
    { "@type": "HowToStep", name: "Observe your own high-risk procedures", text: "Observe your own high-risk procedures against your own policies, line by line." },
    { "@type": "HowToStep", name: "Write your own findings", text: "Write your own findings, place each one on the same SAFER matrix a surveyor would use, and fix them on your timeline instead of the surveyor's." },
  ],
};
// Breadcrumb for the cornerstone: Home > Resources > this page. The last item
// carries no `item` URL because it is the current page (schema.org convention).
const mockInspectionBreadcrumb: Record<string, unknown> = {
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: [
    { "@type": "ListItem", position: 1, name: "Home", item: `${BASE_URL}/` },
    { "@type": "ListItem", position: 2, name: "Resources", item: `${BASE_URL}/resources` },
    { "@type": "ListItem", position: 3, name: "What Happens During a TJC Laboratory Inspection" },
  ],
};
const chooseSoftwareBreadcrumb: Record<string, unknown> = {
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: [
    { "@type": "ListItem", position: 1, name: "Home", item: `${BASE_URL}/` },
    { "@type": "ListItem", position: 2, name: "Resources", item: `${BASE_URL}/resources` },
    { "@type": "ListItem", position: 3, name: "How to Choose Lab Compliance Software" },
  ],
};
const epEvalCompareBreadcrumb: Record<string, unknown> = {
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: [
    { "@type": "ListItem", position: 1, name: "Home", item: `${BASE_URL}/` },
    { "@type": "ListItem", position: 2, name: "Resources", item: `${BASE_URL}/resources` },
    { "@type": "ListItem", position: 3, name: "VeritaCheck vs EP Evaluator" },
  ],
};
const tjcSurveyHowTo: Record<string, unknown> = {
  "@context": "https://schema.org",
  "@type": "HowTo",
  name: "How to prepare for a Joint Commission laboratory survey",
  description: "Preparing a clinical laboratory for a TJC tracer survey by maintaining documentation continuously and running a mock survey.",
  step: [
    { "@type": "HowToStep", name: "Maintain documentation continuously", text: "Keep records current as work happens rather than assembling them before a survey. Without a record, a surveyor cannot distinguish a compliant laboratory from a non-compliant one." },
    { "@type": "HowToStep", name: "Make every record retrievable in under two minutes", text: "Organize performance verification, proficiency testing, competency, test menu and instrument documentation, and current approved procedures so any one can be produced quickly." },
    { "@type": "HowToStep", name: "Run a mock survey about ninety days out", text: "Trace a patient result backward through your own documentation about ninety days before the anticipated survey window." },
    { "@type": "HowToStep", name: "Correct gaps before they become findings", text: "Fix anything the mock survey surfaces while there is still time, so it does not appear on the official report." },
  ],
};
const cprtHowTo: Record<string, unknown> = {
  "@context": "https://schema.org",
  "@type": "HowTo",
  name: "How to apply the four-layer cost-per-reportable-test framework",
  description: "Building cost per reportable test in four layers under CLSI GP11-A and matching each layer to the financial decision it answers.",
  step: [
    { "@type": "HowToStep", name: "Build Layer 1", text: "Total the reagents and supplies consumed per reportable result." },
    { "@type": "HowToStep", name: "Add Layer 2 for insource versus send-out", text: "Add direct labor to reagents and supplies when the analyzer is already on the floor; this is usually the layer for an insource versus send-out decision." },
    { "@type": "HowToStep", name: "Add Layer 3 to justify a new analyzer", text: "Add equipment depreciation and maintenance across projected volume when justifying a capital purchase." },
    { "@type": "HowToStep", name: "Add Layer 4 to set a price", text: "Add overhead for the fully loaded cost when setting a charge-master price. 42 CFR §493.1407 and §493.1445 make the laboratory director responsible for the laboratory's overall operation. They say nothing about cost, but in practice the director has to be able to explain these decisions." },
  ],
};

// Resource routes whose visible FAQ (rendered from faqContent.ts) should also
// emit FAQPage JSON-LD, plus any DefinedTerm/HowTo nodes for that route.
const ROUTE_FAQ: Record<string, FaqQA[]> = {
  "/resources/clia-tea-lookup": TEA_LOOKUP_FAQ,
  "/resources/calibration-verification-requirements-clia": CALVER_REQ_FAQ,
  "/resources/how-to-perform-method-comparison-study": METHODCOMP_FAQ,
  "/resources/precision-verification-report-interpretation-guide": PRECISION_FAQ,
  "/resources/tjc-laboratory-inspection-what-to-expect": MOCK_INSPECTION_FAQ,
  "/resources/how-to-choose-lab-compliance-software": CHOOSE_SOFTWARE_FAQ,
  "/resources/veritacheck-vs-ep-evaluator": EPEVAL_COMPARE_FAQ,
  "/resources/cost-per-reportable-test-four-layer-framework": CPRT_FAQ,
  "/resources/manual-logs-why-most-labs-should-stop": MANUAL_LOGS_FAQ,
};

const ROUTE_EXTRA_JSONLD: Record<string, Record<string, unknown>[]> = {
  "/resources/calibration-verification-requirements-clia": [
    definedTermJsonLd(
      "Calibration verification",
      "Calibration verification is the CLIA process of confirming that an instrument's calibration has not drifted, by testing materials of known value across the reportable range. It is required at least every six months for each applicable quantitative nonwaived test system under 42 CFR §493.1255, with exceptions CMS lists.",
      "/resources/calibration-verification-requirements-clia",
    ),
  ],
  "/resources/how-to-perform-method-comparison-study": [methodComparisonHowTo],
  "/resources/precision-verification-report-interpretation-guide": [
    definedTermJsonLd(
      "Coefficient of variation",
      "The coefficient of variation (CV) is the standard deviation expressed as a percent of the mean, CV = (SD / mean) x 100. It expresses imprecision on a common scale so a laboratory can compare it across analytes and concentration levels.",
      "/resources/precision-verification-report-interpretation-guide",
    ),
  ],
  "/resources/tjc-laboratory-inspection-what-to-expect": [
    mockInspectionHowTo,
    mockInspectionBreadcrumb,
    definedTermJsonLd(
      "Laboratory mock inspection",
      "A laboratory mock inspection is a full rehearsal of an accreditation survey, run by an independent reviewer before the real surveyor arrives, so the laboratory finds and fixes its own gaps first. It follows the same method as the real survey, including the tracers that follow real patients out of the laboratory into the clinical record.",
      "/resources/tjc-laboratory-inspection-what-to-expect",
      "term-laboratory-mock-inspection",
    ),
    definedTermJsonLd(
      "Tracer methodology",
      "Tracer methodology is the survey technique in which a surveyor follows a single real case through the system that produced it, from a laboratory result back to the patient and the care team, to test whether the process worked in practice and not only on paper.",
      "/resources/tjc-laboratory-inspection-what-to-expect",
      "term-tracer-methodology",
    ),
  ],
  "/resources/how-to-choose-lab-compliance-software": [chooseSoftwareBreadcrumb],
  "/resources/veritacheck-vs-ep-evaluator": [epEvalCompareBreadcrumb],
  "/resources/cost-per-reportable-test-four-layer-framework": [
    definedTermJsonLd(
      "Cost per reportable test",
      "Cost per reportable test (CPRT) is the fully-considered cost of producing one reportable laboratory result, built up in four layers under the CLSI GP11-A framework: reagents and supplies, direct labor, equipment, and overhead.",
      "/resources/cost-per-reportable-test-four-layer-framework",
    ),
    cprtHowTo,
  ],
  "/resources/manual-logs-why-most-labs-should-stop": [
    definedTermJsonLd(
      "Transcription event",
      "A transcription event is the manual copying of a result from a bench log into the laboratory information system. It is an error mode that exists only because the intermediate log exists, and direct analyzer-to-LIS entry eliminates it.",
      "/resources/manual-logs-why-most-labs-should-stop",
    ),
  ],
};

// Attach FAQPage (+ DefinedTerm/HowTo) nodes to each resource route that carries
// a visible FAQ. Normalizes a lone Article object into an array. Idempotent:
// skips a route that already has a FAQPage node.
function attachRouteFaqAndTerms(map: Record<string, SEOMetadata>): void {
  for (const [route, faq] of Object.entries(ROUTE_FAQ)) {
    const meta = map[route];
    if (!meta) continue;
    const blocks: Record<string, unknown>[] = Array.isArray(meta.jsonLd)
      ? meta.jsonLd
      : meta.jsonLd
        ? [meta.jsonLd]
        : [];
    if (!blocks.some((b) => (b as Record<string, unknown>)?.["@type"] === "FAQPage")) {
      blocks.push(faqPageJsonLd(faq));
    }
    for (const extra of ROUTE_EXTRA_JSONLD[route] ?? []) blocks.push(extra);
    meta.jsonLd = blocks;
  }
}

attachRouteFaqAndTerms(seoMetadataMap);
enrichArticleBodies(seoMetadataMap);

export function getBaseUrl(): string {
  return BASE_URL;
}
