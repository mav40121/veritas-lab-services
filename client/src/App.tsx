import { Switch, Route, Router, useLocation, Redirect } from "wouter";
import { staffLoginGate } from "@/components/StaffLoginGate";
import { staffOwnGate } from "@/components/StaffOwnCompetency";
const VeritaCheckVerificationPage = lazy(() => import("@/pages/VeritaCheckVerificationPage"));
const ArticleInventoryManagementPage = lazy(() => import("@/pages/ArticleInventoryManagementPage"));
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, Suspense } from "react";

// Self-heal stale lazy chunks after a deploy: retry the import (cutover
// propagation), then reload once for a truly gone chunk. See @/lib/lazyChunk.
import { lazyWithReload as lazy } from "@/lib/lazyChunk";
import { queryClient } from "./lib/queryClient";
import { Toaster } from "@/components/ui/toaster";
import { PhiGuard } from "@/components/PhiGuard";
import { HiddenModuleNotice } from "@/components/HiddenModuleNotice";
import { useHiddenModules } from "@/hooks/useHiddenModules";
import { screenPathModule } from "@shared/moduleVisibility";
import { NoPhiAcknowledgment } from "@/components/NoPhiAcknowledgment";
import { TermsAcceptance, useTermsStatus } from "@/components/TermsAcceptance";
import { FunctionRefusalNotice } from "@/components/FunctionRefusalNotice";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ThemeProvider } from "@/components/ThemeProvider";
import { AuthProvider, useAuth } from "@/components/AuthContext";
import { IdleSignOut } from "@/components/IdleSignOut";
import { LegacyWorkspaceRedirect } from "@/components/LegacyWorkspaceRedirect";
import { NavBar } from "@/components/NavBar";
import { SubscriptionBanner } from "@/components/SubscriptionBanner";
import { DemoLabBanner } from "@/components/DemoLabBanner";
import { PracticeLabBanner } from "@/components/PracticeLabBanner";
import { LeadershipLocationBanner, LeadershipNotice, useLeadershipLab } from "@/components/LeadershipLocation";
import { leadershipScreenAllowed } from "@shared/leadershipLocation";
import { SubscriptionModal } from "@/components/SubscriptionModal";
import { StudyCreditsModal } from "@/components/StudyCreditsModal";
import { OnboardingWizard } from "@/components/OnboardingWizard";
import { ChevronUp } from "lucide-react";
import HomePage from "@/pages/HomePage";
import { isStockHost } from "@/lib/host";
import { isPublicMarketingPath } from "@/lib/auth";
const ServicesPage = lazy(() => import("@/pages/ServicesPage"));
const BookScopingCallPage = lazy(() => import("@/pages/BookScopingCallPage"));
const AdminSchedulingPage = lazy(() => import("@/pages/AdminSchedulingPage"));
const TeamPage = lazy(() => import("@/pages/TeamPage"));
const VeritaCheckPage = lazy(() => import("@/pages/VeritaCheckPage"));
const StudyResultsPage = lazy(() => import("@/pages/StudyResultsPage"));
const DashboardPage = lazy(() => import("@/pages/DashboardPage"));
const VeritaCheckSignoffGroupsPage = lazy(() => import("@/pages/VeritaCheckSignoffGroupsPage"));
const VeritaCheckCoveragePage = lazy(() => import("@/pages/VeritaCheckCoveragePage"));
const VeritaCheckAcceptanceCriteriaPage = lazy(() => import("@/pages/VeritaCheckAcceptanceCriteriaPage"));
const VeritaCheckAssayReportPage = lazy(() => import("@/pages/VeritaCheckAssayReportPage"));
const ContactPage = lazy(() => import("@/pages/ContactPage"));
const LoginPage = lazy(() => import("@/pages/LoginPage"));
const NotFound = lazy(() => import("@/pages/not-found"));
const TermsPage = lazy(() => import("@/pages/TermsPage"));
const PrivacyPage = lazy(() => import("@/pages/PrivacyPage"));
const TrustPage = lazy(() => import("@/pages/TrustPage"));
const ResetPasswordPage = lazy(() => import("@/pages/ResetPasswordPage"));
const StudyGuidePage = lazy(() => import("@/pages/StudyGuidePage"));
const BookPage = lazy(() => import("@/pages/BookPage"));
const VeritaScanPage = lazy(() => import("@/pages/VeritaScanPage"));
const VeritaMapPage = lazy(() => import("@/pages/VeritaMapPage"));
const DemoLabPage = lazy(() => import("@/pages/DemoLabPage"));
const DemoPage = lazy(() => import("@/pages/DemoPage"));
const DemoSelectorPage = lazy(() => import("@/pages/DemoSelectorPage"));
const DemoCprtPage = lazy(() => import("@/pages/DemoCprtPage"));
const DemoQcPage = lazy(() => import("@/pages/DemoQcPage"));
const ResourcesPage = lazy(() => import("@/pages/ResourcesPage"));
const ArticlePrecisionInterpretationPage = lazy(() => import("@/pages/ArticlePrecisionInterpretationPage"));
const ArticleReferenceIntervalVerificationPage = lazy(() => import("@/pages/ArticleReferenceIntervalVerificationPage"));
const ArticleQCTestingIntoCompliancePage = lazy(() => import("@/pages/ArticleQCTestingIntoCompliancePage"));
const ArticleCostPerReportablePage = lazy(() => import("@/pages/ArticleCostPerReportablePage"));
const ArticleProficiencyTestingPage = lazy(() => import("@/pages/ArticleProficiencyTestingPage"));
const ArticleCliaBrochuresPage = lazy(() => import("@/pages/ArticleCliaBrochuresPage"));
const DataTemplatesPage = lazy(() => import("@/pages/DataTemplatesPage"));
const ArticlePostAnalyticalPage = lazy(() => import("@/pages/ArticlePostAnalyticalPage"));
const ArticleOrderOfDrawPage = lazy(() => import("@/pages/ArticleOrderOfDrawPage"));
const ArticleDirectIndirectSodiumPage = lazy(() => import("@/pages/ArticleDirectIndirectSodiumPage"));
const ArticleCompetencyElement6Page = lazy(() => import("@/pages/ArticleCompetencyElement6Page"));
const ArticleWhyVeritaCheckPage = lazy(() => import("@/pages/ArticleWhyVeritaCheckPage"));
const FAQPage = lazy(() => import("@/pages/FAQPage"));
const PricingPage = lazy(() => import("@/pages/PricingPage"));
const ArticleCalVerPage = lazy(() => import("@/pages/ArticleCalVerPage"));
const ArticleEP26Page = lazy(() => import("@/pages/ArticleEP26Page"));
const ArticleTeaPage = lazy(() => import("@/pages/ArticleTeaPage"));
const ArticleTrainingPage = lazy(() => import("@/pages/ArticleTrainingPage"));
const ArticleCLIACalVerRequirementsPage = lazy(() => import("@/pages/ArticleCLIACalVerRequirementsPage"));
const ArticleMethodComparisonPage = lazy(() => import("@/pages/ArticleMethodComparisonPage"));
const ArticleTJCInspectionPage = lazy(() => import("@/pages/ArticleTJCInspectionPage"));
const ArticleMockInspectionPage = lazy(() => import("@/pages/ArticleMockInspectionPage"));
const ArticleChooseComplianceSoftwarePage = lazy(() => import("@/pages/ArticleChooseComplianceSoftwarePage"));
const ArticleCompareEPEvaluatorPage = lazy(() => import("@/pages/ArticleCompareEPEvaluatorPage"));
const GettingStartedGuidePage = lazy(() => import("@/pages/GettingStartedGuidePage"));
const ArticleValidateVeritaCheckPage = lazy(() => import("@/pages/ArticleValidateVeritaCheckPage"));
const ArticleManualLogsPage = lazy(() => import("@/pages/ArticleManualLogsPage"));
const TeaLookupPage = lazy(() => import("@/pages/TeaLookupPage"));
const VeritaScanAppPage = lazy(() => import("@/pages/VeritaScanAppPage"));
const VeritaScanScanPage = lazy(() => import("@/pages/VeritaScanScanPage"));
const VeritaScanDocumentLibraryPage = lazy(() => import("@/pages/VeritaScanDocumentLibraryPage"));
const VeritaScanCustomQuestionsPage = lazy(() => import("@/pages/VeritaScanCustomQuestionsPage"));
const VeritaScanInspectionProofPage = lazy(() => import("@/pages/VeritaScanInspectionProofPage"));
const VeritaMapAppPage = lazy(() => import("@/pages/VeritaMapAppPage"));
const VeritaMapBuildPage = lazy(() => import("@/pages/VeritaMapBuildPage"));
const VeritaMapMapPage = lazy(() => import("@/pages/VeritaMapMapPage"));
const VeritaMapResourcesPage = lazy(() => import("@/pages/VeritaMapResourcesPage"));
const VeritaMapLabwidePage = lazy(() => import("@/pages/VeritaMapLabwidePage"));
const VeritaTrackAppPage = lazy(() => import("@/pages/VeritaTrackAppPage"));
const VeritaTrackPage = lazy(() => import("@/pages/VeritaTrackPage"));
const VeritaCompPage = lazy(() => import("@/pages/VeritaCompPage"));
const VeritaCompAppPage = lazy(() => import("@/pages/VeritaCompAppPage"));
const VeritaCompEmployeePage = lazy(() => import("@/pages/VeritaCompEmployeePage"));
const VeritaCompInstrumentPage = lazy(() => import("@/pages/VeritaCompInstrumentPage"));
const VeritaCompByInstrumentPage = lazy(() => import("@/pages/VeritaCompByInstrumentPage"));
const VeritaCompMethodGroupsPage = lazy(() => import("@/pages/VeritaCompMethodGroupsPage"));
const VeritaCompSignedPage = lazy(() => import("@/pages/VeritaCompSignedPage"));
const VeritaCompQuizScoresPage = lazy(() => import("@/pages/VeritaCompQuizScoresPage"));
const VeritaPTPage = lazy(() => import("@/pages/VeritaPTPage"));
const VeritaPTAppPage = lazy(() => import("@/pages/VeritaPTAppPage"));
const VeritaPTEnrollmentsPage = lazy(() => import("@/pages/VeritaPTEnrollmentsPage"));
const VeritaResponseAppPage = lazy(() => import("@/pages/VeritaResponseAppPage"));
const VeritaResponseFindingPage = lazy(() => import("@/pages/VeritaResponseFindingPage"));
const VeritaStaffPage = lazy(() => import("@/pages/VeritaStaffPage"));
const VeritaStaffAppPage = lazy(() => import("@/pages/VeritaStaffAppPage"));
const VeritaCeuAppPage = lazy(() => import("@/pages/VeritaCeuAppPage"));
const VeritaLabPage = lazy(() => import("@/pages/VeritaLabPage"));
const VeritaLabAppPage = lazy(() => import("@/pages/VeritaLabAppPage"));
const VeritaQCAppPage = lazy(() => import("@/pages/VeritaQCAppPage"));
const EquipmentAppPage = lazy(() => import("@/pages/EquipmentAppPage"));
const InstrumentTrailPage = lazy(() => import("@/pages/InstrumentTrailPage"));
const StainLogPage = lazy(() => import("@/pages/StainLogPage"));
const ReadinessDashboardPage = lazy(() => import("@/pages/ReadinessDashboardPage"));
const SystemFindingsPage = lazy(() => import("@/pages/SystemFindingsPage"));
const SystemQualityPage = lazy(() => import("@/pages/SystemQualityPage"));
const SystemTestMenuPage = lazy(() => import("@/pages/SystemTestMenuPage"));
const SystemDocumentsPage = lazy(() => import("@/pages/SystemDocumentsPage"));
const ApiAccessPage = lazy(() => import("@/pages/ApiAccessPage"));
const ApiDocsPage = lazy(() => import("@/pages/ApiDocsPage"));
const DigestPage = lazy(() => import("@/pages/DigestPage"));
const SystemRepositoryPage = lazy(() => import("@/pages/SystemRepositoryPage"));
const VeritaQCDailyReviewPage = lazy(() => import("@/pages/VeritaQCDailyReviewPage"));
const VeritaQCImportPage = lazy(() => import("@/pages/VeritaQCImportPage"));
const VeritaQCApiPage = lazy(() => import("@/pages/VeritaQCApiPage"));
const VeritaQCSigmaPage = lazy(() => import("@/pages/VeritaQCSigmaPage"));
const VeritaQCRulesPage = lazy(() => import("@/pages/VeritaQCRulesPage"));
const VeritaPolicyAppPage = lazy(() => import("@/pages/VeritaPolicyAppPage"));
const VeritaPolicyMyPoliciesPage = lazy(() => import("@/pages/VeritaPolicyMyPoliciesPage"));
const VeritaPolicyCompliancePage = lazy(() => import("@/pages/VeritaPolicyCompliancePage"));
const VeritaPolicyIqcpPage = lazy(() => import("@/pages/VeritaPolicyIqcpPage"));
const VeritaPolicyCfrReferencePage = lazy(() => import("@/pages/VeritaPolicyCfrReferencePage"));
const VeritaPolicyChangeRequestsPage = lazy(() => import("@/pages/VeritaPolicyChangeRequestsPage"));
const SurveyorViewPage = lazy(() => import("@/pages/SurveyorViewPage"));
const PolicySharePage = lazy(() => import("@/pages/PolicySharePage"));
const VendorPmSignPage = lazy(() => import("@/pages/VendorPmSignPage"));
const SsoSignDonePage = lazy(() => import("@/pages/SsoSignDonePage"));
const VeritaPolicyPage = lazy(() => import("@/pages/VeritaPolicyPage"));
const CumsumPage = lazy(() => import("@/pages/CumsumPage"));
const RoadmapPage = lazy(() => import("@/pages/RoadmapPage"));
const GettingStartedPage = lazy(() => import("@/pages/GettingStartedPage"));
const AccountSettingsPage = lazy(() => import("@/pages/AccountSettingsPage"));
const VeritaAssurePage = lazy(() => import("@/pages/VeritaAssurePage"));
const LearnPage = lazy(() => import("@/pages/LearnPage"));
const TrainingVideosPage = lazy(() => import("@/pages/TrainingVideosPage"));
const AdminReportPage = lazy(() => import("@/pages/AdminReportPage"));
const JoinPage = lazy(() => import("@/pages/JoinPage"));
const VerifyEmailPage = lazy(() => import("@/pages/VerifyEmailPage"));
const ProductivityCalculatorPage = lazy(() => import("@/pages/ProductivityCalculatorPage"));
const VeritaPacePage = lazy(() => import("@/pages/VeritaPacePage"));
const VeritaShiftPage = lazy(() => import("@/pages/VeritaShiftPage"));
const VeritaStockPage = lazy(() => import("@/pages/VeritaStockPage"));
const VeritaStockTrendsPage = lazy(() => import("@/pages/VeritaStockTrendsPage"));
const VeritaStockVendorsPage = lazy(() => import("@/pages/VeritaStockVendorsPage"));
const VeritaStockRecallsPage = lazy(() => import("@/pages/VeritaStockRecallsPage"));
const VeritaStockTissuePage = lazy(() => import("@/pages/VeritaStockTissuePage"));
const VeritaStockSnapOrderPage = lazy(() => import("@/pages/VeritaStockSnapOrderPage"));
const VeritaShiftSchedulerPage = lazy(() => import("@/pages/VeritaShiftSchedulerPage"));
const VeritaStockReceivingPage = lazy(() => import("@/pages/VeritaStockReceivingPage"));
const VeritaStockAuditTrailPage = lazy(() => import("@/pages/VeritaStockAuditTrailPage"));
const VeritaStockEnterprisePage = lazy(() => import("@/pages/VeritaStockEnterprisePage"));
const VeritaStockLandingPage = lazy(() => import("@/pages/VeritaStockLandingPage"));
const HospitalInventoryPage = lazy(() => import("@/pages/HospitalInventoryPage"));
const VeritaOpsAppPage = lazy(() => import("@/pages/VeritaOpsAppPage"));
const LabMembersPage = lazy(() => import("@/pages/LabMembersPage"));
const LeadershipSharedFilesPage = lazy(() => import("@/pages/LeadershipSharedFilesPage"));
const FoundingLabApplyPage = lazy(() => import("@/pages/FoundingLabApplyPage"));
const FoundingLabsPage = lazy(() => import("@/pages/FoundingLabsPage"));
const StaffPortalPage = lazy(() => import("@/pages/StaffPortalPage"));
const VeritaQAPage = lazy(() => import("@/pages/VeritaQAPage"));
// #84 Phase 3: Staff logins get a plain note on the Operations management views
// (the server refuses them for staff; see components/StaffLoginGate.tsx).
const StaffGatedQA = staffLoginGate(VeritaQAPage, "VeritaQA™");
const StaffGatedPace = staffLoginGate(VeritaPacePage, "VeritaPace™");
const StaffGatedShift = staffLoginGate(VeritaShiftPage, "VeritaShift™");
const StaffGatedOps = staffLoginGate(VeritaOpsAppPage, "VeritaOps™");
// Michael Q182 = 1: a Staff login sees only their own competency data, so VeritaComp's whole-lab pages open their own page instead.
const StaffOwnGatedCompInstrument = staffOwnGate(VeritaCompInstrumentPage);
const StaffOwnGatedCompByInstrument = staffOwnGate(VeritaCompByInstrumentPage);
const StaffOwnGatedCompMethodGroups = staffOwnGate(VeritaCompMethodGroupsPage);
const RequestInvoicePage = lazy(() => import("@/pages/RequestInvoicePage"));
import { OnboardingBanner } from "@/components/OnboardingBanner";
import { LabInviteBanner } from "@/components/LabInviteBanner";
import { analyticsAllowed, ensureAnalyticsLoaded, syncAnalyticsOptOut } from "@/lib/analytics";

