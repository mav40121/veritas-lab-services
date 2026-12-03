// shared/competencyTraining.ts
//
// B16a: an item-by-item training checklist for each method, signed by the trainer and the trainee. Before, training and orientation
// were recorded per person and by department (program checklists, 30/60/90-day forms), and each method ran its initial, 6-month and
// annual clock, but nothing listed what a person was trained on for one method, item by item, with both people signing.
//   Checklist  A VeritaComp editor writes the method's checklist as ordered items. Saving makes a new version; a training already
//              under way keeps the version it started on (server/competencyTraining.ts).
//   Training   Each item is marked done with its date and who trained, over as many days as it takes.
//   Signatures With every item done, the trainer and the trainee each sign as themselves (server/eSignature.ts verifySigner). Nobody
//              signs as trainer on their own training.
//   Warning    An initial competency sign-off for the method while its training isn't complete warns and doesn't block; the evaluator's
//              acknowledgement is kept with the sign-off, as the linked procedures' warning is (shared/competencyMethodDocuments.ts).
// The server works out each state; the screens and the sign routes use these words, so the record and the warning say the same thing.

export type TrainingState = "no_checklist" | "not_started" | "in_progress" | "waiting" | "complete";
export type TrainingSignRole = "trainer" | "trainee";

export interface TrainingItem {
  itemId: number;
  position: number;
  text: string;
  /** the day the item was done, as marked (YYYY-MM-DD), or null while it isn't */
  doneOn: string | null;
  trainerStaffEmployeeId: number | null;
  /** who trained the person on this item */
  trainerName: string | null;
}

export interface TrainingSignature {
  name: string;
  role: string | null;
  typedName: string;
  /** when it was signed (ISO), and the same in the lab's time zone for the screen */
  signedAt: string;
  signedAtText: string;
  signedWith: string | null;
  provider: string | null;
}

export interface MethodTraining {
  state: TrainingState;
  trainingId: number | null;
  /** the version this training uses: the one it started on, else the checklist's current version */
  versionNo: number | null;
  /** the checklist's current version, which a training started earlier may not be on */
  currentVersionNo: number | null;
  done: number;
  total: number;
  items: TrainingItem[];
  trainer: TrainingSignature | null;
  trainee: TrainingSignature | null;
  startedAt: string | null;
  completedAt: string | null;
  /** roster ids of the people who may sign as trainer on this method (empty for a Staff login's own view) */
  trainerIds: number[];
}

/** What a training-checklist item may hold, and how many a checklist may have. */
export const TRAINING_ITEM_MAX = 300;
export const TRAINING_ITEMS_MAX = 100;
export const TRAINING_NOTE_MAX = 500;

/** The items an editor saved, cleaned: trimmed, blank rows left out. An error in plain words when they can't be saved. */
export function cleanChecklistItems(input: unknown): { items: string[] } | { error: string } {
  if (!Array.isArray(input)) return { error: "Send the checklist as a list of items." };
  const items = input.map((x) => (typeof x === "string" ? x : x && typeof x === "object" && typeof (x as any).text === "string" ? (x as any).text : ""))
    .map((s) => String(s).replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!items.length) return { error: "Add at least one item to the checklist." };
  if (items.length > TRAINING_ITEMS_MAX) return { error: `A checklist can have up to ${TRAINING_ITEMS_MAX} items.` };
  const long = items.findIndex((s) => s.length > TRAINING_ITEM_MAX);
  if (long >= 0) return { error: `Item ${long + 1} is longer than ${TRAINING_ITEM_MAX} characters. Split it into two items.` };
  return { items };
}

/** Where a training stands, from its counts and signatures. */
export function trainingStateOf(t: { hasChecklist: boolean; started: boolean; done: number; total: number; trainerSigned: boolean; traineeSigned: boolean }): TrainingState {
  if (!t.started) return t.hasChecklist ? "not_started" : "no_checklist";
  if (t.trainerSigned && t.traineeSigned) return "complete";
  if (t.total > 0 && t.done >= t.total) return "waiting";
  return "in_progress";
}

/** Whose signature a training waits for, once every item is done. */
export function waitingFor(t: Pick<MethodTraining, "state" | "trainer" | "trainee">): TrainingSignRole[] {
  if (t.state !== "waiting") return [];
  return [...(t.trainer ? [] : ["trainer" as const]), ...(t.trainee ? [] : ["trainee" as const])];
}

/** The state in a few words: "Not started", "In progress (3 of 8 items)", "Waiting for the trainee's signature", "Complete". */
export function trainingStateText(t: Pick<MethodTraining, "state" | "done" | "total" | "trainer" | "trainee">): string {
  if (t.state === "no_checklist") return "No training checklist";
  if (t.state === "not_started") return "Not started";
  if (t.state === "in_progress") return `In progress (${t.done} of ${t.total} item${t.total === 1 ? "" : "s"})`;
  if (t.state === "waiting") {
    const w = waitingFor(t as MethodTraining);
    if (w.length === 2) return "Waiting for the trainer's and trainee's signatures";
    return w[0] === "trainer" ? "Waiting for the trainer's signature" : "Waiting for the trainee's signature";
  }
  return "Complete";
}

/** The two signatures in words, for a complete training. `day` prints a stored moment as the lab's day (MM/DD/YYYY). */
export function trainingSignedText(t: Pick<MethodTraining, "trainer" | "trainee">, day: (s: string) => string): string {
  const parts: string[] = [];
  if (t.trainer) parts.push(`Trainer ${t.trainer.name} signed ${day(t.trainer.signedAt)}`);
  if (t.trainee) parts.push(`trainee ${t.trainee.name} signed ${day(t.trainee.signedAt)}`);
  const s = parts.join("; ");
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

/** What is kept with an initial sign-off made over the training warning. */
export interface TrainingAtSignoff {
  state: TrainingState;
  stateText: string;
  done: number;
  total: number;
  versionNo: number | null;
  trainerSigned: boolean;
  traineeSigned: boolean;
}

/**
 * The training an initial competency sign-off warns about: the method has a training checklist and the person's training on it
 * isn't complete. Null when there is nothing to warn about (another milestone, no checklist, or complete).
 */
export function trainingAtSignoff(t: MethodTraining | null | undefined, milestone: string | null | undefined): TrainingAtSignoff | null {
  if (milestone !== "initial" || !t) return null;
  if (t.state === "no_checklist" || t.state === "complete") return null;
  return {
    state: t.state, stateText: trainingStateText(t), done: t.done, total: t.total, versionNo: t.versionNo,
    trainerSigned: !!t.trainer, traineeSigned: !!t.trainee,
  };
}

/** The sign-off warning. The evaluator can still sign; the acknowledgement is kept with the sign-off. */
export function trainingWarningText(firstName: string, t: Pick<TrainingAtSignoff, "stateText">): string {
  return `${firstName}'s training checklist for this method isn't complete (${t.stateText}). You can still sign the initial competency. Your acknowledgement is kept with the sign-off.`;
}

/** The words the evaluator ticks. */
export function trainingAcknowledgementText(firstName: string): string {
  return `I have seen that ${firstName}'s training checklist for this method isn't complete, and I am signing off the initial competency anyway.`;
}

/** What each signer states, above their name and password. */
export function trainingSignStatement(role: TrainingSignRole, traineeFirstName: string, methodName: string): string {
  return role === "trainer"
    ? `I trained ${traineeFirstName} on each item of this checklist for ${methodName}, on the dates shown.`
    : `I was trained on each item of this checklist for ${methodName}, on the dates shown.`;
}
