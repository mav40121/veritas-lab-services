import { useSEO } from "@/hooks/useSEO";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { API_BASE } from "@/lib/queryClient";
import { useAuth } from "@/components/AuthContext";
import { TRAINING_VIDEO_TEXT, formatVideoLength, type TrainingVideoItem, type TrainingVideoSummary } from "@shared/trainingVideos";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  FlaskConical, Map, ClipboardCheck, Award, Users, FileText,
  ChevronRight, Play, Shield, CalendarDays, TestTubes, ClipboardList,
  Activity, BarChart3, TrendingUp, Clock, Boxes, Calculator, Gauge, Lock, PlayCircle,
} from "lucide-react";

// Public "Learn VeritaAssure" video library. One short getting-started
// video per module, served same-origin from /public/tutorials/<video>.mp4
// (silent, captioned H.264). Card name + blurb describe what each video
// actually shows, so the library stays self-consistent with the footage.

type LessonModule = {
  video: string;      // filename stem in /public/tutorials
  label: string;      // trademark name shown on the card
  desc: string;       // one line describing what the video shows
  icon: typeof Map;
  color: string;
};

const COMPLIANCE: LessonModule[] = [
  { video: "veritacheck", label: "VeritaCheck®", desc: "Run a verification study and watch the coverage map turn green.", icon: FlaskConical, color: "text-teal-600 bg-teal-500/10 border-teal-500/20" },
  { video: "veritamap", label: "VeritaMap®", desc: "Build your test menu: instruments, analytes, CLIA complexity.", icon: Map, color: "text-blue-600 bg-blue-500/10 border-blue-500/20" },
  { video: "veritascan", label: "VeritaScan®", desc: "See exactly where you stand before a surveyor arrives.", icon: ClipboardCheck, color: "text-purple-600 bg-purple-500/10 border-purple-500/20" },
  { video: "veritatrack", label: "VeritaTrack™", desc: "Your regulatory calendar, imported straight from the map.", icon: CalendarDays, color: "text-indigo-600 bg-indigo-500/10 border-indigo-500/20" },
  { video: "veritapt", label: "VeritaPT™", desc: "Check every analyte against CLIA proficiency-testing rules.", icon: TestTubes, color: "text-cyan-600 bg-cyan-500/10 border-cyan-500/20" },
  { video: "veritacomp", label: "VeritaComp™", desc: "Competency programs across all six CLIA assessment elements.", icon: Award, color: "text-amber-600 bg-amber-500/10 border-amber-500/20" },
  { video: "veritapolicy", label: "VeritaDC™", desc: "Manage policies, procedures, and forms with version control, approval, and periodic review.", icon: Shield, color: "text-teal-600 bg-teal-500/10 border-teal-500/20" },
  { video: "veritastaff", label: "VeritaStaff™", desc: "Personnel roster with CLIA roles and CMS 209 generation.", icon: Users, color: "text-orange-600 bg-orange-500/10 border-orange-500/20" },
  { video: "veritalab", label: "VeritaLab™", desc: "Track certificates, accreditations, and director credentials.", icon: FileText, color: "text-green-600 bg-green-500/10 border-green-500/20" },
  { video: "veritaqc", label: "VeritaQC™", desc: "Daily QC entry with real-time Westgard multi-rule evaluation.", icon: Activity, color: "text-green-600 bg-green-500/10 border-green-500/20" },
  { video: "veritaresponse", label: "VeritaResponse™", desc: "Turn a citation into a tracked Plan of Correction with a clock.", icon: ClipboardList, color: "text-rose-600 bg-rose-500/10 border-rose-500/20" },
];

