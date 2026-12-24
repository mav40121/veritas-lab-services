// tests/integration/pricing-2027-checkout.test.ts
//
// The 2027 list (Michael 2026-12-23, option 1): from 2027-01-01 00:00 America/New_York new checkouts and seat add-ons use
// the 2027 Stripe prices; before it, the 2026 ones; existing subscriptions are never moved. Boots the REAL routes on a
// scratch DB with made-up people. Stripe's three calls the checkout makes (customers.retrieve, customers.create,
// checkout.sessions.create) are replaced in-process, and the key is the dummy one, so nothing reaches Stripe.
// The server's pricing clock is moved with PRICING_TEST_NOW (server/pricingClock.ts) to each side of the boundary:
//   1. POST /api/stripe/checkout: Clinic, Community and Hospital with seats take the 2026 base and seat IDs at Dec 31
//      23:59 ET and the 2027 ones at Jan 1 00:00 ET, one list per session (metadata.priceList); per study and VeritaCheck
//      Unlimited are the same on both sides
//   2. GET /api/pricing gives the list in force by the server clock and takes no `at`
//   3. GET /api/admin/pricing/in-force?at= (header secret only, read-only): the list and checkout IDs at a moment
//   4. POST /api/admin/qa-checkout with `at` resolves the same IDs, and without `at` follows the clock
//   5. the seat-limit upsell (nextTier) quotes the next tier from the list in force
//   6. the 2026 IDs are still what PRICES and SEAT_PRICES_BY_TIER hold (existing subscriptions ride them)
// Run: npm run test:pricing-2027

import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  :: ${detail}`}`);
};

const BEFORE = "2026-12-31T23:59:00-05:00";
const AFTER = "2027-01-01T00:00:00-05:00";
const B26 = { waived: "price_1TaQXR5dn6rqLgIxJVoI5Hsz", community: "price_1TaQXR5dn6rqLgIxHnDQt7fU", hospital: "price_1TaQXR5dn6rqLgIx5XOqsLKU" };
const S26 = { waived: "price_1TaQXS5dn6rqLgIxLlLKs1Bv", community: "price_1TaQXS5dn6rqLgIx38gjkn6t", hospital: "price_1TaQXT5dn6rqLgIxxFWywFOy" };
const B27 = { waived: "price_1Upx8Y5dn6rqLgIx3iX4DOUW", community: "price_1Upx8Y5dn6rqLgIxGhlCllHO", hospital: "price_1Upx8Z5dn6rqLgIxE1xGxtb1" };
const S27 = { waived: "price_1Upx8Z5dn6rqLgIxoJGFeOtU", community: "price_1Upx8a5dn6rqLgIx1Qrw8F26", hospital: "price_1Upx8a5dn6rqLgIxTkgCj0C9" };

