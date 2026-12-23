// tests/playwright/pricing-no-stale-display-prices.spec.ts
//
// Gate 3 step 8 guard for the stale-display-price cleanup (2026-07-10). The public
// /pricing page is the canonical tier-price display; this asserts it shows the
// MEDIUM prices and none of the retired 2025 amounts. Public page, so it runs live
// against PW_BASE with no auth.

import { test, expect } from "@playwright/test";

const BASE = process.env.PW_BASE || "https://www.veritaslabservices.com";

// Since 2026-12-23 the tier prices are the list in force (shared/pricing.ts: 2026 list before 2027-01-01 00:00 ET, 2027
// list from then), which the server also gives at GET /api/pricing; the page must show exactly that list.
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

test.describe("Pricing surfaces show the list in force, not the retired 2025 amounts", () => {
  test("/pricing shows the in-force Clinic / Community / Hospital prices and seat rates, no stale $499 / $1,999", async ({ page, request }) => {
    const pr = await request.get(`${BASE}/api/pricing`);
    const t = pr.ok() ? (await pr.json()).tiers : { waived: { annual: 999, addOnPerSeat: 500 }, community: { annual: 2125, addOnPerSeat: 425 }, hospital: { annual: 4995, addOnPerSeat: 333 } };
    await page.goto(`${BASE}/pricing`, { waitUntil: "networkidle" });
    const body = await page.locator("body").innerText();

    for (const k of ["waived", "community", "hospital"]) {
      expect(body).toContain(usd(t[k].annual));
      expect(body).toContain(`Additional seats at ${usd(t[k].addOnPerSeat)} each`);
    }

    // Retired 2025 tier prices must not appear as tier prices.
    expect(body).not.toContain("$499/yr");
    expect(body).not.toContain("$1,999/yr");
  });
});