function BackToTop() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const handleScroll = () => setVisible(window.scrollY > 400);
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);
  if (!visible) return null;
  return (
    <button
      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      className="fixed bottom-6 right-6 z-50 bg-teal-600 text-white rounded-full p-3 shadow-lg hover:bg-teal-700 transition-all"
      aria-label="Back to top"
    >
      <ChevronUp className="h-5 w-5" />
    </button>
  );
}

function SiteFooter() {
  // On the veritastock.com host, render a minimal VeritaStock footer instead of
  // the lab-services footer (company tagline, lab module links, the book, CLIA
  // links) so the inventory front door stays free of lab-compliance chrome.
  if (isStockHost()) {
    return (
      <footer className="border-t border-border bg-card">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 flex flex-col sm:flex-row justify-between items-center gap-3">
          <p className="text-xs text-muted-foreground">© 2026 Veritas Lab Services, LLC · VeritaStock™ Multi-Location Inventory</p>
          <div className="flex items-center gap-4 text-xs text-muted-foreground">
            <a href="mailto:info@veritaslabservices.com" className="hover:text-primary transition-colors">info@veritaslabservices.com</a>
            <a href="/terms" className="hover:text-primary transition-colors">Terms</a>
            <a href="/privacy" className="hover:text-primary transition-colors">Privacy</a>
          </div>
        </div>
      </footer>
    );
  }
  return (
    <footer className="border-t border-border bg-card">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10">
        <div className="grid sm:grid-cols-3 gap-8 mb-8">
          <div>
            <div className="font-serif font-bold text-base mb-2">Veritas Lab Services, LLC</div>
            <p className="text-sm text-muted-foreground leading-relaxed">Clinical laboratory compliance software and consulting: the VeritaAssure® suite, leadership coaching, regulatory readiness, and productivity analysis.</p>
            <a href="/team" className="inline-block mt-3 text-sm text-primary hover:underline" data-testid="footer-team-link">Meet our team</a>
          </div>
          <div>
            <div className="font-semibold text-sm mb-3">Services</div>
            <ul className="space-y-1.5 text-sm text-muted-foreground">
              {["Leadership Coaching","Inspection Readiness","Productivity Analysis","Regulatory Preparedness"].map(s => <li key={s}>{s}</li>)}
            </ul>
          </div>
          <div>
            <div className="font-semibold text-sm mb-3">Contact</div>
            <p className="text-sm text-muted-foreground">info@veritaslabservices.com</p>
            <p className="text-sm text-muted-foreground mt-1">We respond to emails promptly.</p>
            <div className="mt-3">
              <div className="font-semibold text-sm mb-2">Resources</div>
              <ul className="space-y-1 text-sm text-muted-foreground">
                <li><a href="/resources" className="hover:text-primary transition-colors">Resources: Clinical Lab Knowledge Base</a></li>
                <li><a href="/veritamap" className="hover:text-primary transition-colors">VeritaMap®: Test Menu Regulatory Mapping</a></li>
                <li><a href="/veritascan" className="hover:text-primary transition-colors">VeritaScan®: Compliance Audit Tool</a></li>
                <li><a href="/veritacomp" className="hover:text-primary transition-colors">VeritaComp™: Competency Management</a></li>
                <li><a href="/veritastaff" className="hover:text-primary transition-colors">VeritaStaff™: Personnel Management</a></li>
                <li><a href="/veritalab" className="hover:text-primary transition-colors">VeritaLab™: Certificate Tracking</a></li>
                <li><a href="/veritadc" className="hover:text-primary transition-colors">VeritaDC™: Policy and Document Control</a></li>
                <li><a href="/book" className="hover:text-primary transition-colors">Lab Management 101: Forthcoming Book</a></li>
                <li><a href="/study-guide" className="hover:text-primary transition-colors">Study Guide: Which study do I need?</a></li>
                <li><a href="https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-493" target="_blank" rel="noopener noreferrer" className="hover:text-primary transition-colors">CLIA Regulations (eCFR)</a></li>
                <li><a href="https://www.cms.gov/medicare/quality/clinical-laboratory-improvement-amendments/brochures" target="_blank" rel="noopener noreferrer" className="hover:text-primary transition-colors">CLIA Brochures (CMS)</a></li>
                <li><a href="https://www.medlabmag.com" target="_blank" rel="noopener noreferrer" className="hover:text-primary transition-colors">Medical Lab Management</a></li>
              </ul>
            </div>
          </div>
        </div>
        {/* Disclaimer */}
        <div className="border-t border-border pt-4 mb-4">
          <p className="text-xs text-muted-foreground leading-relaxed">
            <strong>Disclaimer:</strong> VeritaCheck® is a statistical analysis tool intended for use by qualified laboratory professionals.
            Results require interpretation by a licensed medical director or designee and do not constitute medical advice, diagnosis, or treatment.
            Veritas Lab Services, LLC assumes no liability for clinical decisions made based on VeritaCheck® output.
            By using this tool you agree to our{" "}
            <a href="/terms" className="text-primary hover:underline">Terms of Service</a>{" "}and{" "}
            <a href="/privacy" className="text-primary hover:underline">Privacy Policy</a>.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row justify-between items-center gap-3">
          <p className="text-xs text-muted-foreground">© 2026 Veritas Lab Services, LLC. All Rights Reserved</p>
          <a href="/trust" className="text-xs text-muted-foreground hover:text-primary transition-colors">Trust & Security</a>
        </div>
      </div>
    </footer>
  );
}

