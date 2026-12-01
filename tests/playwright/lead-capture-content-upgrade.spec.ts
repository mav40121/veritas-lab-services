// tests/playwright/lead-capture-content-upgrade.spec.ts
//
// Gate 3 for the lead-capture content-upgrade experiment (handoff 2026-07-29):
// the two TEa resource pages now offer an email-gated "Download the 2026 CLIA
// TEa reference table (PDF)" that reuses /api/newsletter/subscribe with the
// source `upgrade-tea-table`, delivers the PDF, and fires a GA4 lead_capture.
//
// Opt-in (PW_LEADCAP=1) so it does not run against not-yet-deployed prod in CI
// and does not write throwaway subscribers on every smoke run. When enabled it
// drives the real submit and asserts the success state and that the PDF asset
// is reachable. If PW_ADMIN_SECRET is also set, it confirms the example.com
// address was NOT stored: since 2026-11-09 the endpoint stores nothing and sends
// nothing for a reserved test address. That a real address is stored with its
// `source` is pinned by tests/integration/newsletter-reserved-domain.test.ts.
// Since 2026-12-01 (Michael, option 1) no signup sends an email, so the success state must not promise one. The
// submit tests post to the signup endpoint and run only against a local build (PW_BASE localhost or 127.0.0.1).
// Run: PW_LEADCAP=1 PW_BASE=http://localhost:5199 [PW_ADMIN_SECRET=...] npx playwright test lead-capture-content-upgrade

import { test, expect } from "@playwright/test";

const BASE = process.env.PW_BASE || "https://www.veritaslabservices.com";
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE);
const ENABLED = process.env.PW_LEADCAP === "1";
const ADMIN = process.env.PW_ADMIN_SECRET || "";

const PAGES = [
  "/resources/clia-tea-lookup",
  "/resources/clia-tea-what-lab-directors-dont-know",
];

test.describe("Lead-capture content upgrade (TEa)", () => {
  test("the TEa reference-table PDF asset is served", async ({ request }) => {
    test.skip(!ENABLED, "PW_LEADCAP=1 required (feature must be deployed)");
    const res = await request.get(`${BASE}/clia-tea-reference-2026.pdf`);
    expect(res.ok(), `PDF status ${res.status()}`).toBeTruthy();
    expect((res.headers()["content-type"] || "")).toContain("pdf");
  });

  for (const path of PAGES) {
    test(`capture on ${path} submits, shows success, and stores no test address`, async ({ page, request }) => {
      test.skip(!ENABLED, "PW_LEADCAP=1 required (feature must be deployed)");
      test.skip(!LOCAL, "posts to the signup endpoint: local build only");
      const email = `pw-leadcap-${Date.now()}@example.com`;
      await page.goto(`${BASE}${path}`);
      const box = page.getByTestId("content-upgrade-upgrade-tea-table");
      await expect(box).toBeVisible({ timeout: 15000 });
      await box.getByLabel("Work email").fill(email);
      await box.getByRole("button", { name: /get the free pdf|prefer|download/i }).click();
      await expect(page.getByTestId("content-upgrade-done")).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId("content-upgrade-done"), "no email is promised").not.toContainText(/emailed you|welcome/i);

      if (ADMIN) {
        const subs = await request.get(`${BASE}/api/admin/newsletter?secret=${encodeURIComponent(ADMIN)}`);
        expect(subs.ok()).toBeTruthy();
        const rows = await subs.json();
        const mine = (rows.subscribers || rows || []).find((r: any) => r.email === email);
        expect(mine, "a reserved test address is never stored").toBeFalsy();
      }
    });
  }
});
