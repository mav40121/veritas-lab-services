// tests/playwright/veritamap-date-entry.spec.ts
//
// Gate 3 step 8 for parking-lot #78 (2026-10-07): the Cal Ver / Method
// Comparison cells on the map page use the shared DateEntry. Typing a date
// with no slashes saves it as ISO, Today saves the lab's calendar day, Clear saves
// an empty value, and a nonsense entry is refused without a save. Authed, so
// env-gated; writes dates into the FIRST undated row of the target map, so
// point PW_MAP_URL only at a QA map, never a customer lab. It restores the
// cell to empty at the end. Run live:
//   PW_TOKEN=... PW_MAP_URL=/labs/<id>/veritamap-app/<mapId> npx playwright test tests/playwright/veritamap-date-entry.spec.ts
import { test, expect } from "@playwright/test";
import { injectAuth } from "./_auth";

const BASE = process.env.PW_BASE || "https://www.veritaslabservices.com";
const TOKEN = process.env.PW_TOKEN || "";
const MAP_URL = process.env.PW_MAP_URL || "";

// "Today" is the active lab's calendar day (per-lab time zone, PR #1723), worked out in the page the way the app does
// it: the lab's zone cached by the app, else the browser's own day. The test runner's clock is the wrong reference:
// CI runs in UTC, which is already tomorrow for a US lab in the evening (this failed main's smoke at 01:35 UTC).
async function labTodayInPage(page: import("@playwright/test").Page): Promise<string> {
  return page.evaluate(() => {
    const tz = localStorage.getItem("veritas_active_lab_tz") || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const g = (t: string) => p.find((x) => x.type === t)?.value;
    return `${g("year")}-${g("month")}-${g("day")}`;
  });
}

test.describe("VeritaMap: shared date entry on the map cells", () => {
  test("typed, Today, Clear and invalid entries behave", async ({ page }) => {
    test.skip(!TOKEN || !MAP_URL, "PW_TOKEN / PW_MAP_URL not set, skipping authed exercise");
    test.setTimeout(90_000);
    await injectAuth(page, BASE, TOKEN);

    // A save counts once the server has answered it, not when it is sent (2026-12-08): step 4's Clear was sent while
    // step 3's Today was still in flight, the server took them in the other order, and the sandbox kept 2026-12-07
    // with the cell reading empty; the cal ver count specs failed on every later run, and Railway skipped main's deploy.
    const isMapTestPut = (method: string, url: string) => method === "PUT" && /\/veritamap\/maps\/\d+\/tests\//.test(url);
    const puts: Array<{ url: string; body: any }> = [];
    let answered = 0;
    page.on("request", (req) => {
      if (isMapTestPut(req.method(), req.url())) {
        let body: any = null; try { body = req.postDataJSON(); } catch {}
        puts.push({ url: req.url(), body });
      }
    });
    page.on("requestfinished", (req) => { if (isMapTestPut(req.method(), req.url())) answered++; });
    page.on("requestfailed", (req) => { if (isMapTestPut(req.method(), req.url())) answered++; });
    const savedCount = () => Math.min(puts.length, answered);

    await page.goto(`${BASE}${MAP_URL}`, { waitUntil: "networkidle" });
    // First Cal Ver date entry that is empty (undated row).
    const inputs = page.getByTestId("date-entry-input");
    await expect(inputs.first()).toBeVisible();
    const n = await inputs.count();
    let target = inputs.first();
    for (let i = 0; i < n; i++) { const v = await inputs.nth(i).inputValue(); if (!v) { target = inputs.nth(i); break; } }

    // Whatever happens below, the sandbox cell ends empty: a run that failed between the first save and step 4 used
    // to leave its date behind, which threw off the cal ver counts the next runs check (2026-10-27).
    try {
    // 1. Typed without slashes -> masked -> saved as ISO on blur. A fixed past
    //    date, so step 3 (Today) is always a change.
    await target.click();
    await target.fill("09152026");
    await expect(target).toHaveValue("09/15/2026");
    await target.press("Tab");
    await expect.poll(savedCount, { timeout: 8_000 }).toBe(1);
    expect(JSON.stringify(puts[0].body)).toContain("2026-09-15");

    // 2. Nonsense is refused: no save, field flagged.
    await target.click();
    await target.fill("13452026");
    await target.press("Tab");
    await page.waitForTimeout(1_500);
    expect(puts.length, "invalid entry must not save").toBe(1);
    await expect(target).toHaveAttribute("aria-invalid", "true");

    // 3. Today from the calendar popover saves today's local date.
    const wrap = target.locator("xpath=..");
    await wrap.getByTestId("date-entry-calendar").click();
    await expect(page.getByTestId("date-entry-popover")).toBeVisible();
    await page.getByTestId("date-entry-today").click();
    await expect.poll(savedCount, { timeout: 8_000 }).toBe(2);
    expect(JSON.stringify(puts[1].body)).toContain(await labTodayInPage(page));

    // 4. Clear restores the empty cell (leaves the sandbox as found).
    await wrap.getByTestId("date-entry-calendar").click();
    await page.getByTestId("date-entry-clear").click();
    await expect.poll(savedCount, { timeout: 8_000 }).toBe(3);
    await expect(target).toHaveValue("");
    } finally {
      // The cell was empty when it was picked, so it is emptied here however the run went, after every save the page
      // sent has been answered, so nothing of the page's can land after this one.
      await expect.poll(() => answered >= puts.length, { timeout: 10_000 }).toBe(true).catch(() => {});
      const first = puts[0];
      const field = first ? Object.keys(first.body || {}).find((k) => /^last_/.test(k)) : undefined;
      if (first && field) {
        await page.request.put(first.url, {
          headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
          data: { [field]: null },
        }).catch(() => {});
      }
    }
  });
});
