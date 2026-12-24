import { Link } from "wouter";
import { useAuth } from "@/components/AuthContext";
import { useSEO } from "@/hooks/useSEO";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ClipboardCheck, ChevronRight, CalendarClock, FileSpreadsheet,
  History, BellRing, ListChecks,
} from "lucide-react";
import { useLabRoute } from "@/hooks/useLabRoute";
import { ClinicPrice } from "@/components/ClinicPrice";

export default function VeritaTrackPage() {
  const labRoute = useLabRoute();
  const { isLoggedIn } = useAuth();

  useSEO({
    title: "VeritaTrack™ | Laboratory Regulatory Compliance Calendar & Sign-off",
    description:
      "Track every timed regulatory task across your lab: calibration verification, correlations, competency, equipment calibration, and QC review. Due-date alerts, full sign-off history, and Excel export. Included with VeritaAssure® Suite plans.",
  });

  return (
    <div>
      {/* Landing Hero */}
      <section className="border-b border-border bg-primary/5">
        <div className="container-default py-16">
          <div className="grid lg:grid-cols-2 gap-12 items-center max-w-5xl mx-auto">
            <div>
              <div className="flex items-center gap-2 mb-4">
                <ClipboardCheck size={20} className="text-primary" />
                <Badge className="bg-primary/10 text-primary border-0">Suite Module</Badge>
                <Badge className="bg-emerald-500/10 text-emerald-600 border-emerald-500/20 border">Included</Badge>
              </div>
              <h1 className="font-serif text-5xl font-bold mb-3 leading-tight">VeritaTrack{"™"}</h1>
              <p className="text-xl text-muted-foreground font-medium mb-5">
                Regulatory Compliance Calendar and Sign-off
              </p>
              <div className="border-l-4 border-primary pl-4 mb-6">
                <p className="text-base leading-relaxed italic text-foreground/90">
                  "Every recurring task in your lab, signed off and surveyor-ready."
                </p>
              </div>
              <p className="text-muted-foreground leading-relaxed mb-4">
                VeritaTrack{"™"} keeps every timed regulatory task in one calendar: calibration verification, correlations, competency, equipment calibration, QC review, and more. Import your VeritaMap{"®"} test menu, capture sign-offs with dates and initials, and export to Excel for inspection prep. Built by a former TJC laboratory surveyor with 200+ facility inspections.
              </p>
              <ul className="space-y-2 mb-6 text-sm">
                <li className="flex items-start gap-2"><ListChecks size={16} className="text-primary mt-0.5 shrink-0" /><span>Recurring weekly, monthly, quarterly, biannual, annual, and biennial tasks</span></li>
                <li className="flex items-start gap-2"><CalendarClock size={16} className="text-primary mt-0.5 shrink-0" /><span>Color-coded status: Current, Due Soon, Overdue, Not Started</span></li>
                <li className="flex items-start gap-2"><BellRing size={16} className="text-primary mt-0.5 shrink-0" /><span>Due-date alerts so nothing slips through the cracks</span></li>
                <li className="flex items-start gap-2"><History size={16} className="text-primary mt-0.5 shrink-0" /><span>Complete sign-off history with dates, initials, and notes</span></li>
                <li className="flex items-start gap-2"><FileSpreadsheet size={16} className="text-primary mt-0.5 shrink-0" /><span>Excel export in a regulatory-calendar layout</span></li>
              </ul>

              {/* Pricing - public visitors only */}
              {!isLoggedIn && (
                <div className="flex flex-wrap gap-3 mb-8">
                  <div className="bg-card border border-border rounded-lg px-4 py-2.5 text-center">
                    <div className="text-2xl font-bold text-primary">From <ClinicPrice />/yr</div>
                    <div className="text-xs text-muted-foreground">Included with VeritaAssure{"®"} Suite</div>
                  </div>
                  <div className="bg-card border border-border rounded-lg px-4 py-2.5 text-center">
                    <div className="text-2xl font-bold text-primary">Suite Plans</div>
                    <div className="text-xs text-muted-foreground">Clinic, Community, Hospital, System</div>
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-3">
                {isLoggedIn ? (
                  <Button asChild size="lg" className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold">
                    <Link href={labRoute("/veritatrack-app")}>Open VeritaTrack{"™"} <ChevronRight size={15} className="ml-1" /></Link>
                  </Button>
                ) : (
                  <>
                    <Button asChild size="lg" className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold">
                      <Link href="/login">Launch VeritaTrack{"™"} <ChevronRight size={15} className="ml-1" /></Link>
                    </Button>
                    <Button asChild variant="outline" size="lg">
                      <Link href="/login">Sign In / Create Account</Link>
                    </Button>
                  </>
                )}
              </div>
            </div>

            {/* Right: teal product card */}
            <div className="flex justify-center lg:justify-end">
              <div className="relative">
                <div className="w-64 h-80 bg-gradient-to-br from-[#0e8a82] to-[#0a5e58] rounded-lg shadow-2xl flex flex-col items-center justify-center p-8 text-white">
                  <ClipboardCheck size={40} className="text-white/80 mb-4" />
                  <div className="font-serif text-3xl font-bold text-center leading-tight mb-3">
                    VeritaTrack{"™"}
                  </div>
                  <div className="text-xs text-white/70 text-center space-y-1 mb-4">
                    <div>Regulatory Calendar</div>
                    <div>Due-Date Alerts</div>
                    <div>Sign-off History</div>
                    <div>Excel Export</div>
                    <div>Multi-Department</div>
                  </div>
                  <div className="w-12 h-0.5 bg-white/40 mb-4" />
                  <div className="text-xs text-white/60 text-center">VeritaAssure{"®"} Suite Module</div>
                </div>
                <div className="absolute -bottom-2 -right-2 w-64 h-80 bg-black/20 rounded-lg -z-10" />
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
