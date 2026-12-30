import { Link, useLocation } from "wouter";
import { setActiveLabTimeZone } from "@/lib/labDate";
import { useTheme } from "@/components/ThemeProvider";
import { useAuth } from "@/components/AuthContext";
import { useIsStaffLogin } from "@/hooks/useStaffLogin";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sun, Moon, Menu, X, ChevronDown, FlaskConical, TestTube, User, LogOut, LayoutDashboard, Play, PlayCircle, ListChecks, FileSpreadsheet, ShieldCheck, Gauge, Newspaper } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { LabSwitcher, LabSwitcherMobile } from "@/components/LabSwitcher";
import { PendingStaffPortalBell } from "@/components/PendingStaffPortalBell";
import { useLabRoute } from "@/hooks/useLabRoute";
import { useMemberships } from "@/hooks/useMemberships";
import { useActiveLabId, stripLabPrefix } from "@/hooks/useActiveLabId";
import { isStockHost, isSingleSiteDemo } from "@/lib/host";
import { setActiveLabId } from "@/lib/auth";
import { defaultMembership, pickCurrentMembership } from "@/lib/currentLab";
import { screenPathModule } from "@shared/moduleVisibility";

// Mobile menu IA \u2014 mirrors the desktop nav structure (top-level links +
// collapsible groups) instead of dumping every route as a flat 27-item
// list that overflows the viewport. Sections start collapsed; user
// expands the group they want. Marketing routes use bare hrefs.
const mobileTopLinks: { href: string; label: string }[] = [
  { href: "/", label: "Home" },
  { href: "/services", label: "Consulting" },
  { href: "/team", label: "Our Team" },
  { href: "/pricing", label: "Plans" },
];
// Single source of truth for the eighteen VeritaAssure modules, kept in the
// two streams so the mobile menu can label them. Desktop renders them FLAT
// (one menu, no Compliance/Operations split); mobile keeps the stream
// sub-headers so the collapsible group still scans on a phone. The route ->
// label mappings are the real marketing routes and must NOT be "corrected"
// (VeritaBench lives at /calculator, VeritaPace at /veritabench, VeritaQA at
// /veritabench/pi). CUMSUM is intentionally absent: it is a VeritaCheck study
// type, not a standalone module, and must never appear as its own nav row.
type NavLink = { href: string; label: string; header?: boolean };
// Inspection Readiness is the dashboard across the modules (certificates, competency, maintenance, PT, QC corrective
// actions; multi-lab roll-up), not a module, so it sits at the top of the menu beside All Modules Overview.
const readinessLink: NavLink = { href: "/readiness", label: "Inspection Readiness" };
// The compliance digest (Q281 = 1) is a feature beside readiness, not a module: right under it, for a signed-in user only,
// linked into the active lab (/labs/:labId/digest; the bare /digest route resolves the lab, as /readiness does).
const digestLink: NavLink = { href: "/digest", label: "Compliance Digest" };
const complianceModules: NavLink[] = [
  { href: "/veritacheck", label: "VeritaCheck\u00AE" },
  { href: "/veritamap", label: "VeritaMap\u00AE" },
  { href: "/veritascan", label: "VeritaScan\u00AE" },
  { href: "/veritacomp", label: "VeritaComp\u2122" },
  { href: "/veritadc", label: "VeritaDC\u2122" },
  { href: "/veritastaff", label: "VeritaStaff\u2122" },
  { href: "/veritalab", label: "VeritaLab\u2122" },
  { href: "/veritapt", label: "VeritaPT\u2122" },
  { href: "/veritatrack", label: "VeritaTrack\u2122" },
  { href: "/veritaresponse", label: "VeritaResponse\u2122" },
  { href: "/veritaqc-app", label: "VeritaQC\u2122" },
  { href: "/equipment-app", label: "VeritaMaintain™" },
];
const operationsModules: NavLink[] = [
  { href: "/calculator", label: "VeritaBench\u2122" },
  { href: "/veritabench", label: "VeritaPace\u2122" },
  { href: "/veritabench/staffing", label: "VeritaShift\u2122" },
  // VeritaShift's scheduler page ("Scheduler - VeritaShift"); this menu entry is its way in.
  { href: "/veritabench/scheduler", label: "VeritaShift\u2122 Scheduler" },
  { href: "/veritabench/pi", label: "VeritaQA\u2122" },
  { href: "/veritastock", label: "VeritaStock\u2122" },
  { href: "/veritaops-app", label: "VeritaOps\u2122" },
];
const allModules: NavLink[] = [...complianceModules, ...operationsModules];
// Client request 2026-10-27 (Michael Q9 = 1, Q10 = 1): the menus read A to Z by name ("VeritaShift Scheduler" sorts
// right under VeritaShift). The desktop menu fills down the left column, then the right. The All Modules page
// (/veritaassure) keeps its own tile order.
const plainLabel = (l: string) => l.replace(/\u2122/g, "").trim();
const alphabetical = (links: NavLink[]): NavLink[] =>
  [...links].sort((a, b) => plainLabel(a.label).localeCompare(plainLabel(b.label), "en", { sensitivity: "base" }));