// Scrolls to top on every route change
function ScrollToTop() {
  const [location] = useLocation();
  useEffect(() => {
    const t = setTimeout(() => window.scrollTo({ top: 0, behavior: "instant" }), 0);
    return () => clearTimeout(t);
  }, [location]);
  return null;
}

// Updates <link rel="canonical"> on every route change so Google sees
// the correct canonical URL for each page, not just the homepage.
function CanonicalUpdater() {
  const [location] = useLocation();

  useEffect(() => {
    const base = 'https://www.veritaslabservices.com';
    // Strip query params from canonical (search params are not canonical)
    const path = location.split('?')[0];
    const canonical = base + (path === '/' ? '' : path);
    let tag = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
    if (!tag) {
      tag = document.createElement('link');
      tag.rel = 'canonical';
      document.head.appendChild(tag);
    }
    tag.href = canonical;
  }, [location]);

  return null;
}

// Fires a GA4 page_view on every route change (including initial load,
// since gtag config uses send_page_view:false to avoid double-counting).
// Signed-out visitors only: GA never loads or collects inside the logged-in app (lib/analytics.ts).
function GATracker() {
  const [location] = useLocation();

  useEffect(() => {
    syncAnalyticsOptOut();
    if (!analyticsAllowed()) return;
    ensureAnalyticsLoaded();
    if (typeof window.gtag === 'function') {
      window.gtag('event', 'page_view', {
        page_path: location,
        page_title: document.title,
      });
    }
  }, [location]);

  return null;
}

