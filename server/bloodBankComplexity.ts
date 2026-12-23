// Blood bank compatibility tests (ABO, Rh, antibody screen and identification, crossmatch, DAT/IAT, phenotyping, immediate spin) are
// HIGH complexity in a transfusion service (42 CFR 493.17). Before 2026-05-22 fdaInstrumentData classed them MODERATE, and a startup
// backfill in db.ts has bumped veritamap_instrument_tests ever since.
//
// It bumped ONLY the instrument rows. A map's compliance rows (veritamap_tests) written MODERATE kept MODERATE, so every deploy that
// ran the backfill re-created a complexity divergence for the nightly VeritaMap consistency check (labs 43/44 in Oct 2026; demo lab 24
// map 194 on 12/19, 12/22 and 12/23/2026). This moves both tables together, with the same pattern and specialty limits, so they
// cannot drift apart. Idempotent: it touches only rows that are MODERATE now.
export const BB_COMPAT_SPECIALTY = "(specialty = 'Blood Bank' OR specialty = 'Immunohematology')";

export const BB_COMPAT_ANALYTE = (
  // ABO (Group, grouping, tube, forward, reverse, compatibility, /Rh typing)
  "(LOWER(analyte) LIKE 'abo%' OR LOWER(analyte) LIKE '%/rh typing%' OR " +
  // Rh (Type, typing, tube, phenotype)
  "LOWER(analyte) LIKE 'rh %' OR LOWER(analyte) LIKE 'rh(%' OR LOWER(analyte) = 'rh type' OR LOWER(analyte) LIKE 'rh typ%' OR LOWER(analyte) LIKE 'rh phenotyp%' OR " +
  // Antibody (screen, screening, identification)
  "LOWER(analyte) LIKE 'antibody screen%' OR LOWER(analyte) LIKE 'antibody identif%' OR " +
  // Crossmatch (any variant)
  "LOWER(analyte) LIKE '%crossmatch%' OR LOWER(analyte) LIKE '%xm%' OR " +
  // DAT and Direct Antiglobulin variants
  "LOWER(analyte) LIKE 'dat%' OR LOWER(analyte) LIKE 'direct antiglobulin%' OR LOWER(analyte) LIKE 'indirect antiglobulin%' OR " +
  // Phenotyping (Rh, Kell, Duffy, Kidd, MNS)
  "LOWER(analyte) LIKE 'phenotyping%' OR " +
  // Immediate spin crossmatch
  "LOWER(analyte) LIKE 'immediate spin%')"
);

/** Bump MODERATE blood bank compatibility instrument rows to HIGH, then the map rows they back. Returns how many rows each table changed. */
export function alignBloodBankCompatibilityComplexity(sqlite: any): { instrumentTests: number; mapTests: number } {
  const where = `complexity = 'MODERATE' AND ${BB_COMPAT_SPECIALTY} AND ${BB_COMPAT_ANALYTE}`;
  // A map row moves only to match an active instrument row for the same analyte on its map that is HIGH (what the nightly check and
  // resync-complexity compare), so a row the lab entered with no analyzer behind it keeps the complexity the lab stated.
  const backedByHigh = `EXISTS (SELECT 1 FROM veritamap_instrument_tests i WHERE i.map_id = veritamap_tests.map_id
    AND lower(i.analyte) = lower(veritamap_tests.analyte) AND i.active = 1 AND i.complexity = 'HIGH')`;
  const run = sqlite.transaction(() => ({
    instrumentTests: sqlite.prepare(`UPDATE veritamap_instrument_tests SET complexity = 'HIGH' WHERE ${where}`).run().changes as number,
    mapTests: sqlite.prepare(`UPDATE veritamap_tests SET complexity = 'HIGH', updated_at = ? WHERE ${where} AND ${backedByHigh}`).run(new Date().toISOString()).changes as number,
  }));
  return run();
}