const desktopModules: NavLink[] = alphabetical(allModules);
// Routes that light the single VeritaAssure nav entry as active. Covers both
// overview pages, every module route, and the legacy -app aliases wrapLegacy
// redirects from, so the entry highlights everywhere it used to under the old
// two-entry (VeritaAssure + Operations) split.
const veritaassureActiveRoutes: string[] = [
  "/veritaassure", "/operations", readinessLink.href, digestLink.href,
  ...allModules.map(m => m.href),
  "/veritatrack-app", "/veritascan-app", "/veritamap-app", "/veritacomp-app",
  "/veritapt/app", "/veritastaff-app", "/veritalab-app", "/veritapolicy-app",
  "/veritacheck/cumsum",
];
// The digest row goes in only for a signed-in user, under readiness (mobileVeritaassureLinksFor).
const mobileVeritaassureLinks: NavLink[] = [
  { href: "/veritaassure", label: "All Modules Overview" },
  readinessLink,
  { href: "", label: "Compliance", header: true },
  ...alphabetical(complianceModules),
  { href: "", label: "Operations", header: true },
  ...alphabetical(operationsModules),
];
const mobileVeritaassureLinksFor = (digestHref: string | null): NavLink[] => {
  if (!digestHref) return mobileVeritaassureLinks;
  const at = mobileVeritaassureLinks.indexOf(readinessLink) + 1;
  return [...mobileVeritaassureLinks.slice(0, at), { ...digestLink, href: digestHref }, ...mobileVeritaassureLinks.slice(at)];
};
// Whether a route is one of these, with or without its /labs/:labId prefix (the in-app pages, the digest's included).
const onRoute = (location: string, routes: string[]) => {
  const bare = stripLabPrefix(location);
  return routes.some((p) => bare === p || bare.startsWith(p + "/"));
};
const mobileResourcesLinks: { href: string; label: string }[] = [
  { href: "/learn", label: "Video Library" },
  { href: "/getting-started", label: "Getting Started" },
  { href: "/resources/data-templates", label: "Data Templates" },
  { href: "/resources", label: "Articles" },
  { href: "/book", label: "Lab Management 101 Book" },
  { href: "/study-guide", label: "Study Guide" },
  { href: "/roadmap", label: "Roadmap" },
  { href: "/faq", label: "FAQ" },
];
// Signed in only: the narrated training videos (server/trainingVideos.ts), after Video Library.
const trainingVideosLink = { href: "/training-videos", label: "Training Videos" };
const mobileFooterLinks: { href: string; label: string }[] = [
  { href: "/contact", label: "Contact" },
];