function OnboardingGuard() {
  const { user, isLoggedIn } = useAuth();
  const [showWizard, setShowWizard] = useState(false);
  // The Terms of Use and Confidentiality Agreement comes first (TermsAcceptance.tsx); a new sign-up saw both stacked.
  const terms = useTermsStatus();

  useEffect(() => {
    if (!isLoggedIn || !user) { setShowWizard(false); return; }
    // Check localStorage first - if permanently dismissed for this user, never show again
    const lsKey = `onboarding_dismissed_${user.id}`;
    const locallyDismissed = localStorage.getItem(lsKey) === "1";
    const serverCompleted = (user as any).hasCompletedOnboarding !== false;
    const isSeatUser = (user as any).isSeatUser === true;
    if (locallyDismissed || serverCompleted || isSeatUser) {
      setShowWizard(false);
    } else {
      setShowWizard(true);
    }
  }, [isLoggedIn, user]);

  if (!showWizard || !user || terms.data?.required) return null;

  const handleComplete = () => {
    localStorage.setItem(`onboarding_dismissed_${user.id}`, "1");
    setShowWizard(false);
  };

  return <OnboardingWizard onComplete={handleComplete} />;
}

function PageFallback() {
  return (
    <div className="flex items-center justify-center py-24" role="status" aria-label="Loading">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-primary" />
    </div>
  );
}

