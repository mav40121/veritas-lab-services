// scripts/capture-ecfr-clia-fixtures.mts
//
// B25: one live run against the eCFR API (three documented Versioner calls, server/ecfrCliaFetch.ts), saving each raw answer as a
// test fixture in tests/fixtures/ecfr. Run by hand only, to refresh the fixtures; CI never runs it and no test calls ecfr.gov.
// The saved text is US government text (public domain).
// Run: npx tsx scripts/capture-ecfr-clia-fixtures.mts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchEcfrSubpartI, type FetchLike } from "../server/ecfrCliaFetch";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "tests", "fixtures", "ecfr");

const nameFor = (url: string): string => {
  if (url.includes("/titles.json")) return "titles.json";
  if (url.includes("/versions/")) return "versions-title-42-part-493-subpart-I.json";
  if (url.includes("/full/")) return "full-title-42-part-493-subpart-I.xml";
  throw new Error(`unexpected URL ${url}`);
};

const saved: Array<{ url: string; file: string; status: number; bytes: number }> = [];
const recording: FetchLike = async (url, init) => {
  const r = await fetch(url, init as any);
  const body = await r.text();
  const file = nameFor(url);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, file), body, "utf8");
  saved.push({ url, file, status: r.status, bytes: Buffer.byteLength(body, "utf8") });
  return { ok: r.ok, status: r.status, text: async () => body };
};

try {
  const raw = await fetchEcfrSubpartI(recording);
  fs.writeFileSync(path.join(OUT, "capture.json"), JSON.stringify({ capturedAt: new Date().toISOString(), asOf: raw.asOf, calls: saved }, null, 2) + "\n", "utf8");
  console.log(`captured eCFR as of ${raw.asOf}`);
} finally {
  for (const s of saved) console.log(`${s.status}  ${s.bytes} bytes  ${s.file}  <- ${s.url}`);
}
