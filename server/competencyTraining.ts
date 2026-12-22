// server/competencyTraining.ts
//
// B16a: an item-by-item training checklist for each method, signed by the trainer and the trainee (shared/competencyTraining.ts has
// the states and the words). Before, training was recorded per person and by department, and nothing listed what a person was
// trained on for one method with both people signing.
//
//   Checklist  A VeritaComp editor writes a method's checklist as ordered items, on the method page. A method is an analyzer or the
//              lab's method group (competency_instrument_groups), as everywhere in VeritaComp. Saving makes a new version
//              (competency_training_checklist_versions / _items, VeritaMaintain's equipment_checklist_versions pattern): an old version
//              is never changed, so a training already under way keeps the version it started on.
//   Training   competency_trainings, one per person per method, on the version current when its first item was marked. Each item is
//              marked done with the date and who trained (competency_training_item_marks), by a VeritaComp editor, over as many days
//              as it takes. Marks can be changed or cleared until someone signs.
//   Signatures With every item done, the trainer and the trainee each sign as themselves through verifySigner (purposes
//              competency_training_trainer and competency_training_trainee), the signer being the session's own roster row
//              (server/ownRoster.ts), never a name from a list. The trainer is someone the method's evaluator rule allows for its
//              complexity (shared/competencySignoff.ts, qualification only); nobody signs as trainer on their own training. The trainee
//              signs on their own login, a Staff login included, on their person page.
//   Show       The person view carries each method's training (methodTrainingForPerson); the initial sign-off warns when it isn't
//              complete (routes.ts, the method sign route), and the acknowledgement is kept with the sign-off.
// Every change writes VeritaComp's audit row. View-only seats, Veritas support and Staff logins (except the trainee's own signature)
// are refused for writes; another lab's analyzer, person or item is 404.
import { methodInLab } from "./competencyMethodDocuments";
import { staffOwnScope } from "./competencySelfEntry";
import { ownStaffIdInLab, signedAtText } from "./competencySignatures";
import { verifySigner, signedWithValues } from "./eSignature";
import { labTimeZoneById, labToday } from "./dateLocal";
import { logAudit } from "./audit";
import { db } from "./db";
import { detectPhi } from "@shared/phiPatterns";
import {
  cleanChecklistItems, trainingStateOf, trainingStateText, TRAINING_NOTE_MAX,
  type MethodTraining, type TrainingItem, type TrainingSignature, type TrainingSignRole,
} from "@shared/competencyTraining";
import type { SignerOption } from "@shared/competencySignoff";

type Method = { leadId: number; memberIds: number[]; name: string; groupMembers: Array<{ id: number; name: string }> | null };

/** Every analyzer a stored row covers: its lead analyzer and the list it was written for. */
const idsOf = (row: { instrument_id: number; instrument_ids?: string | null }): number[] => {
  const out = new Set<number>([Number(row.instrument_id)]);
  for (const p of String(row.instrument_ids || "").split(",")) { const n = Number(p); if (Number.isInteger(n) && n > 0) out.add(n); }
  return Array.from(out);
};
const coversAny = (row: any, members: Set<number>) => idsOf(row).some((id) => members.has(id));

/** The checklist versions that cover a method (any of its analyzers), newest first. */
export function checklistVersionsFor(sqlite: any, labId: number, memberIds: number[]): any[] {
  const members = new Set(memberIds.map(Number));
  return (sqlite.prepare("SELECT * FROM competency_training_checklist_versions WHERE lab_id = ? ORDER BY id DESC").all(labId) as any[])
    .filter((r) => coversAny(r, members));
}

const itemsOf = (sqlite: any, labId: number, versionId: number) =>
  sqlite.prepare("SELECT id, position, item_text FROM competency_training_checklist_items WHERE lab_id = ? AND version_id = ? ORDER BY position, id").all(labId, versionId) as any[];

/** A person's training on a method (any of its analyzers), or null when it hasn't started. */
export function trainingRowFor(sqlite: any, labId: number, empId: number, memberIds: number[]): any | null {
  const members = new Set(memberIds.map(Number));
  return (sqlite.prepare("SELECT * FROM competency_trainings WHERE lab_id = ? AND staff_employee_id = ? ORDER BY id DESC").all(labId, empId) as any[])
    .find((r) => coversAny(r, members)) || null;
}