const OPERATIONS: LessonModule[] = [
  { video: "veritaops", label: "VeritaOps™", desc: "Cost per reportable test, layer by layer.", icon: Calculator, color: "text-teal-600 bg-teal-500/10 border-teal-500/20" },
  { video: "veritastock", label: "VeritaStock™", desc: "Reagent and supply tracking with expiration and par levels.", icon: Boxes, color: "text-orange-600 bg-orange-500/10 border-orange-500/20" },
  { video: "veritabench", label: "VeritaBench™", desc: "Benchmark your productivity against published standards. Free.", icon: BarChart3, color: "text-blue-600 bg-blue-500/10 border-blue-500/20" },
  { video: "veritapace", label: "VeritaPace™", desc: "Track monthly productivity and forecast from a goal.", icon: TrendingUp, color: "text-sky-600 bg-sky-500/10 border-sky-500/20" },
  { video: "veritashift", label: "VeritaShift™", desc: "Build a staffing model shift by shift to your FTE need.", icon: Clock, color: "text-purple-600 bg-purple-500/10 border-purple-500/20" },
  { video: "veritaqa", label: "VeritaQA™", desc: "Quality metrics by department, quarter over quarter.", icon: Gauge, color: "text-amber-600 bg-amber-500/10 border-amber-500/20" },
];

