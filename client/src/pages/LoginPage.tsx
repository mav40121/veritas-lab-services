import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/components/AuthContext";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { FlaskConical, Search, Building2, CheckCircle, AlertTriangle } from "lucide-react";
import { useLabRoute } from "@/hooks/useLabRoute";
import { isStockHost } from "@/lib/host";
import { passwordProblem, PASSWORD_RULE_TEXT } from "@shared/passwordRule";
import { TwoFactorSignIn, TwoFactorSetup, rememberedDeviceToken } from "@/components/TwoFactorStep";

// Hospital result from /api/lookup/hospital
interface HospitalResult {
  name: string;
  state: string;
  zip: string;
  beds: number;
  ccn: string;
  facilityType: string;
  suggestedTier: string;
  tierLabel: string;
  tierPrice: number;
  tierSeats: number;
}

// Tier definitions for self-selection. Sizing only: sign-up shows no price (it says no charge to start), so the list in
// force (client/src/lib/priceList.ts) isn't read here; the typed prices this held were never shown and were removed 2026-12-23.
const TIER_OPTIONS = [
  { id: "clinic",     label: "Clinic",     seats: 2,  desc: "Certificate of Waiver labs, small clinics, and critical access hospitals" },
  { id: "community",  label: "Community",  seats: 5,  desc: "Community hospitals and independent labs" },
  { id: "hospital",   label: "Hospital",   seats: 15, desc: "Regional and acute care hospital labs" },
  { id: "enterprise", label: "System",     seats: 25, desc: "Large hospitals, health systems, and reference labs (custom quote)" },
];
const TIER_UNIT = "yr";

// Lab type options
type LabType = "hospital" | "independent" | "pol" | "other";
const LAB_TYPE_OPTIONS: { id: LabType; label: string; desc: string }[] = [
  { id: "hospital",     label: "Hospital / Health System",  desc: "Search by hospital name to get a recommended plan" },
  { id: "independent",  label: "Independent / Reference Lab", desc: "Stand-alone reference or send-out lab" },
  { id: "pol",          label: "Physician Office Lab (POL)", desc: "Lab in a physician practice" },
  { id: "other",        label: "FQHC / Tribal / Other",     desc: "Federally qualified health center, tribal lab, or other" },
];

// US States for dropdown
const US_STATES = [
  "AK","AL","AR","AZ","CA","CO","CT","DC","DE","FL","GA","HI","IA","ID","IL","IN","KS","KY",
  "LA","MA","MD","ME","MI","MN","MO","MS","MT","NC","ND","NE","NH","NJ","NM","NV","NY","OH",
  "OK","OR","PA","RI","SC","SD","TN","TX","UT","VA","VT","WA","WI","WV","WY",
];

const SSO_ERRORS: Record<string, string> = {
  not_configured: "Single sign-on isn't set up for that email. Sign in with your password.",
  provider_unavailable: "We couldn't reach your organization's sign-in. Try again in a minute.",
  provider_refused: "Your organization's sign-in didn't finish. Try again, or contact your IT team.",
  expired: "That sign-in took too long or was already used. Try again.",
  token_rejected: "We couldn't verify the sign-in from your organization. Try again, or contact your IT team.",
  no_email: "Your organization's sign-in didn't share an email address. Contact your IT team.",
  domain_not_allowed: "That account isn't set up for single sign-on with VeritaAssure.",
  no_account: "There's no VeritaAssure account for that email yet. Ask your lab's VeritaAssure admin to invite you.",
  support_account: "Veritas support accounts sign in with their own password and two-factor code.",
  account_inactive: "This account was turned off because it hadn't been used for a while. Ask your lab owner to turn it back on.",
};

/** The server's message from an apiRequest error ("423: {...}"), when there is one. */
function serverError(err: any): { error?: string; code?: string } {
  try { return JSON.parse(String(err?.message || "").replace(/^\d+:\s*/, "")); } catch { return {}; }
}