const signatureOf = (row: any, role: TrainingSignRole, tz: string): TrainingSignature | null => {
  const at = row?.[`${role}_signed_at`];
  if (!at) return null;
  return {
    name: String(row[`${role}_name`] || ""), role: role === "trainer" ? row.trainer_role || null : null, typedName: String(row[`${role}_typed_name`] || ""),
    signedAt: String(at), signedAtText: signedAtText(at, tz), signedWith: row[`${role}_signed_with`] || null, provider: row[`${role}_signed_with_provider`] || null,
  };
};

/**
 * One person's training on each method, for the person view. Returns a reader by method (its analyzers' ids) and who may sign as
 * trainer there. Read once per person: a lab with no checklist costs one query.
 */
export function methodTrainingForPerson(sqlite: any, labId: number, empId: number): (memberIds: number[], trainerIds: number[]) => MethodTraining {
  const empty = (trainerIds: number[]): MethodTraining => ({
    state: "no_checklist", trainingId: null, versionNo: null, currentVersionNo: null, done: 0, total: 0, items: [],
    trainer: null, trainee: null, startedAt: null, completedAt: null, trainerIds,
  });
  let versions: any[] = [];
  try { versions = sqlite.prepare("SELECT * FROM competency_training_checklist_versions WHERE lab_id = ? ORDER BY id DESC").all(labId) as any[]; } catch { versions = []; }
  if (!versions.length) return (_m, trainerIds) => empty(trainerIds);
  const trainings = sqlite.prepare("SELECT * FROM competency_trainings WHERE lab_id = ? AND staff_employee_id = ? ORDER BY id DESC").all(labId, empId) as any[];
  const tz = labTimeZoneById(sqlite, labId);
  const marksStmt = sqlite.prepare("SELECT * FROM competency_training_item_marks WHERE lab_id = ? AND training_id = ?");
  return (memberIds: number[], trainerIds: number[]) => {
    const members = new Set(memberIds.map(Number));
    const mine = versions.filter((v) => coversAny(v, members));
    const row = trainings.find((r) => coversAny(r, members)) || null;
    if (!mine.length && !row) return empty(trainerIds);
    const current = mine[0] || null;
    const version = row ? (versions.find((v) => v.id === row.version_id) || null) : current;
    const marks = new Map<number, any>(row ? (marksStmt.all(labId, row.id) as any[]).map((m) => [Number(m.item_id), m]) : []);
    const items: TrainingItem[] = version ? itemsOf(sqlite, labId, version.id).map((it) => {
      const m = marks.get(Number(it.id));
      return {
        itemId: Number(it.id), position: Number(it.position), text: String(it.item_text || ""),
        doneOn: m?.done_on || null, trainerStaffEmployeeId: m?.trainer_staff_employee_id ?? null, trainerName: m?.trainer_name || null,
      };
    }) : [];
    const done = items.filter((i) => i.doneOn).length;
    const trainer = signatureOf(row, "trainer", tz), trainee = signatureOf(row, "trainee", tz);
    return {
      state: trainingStateOf({ hasChecklist: !!current, started: !!row, done, total: items.length, trainerSigned: !!trainer, traineeSigned: !!trainee }),
      trainingId: row ? Number(row.id) : null,
      versionNo: version ? Number(version.version_no) : null,
      currentVersionNo: current ? Number(current.version_no) : null,
      done, total: items.length, items, trainer, trainee,
      startedAt: row?.started_at || null, completedAt: row?.completed_at || null,
      trainerIds,
    };
  };
}

const userName = (sqlite: any, userId: number): string => {
  const u = sqlite.prepare("SELECT name, email FROM users WHERE id = ?").get(userId) as any;
  return u ? (String(u.name || "").trim() || u.email || `user ${userId}`) : `user ${userId}`;
};
const rosterPerson = (sqlite: any, labId: number, id: number) => sqlite.prepare(
  "SELECT id, first_name, last_name, title FROM staff_employees WHERE id = ? AND tier2_lab_id = ? AND status = 'active'"
).get(id, labId) as any;
const personName = (r: any) => `${r?.first_name || ""} ${r?.last_name || ""}`.trim();

// ── Routes ───────────────────────────────────────────────────────────────────

