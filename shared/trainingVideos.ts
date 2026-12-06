// shared/trainingVideos.ts
//
// The narrated training videos (TV1, owner ask 2026-12-06: "They need to be behind the paywall, but available."). Sixteen
// walkthrough clips cut from a recorded session; the files live on the server volume only (server/trainingVideos.ts) and
// are never in the repo or client/public. The 17 short silent tutorials in client/public/tutorials are a different set and
// stay public on /learn.

/**
 * Plans whose laboratory's members may watch. An explicit ALLOWLIST (CLAUDE.md plan-gate rule), never a blocklist: the
 * suite plans every other module's gate uses (SUITE_PLANS in server/schedule.ts, server/veritabench.ts and the app pages:
 * the current tiers, the legacy and alias identifiers, Waived) plus VeritaCheck Unlimited (veritacheck_only), a paid
 * subscription too. Anything else (free, per_study, a mistyped or new plan string) can't watch.
 */
export const TRAINING_VIDEO_PLANS: ReadonlyArray<string> = [
  "clinic", "community", "hospital", "large_hospital", "enterprise", "waived",
  "annual", "professional", "lab", "complete", "veritamap", "veritascan", "veritacomp",
  "veritacheck_only",
];

export function isTrainingVideoPlan(plan: string | null | undefined): boolean {
  return !!plan && TRAINING_VIDEO_PLANS.includes(plan);
}

/** Module keys a video may name (the in-app module card links to its walkthrough). */
export const TRAINING_VIDEO_MODULE_KEYS: ReadonlyArray<string> = [
  "veritacheck", "veritamap", "veritascan", "veritacomp", "veritapolicy", "veritastaff", "veritalab", "veritapt",
  "veritatrack", "veritaresponse", "veritaqc", "veritamaintain", "veritabench", "veritapace", "veritashift", "veritaqa",
  "veritastock", "veritaops",
];

/** The module's name as a heading, with its mark (registered on the four registered marks, TM on the rest). */
export const TRAINING_VIDEO_MODULE_NAMES: Readonly<Record<string, string>> = {
  veritacheck: "VeritaCheck®", veritamap: "VeritaMap®", veritascan: "VeritaScan®",
  veritacomp: "VeritaComp™", veritapolicy: "VeritaDC™", veritastaff: "VeritaStaff™", veritalab: "VeritaLab™",
  veritapt: "VeritaPT™", veritatrack: "VeritaTrack™", veritaresponse: "VeritaResponse™", veritaqc: "VeritaQC™",
  veritamaintain: "VeritaMaintain™", veritabench: "VeritaBench™", veritapace: "VeritaPace™", veritashift: "VeritaShift™",
  veritaqa: "VeritaQA™", veritastock: "VeritaStock™", veritaops: "VeritaOps™",
};

/** A slug: lower-case words joined by single hyphens, up to 80 characters. */
export const TRAINING_VIDEO_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Words on the screens, kept here so the page, /learn and the tests read the same sentence. No em or en dashes. */
export const TRAINING_VIDEO_TEXT = {
  locked: "Available on a VeritaAssure® subscription",
  learnNote: "Subscribers watch these in the app",
  /** /learn, to a signed-in reader whose account can watch (Michael 2026-12-06, option 1). */
  learnNoteCanWatch: "Your subscription includes these: select a title to watch it",
  cardLink: "Watch the full walkthrough",
} as const;

/** One row of GET /api/training-videos (signed in) and GET /api/public/training-videos (no address, no slug). */
export interface TrainingVideoItem {
  slug?: string;
  title: string;
  description: string | null;
  moduleKey: string | null;
  order: number;
  durationSeconds: number | null;
  /** Only for a reader allowed to watch: the signed address (about 4 hours) and the poster's. */
  streamUrl?: string;
  posterUrl?: string | null;
}

/** GET /api/training-videos/summary: for the module cards; no address and no cookie. */
export interface TrainingVideoSummary {
  canWatch: boolean;
  /** Module keys that have at least one video. */
  modules: string[];
}

export interface TrainingVideoList {
  canWatch: boolean;
  /** When the addresses stop working (ISO), for a reader allowed to watch. */
  expiresAt?: string;
  videos: TrainingVideoItem[];
}

/** "4:05", "12:30", "1:02:03"; blank when unknown. */
export function formatVideoLength(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