export function NavBar() {
  const { theme, toggleTheme } = useTheme();
  const { user, logout, isLoggedIn } = useAuth();
  // #84: a Staff login does not buy plans or run studies; hide those entries.
  const isStaff = useIsStaffLogin();
  const [location] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  // Mobile menu collapsible-group state. Resets every time the menu closes
  // so the next open starts with the same short IA.
  const [mobileExpanded, setMobileExpanded] = useState<Set<string>>(new Set());
  function toggleMobileGroup(key: string) {
    setMobileExpanded(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  function closeMobile() {
    setMobileOpen(false);
    setMobileExpanded(new Set());
  }
  const labRoute = useLabRoute();
  const { data: memberships } = useMemberships();
  const activeLabId = useActiveLabId();
  // Per-lab time zone (2026-10-26): keep the pages' "today" on the lab being worked in (else the home lab).
  // Only once the lab list has loaded: before that, the zone cached from the last visit stands (clearing it here let a
  // lazy-loaded form take the computer's day as its default).
  useEffect(() => {
    if (!memberships) return;
    const m = memberships.find((x) => x.labId === activeLabId) ?? memberships.find((x) => x.isAccountHomeLab) ?? defaultMembership(memberships);
    setActiveLabTimeZone(m?.timeZone ?? null);
  }, [memberships, activeLabId]);
  // BUG-041: remember the lab the user is IN (any /labs/:id page), not only
  // the one last picked in the switcher. The VeritaAssure menu links to
  // un-prefixed module paths, and LegacyWorkspaceRedirect resolves those to
  // this remembered lab; without it a module switch from a lab the switcher
  // cannot make primary (Veritas support or org access, or one opened from a
  // link) landed in the user's primary lab.
  useEffect(() => {
    if (isLoggedIn && activeLabId) setActiveLabId(activeLabId);
  }, [isLoggedIn, activeLabId]);
  const activeMembership = pickCurrentMembership(memberships, activeLabId) ?? undefined;
  const showMembersLink = activeMembership && (activeMembership.role === "owner" || activeMembership.role === "admin");
  const membersHref = activeMembership ? `/labs/${activeMembership.labId}/members` : null;
  // B17: a module hidden for this person in the lab they're working in leaves the menus (shared/moduleVisibility.ts).
  const hiddenHere = new Set<string>(isLoggedIn ? activeMembership?.hiddenModules ?? [] : []);
  const shown = (links: NavLink[]) => hiddenHere.size ? links.filter((l) => !hiddenHere.has(screenPathModule(l.href) ?? "")) : links;
  const navModules = shown(desktopModules);
  const navRows = Math.ceil(navModules.length / 2);

  // Host-aware chrome: when served from the VeritaStock inventory domain
  // (veritastock.com), drop the lab-compliance marketing nav and swap the
  // brand so the inventory product does not read as a module bolted onto a
  // lab site. Same app and login; the skin keys on the hostname. Full
  // VeritaStock branding is a fast-follow; this is the demo-facing chrome
  // suppression. Host check shared with the router (lib/host.ts) so the brand
  // and the root route can never disagree about which host is which.
  const onStockHost = isStockHost();

  const isActive = (href: string) => location === href;

  return (
    <header className="sticky top-0 z-50 border-b border-border bg-card/90 backdrop-blur-md">
      {/* 2026-06-12 root-cause fix for the recurring "top bar shifted right":
          the inner container was max-w-7xl mx-auto (1280px, centered), but the
          logged-in content (menu + long lab-name switcher + bell + account)
          is wider than 1280px. Flex children don't clip, so the centered box
          OVERFLOWED right: on narrow windows the account button fell off-screen;
          on wide windows a dead gap appeared on the left. Every prior fix
          (shortening lab names, removing the CLIA chip) treated symptoms.
          Full width anchors the logo left and the account cluster right at any
          window size. Do NOT reintroduce a max-w cap here without measuring
          the logged-in content width first. */}
      <div className="w-full px-4 sm:px-6 h-16 flex items-center justify-between gap-4">

        {/* Logo */}
        <Link href={onStockHost ? "/veritastock" : "/"} className="flex items-center gap-2.5 shrink-0 group">
          <svg viewBox="0 0 36 36" width="32" height="32" fill="none" aria-label={onStockHost ? "VeritaStock" : "Veritas Lab Services"}>
            <rect width="36" height="36" rx="8" fill="hsl(182 65% 30%)" />
            <path d="M9 10h18M18 10v6l-6 10h12L18 16" stroke="white" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
            <path d="M13 24l2 2 4-4" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          <div className="leading-tight">
            <div className="font-serif font-bold text-sm tracking-tight text-foreground">{onStockHost ? "VeritaStock™" : "Veritas Lab Services"}</div>
            <div className="text-xs text-muted-foreground leading-none">{onStockHost ? "Multi-Location Inventory" : "Lab Compliance Software"}</div>
          </div>
        </Link>

        {/* VeritaStock host nav: the lab marketing nav is suppressed here, so a
            logged-in inventory user still needs a way between the single-lab
            inventory and the cross-location roll-up. Without this the host is a
            dead end after login. */}
        {onStockHost && isLoggedIn && (
          <nav className="hidden min-[1536px]:flex items-center gap-0.5">
            <Link href={labRoute("/veritastock")} className={cn("px-2 py-1.5 rounded-md text-sm font-medium transition-colors",
              location === labRoute("/veritastock") ? "text-foreground bg-secondary" : "text-muted-foreground hover:text-foreground hover:bg-secondary")}>
              Inventory
            </Link>
            {!isSingleSiteDemo() && (
            <Link href={labRoute("/veritastock/enterprise")} className={cn("px-2 py-1.5 rounded-md text-sm font-medium transition-colors",
              location === labRoute("/veritastock/enterprise") ? "text-foreground bg-secondary" : "text-muted-foreground hover:text-foreground hover:bg-secondary")}>
              All Locations
            </Link>
            )}
          </nav>
        )}

        {/* Desktop nav (suppressed on the VeritaStock inventory host) */}
        {!onStockHost && (
        <nav className="hidden min-[1536px]:flex items-center gap-0.5">

          {/* Home */}
          <Link href="/" className={cn("px-2 py-1.5 rounded-md text-sm font-medium transition-colors",
            isActive("/") ? "text-foreground bg-secondary" : "text-muted-foreground hover:text-foreground hover:bg-secondary")}>
            Home
          </Link>

          {/* Consulting (route stays /services; only the displayed label changes) */}
          <Link href="/services" className={cn("px-2 py-1.5 rounded-md text-sm font-medium transition-colors",
            isActive("/services") ? "text-foreground bg-secondary" : "text-muted-foreground hover:text-foreground hover:bg-secondary")}>
            Consulting
          </Link>

          {/* Our Team (Michael 2026-10-14: the team page had no visible link on desktop) */}
          <Link href="/team" className={cn("px-2 py-1.5 rounded-md text-sm font-medium transition-colors",
            isActive("/team") ? "text-foreground bg-secondary" : "text-muted-foreground hover:text-foreground hover:bg-secondary")}>
            Our Team
          </Link>

          {/* Plans (route stays /pricing; only the displayed label changes) */}
          {!isStaff && (
          <Link href="/pricing" className={cn("px-2 py-1.5 rounded-md text-sm font-medium transition-colors",
            isActive("/pricing") ? "text-foreground bg-secondary" : "text-muted-foreground hover:text-foreground hover:bg-secondary")}>
            Plans
          </Link>
          )}

          {/* VeritaAssure — one flat menu of all eighteen modules. Compliance
              and Operations are unified here (no separate Operations menu); the
              stream split now lives only as sub-headers in the mobile group. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className={cn(
                "flex items-center gap-1 px-2 py-1.5 rounded-md text-sm font-medium transition-colors",
                onRoute(location, veritaassureActiveRoutes)
                  ? "text-foreground bg-secondary"
                  : "text-muted-foreground hover:text-foreground hover:bg-secondary"
              )}>
                <ShieldCheck size={13} className="text-primary" />
                VeritaAssure&#174;
                <ChevronDown size={12} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-[540px]">
              <DropdownMenuItem asChild>
                <Link href="/veritaassure" className="flex items-center gap-2 py-2 font-medium">
                  <ShieldCheck size={15} className="text-primary shrink-0" />
                  All Modules Overview
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                {/* Logged-in users need the in-app readiness dashboard (the multi-lab roll-up lives there), scoped to
                    the active lab, not the marketing page. */}
                <Link href={isLoggedIn ? labRoute(readinessLink.href) : readinessLink.href} className="flex items-center gap-2 py-2 font-medium" data-testid="nav-readiness">
                  <Gauge size={15} className="text-primary shrink-0" />
                  {readinessLink.label}
                </Link>
              </DropdownMenuItem>
              {isLoggedIn && (
                <DropdownMenuItem asChild>
                  <Link href={labRoute(digestLink.href)} className="flex items-center gap-2 py-2 font-medium" data-testid="nav-digest">
                    <Newspaper size={15} className="text-primary shrink-0" />
                    {digestLink.label}
                  </Link>
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <div className="grid grid-cols-2 grid-flow-col gap-0.5 p-1" style={{ gridTemplateRows: `repeat(${navRows}, auto)` }} data-testid="nav-modules-grid">
                {navModules.map(m => (
                  <DropdownMenuItem asChild key={m.href}>
                    <Link href={m.href} className="text-sm py-1.5">{m.label}</Link>
                  </DropdownMenuItem>
                ))}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Resources dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className={cn(
                "flex items-center gap-1 px-2 py-1.5 rounded-md text-sm font-medium transition-colors",
                ["/learn","/training-videos","/resources","/faq","/book","/study-guide","/roadmap","/getting-started"].some(p => location.startsWith(p))
                  ? "text-foreground bg-secondary"
                  : "text-muted-foreground hover:text-foreground hover:bg-secondary"
              )}>
                Resources
                <ChevronDown size={12} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuItem asChild>
                <Link href="/learn" className="flex items-start gap-2 py-2">
                  <Play size={15} className="mt-0.5 text-primary shrink-0" />
                  <div>
                    <div className="text-sm font-medium">Video Library</div>
                    <div className="text-xs text-muted-foreground">See every module in about 30 seconds</div>
                  </div>
                </Link>
              </DropdownMenuItem>
              {isLoggedIn && (
                <DropdownMenuItem asChild>
                  <Link href="/training-videos" className="flex items-start gap-2 py-2" data-testid="nav-training-videos">
                    <PlayCircle size={15} className="mt-0.5 text-primary shrink-0" />
                    <div>
                      <div className="text-sm font-medium">Training Videos</div>
                      <div className="text-xs text-muted-foreground">Narrated walkthroughs for subscribers</div>
                    </div>
                  </Link>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem asChild>
                <Link href="/getting-started" className="flex items-start gap-2 py-2">
                  <ListChecks size={15} className="mt-0.5 text-primary shrink-0" />
                  <div>
                    <div className="text-sm font-medium">Getting Started</div>
                    <div className="text-xs text-muted-foreground">Set up your lab step by step</div>
                  </div>
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/resources/data-templates" className="flex items-start gap-2 py-2" data-testid="nav-data-templates">
                  <FileSpreadsheet size={15} className="mt-0.5 text-primary shrink-0" />
                  <div>
                    <div className="text-sm font-medium">Data Templates</div>
                    <div className="text-xs text-muted-foreground">Send us your lab's data to load</div>
                  </div>
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/resources" className="flex items-start gap-2 py-2">
                  <div>
                    <div className="text-sm font-medium">Articles</div>
                    <div className="text-xs text-muted-foreground">Clinical lab knowledge base</div>
                  </div>
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/book" className="flex items-start gap-2 py-2">
                  <div>
                    <div className="text-sm font-medium">Lab Management 101</div>
                    <div className="text-xs text-muted-foreground">Book for new lab leaders</div>
                  </div>
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/study-guide" className="flex items-start gap-2 py-2">
                  <div>
                    <div className="text-sm font-medium">Study Guide</div>
                    <div className="text-xs text-muted-foreground">Which study do I need?</div>
                  </div>
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link href="/roadmap" className="flex items-start gap-2 py-2">
                  <div>
                    <div className="text-sm font-medium">Roadmap</div>
                    <div className="text-xs text-muted-foreground">Product development status</div>
                  </div>
                </Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href="/faq" className="flex items-start gap-2 py-2">
                  <div>
                    <div className="text-sm font-medium">FAQ</div>
                    <div className="text-xs text-muted-foreground">Common questions answered</div>
                  </div>
                </Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Live Demo */}
          <Link href="/demo" className="flex items-center gap-1.5 px-2 py-1.5 rounded-md text-sm font-medium transition-colors bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 border border-emerald-500/20">
            <Play size={11} /> Live Demo
          </Link>

          {/* Contact */}
          <Link href="/contact" className={cn("px-2 py-1.5 rounded-md text-sm font-medium transition-colors",
            isActive("/contact") ? "text-foreground bg-secondary" : "text-muted-foreground hover:text-foreground hover:bg-secondary")}>
            Contact
          </Link>
        </nav>
        )}

        {/* Right side */}
        <div className="flex items-center gap-2">
          {/* The CLIA cert active-through chip from Wave A6 (PR #627 +
              polish #643) was removed 2026-06-08 per director feedback
              on the vendor management Gate 3 walk: the chip pushed the
              lab switcher and right-cluster buttons off-screen on
              standard viewports, and the expiration date is not a
              top-line concern. The per-row CLIA active-through display
              inside the LabSwitcher dropdown (LabSwitcher.tsx) stays;
              it's on-demand and useful when picking a lab. The
              cliaCertExpirationDate field still flows on /api/labs/me
              for any future consumer. */}
          {isLoggedIn && <LabSwitcher />}
          {isLoggedIn && <PendingStaffPortalBell />}
          <Button variant="ghost" size="icon" onClick={toggleTheme} className="w-8 h-8" aria-label="Toggle theme">
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </Button>

          {isLoggedIn ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="hidden lg:flex gap-1.5">
                  <User size={13} />
                  {user?.name.split(" ")[0]}
                  <ChevronDown size={12} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild><Link href={labRoute("/dashboard")}>My Studies</Link></DropdownMenuItem>
                <DropdownMenuItem asChild><Link href={labRoute("/account/settings")}>Account</Link></DropdownMenuItem>
                {showMembersLink && membersHref && (
                  <DropdownMenuItem asChild><Link href={membersHref}>Lab Members</Link></DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={logout} className="text-destructive">
                  <LogOut size={13} className="mr-2" /> Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button asChild size="sm" variant="outline" className="hidden lg:flex">
              <Link href="/login">Sign in</Link>
            </Button>
          )}

          {/* Standalone "My Studies" button removed to reclaim horizontal space
              for "Run a Study" on standard viewports. My Studies is still
              accessible via the User dropdown above (DropdownMenuItem
              -> /dashboard). */}

          {!onStockHost && !isStaff && (
          <Button asChild size="sm" className="hidden lg:flex bg-primary hover:bg-primary/90 text-primary-foreground font-medium">
            <Link href="/veritacheck">Run a Study</Link>
          </Button>
          )}

          {/* Mobile menu toggle */}
          <Button variant="ghost" size="icon" className="min-[1536px]:hidden w-8 h-8" data-testid="nav-hamburger" onClick={() => mobileOpen ? closeMobile() : setMobileOpen(true)}>
            {mobileOpen ? <X size={18} /> : <Menu size={18} />}
          </Button>
        </div>
      </div>

      {/* Mobile menu — collapsible IA mirroring the desktop nav. Container
          is height-capped + scrollable so a long phone viewport never strands
          the bottom CTAs off-screen. */}
      {mobileOpen && (
        <div
          className="min-[1536px]:hidden border-t border-border bg-card flex flex-col overflow-y-auto"
          style={{ maxHeight: "calc(100vh - 4rem)" }}
        >
          <div className="px-4 py-3 flex flex-col gap-1">
            {/* Top-level marketing links (suppressed on the VeritaStock host) */}
            {!onStockHost && mobileTopLinks.filter(({ href }) => !(isStaff && href === "/pricing")).map(({ href, label }) => (
              <Link key={href} href={href} onClick={closeMobile}
                className="px-3 py-2 rounded-md text-sm font-medium text-foreground hover:bg-secondary transition-colors">
                {label}
              </Link>
            ))}

            {/* 2026-06-08: mobile lab switcher for phones (<640px), where the
                top-bar LabSwitcher (now "hidden sm:flex") is not shown. This
                inline list mirrors the dropdown's content and closes the drawer
                after a successful switch. Renders null when the user has fewer
                than 2 memberships.
                2026-09-10: the marketing nav collapses into this drawer below
                1536px, but the logged-in app controls (lab switcher, account
                menu, Run a Study) now stay on the bar down to lg (1024px) / sm
                (640px) so browser zoom no longer strips them. */}
            {isLoggedIn && <LabSwitcherMobile onAfterSwitch={closeMobile} />}

            {/* VeritaStock host: inventory nav (lab marketing groups suppressed) */}
            {onStockHost && isLoggedIn && (<>
              <Link href={labRoute("/veritastock")} onClick={closeMobile}
                className="px-3 py-2 rounded-md text-sm font-medium text-foreground hover:bg-secondary transition-colors">Inventory</Link>
              {!isSingleSiteDemo() && (
              <Link href={labRoute("/veritastock/enterprise")} onClick={closeMobile}
                className="px-3 py-2 rounded-md text-sm font-medium text-foreground hover:bg-secondary transition-colors">All Locations</Link>
              )}
            </>)}

            {!onStockHost && (<>
            <MobileGroup
              label="VeritaAssure®"
              icon={<ShieldCheck size={14} className="text-primary" />}
              expanded={mobileExpanded.has("va")}
              onToggle={() => toggleMobileGroup("va")}
              links={shown(mobileVeritaassureLinksFor(isLoggedIn ? labRoute(digestLink.href) : null))}
              onLinkClick={closeMobile}
            />
            <MobileGroup
              label="Resources"
              expanded={mobileExpanded.has("res")}
              onToggle={() => toggleMobileGroup("res")}
              links={isLoggedIn ? [mobileResourcesLinks[0], trainingVideosLink, ...mobileResourcesLinks.slice(1)] : mobileResourcesLinks}
              onLinkClick={closeMobile}
            />
            </>)}

            {!onStockHost && (<>
            {mobileFooterLinks.map(({ href, label }) => (
              <Link key={href} href={href} onClick={closeMobile}
                className="px-3 py-2 rounded-md text-sm font-medium text-foreground hover:bg-secondary transition-colors">
                {label}
              </Link>
            ))}

            {/* Live Demo CTA */}
            <Link href="/demo" onClick={closeMobile}
              className="px-3 py-2 rounded-md text-sm font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 border border-emerald-500/20 inline-flex items-center gap-1.5">
              <Play size={11} /> Live Demo
            </Link>
            </>)}

            <div className="pt-2 border-t border-border mt-2 flex gap-2">
              {isLoggedIn ? (
                <>
                  <Button asChild variant="outline" size="sm" className="flex-1"><Link href={labRoute(onStockHost ? "/veritastock" : "/dashboard")} onClick={closeMobile}><LayoutDashboard size={13} className="mr-1" />{onStockHost ? "Inventory" : "My Studies"}</Link></Button>
                  <Button variant="outline" size="sm" onClick={() => { logout(); closeMobile(); }} className="flex-1">Sign out</Button>
                </>
              ) : (
                <Button asChild variant="outline" size="sm" className="flex-1"><Link href="/login" onClick={closeMobile}>Sign in</Link></Button>
              )}
              {!onStockHost && !isStaff && <Button asChild size="sm" className="flex-1 bg-primary text-primary-foreground"><Link href="/veritacheck" onClick={closeMobile}>Run a Study</Link></Button>}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}

// MobileGroup — collapsible section for the mobile menu. Used for the
// VeritaAssure and Resources buckets so the first-open list stays short.
// A link with header:true renders as a non-clickable sub-label (used for the
// Compliance / Operations stream headers inside the unified VeritaAssure group).
function MobileGroup({
  label, icon, expanded, onToggle, links, onLinkClick,
}: {
  label: string;
  icon?: React.ReactNode;
  expanded: boolean;
  onToggle: () => void;
  links: NavLink[];
  onLinkClick: () => void;
}) {
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md text-sm font-medium text-foreground hover:bg-secondary transition-colors"
        aria-expanded={expanded}
      >
        <span className="flex items-center gap-2">
          {icon}
          {label}
        </span>
        <ChevronDown
          size={14}
          className="transition-transform"
          style={{ transform: expanded ? "rotate(180deg)" : "rotate(0deg)" }}
        />
      </button>
      {expanded && (
        <div className="ml-4 mt-0.5 mb-1 flex flex-col gap-0.5 border-l border-border pl-2">
          {links.map(({ href, label: linkLabel, header }) =>
            header ? (
              <div key={`h-${linkLabel}`}
                className="px-2 pt-2 pb-0.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground/70">
                {linkLabel}
              </div>
            ) : (
              <Link key={href} href={href} onClick={onLinkClick}
                className="px-2 py-1.5 rounded-md text-sm text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">
                {linkLabel}
              </Link>
            )
          )}
        </div>
      )}
    </div>
  );
}
