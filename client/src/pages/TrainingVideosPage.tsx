import { useEffect, useRef, useState } from "react";
import { Link, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Lock, PlayCircle, Clock, Play } from "lucide-react";
import { useAuth } from "@/components/AuthContext";
import { useSEO } from "@/hooks/useSEO";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  TRAINING_VIDEO_MODULE_NAMES,
  TRAINING_VIDEO_TEXT,
  formatVideoLength,
  type TrainingVideoItem,
  type TrainingVideoList,
} from "@shared/trainingVideos";

// The narrated training videos (TV1, 2026-12-06; server/trainingVideos.ts). Signed in only. A reader whose laboratory is on a
// paid plan plays them here through short-lived signed addresses; anyone else sees the list with a lock and a link to pricing,
// and no video element at all. ?module=veritamap narrows the list to one module (the module card's "Watch the full walkthrough").

function LengthTag({ seconds }: { seconds: number | null }) {
  const text = formatVideoLength(seconds);
  if (!text) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground whitespace-nowrap" data-testid="training-video-length">
      <Clock size={12} aria-hidden="true" /> {text}
    </span>
  );
}

// src on the element itself (not a <source> child), so a failed load fires the element's own error event. preload="none":
// nothing streams until the reader presses play, so a page of sixteen videos holds no streams open (the server caps them
// at four per person); the length shown comes from the list.
// A click anywhere on the picture plays or pauses it, as on most video sites (Michael 2026-12-06: Chrome's own controls started
// it only from the small play button). Until the video first plays it shows only its picture and a large play mark, with the
// browser's own controls off (Chrome's phone-width center button otherwise draws a second play button beside ours, and its
// pseudo-element can't be hidden from the page); from then on the controls are on and the click layer stops above the
// control bar, so the bar's buttons, the seek bar and full screen work.
const CONTROL_BAR_CLEARANCE = "bottom-14";
function VideoPlayer({ video, onFail }: { video: TrainingVideoItem; onFail: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (v.paused || v.ended) void v.play().catch(() => {});
    else v.pause();
  };
  return (
    <div className="relative">
      <video
        ref={ref}
        key={video.streamUrl}
        src={video.streamUrl}
        controls={started}
        playsInline
        preload="none"
        controlsList="nodownload"
        poster={video.posterUrl || undefined}
        className="block w-full aspect-video bg-black"
        data-testid="training-video-player"
        onError={onFail}
        onPlay={() => { setStarted(true); setPlaying(true); }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onContextMenu={(e) => e.preventDefault()}
      />
      <button
        type="button"
        onClick={toggle}
        onContextMenu={(e) => e.preventDefault()}
        aria-label={`${playing ? "Pause" : "Play"} ${video.title}`}
        className={`absolute inset-x-0 top-0 ${started ? CONTROL_BAR_CLEARANCE : "bottom-0"} cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary`}
        data-testid="training-video-click"
      />
      {!started && (
        // Centered on the whole picture, as a video site's play button is; clicks pass through it to the layer above.
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-black/60 text-white shadow-lg" data-testid="training-video-play-mark">
            <Play size={30} className="ml-1" fill="currentColor" />
          </span>
        </span>
      )}
    </div>
  );
}

export default function TrainingVideosPage() {
  const { isLoggedIn } = useAuth();
  useSEO({
    title: "Training videos | VeritaAssure®",
    description: "Narrated walkthroughs of the VeritaAssure® suite for subscribers.",
    robots: "noindex, nofollow",
  });
  const search = useSearch();
  const moduleFilter = new URLSearchParams(search).get("module") || "";

  const { data, isLoading, isError, refetch } = useQuery<TrainingVideoList>({
    queryKey: ["/api/training-videos"],
    enabled: isLoggedIn,
    // Fresh addresses on every visit: they last about 4 hours, and a cached list could hold old ones.
    refetchOnMount: "always",
  });

  // A video that fails to load (its address ran out, or the session changed) asks for the list again, once per visit.
  const retried = useRef(false);
  const [failedOnce, setFailedOnce] = useState(false);
  const onFail = () => {
    if (retried.current) { setFailedOnce(true); return; }
    retried.current = true;
    void refetch();
  };
  useEffect(() => { retried.current = false; setFailedOnce(false); }, [isLoggedIn]);

  const all = data?.videos ?? [];
  const narrowed = moduleFilter ? all.filter((v) => v.moduleKey === moduleFilter) : all;
  const videos = narrowed.length ? narrowed : all;
  const filtered = !!moduleFilter && narrowed.length > 0;
  const moduleName = TRAINING_VIDEO_MODULE_NAMES[moduleFilter];

  return (
    <div className="min-h-screen bg-background" data-testid="training-videos-page">
      <section className="border-b border-border bg-gradient-to-br from-primary/10 via-primary/4 to-transparent">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 sm:py-14">
          <Badge variant="outline" className="mb-3 text-primary border-primary/30 bg-primary/5 font-medium">
            For subscribers
          </Badge>
          <h1 className="font-serif text-3xl sm:text-4xl font-bold tracking-tight mb-3 leading-tight">
            {filtered && moduleName ? `${moduleName} walkthrough` : "Training videos"}
          </h1>
          <p className="text-muted-foreground text-base sm:text-lg max-w-2xl leading-relaxed">
            Narrated walkthroughs of the VeritaAssure&#174; suite, from setting up your lab to the modules you use every day.
          </p>
          {filtered && (
            <Link href="/training-videos" className="inline-block mt-3 text-sm font-medium text-primary hover:underline" data-testid="training-videos-show-all">
              See all training videos
            </Link>
          )}
        </div>
      </section>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
        {!isLoggedIn && (
          <Card data-testid="training-videos-signed-out">
            <CardContent className="p-6 space-y-3">
              <p className="text-sm">Sign in to see the training videos. Subscribers watch them here in the app.</p>
              <div className="flex flex-wrap gap-2">
                <Button asChild size="sm"><Link href="/login">Sign in</Link></Button>
                <Button asChild size="sm" variant="outline"><Link href="/learn">Video Library</Link></Button>
              </div>
            </CardContent>
          </Card>
        )}

        {isLoggedIn && isLoading && <p className="text-sm text-muted-foreground">Loading the training videos...</p>}
        {isLoggedIn && isError && (
          <p className="text-sm text-destructive" role="alert">The training videos couldn't be loaded. Reload the page to try again.</p>
        )}

        {isLoggedIn && data && !data.canWatch && (
          <div
            className="mb-6 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 p-4 flex flex-col sm:flex-row sm:items-center gap-3"
            data-testid="training-videos-lock-banner"
          >
            <Lock size={18} className="shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
            <p className="text-sm font-medium text-amber-900 dark:text-amber-100 flex-1">{TRAINING_VIDEO_TEXT.locked}</p>
            <Button asChild size="sm" variant="outline" className="self-start sm:self-auto">
              <Link href="/pricing" data-testid="training-videos-pricing-link">See pricing</Link>
            </Button>
          </div>
        )}

        {isLoggedIn && data && data.canWatch && failedOnce && (
          <p className="mb-4 text-sm text-destructive" role="alert">A video couldn't be loaded. Reload the page to try again.</p>
        )}

        {isLoggedIn && data && videos.length === 0 && (
          <p className="text-sm text-muted-foreground" data-testid="training-videos-empty">No training videos are available yet.</p>
        )}

        {isLoggedIn && data && data.canWatch && videos.length > 0 && (
          <div className="grid gap-6 lg:grid-cols-2">
            {videos.map((v) => (
              <Card key={v.slug} className="overflow-hidden" data-testid="training-video-card" data-slug={v.slug}>
                {v.streamUrl && <VideoPlayer video={v} onFail={onFail} />}
                <CardContent className="p-4 sm:p-5">
                  <div className="flex items-start justify-between gap-3 mb-1">
                    <h2 className="font-sans font-semibold text-base leading-snug">
                      <span className="text-muted-foreground mr-1.5">{v.order}.</span>{v.title}
                    </h2>
                    <LengthTag seconds={v.durationSeconds} />
                  </div>
                  {v.description && <p className="text-sm text-muted-foreground leading-relaxed">{v.description}</p>}
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {isLoggedIn && data && !data.canWatch && videos.length > 0 && (
          <Card>
            <ol className="divide-y divide-border" data-testid="training-videos-locked-list">
              {videos.map((v) => (
                <li key={v.slug} className="flex items-start gap-3 p-4" data-testid="training-video-locked" data-slug={v.slug}>
                  <Lock size={15} className="mt-0.5 shrink-0 text-muted-foreground" aria-label="Locked" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="font-medium text-sm">
                        <span className="text-muted-foreground mr-1.5">{v.order}.</span>{v.title}
                      </span>
                      <LengthTag seconds={v.durationSeconds} />
                    </div>
                    {v.description && <p className="text-xs text-muted-foreground leading-relaxed mt-0.5">{v.description}</p>}
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        )}

        {isLoggedIn && data && data.canWatch && (
          <p className="mt-8 text-xs text-muted-foreground">
            <PlayCircle size={13} aria-hidden="true" className="inline-block mr-1.5 align-[-2px]" />
            The short getting-started videos for every module are on the{" "}
            <Link href="/learn" className="text-primary hover:underline">Video Library</Link> page.
          </p>
        )}
      </div>
    </div>
  );
}
