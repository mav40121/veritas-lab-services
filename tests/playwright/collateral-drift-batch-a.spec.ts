// Gate 3 step 8 browser evidence for the Batch A collateral-drift copy fixes.
// Loads the affected PUBLIC marketing pages (no auth) and asserts the corrected
// copy renders and the stale copy is gone. Env-gated on PW_DRIFT_BASE so it does
// NOT run in the CI smoke job (which would hit the not-yet-deployed prod build);
// run it AFTER the deploy is ACTIVE:
//   PW_DRIFT_BASE=https://www.veritaslabservices.com npx playwright test collateral-drift-batch-a
import { test, expect, type Page } from "@playwright/test";
const BASE = process.env.PW_DRIFT_BASE || "";

async function bodyText(page: Page, path: string): Promise<string> {
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
  return (await page.locator("body").innerText()).replace(/\s+/g, " ");
}

test.describe("Collateral drift Batch A: corrected copy on public pages", () => {
  test.skip(!BASE, "set PW_DRIFT_BASE to the deployed origin to run");

  test("pricing page shows individual sign-in, not the retired shared kiosk", async ({ page }) => {
    const t = await bodyText(page, "/pricing");
    expect(t).toContain("Individual email and password sign-in");
    expect(t).not.toContain("One shared lab kiosk login");
  });

  test("roadmap shows the instrument count and the Mayo layer is gone", async ({ page }) => {
    const t = await bodyText(page, "/roadmap");
    expect(t).toContain("Maps more than 270 instruments");
    expect(t).not.toContain("Mayo Clinic Laboratories");
    expect(t).not.toContain("190+");
  });

  test("study guide names the main study types", async ({ page }) => {
    const t = await bodyText(page, "/study-guide");
    expect(t).toContain("main study types");
    expect(t).not.toContain("eleven study types");
  });

  // The suite-entry price is the Clinic list price in force (GET /api/pricing; $999 before 2027-01-01 00:00 ET, $1,249 after).
  const clinicPrice = async (page: Page) => {
    const r = await page.request.get(`${BASE}/api/pricing`);
    return `$${Number(r.ok() ? (await r.json()).tiers.waived.annual : 999).toLocaleString("en-US")}`;
  };

  test("VeritaScan product page shows the suite-entry price in force", async ({ page }) => {
    const price = await clinicPrice(page);
    const t = await bodyText(page, "/veritascan");
    expect(t).toContain(price);
    expect(t).not.toContain("$499");
  });

  test("VeritaMap product page shows the suite-entry price in force", async ({ page }) => {
    const price = await clinicPrice(page);
    const t = await bodyText(page, "/veritamap");
    expect(t).toContain(price);
    expect(t).not.toContain("$499");
  });
});
