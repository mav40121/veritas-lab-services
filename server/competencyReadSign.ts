// server/competencyReadSign.ts
//
// B22 (owner decision 2026-12-02, option 1): who owes a VeritaDC document because it is linked to a method's competency
// (server/competencyMethodDocuments.ts). VeritaDC's read-and-sign rule (server/policyReadSign.ts) asks this when it meets a
// 'competency' rule, so the tracker, My sign-offs, the bell, the notice and the overdue email read it the way they read a group.
// Worked out when read, as every rule there is: a person assigned to the method later owes its documents at once, and someone taken
// off the method, or off the active roster, stops owing. Nobody's signature changes.
//
// A method is what VeritaComp shows as one: an analyzer, or a group the lab made (competency_instrument_groups). Its documents are the
// links on any of its analyzers, and its people are everyone active in this lab whom VeritaStaff assigns to any of its analyzers (the
// same assignment the person page lists test systems from).
import { loadInstrumentGroups } from "./competencyMethodClock";

export interface CompetencyAudience {
  /** document id -> roster ids of the people who hold a linked method's competency */
  people: Map<number, Set<number>>;
  /** "document:employee" -> when they first owed it: the later of the link and their assignment to the method, as ISO text */
  since: Map<string, string>;
  /** document id -> the names of the methods it is linked to, for labels */
  methods: Map<number, string[]>;
}

// SQLite's datetime('now') reads "YYYY-MM-DD HH:MM:SS" in UTC; the app's own stamps are ISO with Z. One form, so they compare.
const iso = (s: unknown): string => {
  const t = String(s ?? "");
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(t) ? `${t.replace(" ", "T")}Z` : t;
};

export function competencyAudience(sqlite: any, labId: number): CompetencyAudience {
  const out: CompetencyAudience = { people: new Map(), since: new Map(), methods: new Map() };
  let links: any[] = [];
  try {
    links = sqlite.prepare(
      `SELECT l.instrument_id, l.document_id, l.linked_at, i.instrument_name
         FROM competency_method_documents l
         JOIN veritamap_instruments i ON i.id = l.instrument_id
         JOIN veritamap_maps m ON m.id = i.map_id
        WHERE l.lab_id = ? AND m.lab_id = ? AND l.removed_at IS NULL
        ORDER BY l.id`
    ).all(labId, labId) as any[];
  } catch { return out; } // a database from before the table: nothing is linked
  if (!links.length) return out;
  const groups = loadInstrumentGroups(sqlite, labId);
  const byInstrument = new Map<number, Array<{ emp: number; at: string }>>();
  for (const a of sqlite.prepare(
    `SELECT j.employee_id, j.instrument_id, j.created_at FROM staff_employee_instruments j
       JOIN staff_employees e ON e.id = j.employee_id
       JOIN veritamap_instruments i ON i.id = j.instrument_id
       JOIN veritamap_maps m ON m.id = i.map_id
      WHERE m.lab_id = ? AND e.tier2_lab_id = ? AND e.status = 'active'`
  ).all(labId, labId) as any[]) {
    const list = byInstrument.get(a.instrument_id) ?? [];
    list.push({ emp: a.employee_id, at: iso(a.created_at) });
    byInstrument.set(a.instrument_id, list);
  }
  for (const l of links) {
    const g = groups.get(l.instrument_id);
    const members = g ? g.memberIds : [l.instrument_id];
    const name = String((g ? g.name : l.instrument_name) || "");
    const names = out.methods.get(l.document_id) ?? [];
    if (name && !names.includes(name)) names.push(name);
    out.methods.set(l.document_id, names);
    const people = out.people.get(l.document_id) ?? new Set<number>();
    out.people.set(l.document_id, people);
    const linkedAt = iso(l.linked_at);
    for (const id of members) {
      for (const a of byInstrument.get(id) ?? []) {
        people.add(a.emp);
        const key = `${l.document_id}:${a.emp}`;
        const from = a.at > linkedAt ? a.at : linkedAt;
        const was = out.since.get(key);
        if (!was || from < was) out.since.set(key, from);
      }
    }
  }
  for (const names of out.methods.values()) names.sort((a, b) => a.localeCompare(b));
  return out;
}