async function main() {
  if (process.env.STRIPE_SECRET_KEY !== "sk_test_dummy") {
    console.error("Run through npm run test:pricing-2027 (STRIPE_SECRET_KEY=sk_test_dummy), so no request can reach a real Stripe account.");
    process.exit(1);
  }
  const { stripe, PRICES, SEAT_PRICES_BY_TIER } = await import("../../server/stripe");
  if (!stripe) { console.error("Stripe client missing"); process.exit(1); }
  const sessions: any[] = [];
  let stripeCallsOther = 0;
  (stripe.customers as any).retrieve = async (id: string) => ({ id });
  (stripe.customers as any).create = async () => ({ id: `cus_madeup_${sessions.length}` });
  (stripe.checkout.sessions as any).create = async (params: any) => { sessions.push(params); return { id: `cs_madeup_${sessions.length}`, url: "https://checkout.example.test/made-up" }; };
  (stripe.subscriptions as any).update = async () => { stripeCallsOther++; return {}; };
  (stripe.subscriptions as any).create = async () => { stripeCallsOther++; return {}; };

  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const sqlite = (db as any).$client;
  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const call = async (method: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const stamp = Date.now();
  const pw = `Pw-${Math.random().toString(36).slice(2, 10)}A1`;
  const register = async (tag: string) => {
    const email = `price27-${tag.toLowerCase()}-${stamp}@example.test`;
    const reg = await call("POST", "/api/auth/register", { email, password: pw, name: `Made-up ${tag}`, hipaa_acknowledged: true });
    const id = Number((sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email) as any)?.id);
    if (!reg.j.token) console.log(`register ${tag}: ${reg.s} ${reg.text.slice(0, 200)}`);
    return { email, id, token: reg.j.token as string };
  };
  const at = (moment: string | null) => { if (moment) process.env.PRICING_TEST_NOW = moment; else delete process.env.PRICING_TEST_NOW; };

  try {
    const BUYER = await register("Buyer");
    check("0. a made-up buyer signed up with a session", BUYER.id > 0 && !!BUYER.token);
    const auth = { Authorization: `Bearer ${BUYER.token}` };

    // 1. Checkout on each side
    for (const [side, moment, B, S, year] of [["before", BEFORE, B26, S26, "2026"], ["after", AFTER, B27, S27, "2027"]] as const) {
      at(moment);
      for (const k of ["waived", "community", "hospital"] as const) {
        const n = sessions.length;
        const r = await call("POST", "/api/stripe/checkout", { priceType: k, additionalSeats: 3 }, auth);
        const p = sessions[n];
        check(`1. ${side}: ${k} with 3 seats -> ${year} base and seat IDs, one list on the session`,
          r.s === 200 && !!p && p.line_items?.[0]?.price === B[k] && p.line_items?.[1]?.price === S[k] && p.line_items?.[1]?.quantity === 3 && p.metadata?.priceList === year,
          JSON.stringify({ s: r.s, j: r.j, items: p?.line_items, meta: p?.metadata }));
      }
      const n = sessions.length;
      await call("POST", "/api/stripe/checkout", { priceType: "perStudy" }, auth);
      await call("POST", "/api/stripe/checkout", { priceType: "veritacheck_only" }, auth);
      check(`1. ${side}: per study and VeritaCheck Unlimited keep their one price`,
        sessions[n]?.line_items?.[0]?.price === PRICES.perStudy && sessions[n + 1]?.line_items?.[0]?.price === PRICES.veritacheck_only,
        JSON.stringify(sessions.slice(n).map((s) => s.line_items)));
    }
    const lastMs = sessions.length;
    at("2026-12-31T23:59:59.999-05:00");
    await call("POST", "/api/stripe/checkout", { priceType: "hospital" }, auth);
    at("2027-01-01T05:00:00.000Z");
    await call("POST", "/api/stripe/checkout", { priceType: "hospital" }, auth);
    check("1. the last millisecond of 2026 ET is 2026, the first of 2027 is 2027", sessions[lastMs]?.line_items?.[0]?.price === B26.hospital && sessions[lastMs + 1]?.line_items?.[0]?.price === B27.hospital);
    check("1. no subscription was created or changed", stripeCallsOther === 0);

    // 2. Public list
    at(BEFORE);
    const p26 = await call("GET", "/api/pricing?at=2027-06-01T00:00:00Z", undefined);
    at(AFTER);
    const p27 = await call("GET", "/api/pricing", undefined);
    check("2. GET /api/pricing: 2026 list before (an `at` is ignored), 2027 list after",
      p26.s === 200 && p26.j.year === 2026 && p26.j.tiers?.waived?.annual === 999 && p27.s === 200 && p27.j.year === 2027 && p27.j.tiers?.hospital?.annual === 7495 && p27.j.tiers?.community?.addOnPerSeat === 550,
      JSON.stringify({ p26: p26.j?.year, p27: p27.j }));

    // 3. Admin read-only route
    at(BEFORE);
    const admin = { "x-admin-secret": process.env.ADMIN_SECRET as string };
    const f27 = await call("GET", "/api/admin/pricing/in-force?at=2027-01-01T05:00:01Z", undefined, admin);
    const f26 = await call("GET", "/api/admin/pricing/in-force?at=2027-01-01T04:59:59Z", undefined, admin);
    check("3. in-force at 2027-01-01T05:00:01Z: 2027 list and the six 2027 IDs",
      f27.s === 200 && f27.j.list?.year === 2027 && f27.j.checkout?.waived?.base === B27.waived && f27.j.checkout?.hospital?.seat === S27.hospital && f27.j.effective2027 === "2027-01-01T05:00:00.000Z",
      JSON.stringify(f27.j));
    check("3. in-force one second before: 2026 list and IDs", f26.s === 200 && f26.j.list?.year === 2026 && f26.j.checkout?.community?.base === B26.community && f26.j.checkout?.community?.seat === S26.community, JSON.stringify(f26.j));
    const noHdr = await call("GET", "/api/admin/pricing/in-force?at=2027-01-01T05:00:01Z", undefined);
    const qSecret = await call("GET", `/api/admin/pricing/in-force?secret=${encodeURIComponent(process.env.ADMIN_SECRET as string)}`, undefined);
    const bad = await call("GET", "/api/admin/pricing/in-force?at=soon", undefined, admin);
    check("3. no header or a query secret is 403; an unreadable moment is 400", noHdr.s === 403 && qSecret.s === 403 && bad.s === 400, `${noHdr.s} ${qSecret.s} ${bad.s}`);
    check("3. no customer data in the answer", !/email|user|lab_?id|customer/i.test(f27.text), f27.text.slice(0, 300));

    // 4. QA checkout
    const qa = async (body: any) => call("POST", "/api/admin/qa-checkout", { secret: process.env.ADMIN_SECRET, ...body });
    at(BEFORE);
    const q1 = await qa({ priceType: "community", additionalSeats: 2, at: "2027-01-01T05:00:01Z" });
    const q2 = await qa({ priceType: "community", additionalSeats: 2 });
    check("4. qa-checkout with `at` after the moment resolves the 2027 IDs; without it, the clock (2026)",
      q1.j.resolved?.priceId === B27.community && q1.j.sessionParams?.line_items?.[1]?.price === S27.community && q1.j.resolved?.priceList === 2027
      && q2.j.resolved?.priceId === B26.community && q2.j.sessionParams?.line_items?.[1]?.price === S26.community && q2.j.resolved?.priceList === 2026,
      JSON.stringify({ q1: q1.j.resolved, q2: q2.j.resolved }));
    const q3 = await qa({ priceType: "community", at: "garbage" });
    check("4. qa-checkout refuses an unreadable `at`", q3.s === 400, String(q3.s));

    // 5. Seat-limit upsell
    const OWNER = await register("ClinicOwner");
    const now = new Date().toISOString();
    sqlite.prepare("UPDATE users SET plan = 'clinic', seat_count = 2 WHERE id = ?").run(OWNER.id);
    const labRow = sqlite.prepare("SELECT id FROM labs WHERE owner_user_id = ? ORDER BY id LIMIT 1").get(OWNER.id) as any;
    if (!labRow) sqlite.prepare("INSERT INTO labs (lab_name, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?)").run("Made-up Clinic Lab", OWNER.id, now, now);
    sqlite.prepare("INSERT INTO user_seats (owner_user_id, seat_email, status, seat_type, invited_at) VALUES (?, ?, 'active', 'active', ?)").run(OWNER.id, `seat-${stamp}@example.test`, now);
    const ownerAuth = { Authorization: `Bearer ${OWNER.token}` };
    at(BEFORE);
    const u26 = await call("POST", "/api/account/seats", { email: `third-${stamp}@example.test` }, ownerAuth);
    at(AFTER);
    const u27 = await call("POST", "/api/account/seats", { email: `third-${stamp}@example.test` }, ownerAuth);
    check("5. seat limit on Clinic: the upsell quotes Community at $2,125 before and $2,995 after",
      u26.s === 402 && u26.j.nextTier?.price === 2125 && u27.s === 402 && u27.j.nextTier?.price === 2995 && u27.j.nextTier?.seats === 5,
      JSON.stringify({ u26: [u26.s, u26.j], u27: [u27.s, u27.j] }));

    // 6. Existing subscriptions
    check("6. PRICES and SEAT_PRICES_BY_TIER still hold the 2026 IDs (existing subscriptions ride them)",
      PRICES.waived === B26.waived && PRICES.community === B26.community && PRICES.hospital === B26.hospital
      && SEAT_PRICES_BY_TIER.waived.priceId === S26.waived && SEAT_PRICES_BY_TIER.community.priceId === S26.community && SEAT_PRICES_BY_TIER.hospital.priceId === S26.hospital);
  } finally {
    delete process.env.PRICING_TEST_NOW;
    server.close();
  }
  console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