function LessonGrid({ modules }: { modules: LessonModule[] }) {
  return (
    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
      {modules.map(({ video, label, desc, icon: Icon, color }) => (
        <Card key={video} className="h-full overflow-hidden hover:shadow-md transition-all">
          <div className="bg-muted/40 border-b border-border">
            <video
              controls
              playsInline
              preload="metadata"
              className="w-full aspect-[16/10] bg-black/90"
            >
              <source src={`/tutorials/${video}.mp4`} type="video/mp4" />
            </video>
          </div>
          <CardContent className="p-5">
            <div className="flex items-center gap-2.5 mb-1.5">
              <div className={`w-8 h-8 rounded-lg flex items-center justify-center border shrink-0 ${color}`}>
                <Icon size={15} />
              </div>
              <div className="font-semibold text-sm">{label}</div>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">{desc}</p>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// The narrated training videos are for subscribers (server/trainingVideos.ts): this page lists their titles with a lock, from
// GET /api/public/training-videos, which carries no video and no address. Fetched without the sign-in header, so a signed-in
// visitor's session rules (the terms gate) never hide the list on a public page. Nothing shows until videos are uploaded.
// A signed-in reader whose account can watch (GET /api/training-videos/summary, the module cards' answer: no address, no cookie)
// sees a play mark on each title, each a link to the Training videos page, in place of the lock (Michael 2026-12-06, option 1:
// a subscriber read the locks as "not included"). Anyone else, or a summary that hasn't come back, sees the locks as before.
function NarratedWalkthroughs({ isLoggedIn }: { isLoggedIn: boolean }) {
  const { data } = useQuery<{ videos: TrainingVideoItem[] }>({
    queryKey: ["/api/public/training-videos"],
    queryFn: async () => {
      const r = await fetch(`${API_BASE}/api/public/training-videos`);
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    },
  });
  const { data: tv } = useQuery<TrainingVideoSummary>({ queryKey: ["/api/training-videos/summary"], enabled: isLoggedIn });
  const canWatch = isLoggedIn && tv?.canWatch === true;
  const videos = data?.videos ?? [];
  if (videos.length === 0) return null;
  return (
    <section data-testid="learn-training-videos">
      <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-2">
        Narrated walkthroughs
      </div>
      <p className="text-sm text-muted-foreground mb-6 max-w-2xl">
        Longer videos, narrated step by step, from setting up your lab to the core modules.{" "}
        <span className="font-medium text-foreground">{canWatch ? TRAINING_VIDEO_TEXT.learnNoteCanWatch : TRAINING_VIDEO_TEXT.learnNote}.</span>
      </p>
      <Card>
        <ol className="divide-y divide-border">
          {videos.map((v) => {
            const length = formatVideoLength(v.durationSeconds);
            return canWatch ? (
              <li key={`${v.order}-${v.title}`} data-testid="learn-training-video">
                <Link
                  href="/training-videos"
                  className="flex items-start gap-3 px-4 py-3 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                  data-testid="learn-training-video-watch"
                >
                  <PlayCircle size={14} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="text-sm flex-1 min-w-0 text-foreground">{v.title}</span>
                  {length && <span className="text-xs text-muted-foreground whitespace-nowrap">{length}</span>}
                </Link>
              </li>
            ) : (
              <li key={`${v.order}-${v.title}`} className="flex items-start gap-3 px-4 py-3" data-testid="learn-training-video">
                <Lock size={14} className="mt-0.5 shrink-0 text-muted-foreground" aria-label="Subscribers only" />
                <span className="text-sm flex-1 min-w-0">{v.title}</span>
                {length && <span className="text-xs text-muted-foreground whitespace-nowrap">{length}</span>}
              </li>
            );
          })}
        </ol>
      </Card>
      <div className="mt-4">
        {isLoggedIn ? (
          <Button asChild size="sm" variant="outline">
            <Link href="/training-videos" data-testid="learn-training-videos-open">Open the training videos</Link>
          </Button>
        ) : (
          <Button asChild size="sm" variant="outline">
            <Link href="/pricing" data-testid="learn-training-videos-pricing">See pricing</Link>
          </Button>
        )}
      </div>
    </section>
  );
}

export default function LearnPage() {
  const { isLoggedIn } = useAuth();
  useSEO({
    title: "Learn VeritaAssure® | Getting-Started Video Library",
    description:
      "Short getting-started videos across the VeritaAssure® suite: performance verification, test menu mapping, inspection readiness, QC, staffing, and cost per reportable test. Built by a former Joint Commission laboratory surveyor.",
  });

  return (
    <div className="min-h-screen bg-background">
      {/* Hero */}
      <section className="border-b border-border bg-gradient-to-br from-primary/10 via-primary/4 to-transparent">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-16 sm:py-20">
          <Badge variant="outline" className="mb-4 text-primary border-primary/30 bg-primary/5 font-medium">
            Video Library
          </Badge>
          <h1 className="font-serif text-4xl sm:text-5xl font-bold tracking-tight mb-4 leading-tight">
            Learn VeritaAssure&#174;
          </h1>
          <p className="text-xl text-primary font-semibold mb-3">
            See the modules in about thirty seconds each.
          </p>
          <p className="text-muted-foreground text-lg max-w-2xl leading-relaxed mb-8">
            Short getting-started videos across the VeritaAssure&#174; suite. No sign-in, no sales call.
            Watch how a lab builds its test menu, runs a verification study, and stays inspection-ready,
            then try the same flow yourself in the live demo.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button asChild size="lg" className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold">
              <Link href="/demo">
                <Play size={15} className="mr-1.5" /> Try the Live Demo
              </Link>
            </Button>
            {!isLoggedIn && (
              <Button asChild size="lg" variant="outline">
                <Link href="/veritaassure">
                  Explore the Suite <ChevronRight size={14} className="ml-1" />
                </Link>
              </Button>
            )}
          </div>
        </div>
      </section>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-14 space-y-16">
        <section>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-2">
            Compliance
          </div>
          <p className="text-sm text-muted-foreground mb-6 max-w-2xl">
            The compliance modules for staying inspection-ready, starting with the two that set VeritaAssure&#174; apart:
            performance verification and the coverage map behind it.
          </p>
          <LessonGrid modules={COMPLIANCE} />
        </section>

        <section>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-2">
            Operations
          </div>
          <p className="text-sm text-muted-foreground mb-6 max-w-2xl">
            Six modules for running the lab well: cost per reportable test, inventory, staffing, productivity,
            shift coverage, and quality metrics.
          </p>
          <LessonGrid modules={OPERATIONS} />
        </section>

        <NarratedWalkthroughs isLoggedIn={isLoggedIn} />

        {/* Closing CTA */}
        <section className="rounded-xl border border-primary/20 bg-primary/5 p-8 text-center">
          <h2 className="font-serif text-2xl font-bold mb-2">Ready to try it on your own lab?</h2>
          <p className="text-muted-foreground max-w-xl mx-auto mb-6">
            The live demo runs the same flows you just watched, on a sample laboratory. No installation,
            no credit card.
          </p>
          <Button asChild size="lg" className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold">
            <Link href="/demo">
              <Play size={15} className="mr-1.5" /> Open the Live Demo
            </Link>
          </Button>
        </section>
      </div>
    </div>
  );
}
