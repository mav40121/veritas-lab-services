// shared/studyChangeHistoryText.ts
//
// The words above a VeritaCheck study's change history (server/studyChangeHistory.ts), the same on the PDF (and so the Word
// copy), the Excel report and the study page. B33 (2026-12-07): each save before signing is one entry with its changes under it.

export interface HistoryChange { what: string; before: string; after: string }

export function changeHistoryIntro(signed: boolean, where: "report" | "page" = "report"): string {
  const base = "Every recorded change to this study, oldest first: who, when, what changed, and the value before and after where the record holds them. Each save before signing is one entry, with each field and data point it changed listed under it.";
  if (signed) return `${base} This study is signed: the history runs to the signature, and lists any later amendment.`;
  return `${base} This study is not signed: the history runs to the time this ${where === "report" ? "report was printed" : "page was opened"}.`;
}