export function registerCompetencyTrainingRoutes(app: any, deps: {
  authMiddleware: any; requireWriteAccess: any; requireModuleEdit: (module: string) => any;
  hasCompetencyAccess: (user: any, lab?: any) => boolean; hasModuleEditAccess: (labId: number, userId: number, module: string) => boolean;
  /** The person view (routes.ts assembleEmployeeCompetencyView): the person's methods, each with its complexity, department and training. */
  employeeView: (sqlite: any, labId: number, empId: number) => any | null;
  /** Who may evaluate this method for this person (shared/competencySignoff.ts methodSignerOptions over the lab's roster roles). */
  /** mixed: a high method that also runs moderate tests (the view's observerKind "mixed"; shared/competencySignoff.ts). */
  trainerOptions: (sqlite: any, labId: number, empId: number, complexity: string, department: string | null, mixed: boolean) => SignerOption[];
}) {
  const labScopeMiddleware = app.locals?.labScopeMiddleware;
  if (!labScopeMiddleware) throw new Error("registerCompetencyTrainingRoutes: labScopeMiddleware not registered");
  const { authMiddleware, requireWriteAccess, requireModuleEdit, hasCompetencyAccess, hasModuleEditAccess } = deps;
  const sqlite = () => (db as any).$client;
  const gate = (req: any, res: any, next: any) => {
    if (!hasCompetencyAccess(req.user, req.scope?.lab)) return res.status(403).json({ error: "VeritaComp™ subscription required" });
    next();
  };
  // A Staff login reads the checklist through its own training on the person page, not the method's checklist here.
  const notForStaffLogin = (req: any, res: any, next: any) =>
    (staffOwnScope(sqlite(), req.userId, req.scope.labId) ? res.status(403).json({ error: "A staff login can only open their own competency record.", code: "STAFF_OWN_ONLY" }) : next());
  const methodFrom = (req: any, res: any): Method | null => {
    const id = Number(req.params.instrumentId);
    const m = Number.isInteger(id) && id > 0 ? methodInLab(sqlite(), req.scope.labId, id) : null;
    if (!m) res.status(404).json({ error: "That method isn't on this lab's map." });
    return m;
  };

  const checklistPayload = (labId: number, userId: number, method: Method) => {
    const db0 = sqlite();
    const versions = checklistVersionsFor(db0, labId, method.memberIds);
    const current = versions[0] || null;
    const trainings = (db0.prepare("SELECT id, version_id, instrument_id, instrument_ids, trainer_signed_at, trainee_signed_at FROM competency_trainings WHERE lab_id = ?").all(labId) as any[])
      .filter((r) => coversAny(r, new Set(method.memberIds)));
    const countOn = (versionId: number) => trainings.filter((t) => t.version_id === versionId).length;
    return {
      method: { id: method.leadId, name: method.name, groupMembers: method.groupMembers },
      current: current ? {
        versionId: Number(current.id), versionNo: Number(current.version_no), changeNote: current.change_note || null,
        createdByName: current.created_by_name || null, createdAt: current.created_at,
        items: itemsOf(db0, labId, current.id).map((it) => ({ id: Number(it.id), position: Number(it.position), text: String(it.item_text) })),
      } : null,
      versions: versions.map((v) => ({
        versionNo: Number(v.version_no), createdAt: v.created_at, createdByName: v.created_by_name || null, changeNote: v.change_note || null,
        itemCount: Number((db0.prepare("SELECT COUNT(*) AS n FROM competency_training_checklist_items WHERE lab_id = ? AND version_id = ?").get(labId, v.id) as any).n),
        trainings: countOn(Number(v.id)),
      })),
      // How many people are in training or trained on this method, by state. Counts, no names.
      trainings: {
        total: trainings.length,
        complete: trainings.filter((t) => t.trainer_signed_at && t.trainee_signed_at).length,
        onOlderVersion: current ? trainings.filter((t) => t.version_id !== current.id).length : 0,
      },
      canEdit: hasModuleEditAccess(labId, userId, "veritacomp"),
    };
  };

  // The method's training checklist, its versions, and how many trainings use each.
  app.get("/api/labs/:labId/competency/methods/:instrumentId/training-checklist", authMiddleware, labScopeMiddleware, gate, notForStaffLogin, (req: any, res: any) => {
    const method = methodFrom(req, res);
    if (!method) return;
    res.json(checklistPayload(req.scope.labId, req.userId, method));
  });

  // Save the checklist: a new version. Body: { items: string[], changeNote? }. Trainings already started keep their version.
  app.put("/api/labs/:labId/competency/methods/:instrumentId/training-checklist", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritacomp"), gate, (req: any, res: any) => {
    const method = methodFrom(req, res);
    if (!method) return;
    const labId = req.scope.labId;
    const db0 = sqlite();
    const cleaned = cleanChecklistItems(req.body?.items);
    if ("error" in cleaned) return res.status(400).json({ error: cleaned.error, code: "CHECKLIST_INVALID" });
    const changeNote = String(req.body?.changeNote ?? "").replace(/\s+/g, " ").trim().slice(0, TRAINING_NOTE_MAX) || null;
    const phi = detectPhi(`${cleaned.items.join("\n")}\n${changeNote || ""}`);
    if (phi.length) return res.status(400).json({ error: "That looks like patient information. Write the checklist without it.", code: "PHI_REFUSED", matched: phi });
    const versions = checklistVersionsFor(db0, labId, method.memberIds);
    const current = versions[0] || null;
    const before = current ? itemsOf(db0, labId, current.id).map((it) => String(it.item_text)) : [];
    if (current && before.length === cleaned.items.length && before.every((t, i) => t === cleaned.items[i])) {
      return res.status(409).json({ error: `The checklist for ${method.name} is already version ${current.version_no} with these items.`, code: "CHECKLIST_UNCHANGED" });
    }
    const versionNo = versions.reduce((m, v) => Math.max(m, Number(v.version_no) || 0), 0) + 1;
    const name = userName(db0, req.userId);
    db0.transaction(() => {
      const r = db0.prepare(
        "INSERT INTO competency_training_checklist_versions (lab_id, instrument_id, instrument_ids, version_no, change_note, created_by_user_id, created_by_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).run(labId, method.leadId, method.memberIds.join(","), versionNo, changeNote, req.userId, name, new Date().toISOString());
      const versionId = Number(r.lastInsertRowid);
      const ins = db0.prepare("INSERT INTO competency_training_checklist_items (lab_id, version_id, position, item_text) VALUES (?, ?, ?, ?)");
      cleaned.items.forEach((text, i) => ins.run(labId, versionId, i + 1, text));
    })();
    logAudit({
      userId: req.userId, ownerUserId: req.ownerUserId ?? req.userId, module: "veritacomp", action: current ? "update" : "create",
      entityType: "competency_training_checklist", entityId: String(method.leadId),
      entityLabel: `Training checklist for ${method.name}, version ${versionNo}`,
      before: current ? { version_no: Number(current.version_no), items: before } : null,
      after: { version_no: versionNo, items: cleaned.items, change_note: changeNote, analyzers: method.memberIds },
      ipAddress: req.ip,
    });
    res.status(201).json(checklistPayload(labId, req.userId, method));
  });

  // Who can be named as having trained a person on an item: the lab's active roster. Editors only (it lists names).
  app.get("/api/labs/:labId/competency/training-people", authMiddleware, labScopeMiddleware, gate, requireModuleEdit("veritacomp"), (req: any, res: any) => {
    const rows = sqlite().prepare(
      "SELECT id, first_name, last_name, title FROM staff_employees WHERE tier2_lab_id = ? AND status = 'active' ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE"
    ).all(req.scope.labId) as any[];
    res.json({ people: rows.map((r) => ({ id: Number(r.id), name: personName(r), title: r.title || null })) });
  });

  // The person, the method, and the method's state on the person's record; or a 404 already sent.
  const personMethod = (req: any, res: any): { view: any; method: Method; ts: any; empId: number } | null => {
    const empId = Number(req.params.employeeId);
    if (!Number.isInteger(empId) || empId <= 0) { res.status(404).json({ error: "Employee not found" }); return null; }
    const method = methodFrom(req, res);
    if (!method) return null;
    const view = deps.employeeView(sqlite(), req.scope.labId, empId);
    if (!view) { res.status(404).json({ error: "Employee not found" }); return null; }
    const ts = (view.testSystems || []).find((t: any) => t.instrumentId === method.leadId);
    if (!ts) { res.status(404).json({ error: `${method.name} isn't assigned to ${view.employee.name} in VeritaStaff™.` }); return null; }
    return { view, method, ts, empId };
  };
  const freshTraining = (labId: number, empId: number, method: Method, trainerIds: number[]) =>
    methodTrainingForPerson(sqlite(), labId, empId)(method.memberIds, trainerIds);
  const firstOf = (name: string) => String(name || "").split(" ")[0] || name;

  // Mark one item done: { doneOn, trainerStaffEmployeeId }. The first mark starts the training on the checklist's current version.
  app.post("/api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/training/items/:itemId", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritacomp"), gate, (req: any, res: any) => {
    const pm = personMethod(req, res);
    if (!pm) return;
    const { view, method, ts, empId } = pm;
    const labId = req.scope.labId;
    const db0 = sqlite();
    const itemId = Number(req.params.itemId);
    const item = Number.isInteger(itemId) && itemId > 0
      ? db0.prepare("SELECT i.id, i.version_id, i.position, i.item_text FROM competency_training_checklist_items i WHERE i.id = ? AND i.lab_id = ?").get(itemId, labId) as any
      : null;
    if (!item) return res.status(404).json({ error: "That checklist item isn't in this lab." });
    const row = trainingRowFor(db0, labId, empId, method.memberIds);
    const current = checklistVersionsFor(db0, labId, method.memberIds)[0] || null;
    const versionId = row ? Number(row.version_id) : current ? Number(current.id) : null;
    if (versionId == null) return res.status(409).json({ error: `${method.name} has no training checklist yet. Write one on the method page first.`, code: "NO_CHECKLIST" });
    if (Number(item.version_id) !== versionId) {
      return res.status(409).json({ error: "That item isn't on the checklist this training uses. Reload the page and mark it again.", code: "CHECKLIST_CHANGED" });
    }
    if (row && (row.trainer_signed_at || row.trainee_signed_at)) {
      return res.status(409).json({ error: "This training is signed, so its items can't change.", code: "TRAINING_SIGNED" });
    }
    const today = labToday(labTimeZoneById(db0, labId));
    const doneOn = String(req.body?.doneOn ?? "").trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(doneOn) || Number.isNaN(Date.parse(`${doneOn}T00:00:00Z`))) return res.status(400).json({ error: "Enter the date the item was done.", code: "DATE_REQUIRED" });
    if (doneOn > today) return res.status(400).json({ error: "The date done can't be in the future.", code: "DATE_FUTURE" });
    const trainerId = Number(req.body?.trainerStaffEmployeeId);
    const trainer = Number.isInteger(trainerId) && trainerId > 0 ? rosterPerson(db0, labId, trainerId) : null;
    if (!trainer) return res.status(400).json({ error: "Choose who trained, from this lab's VeritaStaff™ roster.", code: "TRAINER_REQUIRED" });
    if (Number(trainer.id) === empId) return res.status(400).json({ error: `${view.employee.name} can't be named as their own trainer.`, code: "OWN_TRAINER" });
    const now = new Date().toISOString();
    let trainingId = row ? Number(row.id) : 0;
    let previous: any = null;
    db0.transaction(() => {
      if (!trainingId) {
        const r = db0.prepare(
          "INSERT INTO competency_trainings (lab_id, staff_employee_id, instrument_id, instrument_ids, version_id, started_at, started_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).run(labId, empId, method.leadId, method.memberIds.join(","), versionId, now, req.userId);
        trainingId = Number(r.lastInsertRowid);
      }
      previous = db0.prepare("SELECT * FROM competency_training_item_marks WHERE training_id = ? AND item_id = ?").get(trainingId, itemId) || null;
      if (previous) {
        db0.prepare("UPDATE competency_training_item_marks SET done_on = ?, trainer_staff_employee_id = ?, trainer_name = ?, marked_by_user_id = ?, marked_at = ? WHERE id = ?")
          .run(doneOn, trainer.id, personName(trainer), req.userId, now, previous.id);
      } else {
        db0.prepare(
          "INSERT INTO competency_training_item_marks (lab_id, training_id, item_id, done_on, trainer_staff_employee_id, trainer_name, marked_by_user_id, marked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        ).run(labId, trainingId, itemId, doneOn, trainer.id, personName(trainer), req.userId, now);
      }
    })();
    const version = db0.prepare("SELECT version_no FROM competency_training_checklist_versions WHERE id = ?").get(versionId) as any;
    logAudit({
      userId: req.userId, ownerUserId: req.ownerUserId ?? req.userId, module: "veritacomp", action: row ? "update" : "create",
      entityType: "competency_training", entityId: String(trainingId),
      entityLabel: `${view.employee.name} / ${method.name} training: item ${item.position} done ${doneOn}, trained by ${personName(trainer)}`,
      before: { item_id: itemId, done_on: previous?.done_on ?? null, trainer: previous?.trainer_name ?? null, ...(row ? {} : { training: null }) },
      after: { item_id: itemId, item: item.item_text, done_on: doneOn, trainer: personName(trainer), trainer_staff_employee_id: Number(trainer.id), version_no: Number(version?.version_no) || null, started: !row },
      ipAddress: req.ip,
    });
    res.json({ training: freshTraining(labId, empId, method, ts.training?.trainerIds || []) });
  });

  // Clear an item's mark (a mistake), before anyone has signed.
  app.delete("/api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/training/items/:itemId", authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritacomp"), gate, (req: any, res: any) => {
    const pm = personMethod(req, res);
    if (!pm) return;
    const { view, method, ts, empId } = pm;
    const labId = req.scope.labId;
    const db0 = sqlite();
    const itemId = Number(req.params.itemId);
    const row = trainingRowFor(db0, labId, empId, method.memberIds);
    const mark = row && Number.isInteger(itemId) ? db0.prepare("SELECT * FROM competency_training_item_marks WHERE lab_id = ? AND training_id = ? AND item_id = ?").get(labId, row.id, itemId) as any : null;
    if (!mark) return res.status(404).json({ error: "That item isn't marked done on this training." });
    if (row.trainer_signed_at || row.trainee_signed_at) return res.status(409).json({ error: "This training is signed, so its items can't change.", code: "TRAINING_SIGNED" });
    const item = db0.prepare("SELECT position, item_text FROM competency_training_checklist_items WHERE id = ?").get(itemId) as any;
    db0.prepare("DELETE FROM competency_training_item_marks WHERE id = ? AND lab_id = ?").run(mark.id, labId);
    logAudit({
      userId: req.userId, ownerUserId: req.ownerUserId ?? req.userId, module: "veritacomp", action: "update",
      entityType: "competency_training", entityId: String(row.id),
      entityLabel: `${view.employee.name} / ${method.name} training: item ${item?.position ?? itemId} cleared`,
      before: { item_id: itemId, item: item?.item_text ?? null, done_on: mark.done_on, trainer: mark.trainer_name },
      after: { item_id: itemId, done_on: null, trainer: null },
      ipAddress: req.ip,
    });
    res.json({ training: freshTraining(labId, empId, method, ts.training?.trainerIds || []) });
  });

  // Sign: { role: "trainer" | "trainee", typedName, password | ssoProof }. Each signs as themselves, once every item is done.
  app.post("/api/labs/:labId/competency/employee/:employeeId/test-system/:instrumentId/training/sign", authMiddleware, labScopeMiddleware, requireWriteAccess, gate, async (req: any, res: any) => {
    const role: TrainingSignRole | null = req.body?.role === "trainer" ? "trainer" : req.body?.role === "trainee" ? "trainee" : null;
    if (!role) return res.status(400).json({ error: "Say whether you are signing as the trainer or the trainee.", code: "ROLE_REQUIRED" });
    const labId = req.scope.labId;
    const db0 = sqlite();
    // A Staff login works on its own record only: it signs as the trainee on its own training.
    const own = staffOwnScope(db0, req.userId, labId);
    if (own && own.employeeId !== Number(req.params.employeeId)) {
      return res.status(403).json({ error: "A staff login can only open their own records.", code: "STAFF_OWN_ONLY" });
    }
    const pm = personMethod(req, res);
    if (!pm) return;
    const { view, method, ts, empId } = pm;
    const row = trainingRowFor(db0, labId, empId, method.memberIds);
    const t: MethodTraining | undefined = ts.training;
    if (!row || !t || t.total === 0 || t.done < t.total) {
      return res.status(409).json({ error: `Every item on the training checklist is marked done before it is signed${t && t.total ? ` (${t.done} of ${t.total} done)` : ""}.`, code: "TRAINING_INCOMPLETE" });
    }
    const ownId = ownStaffIdInLab(db0, req.userId, labId);
    if (!ownId) return res.status(403).json({ error: "Your sign-in isn't linked to a person in VeritaStaff™ in this lab, so it can't sign. Ask your lab owner to link it (VeritaStaff™, Link to existing entry).", code: "NOT_ON_ROSTER" });
    let signerName = "", signerRole: string | null = null;
    if (role === "trainer") {
      if (ownId === empId) return res.status(403).json({ error: "Nobody signs as trainer on their own training.", code: "OWN_TRAINING" });
      if (row.trainer_signed_at) return res.status(409).json({ error: `The trainer already signed, ${row.trainer_name}.`, code: "ALREADY_SIGNED" });
      const opt = deps.trainerOptions(db0, labId, empId, ts.complexity, ts.department ?? null, ts.observerKind === "mixed").find((o) => o.staffEmployeeId === ownId);
      if (!opt || !opt.eligible) {
        return res.status(403).json({
          error: `You can't sign as trainer for ${method.name}: ${opt?.reason ? `${opt.reason}` : "your VeritaStaff™ record has no laboratory director, technical consultant, technical supervisor or general supervisor role"}. The trainer signs with the role that may evaluate this method.`,
          code: "NOT_A_TRAINER",
        });
      }
      signerName = opt.name; signerRole = opt.role;
    } else {
      if (ownId !== empId) return res.status(403).json({ error: `Only ${view.employee.name} signs as the trainee, on their own login.`, code: "NOT_THE_TRAINEE" });
      if (row.trainee_signed_at) return res.status(409).json({ error: "You already signed this training.", code: "ALREADY_SIGNED" });
      signerName = view.employee.name;
    }
    // The signature itself, last, once everything else is in order (a refusal above never touches the password count).
    const verdict = await verifySigner(db0, req.userId, {
      typedName: req.body?.typedName, password: req.body?.password, ssoProof: req.body?.ssoProof,
      purpose: role === "trainer" ? "competency_training_trainer" : "competency_training_trainee",
    }, { ip: req.ip });
    if (!verdict.ok) return res.status(verdict.status).json(verdict.body);
    const [signedWith, provider] = signedWithValues(verdict.signedWith);
    const now = new Date().toISOString();
    const typedName = String(req.body?.typedName || "").trim().slice(0, 200);
    const wrote = db0.transaction(() => {
      const r = role === "trainer"
        ? db0.prepare(
          `UPDATE competency_trainings SET trainer_staff_employee_id = ?, trainer_name = ?, trainer_role = ?, trainer_typed_name = ?, trainer_user_id = ?,
             trainer_signed_with = ?, trainer_signed_with_provider = ?, trainer_signed_at = ? WHERE id = ? AND lab_id = ? AND trainer_signed_at IS NULL`
        ).run(ownId, signerName, signerRole, typedName, req.userId, signedWith, provider, now, row.id, labId)
        : db0.prepare(
          `UPDATE competency_trainings SET trainee_name = ?, trainee_typed_name = ?, trainee_user_id = ?, trainee_signed_with = ?, trainee_signed_with_provider = ?,
             trainee_signed_at = ? WHERE id = ? AND lab_id = ? AND trainee_signed_at IS NULL`
        ).run(signerName, typedName, req.userId, signedWith, provider, now, row.id, labId);
      if (!r.changes) return false;
      db0.prepare("UPDATE competency_trainings SET completed_at = ? WHERE id = ? AND completed_at IS NULL AND trainer_signed_at IS NOT NULL AND trainee_signed_at IS NOT NULL").run(now, row.id);
      return true;
    })();
    if (!wrote) return res.status(409).json({ error: "This training was just signed by someone else. Reload the page.", code: "ALREADY_SIGNED" });
    const after = db0.prepare("SELECT completed_at FROM competency_trainings WHERE id = ?").get(row.id) as any;
    const how = signedWith === "sso" ? `${provider} sign-in` : "name and password";
    logAudit({
      userId: req.userId, ownerUserId: req.ownerUserId ?? req.userId, module: "veritacomp", action: "update",
      entityType: "competency_training", entityId: String(row.id),
      entityLabel: `${view.employee.name} / ${method.name} training signed by the ${role}, ${signerName}${signerRole ? `, ${signerRole}` : ""}, electronically (${how})`,
      before: { [`${role}_signed`]: false, state: t.state },
      after: {
        [`${role}_signed`]: true, role, signer: signerName, signer_staff_employee_id: ownId, signer_role: signerRole, typed_name: typedName,
        signed_with: signedWith, signed_with_provider: provider, signed_at: now, complete: !!after?.completed_at, items: t.total,
      },
      ipAddress: req.ip,
    });
    // A Staff login's own view carries no roster ids (routes.ts withoutSigners), so its answer doesn't either.
    const training = freshTraining(labId, empId, method, own ? [] : t.trainerIds || []);
    res.json({ training, message: `${role === "trainer" ? "Signed as trainer" : "Signed as trainee"} for ${firstOf(view.employee.name)} on ${method.name}. ${trainingStateText(training)}.` });
  });
}