function AppContent() {
  const [location, setLocation] = useLocation();
  // Public marketing/resource pages must not show the onboarding wizard or the
  // subscription/onboarding banners. These are app chrome, not prospect chrome;
  // overlaying an onboarding wizard on a public resource article (reached from a
  // newsletter link) reads as a forced sign-up. See isPublicMarketingPath.
  const onPublicMarketingPath = isPublicMarketingPath(location);
  // B17: a module's page in a lab where that module is hidden for this person shows a plain notice instead
  // (shared/moduleVisibility.ts); the server refuses the module's routes too.
  const hiddenModules = useHiddenModules();
  const pageModule = /^\/labs\/\d+\//.test(location) ? screenPathModule(location) : null;
  const pageHidden = pageModule != null && hiddenModules.has(pageModule);
  // A leadership location runs no module (server/leadershipLocation.ts): any lab page there but Shared files, Members and the
  // account pages shows a notice instead.
  const urlLabId = Number((location.match(/^\/labs\/(\d+)(?=\/|$)/) || [])[1]) || null;
  const leadershipLab = useLeadershipLab(urlLabId);
  const leadershipBlocked = !!leadershipLab && !leadershipScreenAllowed(location);

  // VeritaStock is a VeritaStock-ONLY product. On the dedicated VeritaStock
  // deployment (VITE_STOCK_DEPLOYMENT=true, or the veritastock.com host), redirect
  // every VeritaAssure marketing/module route to the VeritaStock landing so the
  // service never shows the lab-compliance site on any URL. The lab deployment
  // (veritaslabservices.com) has isStockHost()=false, so it is fully unaffected.
  useEffect(() => {
    if (!isStockHost()) return;
    const p = location;
    const allowed =
      p === "/" ||
      p.startsWith("/login") || p.startsWith("/reset-password") || p.startsWith("/join") || p.startsWith("/verify-email") ||
      p.startsWith("/inventory") || p.startsWith("/account") || p.startsWith("/veritastock") ||
      /^\/labs\/\d+\/(veritastock|members|account)/.test(p);
    // Tissue tracking is for labs, inside VeritaAssure only: never on veritastock.com.
    if (!allowed || /^\/labs\/\d+\/veritastock\/tissue/.test(p)) setLocation("/");
  }, [location, setLocation]);

  // Standalone admin page: no NavBar, no footer, no subscription banners
  if (location === "/admin") {
    return <Suspense fallback={<PageFallback />}><AdminReportPage /></Suspense>;
  }

  // A VeritaDC document share link (/policy/:token, no login): the document page alone, without the site's navigation,
  // banners, onboarding or GA, for someone outside the lab such as nursing. See PolicySharePage.tsx.
  if (/^\/policy\/[^/]+$/.test(location)) {
    return <Suspense fallback={<PageFallback />}><PolicySharePage /></Suspense>;
  }

  // A vendor's one-time signing link (/vendor-pm/:token, no login; B28): the maintenance record to sign alone, the same way.
  if (/^\/vendor-pm\/[^/]+$/.test(location)) {
    return <Suspense fallback={<PageFallback />}><VendorPmSignPage /></Suspense>;
  }

  // The hospital sign-in window's last page when signing (components/SignaturePrompt.tsx): alone, no navigation or banners.
  if (location === "/sso/sign-done") {
    return <Suspense fallback={<PageFallback />}><SsoSignDonePage /></Suspense>;
  }

  // Phase 2c: wraps a legacy workspace page component so unauthenticated /
  // single-lab / no-lab cases pass through untouched, while logged-in users
  // with at least one membership get client-side redirected to the
  // lab-scoped form. See client/src/components/LegacyWorkspaceRedirect.tsx.
  //
  // 2026-06-08: appPath override. Compliance modules whose marketing
  // route shape differs from their app route shape (e.g. /veritascan
  // marketing vs. /labs/:id/veritascan-app app) pass appPath so the
  // redirect lands on the actual app route, not a 404. Routes whose
  // marketing and app paths share the same trailing segment (veritacheck,
  // veritastock, veritaresponse) omit appPath and use the verbatim
  // prepend behavior.
  const wrapLegacy = (Component: any, appPath?: string) => () => (
    <LegacyWorkspaceRedirect appPath={appPath}><Component /></LegacyWorkspaceRedirect>
  );

  return (
    <div className="min-h-screen flex flex-col">
      <ScrollToTop />
      <GATracker />
      <CanonicalUpdater />
      <NavBar />
      {!isStockHost() && !onPublicMarketingPath && <DemoLabBanner />}
      {!isStockHost() && !onPublicMarketingPath && <PracticeLabBanner />}
      {!isStockHost() && !onPublicMarketingPath && <LeadershipLocationBanner urlLabId={urlLabId} />}
      {!isStockHost() && !onPublicMarketingPath && <SubscriptionBanner />}
      {!isStockHost() && !onPublicMarketingPath && <OnboardingBanner />}
      {!onPublicMarketingPath && <LabInviteBanner />}
      {!isStockHost() && !onPublicMarketingPath && <OnboardingGuard />}
      <main className="flex-1">
        {leadershipBlocked ? <LeadershipNotice labId={urlLabId!} /> : pageHidden ? <HiddenModuleNotice module={pageModule!} /> : <Suspense fallback={<PageFallback />}>
          <Switch>
          {/* On the veritastock.com host, "/" is the VeritaStock front door,
              not the lab HomePage. Keyed on the hostname via lib/host.ts so it
              matches the NavBar chrome. veritaslabservices.com is unaffected. */}
          <Route path="/">{isStockHost() ? <VeritaStockLandingPage /> : <HomePage />}</Route>
          <Route path="/services" component={ServicesPage} />
          <Route path="/book/scoping-call" component={BookScopingCallPage} />
          <Route path="/admin/scheduling" component={AdminSchedulingPage} />
          <Route path="/team" component={TeamPage} />
          <Route path="/veritacheck/signoff-groups">{wrapLegacy(VeritaCheckSignoffGroupsPage)}</Route>
          <Route path="/veritacheck/coverage">{wrapLegacy(VeritaCheckCoveragePage)}</Route>
          <Route path="/veritacheck/acceptance-criteria">{wrapLegacy(VeritaCheckAcceptanceCriteriaPage)}</Route>
          <Route path="/veritacheck/assay-report">{wrapLegacy(VeritaCheckAssayReportPage)}</Route>
          <Route path="/veritacheck">{wrapLegacy(VeritaCheckPage)}</Route>
          <Route path="/study/new">{wrapLegacy(VeritaCheckPage)}</Route>
          <Route path="/study/:id/edit">{wrapLegacy(VeritaCheckPage)}</Route>
          <Route path="/study/:id/results">{wrapLegacy(StudyResultsPage)}</Route>
          <Route path="/dashboard">{wrapLegacy(DashboardPage)}</Route>
          <Route path="/dashboard/verifications">{wrapLegacy(VeritaCheckVerificationPage)}</Route>
          <Route path="/contact" component={ContactPage} />
          <Route path="/login" component={LoginPage} />
          <Route path="/register" component={LoginPage} />
          <Route path="/join" component={JoinPage} />
          <Route path="/verify-email" component={VerifyEmailPage} />
          <Route path="/terms" component={TermsPage} />
          <Route path="/privacy" component={PrivacyPage} />
          <Route path="/trust" component={TrustPage} />
          <Route path="/security" component={TrustPage} />
          <Route path="/reset-password" component={ResetPasswordPage} />
          <Route path="/study-guide" component={StudyGuidePage} />
          <Route path="/book" component={BookPage} />
          <Route path="/veritascan">{wrapLegacy(VeritaScanPage, "/veritascan-app")}</Route>
          <Route path="/veritamap">{wrapLegacy(VeritaMapPage, "/veritamap-app")}</Route>
          <Route path="/demo" component={DemoSelectorPage} />
          <Route path="/demo/operations" component={DemoPage} />
          <Route path="/demo/compliance" component={DemoLabPage} />
          <Route path="/demo/cprt" component={DemoCprtPage} />
          <Route path="/demo/qc" component={DemoQcPage} />
          <Route path="/resources" component={ResourcesPage} />
          <Route path="/resources/data-templates" component={DataTemplatesPage} />
          <Route path="/faq" component={FAQPage} />
          <Route path="/pricing" component={PricingPage} />
          <Route path="/request-invoice" component={RequestInvoicePage} />
          <Route path="/resources/clia-calibration-verification-method-comparison" component={ArticleCalVerPage} />
          <Route path="/resources/ep26-reagent-lot-verification" component={ArticleEP26Page} />
          <Route path="/resources/clia-tea-what-lab-directors-dont-know" component={ArticleTeaPage} />
          <Route path="/resources/how-veritaassure-trains-lab-leaders" component={ArticleTrainingPage} />
          <Route path="/resources/calibration-verification-requirements-clia" component={ArticleCLIACalVerRequirementsPage} />
          <Route path="/resources/how-to-perform-method-comparison-study" component={ArticleMethodComparisonPage} />
          <Route path="/resources/tjc-laboratory-inspection-checklist-preparation" component={ArticleTJCInspectionPage} />
          <Route path="/resources/tjc-laboratory-inspection-what-to-expect" component={ArticleMockInspectionPage} />
          <Route path="/resources/how-to-choose-lab-compliance-software" component={ArticleChooseComplianceSoftwarePage} />
          <Route path="/resources/veritacheck-vs-ep-evaluator" component={ArticleCompareEPEvaluatorPage} />
          <Route path="/resources/getting-started" component={GettingStartedGuidePage} />
          <Route path="/resources/how-to-validate-veritacheck-clia" component={ArticleValidateVeritaCheckPage} />
          <Route path="/resources/laboratory-inventory-management" component={ArticleInventoryManagementPage} />
          <Route path="/resources/manual-logs-why-most-labs-should-stop" component={ArticleManualLogsPage} />
          <Route path="/resources/clia-tea-lookup" component={TeaLookupPage} />
          <Route path="/resources/precision-verification-report-interpretation-guide" component={ArticlePrecisionInterpretationPage} />
          <Route path="/resources/verifying-reference-intervals" component={ArticleReferenceIntervalVerificationPage} />
          <Route path="/resources/quality-control-testing-into-compliance" component={ArticleQCTestingIntoCompliancePage} />
          <Route path="/resources/cost-per-reportable-test-four-layer-framework" component={ArticleCostPerReportablePage} />
          <Route path="/resources/proficiency-testing-clia-pt-referral" component={ArticleProficiencyTestingPage} />
          <Route path="/resources/clia-brochures-every-lab-leader-should-read" component={ArticleCliaBrochuresPage} />
          <Route path="/resources/post-analytical-critical-values-corrected-reports" component={ArticlePostAnalyticalPage} />
          <Route path="/resources/order-of-draw-explained" component={ArticleOrderOfDrawPage} />
          <Route path="/resources/direct-indirect-sodium-explained" component={ArticleDirectIndirectSodiumPage} />
          <Route path="/resources/clia-competency-element-6-problem-solving" component={ArticleCompetencyElement6Page} />
          <Route path="/resources/why-veritacheck-vs-legacy-verification" component={ArticleWhyVeritaCheckPage} />
          <Route path="/veritascan-app">{wrapLegacy(VeritaScanAppPage)}</Route>
          <Route path="/veritascan-app/:id">{wrapLegacy(VeritaScanScanPage)}</Route>
          <Route path="/veritamap-app">{wrapLegacy(VeritaMapAppPage)}</Route>
          <Route path="/veritamap-app/resources">{wrapLegacy(VeritaMapResourcesPage)}</Route>
          <Route path="/veritamap-app/labwide">{wrapLegacy(VeritaMapLabwidePage)}</Route>
          <Route path="/veritatrack">{wrapLegacy(VeritaTrackPage, "/veritatrack-app")}</Route>
          <Route path="/veritatrack-app">{wrapLegacy(VeritaTrackAppPage)}</Route>
          <Route path="/veritamap-app/:id/build">{wrapLegacy(VeritaMapBuildPage)}</Route>
          <Route path="/veritamap-app/:id">{wrapLegacy(VeritaMapMapPage)}</Route>
          <Route path="/veritacomp">{wrapLegacy(VeritaCompPage, "/veritacomp-app")}</Route>
          <Route path="/veritacomp-app">{wrapLegacy(VeritaCompAppPage)}</Route>
          <Route path="/veritacomp-app/employee/:employeeId">{wrapLegacy(VeritaCompEmployeePage)}</Route>
          <Route path="/veritacomp-app/:programId">{wrapLegacy(VeritaCompAppPage)}</Route>
          <Route path="/veritapt">{wrapLegacy(VeritaPTPage, "/veritapt/app")}</Route>
          <Route path="/veritapt/app">{wrapLegacy(VeritaPTAppPage)}</Route>
          <Route path="/veritapt/enrollments">{wrapLegacy(VeritaPTEnrollmentsPage)}</Route>
          <Route path="/veritaresponse">{wrapLegacy(VeritaResponseAppPage)}</Route>
          <Route path="/veritaresponse/:id">{wrapLegacy(VeritaResponseFindingPage)}</Route>
          <Route path="/veritastaff">{wrapLegacy(VeritaStaffPage, "/veritastaff-app")}</Route>
          <Route path="/veritastaff-app">{wrapLegacy(VeritaStaffAppPage)}</Route>
          <Route path="/veritastaff-app/:employeeId">{wrapLegacy(VeritaStaffAppPage)}</Route>
          <Route path="/veritaceu-app">{wrapLegacy(VeritaCeuAppPage)}</Route>
          <Route path="/veritalab">{wrapLegacy(VeritaLabPage, "/veritalab-app")}</Route>
          <Route path="/veritalab-app">{wrapLegacy(VeritaLabAppPage)}</Route>
          <Route path="/veritaqc-app">{wrapLegacy(VeritaQCAppPage)}</Route>
          <Route path="/veritaqc-app/review">{wrapLegacy(VeritaQCDailyReviewPage)}</Route>
          <Route path="/veritaqc-app/import">{wrapLegacy(VeritaQCImportPage)}</Route>
          <Route path="/veritaqc-app/api">{wrapLegacy(VeritaQCApiPage)}</Route>
          <Route path="/veritaqc-app/sigma">{wrapLegacy(VeritaQCSigmaPage)}</Route>
          <Route path="/veritaqc-app/rules">{wrapLegacy(VeritaQCRulesPage)}</Route>
          <Route path="/equipment-app/stain-log">{wrapLegacy(StainLogPage)}</Route>
          <Route path="/equipment-app">{wrapLegacy(EquipmentAppPage)}</Route>
          <Route path="/readiness/findings">{wrapLegacy(SystemFindingsPage)}</Route>
          <Route path="/readiness/quality">{wrapLegacy(SystemQualityPage)}</Route>
          <Route path="/readiness/test-menu">{wrapLegacy(SystemTestMenuPage)}</Route>
          <Route path="/readiness/system-documents">{wrapLegacy(SystemDocumentsPage)}</Route>
          <Route path="/readiness/api-access">{wrapLegacy(ApiAccessPage)}</Route>
          <Route path="/readiness/api-docs">{wrapLegacy(ApiDocsPage)}</Route>
          <Route path="/readiness">{wrapLegacy(ReadinessDashboardPage)}</Route>
          {/* The nav's Compliance Digest entry off a lab page: resolves the active lab, as /readiness does. */}
          <Route path="/digest">{wrapLegacy(DigestPage)}</Route>
          <Route path="/veritapolicy-app">{wrapLegacy(VeritaPolicyAppPage)}</Route>
          <Route path="/veritadc">{wrapLegacy(VeritaPolicyPage, "/veritapolicy-app")}</Route>
          <Route path="/veritacheck/cumsum">{wrapLegacy(CumsumPage)}</Route>
          <Route path="/calculator" component={ProductivityCalculatorPage} />
          <Route path="/veritabench" component={StaffGatedPace} />
          <Route path="/veritabench/staffing" component={StaffGatedShift} />
          <Route path="/veritabench/scheduler">{wrapLegacy(VeritaShiftSchedulerPage)}</Route>
          <Route path="/veritabench/pi">{wrapLegacy(StaffGatedQA)}</Route>
          <Route path="/veritastock">{wrapLegacy(VeritaStockPage)}</Route>
          <Route path="/veritastock/trends">{wrapLegacy(VeritaStockTrendsPage)}</Route>
          <Route path="/veritastock/snap-order">{wrapLegacy(VeritaStockSnapOrderPage)}</Route>
          <Route path="/veritastock/receiving">{wrapLegacy(VeritaStockReceivingPage)}</Route>
          <Route path="/veritastock/audit">{wrapLegacy(VeritaStockAuditTrailPage)}</Route>
          <Route path="/veritastock/enterprise">{wrapLegacy(VeritaStockEnterprisePage)}</Route>
          <Route path="/hospital-inventory" component={HospitalInventoryPage} />
          <Route path="/veritaops-app">{wrapLegacy(StaffGatedOps)}</Route>
          <Route path="/roadmap" component={RoadmapPage} />
          <Route path="/veritaassure" component={VeritaAssurePage} />
          <Route path="/learn" component={LearnPage} />
          {/* The narrated training videos, signed in; a paid lab's members play them (server/trainingVideos.ts). */}
          <Route path="/training-videos" component={TrainingVideosPage} />
          {/* Operations folded into the unified /veritaassure suite page. Server
              301s /operations (server/index.ts); this covers in-app SPA nav. */}
          <Route path="/operations">{() => <Redirect to="/veritaassure" />}</Route>
          {/* Conversion-funnel URL aliases: conventional URLs a prospect types or
              an ad / email / social link uses. Each previously fell through to the
              404 page (a silent funnel leak); redirect them to the real page so no
              first-touch bounces. Signup/trial -> /register; get-started -> the real
              getting-started page; demo requests -> /demo (it has the request form);
              scheduling -> /book/scoping-call (/book is the book page); product/features ->
              /veritaassure; about -> /team. Verified 2026-09-08 that all twelve 404'd. */}
          <Route path="/signup">{() => <Redirect to="/register" />}</Route>
          <Route path="/sign-up">{() => <Redirect to="/register" />}</Route>
          <Route path="/free-trial">{() => <Redirect to="/register" />}</Route>
          <Route path="/trial">{() => <Redirect to="/register" />}</Route>
          <Route path="/get-started">{() => <Redirect to="/getting-started" />}</Route>
          <Route path="/start">{() => <Redirect to="/getting-started" />}</Route>
          <Route path="/request-demo">{() => <Redirect to="/demo" />}</Route>
          <Route path="/book-a-demo">{() => <Redirect to="/demo" />}</Route>
          <Route path="/schedule">{() => <Redirect to="/book/scoping-call" />}</Route>
          <Route path="/features">{() => <Redirect to="/veritaassure" />}</Route>
          <Route path="/product">{() => <Redirect to="/veritaassure" />}</Route>
          <Route path="/about">{() => <Redirect to="/team" />}</Route>
          <Route path="/getting-started" component={GettingStartedPage} />
          <Route path="/account/settings">{wrapLegacy(AccountSettingsPage)}</Route>
          <Route path="/account/seats">{() => { window.location.replace("/account/settings"); return null; }}</Route>
          <Route path="/account">{() => { window.location.replace("/account/settings"); return null; }}</Route>
          <Route path="/founding-lab/apply" component={FoundingLabApplyPage} />
          <Route path="/founding-labs" component={FoundingLabsPage} />
          {/* The standalone CLIA+PIN inventory kiosk is retired (superseded by the
              Staff Portal's Adjust Inventory module). Its page + endpoints were
              removed 2026-09-30; this redirect keeps old /inventory bookmarks
              landing on the Staff Portal instead of a dead page. */}
          <Route path="/inventory">{() => <Redirect to="/staff-access" />}</Route>
          <Route path="/staff-access" component={StaffPortalPage} />
          {/* #84: the same page as "My sign-offs" inside the lab (My work links here). */}
          <Route path="/labs/:labId/my-signoffs" component={StaffPortalPage} />
          <Route path="/surveyor/:token" component={SurveyorViewPage} />

          {/* Multi-Lab Tier 2 — Phase 2b: lab-scoped variants of every workspace page.
              Doc: docs/scoping-multi-lab-tier2.md. The legacy unprefixed routes above
              still resolve identically because Phase 2c has not yet flipped the API
              routes from user-scoped to /api/labs/:labId/* . Adding these variants
              now lets the NavBar LabSwitcher drive the URL contract and unblocks
              shareable cross-lab links, with no behavior change for single-lab users. */}
          <Route path="/labs/:labId/dashboard" component={DashboardPage} />
          <Route path="/labs/:labId/dashboard/verifications" component={VeritaCheckVerificationPage} />
          <Route path="/labs/:labId/study/new" component={VeritaCheckPage} />
          <Route path="/labs/:labId/study/:id/edit" component={VeritaCheckPage} />
          <Route path="/labs/:labId/study/:id/results" component={StudyResultsPage} />
          <Route path="/labs/:labId/veritascan-app" component={VeritaScanAppPage} />
          <Route path="/labs/:labId/veritascan/documents" component={VeritaScanDocumentLibraryPage} />
          <Route path="/veritascan/documents">{wrapLegacy(VeritaScanDocumentLibraryPage)}</Route>
          <Route path="/labs/:labId/veritascan/custom-questions" component={VeritaScanCustomQuestionsPage} />
          <Route path="/veritascan/custom-questions">{wrapLegacy(VeritaScanCustomQuestionsPage)}</Route>
          <Route path="/labs/:labId/veritascan/inspection-proof" component={VeritaScanInspectionProofPage} />
          <Route path="/veritascan/inspection-proof">{wrapLegacy(VeritaScanInspectionProofPage)}</Route>
          <Route path="/labs/:labId/veritascan-app/:id" component={VeritaScanScanPage} />
          <Route path="/labs/:labId/veritamap-app" component={VeritaMapAppPage} />
          <Route path="/labs/:labId/veritamap-app/resources" component={VeritaMapResourcesPage} />
          <Route path="/labs/:labId/veritamap-app/labwide" component={VeritaMapLabwidePage} />
          <Route path="/labs/:labId/veritamap-app/:id/build" component={VeritaMapBuildPage} />
          <Route path="/labs/:labId/veritamap-app/:id" component={VeritaMapMapPage} />
          <Route path="/labs/:labId/veritatrack-app" component={VeritaTrackAppPage} />
          <Route path="/labs/:labId/veritacomp-app" component={VeritaCompAppPage} />
          <Route path="/labs/:labId/veritacomp-app/employee/:employeeId" component={VeritaCompEmployeePage} />
          {/* "By instrument" (2026-10-13): read-only, not linked from the landing until turned on. */}
          <Route path="/labs/:labId/veritacomp-app/instruments" component={StaffOwnGatedCompByInstrument} />
          <Route path="/labs/:labId/veritacomp-app/method-groups" component={StaffOwnGatedCompMethodGroups} />
          <Route path="/labs/:labId/veritacomp-app/signed" component={VeritaCompSignedPage} />
          <Route path="/labs/:labId/veritacomp-app/quiz-scores" component={VeritaCompQuizScoresPage} />
          <Route path="/labs/:labId/veritacomp-app/instrument/:instrumentId" component={StaffOwnGatedCompInstrument} />
          <Route path="/labs/:labId/veritacomp-app/:programId" component={VeritaCompAppPage} />
          <Route path="/labs/:labId/veritapt/app" component={VeritaPTAppPage} />
          <Route path="/labs/:labId/veritapt/enrollments" component={VeritaPTEnrollmentsPage} />
          <Route path="/labs/:labId/veritaresponse" component={VeritaResponseAppPage} />
          <Route path="/labs/:labId/veritaresponse/:id" component={VeritaResponseFindingPage} />
          <Route path="/labs/:labId/veritastaff-app" component={VeritaStaffAppPage} />
          <Route path="/labs/:labId/veritastaff-app/:employeeId" component={VeritaStaffAppPage} />
          <Route path="/labs/:labId/veritaceu-app">{() => <VeritaCeuAppPage />}</Route>
          <Route path="/labs/:labId/veritalab-app" component={VeritaLabAppPage} />
          <Route path="/labs/:labId/veritaqc-app" component={VeritaQCAppPage} />
          <Route path="/labs/:labId/equipment-app/stain-log" component={StainLogPage} />
          <Route path="/labs/:labId/equipment-app" component={EquipmentAppPage} />
          <Route path="/labs/:labId/instruments/:instrumentId/trail" component={InstrumentTrailPage} />
          {/* Open findings across a system's labs: reached from the readiness roll-up, for a system's owner or admin only. */}
          <Route path="/labs/:labId/readiness/findings" component={SystemFindingsPage} />
          <Route path="/labs/:labId/readiness/quality" component={SystemQualityPage} />
          {/* The test menu and missing verification studies across a system's labs (B23): the findings list's own access. */}
          <Route path="/labs/:labId/readiness/test-menu" component={SystemTestMenuPage} />
          {/* The system's controlled documents across its labs, by the roll-up's own access (server/policySharedDocuments.ts). */}
          <Route path="/labs/:labId/readiness/system-documents" component={SystemDocumentsPage} />
          {/* The read-only API (B19): an organization's owner makes and revokes keys, and reads how to use them (server/apiKeys.ts). */}
          <Route path="/labs/:labId/readiness/api-access" component={ApiAccessPage} />
          <Route path="/labs/:labId/readiness/api-docs" component={ApiDocsPage} />
          <Route path="/labs/:labId/readiness" component={ReadinessDashboardPage} />
          {/* Compliance digest (Q281 = 1, PR 4): reached from Inspection Readiness; not a module. */}
          <Route path="/labs/:labId/digest/:issueId" component={DigestPage} />
          <Route path="/labs/:labId/digest" component={DigestPage} />
          <Route path="/labs/:labId/repository" component={SystemRepositoryPage} />
          <Route path="/labs/:labId/veritaqc-app/review" component={VeritaQCDailyReviewPage} />
          <Route path="/labs/:labId/veritaqc-app/import" component={VeritaQCImportPage} />
          {/* QC results received through the API (B27): waiting to be matched, and the submissions (server/apiQcResults.ts). */}
          <Route path="/labs/:labId/veritaqc-app/api" component={VeritaQCApiPage} />
          <Route path="/labs/:labId/veritaqc-app/sigma" component={VeritaQCSigmaPage} />
          <Route path="/labs/:labId/veritaqc-app/rules" component={VeritaQCRulesPage} />
          <Route path="/labs/:labId/veritapolicy-app" component={VeritaPolicyAppPage} />
          <Route path="/labs/:labId/veritapolicy-app/my-policies" component={VeritaPolicyMyPoliciesPage} />
          <Route path="/labs/:labId/veritapolicy-app/compliance" component={VeritaPolicyCompliancePage} />
          <Route path="/labs/:labId/veritapolicy-app/iqcp" component={VeritaPolicyIqcpPage} />
          <Route path="/labs/:labId/veritapolicy-app/cfr-reference" component={VeritaPolicyCfrReferencePage} />
          <Route path="/labs/:labId/veritapolicy-app/change-requests" component={VeritaPolicyChangeRequestsPage} />
          <Route path="/labs/:labId/veritacheck/signoff-groups" component={VeritaCheckSignoffGroupsPage} />
          <Route path="/labs/:labId/veritacheck/coverage" component={VeritaCheckCoveragePage} />
          <Route path="/labs/:labId/veritacheck/acceptance-criteria" component={VeritaCheckAcceptanceCriteriaPage} />
          <Route path="/labs/:labId/veritacheck/assay-report" component={VeritaCheckAssayReportPage} />
          <Route path="/labs/:labId/veritacheck" component={VeritaCheckPage} />
          <Route path="/labs/:labId/veritacheck/cumsum" component={CumsumPage} />
          <Route path="/labs/:labId/veritastock" component={VeritaStockPage} />
          <Route path="/labs/:labId/veritastock/trends" component={VeritaStockTrendsPage} />
          <Route path="/labs/:labId/veritastock/snap-order" component={VeritaStockSnapOrderPage} />
          <Route path="/labs/:labId/veritastock/receiving" component={VeritaStockReceivingPage} />
          <Route path="/labs/:labId/veritastock/audit" component={VeritaStockAuditTrailPage} />
          <Route path="/labs/:labId/veritastock/enterprise" component={VeritaStockEnterprisePage} />
          <Route path="/labs/:labId/veritastock/vendors" component={VeritaStockVendorsPage} />
          <Route path="/labs/:labId/veritastock/recalls" component={VeritaStockRecallsPage} />
          <Route path="/labs/:labId/veritastock/tissue" component={VeritaStockTissuePage} />
          <Route path="/labs/:labId/veritaops-app" component={StaffGatedOps} />
          <Route path="/labs/:labId/veritabench/scheduler" component={VeritaShiftSchedulerPage} />
          <Route path="/labs/:labId/veritabench/staffing" component={StaffGatedShift} />
          <Route path="/labs/:labId/veritabench/pi" component={StaffGatedQA} />
          <Route path="/labs/:labId/veritabench" component={StaffGatedPace} />
          <Route path="/labs/:labId/account/settings" component={AccountSettingsPage} />
          <Route path="/labs/:labId/members" component={LabMembersPage} />
          <Route path="/labs/:labId/shared-files" component={LeadershipSharedFilesPage} />
          {/* Bare /members is a natural guessed URL (it 404'd on Michael
              2026-06-12); LegacyWorkspaceRedirect forwards it to the primary
              lab's members page once memberships load. */}
          <Route path="/members">{wrapLegacy(LabMembersPage)}</Route>

          <Route component={NotFound} />
        </Switch>
          </Suspense>}
      </main>
      <SiteFooter />
      <BackToTop />
      <Toaster />
      <IdleSignOut />
      <PhiGuard />
      <FunctionRefusalNotice />
      <TermsAcceptance />
      <NoPhiAcknowledgment />
      <SubscriptionModal />
      <StudyCreditsModal />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <Router>
            <AuthProvider>
              <AppContent />
            </AuthProvider>
          </Router>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