export default function LoginPage() {
  const labRoute = useLabRoute();
  const { login } = useAuth();
  const [location, navigate] = useLocation();
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [loginForm, setLoginForm] = useState({ email: "", password: "" });
  const [registerForm, setRegisterForm] = useState({ name: "", email: "", password: "" });
  const [hipaaAcknowledged, setHipaaAcknowledged] = useState(false);
  const [hipaaError, setHipaaError] = useState("");

  // Redirect to /join page if there's an invite token in the URL.
  // Also pre-populate the selected tier from a ?tier= URL param so users
  // arriving from the pricing page Subscribe buttons keep the tier they chose.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const inviteToken = params.get("token");
    if (inviteToken) {
      navigate(`/join?token=${inviteToken}`);
      return;
    }
    const tierParam = params.get("tier");
    const validTiers = TIER_OPTIONS.map(t => t.id);
    if (tierParam && validTiers.includes(tierParam)) {
      setSelectedTier(tierParam);
      // Skip lab-type and search steps; go straight to the registration form.
      setLabType("independent");
      setRegStep("form");
    }
  }, [navigate]);

  // Registration step: "labtype" | "hospital-search" | "self-select" | "form".
  // Default to "form" so "Try Free" opens straight to name/email/password (a free
  // account, plan="free", 2 free study credits). The lab-type -> tier wizard is
  // opt-in from the form (or arrived-at via /pricing with ?tier), not a forced
  // first step, since none of it is required to create the free account.
  const [regStep, setRegStep] = useState<"labtype" | "hospital-search" | "self-select" | "form">("form");
  const [labType, setLabType] = useState<LabType | null>(null);

  // Hospital search state
  const [hospitalQuery, setHospitalQuery] = useState("");
  const [hospitalState, setHospitalState] = useState("");
  const [hospitalSearching, setHospitalSearching] = useState(false);
  const [hospitalResults, setHospitalResults] = useState<HospitalResult[]>([]);
  const [selectedHospital, setSelectedHospital] = useState<HospitalResult | null>(null);
  const [showDropdown, setShowDropdown] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Self-selection state
  const [selectedTier, setSelectedTier] = useState<string | null>(null);

  // Session conflict state
  const [sessionConflict, setSessionConflict] = useState(false);
  const [conflictData, setConflictData] = useState<any>(null);
  // Two-factor sign-in: the code step or first-time setup, between the password and the session.
  const [mfaStep, setMfaStep] = useState<any>(null);
  // Email verification: the address waiting for its link, after signing up or trying to sign in.
  const [confirmEmail, setConfirmEmail] = useState<string | null>(null);
  const [confirmResent, setConfirmResent] = useState(false);
  const [mfaEmail, setMfaEmail] = useState("");
  // Single sign-on (server/ssoRoutes.ts): a sign-in returning from the organization's login, or why it failed.
  const [ssoError, setSsoError] = useState<string | null>(null);
  // System security settings (server/securityPolicy.ts): an expired password is changed here before
  // sign-in finishes; a lockout, a turned-off account or an idle sign-out is explained in plain words.
  const [expiredStep, setExpiredStep] = useState<any>(null);
  const [notice, setNotice] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const q = new URLSearchParams(window.location.search);
    if (q.get("reason") !== "idle") return null;
    const m = Number(q.get("minutes")) || 0;
    return m ? `You were signed out after ${m} minutes without activity. Sign in again to continue.` : "You were signed out after a period without activity. Sign in again to continue.";
  });

  // Debounced hospital search
  useEffect(() => {
    if (hospitalQuery.length < 3) {
      setHospitalResults([]);
      setShowDropdown(false);
      return;
    }
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setHospitalSearching(true);
      try {
        const params = new URLSearchParams({ name: hospitalQuery });
        if (hospitalState) params.set("state", hospitalState);
        const res = await fetch(`/api/lookup/hospital?${params.toString()}`);
        const data = await res.json();
        setHospitalResults(data.results || []);
        setShowDropdown((data.results || []).length > 0);
      } catch {
        setHospitalResults([]);
      } finally {
        setHospitalSearching(false);
      }
    }, 300);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [hospitalQuery, hospitalState]);

  // Returning from the organization's sign-in: /login?sso=<one-time code> or /login?sso_error=<reason>.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const code = p.get("sso");
    const err = p.get("sso_error");
    if (!code && !err) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (err) { setSsoError(SSO_ERRORS[err] || SSO_ERRORS.provider_unavailable); return; }
    void (async () => {
      setLoading(true);
      try {
        const res = await apiRequest("POST", "/api/auth/sso/complete", { code });
        const data = await res.json();
        finishSignIn(data, data?.user?.email || "");
      } catch { setSsoError(SSO_ERRORS.expired); }
      finally { setLoading(false); }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSso() {
    const email = loginForm.email.trim();
    if (!email) { setSsoError("Enter your work email first, then choose Sign in with your organization."); return; }
    setSsoError(null);
    try {
      const res = await apiRequest("POST", "/api/auth/sso/lookup", { email });
      const data = await res.json();
      if (data?.sso && data.start) { window.location.assign(data.start); return; }
      setSsoError(`Single sign-on isn't set up for ${email.split("@")[1] || "that email"}. Sign in with your password.`);
    } catch { setSsoError(SSO_ERRORS.provider_unavailable); }
  }

  function handleLabTypeSelect(lt: LabType) {
    setLabType(lt);
    if (lt === "hospital") {
      setRegStep("hospital-search");
    } else {
      setRegStep("self-select");
    }
  }

  function handleSelectHospital(h: HospitalResult) {
    setSelectedHospital(h);
    setHospitalQuery(h.name);
    setShowDropdown(false);
    setHospitalResults([]);
  }

  function handleConfirmHospital() {
    if (!selectedHospital) return;
    setSelectedTier(selectedHospital.suggestedTier);
    setRegStep("form");
  }

  function handleChooseDifferentTier() {
    setSelectedHospital(null);
    setRegStep("self-select");
  }

  function handleTierSelect(tierId: string) {
    setSelectedTier(tierId);
    setRegStep("form");
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setSessionConflict(false);
    setSsoError(null);
    try {
      const res = await apiRequest("POST", "/api/auth/login", { ...loginForm, device_token: rememberedDeviceToken(loginForm.email) });
      const data = await res.json();
      if (!res.ok) { toast({ title: data.error || "Login failed", variant: "destructive" }); return; }
      setNotice(null);
      finishSignIn(data, loginForm.email);
    } catch (err: any) {
      // A domain that requires single sign-on: go to the organization's sign-in instead.
      if (String(err?.message || "").includes("SSO_REQUIRED")) {
        window.location.assign(`/api/auth/sso/start?email=${encodeURIComponent(loginForm.email.trim())}`);
        return;
      }
      const se = serverError(err);
      if (se.code === "ACCOUNT_LOCKED" || se.code === "ACCOUNT_INACTIVE") { setNotice(se.error || null); return; }
      if (se.code === "EMAIL_NOT_VERIFIED") { setConfirmResent(false); setConfirmEmail(loginForm.email.trim()); return; }
      toast({ title: se.error || "Login failed", variant: "destructive" });
    }
    finally { setLoading(false); }
  }

  // After the password (and the two-factor step, when it applies): the two-factor step, the
  // other-device prompt, or the signed-in session.
  function finishSignIn(data: any, email: string) {
    if (data.password_expired) {
      setExpiredStep({ ...data, email });
      return;
    }
    setExpiredStep(null);
    if (data.mfa_required || data.mfa_setup_required) {
      setMfaEmail(email);
      setMfaStep(data);
      return;
    }
    setMfaStep(null);
    if (data.session_conflict) {
      setSessionConflict(true);
      setConflictData(data);
      return;
    }
    if (data.session_token) {
      localStorage.setItem("veritas_session_token", data.session_token);
    }
    login(data.token, data.user);
    navigate(labRoute(isStockHost() ? "/veritastock" : "/dashboard"));
  }

  // Public one-click demo: mint a sandbox session and drop straight into the
  // VeritaStock inventory. No signup; the org resets nightly.
  async function handleDemoLogin() {
    setLoading(true);
    try {
      const res = await apiRequest("POST", "/api/demo/login", {});
      const data = await res.json();
      if (!res.ok) { toast({ title: data.error || "Demo is unavailable right now", variant: "destructive" }); return; }
      login(data.token, data.user);
      navigate(labRoute("/veritastock"));
    } catch { toast({ title: "Demo is unavailable right now", variant: "destructive" }); }
    finally { setLoading(false); }
  }

  async function handleForceLogout() {
    if (!conflictData?.token) return;
    setLoading(true);
    try {
      const res = await fetch("/api/auth/force-logout", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${conflictData.token}` },
      });
      const data = await res.json();
      if (data.ok) {
        if (data.session_token) localStorage.setItem("veritas_session_token", data.session_token);
        // The conflict token only opens force-logout; the new session's token comes back here.
        login(data.token || conflictData.token, conflictData.user);
        navigate(labRoute(isStockHost() ? "/veritastock" : "/dashboard"));
      }
    } catch {
      toast({ title: "Force logout failed", variant: "destructive" });
    } finally {
      setLoading(false);
      setSessionConflict(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    if (!hipaaAcknowledged) {
      setHipaaError("You must agree to the data use policy to create an account.");
      return;
    }
    const pwProblem = passwordProblem(registerForm.password);
    if (pwProblem) {
      toast({ title: "Pick a stronger password", description: pwProblem, variant: "destructive" });
      return;
    }
    setHipaaError("");
    setLoading(true);
    try {
      const payload: Record<string, any> = {
        ...registerForm,
        hipaa_acknowledged: true,
        plan: selectedTier || "free",
      };
      if (selectedHospital) {
        payload.hospital_name = selectedHospital.name;
        payload.hospital_state = selectedHospital.state;
        payload.bed_count = selectedHospital.beds;
      }

      const res = await apiRequest("POST", "/api/auth/register", payload);
      const data = await res.json();
      if (data.verification_required) { setConfirmResent(false); setConfirmEmail(data.email); return; }
      if (data.mfa_setup_required) { finishSignIn(data, registerForm.email); return; }

      if (data.session_token) {
        localStorage.setItem("veritas_session_token", data.session_token);
      }

      login(data.token, data.user);
      navigate(labRoute(isStockHost() ? "/veritastock" : "/dashboard"));
    } catch (err) { toast({ title: apiErrorMessage(err, "Registration failed"), variant: "destructive" }); }
    finally { setLoading(false); }
  }

  // Summary chip for form step header
  function getFormSummary() {
    if (selectedHospital) {
      const tier = TIER_OPTIONS.find(t => t.id === selectedTier);
      return {
        name: selectedHospital.name,
        sub: `${selectedHospital.state} - ${selectedHospital.beds} beds - ${tier?.label || selectedTier} Plan - ${tier?.seats || 0} seats`,
      };
    }
    const tier = TIER_OPTIONS.find(t => t.id === selectedTier);
    const lt = LAB_TYPE_OPTIONS.find(l => l.id === labType);
    return {
      name: lt?.label || "Laboratory",
      sub: tier ? `${tier.label} Plan - ${tier.seats} seats` : "Plan not selected",
    };
  }

  const onStock = isStockHost();
  // The signup entry routes (/register, and the /signup /free-trial /trial aliases
  // that redirect to it) must open the Create Account tab, not Sign In, so a
  // "Try Free" click lands on the signup form rather than a login wall.
  const wantRegister = (location || "").toLowerCase().includes("register");

  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <div className="text-center mb-6">
          <div className="w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center mx-auto mb-3">
            <FlaskConical size={22} className="text-primary" />
          </div>
          <h1 className="font-serif text-2xl font-bold">{onStock ? "VeritaStock™" : "VeritaAssure® Account"}</h1>
          <p className="text-sm text-muted-foreground mt-1">{onStock ? "Sign in to manage your multi-location inventory" : (wantRegister ? "Create a free account to run and save your studies. Two free studies to start." : "Sign in to save and access your studies")}</p>
        </div>
        <Card>
          <CardContent className="pt-5">
            {confirmEmail ? (
              <div className="space-y-3" data-testid="confirm-email-step">
                <h2 className="text-lg font-semibold">Check your email</h2>
                <p className="text-sm text-muted-foreground">We sent a link to <span className="font-medium text-foreground">{confirmEmail}</span>. Open it and enter the password you chose to finish setting up your account. The link is good for 24 hours.</p>
                {confirmResent && <p role="status" className="text-sm text-muted-foreground" data-testid="confirm-email-resent">If this address is waiting to be confirmed, a new link is on its way. Check your spam folder too.</p>}
                <Button type="button" variant="outline" className="w-full" data-testid="confirm-email-resend"
                  onClick={async () => { try { await apiRequest("POST", "/api/auth/resend-verification", { email: confirmEmail }); setConfirmResent(true); } catch { toast({ title: "Could not send a new link", variant: "destructive" }); } }}>Send a new link</Button>
                <Button type="button" variant="ghost" className="w-full" onClick={() => setConfirmEmail(null)}>Back to sign in</Button>
              </div>
            ) : expiredStep ? (
              <PasswordExpiredStep step={expiredStep} onDone={(r) => finishSignIn(r, expiredStep.email)} onCancel={() => setExpiredStep(null)} />
            ) : mfaStep ? (
              mfaStep.mfa_setup_required ? (
                <TwoFactorSetup
                  mfaToken={mfaStep.mfa_token}
                  requiredBy={mfaStep.required_by}
                  emailHint={mfaStep.email_hint}
                  allowRemember={mfaStep.allow_remember}
                  onDone={(r) => finishSignIn(r, mfaEmail)}
                  onCancel={() => setMfaStep(null)}
                />
              ) : (
                <TwoFactorSignIn step={mfaStep} email={mfaEmail} onDone={(r) => finishSignIn(r, mfaEmail)} onCancel={() => setMfaStep(null)} />
              )
            ) : (
            <Tabs defaultValue={wantRegister ? "register" : "login"}>
              <TabsList className="grid grid-cols-2 w-full mb-5">
                <TabsTrigger value="login">Sign In</TabsTrigger>
                <TabsTrigger value="register">Create Account</TabsTrigger>
              </TabsList>

              {/* ── LOGIN TAB ── */}
              <TabsContent value="login">
                {onStock && (
                  <div className="mb-5">
                    <Button type="button" onClick={handleDemoLogin} disabled={loading} className="w-full text-white" style={{ backgroundColor: "#01696F" }} data-testid="launch-demo">
                      {loading ? "Launching..." : "Launch live demo"}
                    </Button>
                    <p className="text-center text-[11px] text-muted-foreground mt-2">Explore a fully loaded multi-location supply network. No signup. Resets nightly.</p>
                    <div className="flex items-center gap-3 my-4"><div className="flex-1 border-t" /><span className="text-[11px] text-muted-foreground">or sign in</span><div className="flex-1 border-t" /></div>
                  </div>
                )}
                {sessionConflict ? (
                  <div className="space-y-4">
                    <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
                      <div className="flex items-start gap-3">
                        <AlertTriangle className="text-amber-600 mt-0.5 shrink-0" size={20} />
                        <div>
                          <p className="font-medium text-amber-800 dark:text-amber-200 text-sm">Another session is active</p>
                          <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">
                            Device: {conflictData?.active_device?.substring(0, 60) || "Unknown"}
                          </p>
                          <p className="text-xs text-muted-foreground mt-1">Log out the other device and try again, or force logout below.</p>
                        </div>
                      </div>
                    </div>
                    <Button onClick={handleForceLogout} disabled={loading} className="w-full" variant="destructive">
                      {loading ? "Logging out other device..." : "Force Logout Other Device"}
                    </Button>
                    <Button onClick={() => setSessionConflict(false)} variant="outline" className="w-full">Cancel</Button>
                  </div>
                ) : (
                  <form onSubmit={handleLogin} className="space-y-4">
                    <div className="space-y-1.5"><Label>Email</Label><Input type="email" value={loginForm.email} onChange={e => setLoginForm(f => ({ ...f, email: e.target.value }))} placeholder="you@lab.com" required /></div>
                    <div className="space-y-1.5"><Label>Password</Label><Input type="password" value={loginForm.password} onChange={e => setLoginForm(f => ({ ...f, password: e.target.value }))} required data-testid="login-password" /></div>
                    <Button type="submit" disabled={loading} className="w-full bg-primary hover:bg-primary/90 text-primary-foreground">{loading ? "Signing in..." : "Sign In"}</Button>
                    <p className="text-center text-xs text-muted-foreground"><a href="/reset-password" className="text-primary hover:underline">Forgot your password?</a></p>
                    {!onStock && (
                      <>
                        <div className="flex items-center gap-3"><div className="flex-1 border-t" /><span className="text-[11px] text-muted-foreground">or</span><div className="flex-1 border-t" /></div>
                        <Button type="button" variant="outline" className="w-full" onClick={() => void handleSso()} disabled={loading} data-testid="sso-button">
                          Sign in with your organization
                        </Button>
                        <p className="text-center text-[11px] text-muted-foreground">Single sign-on, for hospitals that set it up with us. Enter your work email above first.</p>
                      </>
                    )}
                    {notice && (
                      <p role="alert" data-testid="login-notice" className="rounded-md border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{notice}</p>
                    )}
                    {ssoError && (
                      <p role="alert" data-testid="sso-error" className="rounded-md border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{ssoError}</p>
                    )}
                  </form>
                )}
              </TabsContent>

              {/* ── REGISTER TAB ── */}
              <TabsContent value="register">

                {/* VeritaStock host: a self-contained inventory signup. No
                    VeritaAssure plan tiers, lab-type steps, or CLIA — just an
                    account (free; the demo/inventory labs are provisioned
                    separately). The lab host keeps the full flow below. */}
                {onStock ? (
                  <form onSubmit={handleRegister} className="space-y-4">
                    <div className="space-y-1.5"><Label>Full Name</Label><Input value={registerForm.name} onChange={e => setRegisterForm(f => ({ ...f, name: e.target.value }))} placeholder="Your name" required /></div>
                    <div className="space-y-1.5"><Label>Email</Label><Input type="email" value={registerForm.email} onChange={e => setRegisterForm(f => ({ ...f, email: e.target.value }))} placeholder="you@lab.com" required /></div>
                    <div className="space-y-1.5"><Label>Password</Label><Input type="password" value={registerForm.password} onChange={e => setRegisterForm(f => ({ ...f, password: e.target.value }))} placeholder="At least 8 characters" required /><p className="text-xs text-muted-foreground">{PASSWORD_RULE_TEXT}</p></div>
                    <div className="space-y-2">
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={hipaaAcknowledged}
                          onChange={e => { setHipaaAcknowledged(e.target.checked); if (e.target.checked) setHipaaError(""); }}
                          className="mt-1 h-4 w-4 rounded border-border text-primary focus:ring-primary shrink-0"
                        />
                        <span className="text-sm text-foreground leading-relaxed">
                          I understand VeritaStock™ is for laboratory inventory management only. It is not a HIPAA-covered platform and I will not enter protected health information (PHI).
                        </span>
                      </label>
                      {hipaaError && <p className="text-sm text-red-600">{hipaaError}</p>}
                    </div>
                    <Button type="submit" disabled={loading || !hipaaAcknowledged} className="w-full bg-primary hover:bg-primary/90 text-primary-foreground">
                      {loading ? "Creating account..." : "Create Account"}
                    </Button>
                  </form>
                ) : (<>

                {/* STEP 1: Lab type selection */}
                {regStep === "labtype" && (
                  <div className="space-y-4">
                    <div className="text-center mb-1">
                      <Building2 size={26} className="mx-auto text-primary mb-2" />
                      <p className="text-sm font-medium">Step 1: What type of lab do you operate?</p>
                      <p className="text-xs text-muted-foreground">This helps us recommend the right pricing tier</p>
                    </div>
                    <div className="space-y-2">
                      {LAB_TYPE_OPTIONS.map(lt => (
                        <button
                          key={lt.id}
                          type="button"
                          onClick={() => handleLabTypeSelect(lt.id)}
                          className="w-full text-left border rounded-lg px-4 py-3 hover:border-primary hover:bg-primary/5 transition-colors"
                        >
                          <p className="text-sm font-medium">{lt.label}</p>
                          <p className="text-xs text-muted-foreground">{lt.desc}</p>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* STEP 2A: Hospital name search */}
                {regStep === "hospital-search" && (
                  <div className="space-y-4">
                    <div className="text-center mb-1">
                      <Search size={24} className="mx-auto text-primary mb-2" />
                      <p className="text-sm font-medium">Step 2: Find your hospital</p>
                      <p className="text-xs text-muted-foreground">We will look up your licensed bed count and suggest a plan</p>
                    </div>

                    <div className="flex gap-2">
                      <select
                        value={hospitalState}
                        onChange={e => setHospitalState(e.target.value)}
                        className="border rounded-md px-2 py-1.5 text-sm bg-background w-20 shrink-0"
                      >
                        <option value="">State</option>
                        {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                      </select>
                      <div className="relative flex-1">
                        <Input
                          value={hospitalQuery}
                          onChange={e => { setHospitalQuery(e.target.value); setSelectedHospital(null); }}
                          placeholder="Type hospital name..."
                          className="w-full"
                          autoComplete="off"
                        />
                        {hospitalSearching && (
                          <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground animate-spin" />
                        )}
                        {showDropdown && (
                          <div className="absolute z-50 w-full mt-1 bg-background border rounded-lg shadow-lg max-h-56 overflow-y-auto">
                            {hospitalResults.map((h, i) => (
                              <button
                                key={i}
                                type="button"
                                onClick={() => handleSelectHospital(h)}
                                className="w-full text-left px-3 py-2.5 hover:bg-muted text-sm border-b last:border-b-0"
                              >
                                <p className="font-medium truncate">{h.name}</p>
                                <p className="text-xs text-muted-foreground">{h.state} - {h.beds} beds - {h.tierLabel} recommended</p>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Tier suggestion card */}
                    {selectedHospital && (
                      <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg p-4 space-y-2">
                        <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300">
                          <CheckCircle size={15} />
                          <span className="font-medium text-sm">Hospital found</span>
                        </div>
                        <p className="font-semibold text-sm">{selectedHospital.name}</p>
                        <p className="text-xs text-muted-foreground">{selectedHospital.state} - {selectedHospital.beds} licensed beds</p>
                        <div className="mt-2 pt-2 border-t border-emerald-200 dark:border-emerald-700">
                          <p className="text-xs text-muted-foreground mb-0.5">Recommended size:</p>
                          <p className="font-semibold text-primary">
                            {selectedHospital.tierLabel}
                          </p>
                          <p className="text-xs text-muted-foreground">{selectedHospital.tierSeats} seats included. No charge to start; you are only billed if you later choose to subscribe.</p>
                        </div>
                        <div className="flex gap-2 pt-1">
                          <Button onClick={handleConfirmHospital} className="flex-1 bg-primary hover:bg-primary/90 text-primary-foreground text-sm">
                            Continue with {selectedHospital.tierLabel}
                          </Button>
                          <Button variant="outline" onClick={handleChooseDifferentTier} className="text-sm shrink-0">
                            Choose different
                          </Button>
                        </div>
                      </div>
                    )}

                    {hospitalQuery.length >= 3 && !hospitalSearching && hospitalResults.length === 0 && !selectedHospital && !showDropdown && (
                      <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg p-3 text-sm">
                        <p className="font-medium text-amber-800 dark:text-amber-300 text-xs">No match found</p>
                        <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">Try a different name or state, or select your plan below.</p>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="mt-2 w-full text-xs"
                          onClick={() => { setRegStep("self-select"); }}
                        >
                          Select plan manually
                        </Button>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setRegStep("labtype")}
                      className="text-xs text-muted-foreground hover:underline w-full text-center pt-1"
                    >
                      Back to lab type
                    </button>
                  </div>
                )}

                {/* STEP 2B: Self-selection for non-hospital or no-match */}
                {regStep === "self-select" && (
                  <div className="space-y-3">
                    <div className="text-center mb-1">
                      <p className="text-sm font-medium">Step 2: Pick the size that fits your lab</p>
                      <p className="text-xs text-muted-foreground">This just sizes your workspace. No charge and no card required; you are only billed if you later choose to subscribe.</p>
                    </div>
                    <div className="space-y-2">
                      {TIER_OPTIONS.map(t => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => handleTierSelect(t.id)}
                          className={`w-full text-left border rounded-lg px-4 py-3 transition-colors hover:border-primary hover:bg-primary/5 ${selectedTier === t.id ? "border-primary bg-primary/5" : ""}`}
                        >
                          <div>
                            <p className="text-sm font-semibold">{t.label}</p>
                            <p className="text-xs text-muted-foreground">{t.desc} • {t.seats} seats included</p>
                          </div>
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => setRegStep("labtype")}
                      className="text-xs text-muted-foreground hover:underline w-full text-center"
                    >
                      Back to lab type
                    </button>
                  </div>
                )}

                {/* STEP 3: Registration form */}
                {regStep === "form" && (
                  <form onSubmit={handleRegister} className="space-y-4">
                    {(selectedTier || selectedHospital) ? (() => { const s = getFormSummary(); return (
                      <div className="bg-muted rounded-lg p-3 text-xs space-y-0.5">
                        <p className="font-medium">{s.name}</p>
                        <p className="text-muted-foreground">{s.sub}</p>
                      </div>
                    ); })() : (
                      <div className="bg-primary/5 border border-primary/20 rounded-lg p-3 text-xs">
                        <p className="font-medium text-primary">Free account</p>
                        <p className="text-muted-foreground">Two free studies to start. No card required. You can pick a plan any time.</p>
                      </div>
                    )}
                    <div className="space-y-1.5"><Label>Full Name</Label><Input value={registerForm.name} onChange={e => setRegisterForm(f => ({ ...f, name: e.target.value }))} placeholder="Your name" required /></div>
                    <div className="space-y-1.5"><Label>Email</Label><Input type="email" value={registerForm.email} onChange={e => setRegisterForm(f => ({ ...f, email: e.target.value }))} placeholder="you@lab.com" required /></div>
                    <div className="space-y-1.5"><Label>Password</Label><Input type="password" value={registerForm.password} onChange={e => setRegisterForm(f => ({ ...f, password: e.target.value }))} placeholder="At least 8 characters" required /><p className="text-xs text-muted-foreground">{PASSWORD_RULE_TEXT}</p></div>
                    <div className="space-y-2">
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={hipaaAcknowledged}
                          onChange={e => { setHipaaAcknowledged(e.target.checked); if (e.target.checked) setHipaaError(""); }}
                          className="mt-1 h-4 w-4 rounded border-border text-primary focus:ring-primary shrink-0"
                        />
                        <span className="text-sm text-foreground leading-relaxed">
                          I understand that VeritaAssure&#174; is not a HIPAA-covered platform and is not designed to store, process, or transmit protected health information (PHI). I agree to use only de-identified data, sample IDs, QC lot numbers, and non-patient-identifiable information when entering data into any VeritaAssure&#174; module.
                        </span>
                      </label>
                      {hipaaError && <p className="text-sm text-red-600">{hipaaError}</p>}
                    </div>
                    <Button type="submit" disabled={loading || !hipaaAcknowledged} className="w-full bg-primary hover:bg-primary/90 text-primary-foreground">
                      {loading ? "Creating account..." : "Create Account"}
                    </Button>
                    {(selectedTier || selectedHospital || labType) ? (
                      <button
                        type="button"
                        onClick={() => {
                          setRegStep(labType === "hospital" ? "hospital-search" : "self-select");
                          setSelectedTier(null);
                        }}
                        className="text-xs text-muted-foreground hover:underline w-full text-center"
                      >
                        Back to plan selection
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setRegStep("labtype")}
                        className="text-xs text-muted-foreground hover:underline w-full text-center"
                      >
                        Not sure which plan fits? Help me choose →
                      </button>
                    )}
                  </form>
                )}
                </>)}

              </TabsContent>
            </Tabs>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// System security settings: the owner's password expiry. The person sets a new password here (the rule,
// the organization's symbol rule and password history are checked on the server), then sign-in carries on.
function PasswordExpiredStep({ step, onDone, onCancel }: { step: any; onDone: (r: any) => void; onCancel: () => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    const problem = passwordProblem(pw) || (step.require_symbol && !/[^A-Za-z0-9]/.test(pw) ? "Password must include a symbol (for example ! # $ or %)." : null);
    if (problem) { setErr(problem); return; }
    if (pw !== pw2) { setErr("The two passwords don't match."); return; }
    setBusy(true);
    try {
      const res = await apiRequest("POST", "/api/auth/password-expired", { token: step.expired_token, newPassword: pw });
      onDone(await res.json());
    } catch (e2: any) {
      setErr(serverError(e2).error || "That didn't work. Sign in again.");
    } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="password-expired-step">
      <div>
        <p className="font-medium text-sm">Your password has expired</p>
        <p className="text-xs text-muted-foreground mt-1">
          Your organization requires a new password every {step.expiry_days} days. Choose a new one to finish signing in.
        </p>
      </div>
      <div className="space-y-1.5"><Label htmlFor="expired-new">New password</Label><Input id="expired-new" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></div>
      <div className="space-y-1.5"><Label htmlFor="expired-confirm">Confirm new password</Label><Input id="expired-confirm" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required /></div>
      <p className="text-xs text-muted-foreground">{PASSWORD_RULE_TEXT}{step.require_symbol ? " Your organization also requires a symbol." : ""}</p>
      {err && <p role="alert" className="text-xs text-red-600">{err}</p>}
      <Button type="submit" disabled={busy || !pw || !pw2} className="w-full">{busy ? "Saving..." : "Set new password and sign in"}</Button>
      <Button type="button" variant="outline" className="w-full" onClick={onCancel}>Cancel</Button>
    </form>
  );
}
