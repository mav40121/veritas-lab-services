// scripts/render-employee-due-email.mts
//
// Prints, as JSON, what the B16c job would email each person in one lab on one day (server/competencyEmployeeDueEmails.ts
// planEmployeeDueEmails): address, subject, text and HTML. Sends nothing and logs nothing. For the browser receipt
// (scripts/verify-competency-employee-due-emails-ui.mjs), which screenshots the HTML. Point DB_PATH at a scratch database only.
// Run: DB_PATH=<scratch db> npx tsx scripts/render-employee-due-email.mts <labId> <YYYY-MM-DD>
const [labArg, day] = process.argv.slice(2);
if (!process.env.DB_PATH || !labArg || !/^\d{4}-\d{2}-\d{2}$/.test(String(day))) {
  console.error("Usage: DB_PATH=<scratch db> npx tsx scripts/render-employee-due-email.mts <labId> <YYYY-MM-DD>");
  process.exit(2);
}
const { db } = await import("../server/db");
const { planEmployeeDueEmails } = await import("../server/competencyEmployeeDueEmails");
const out = planEmployeeDueEmails((db as any).$client, Number(labArg), String(day));
console.log(JSON.stringify({ today: out.today, settings: out.settings, noSignIn: out.noSignIn.length, plans: out.plans.map((p) => ({ to: p.email, send: p.send, subject: p.subject, text: p.text, html: p.html })) }));
process.exit(0);
