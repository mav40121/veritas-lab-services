// tests/playwright/resource-data-templates-seo.spec.ts
//
// SSR SEO guard for the data templates page (/resources/data-templates, 2026-12-30). The page renders client-side, but its
// server-injected <title> must be its own, not the generic VeritaAssure shell (a missing seoMetadataMap entry serves the
// shell). Also checks the public template list and one public download answer signed out, since the page's Download
// buttons depend on both.
//
// Public, no auth. Runs in the BLOCKING public gate against a fresh local build.

import { test, expect } from "@playwright/test";

const PATH = "/resources/data-templates";

test.describe("Data templates page: server-injected SEO title and public downloads", () => {
  test("SSR title is the page's own", async ({ request }) => {
    const res = await request.get(PATH);
    expect(res.ok(), "route responds 2xx").toBeTruthy();
    const html = await res.text();
    const m = html.match(/<title>([^<]*)<\/title>/i);
    expect(m, "HTML has a <title>").toBeTruthy();
    const title = (m ? m[1] : "").trim();
    expect(title, `SSR title should be the data templates title (got: ${title})`).toContain("Data Templates");
    expect(title, "SSR title must not be the generic VeritaAssure shell").not.toMatch(/^VeritaAssure/i);
  });

  test("the template list and a blank download answer signed out", async ({ request }) => {
    const list = await request.get("/api/intake-templates");
    expect(list.ok(), "list responds 2xx").toBeTruthy();
    const j = await list.json();
    expect(Array.isArray(j.templates) && j.templates.length >= 9, "nine or more templates").toBeTruthy();
    const dl = await request.get("/api/intake-templates/test-menu");
    expect(dl.status(), "the test menu template downloads signed out").toBe(200);
    expect(dl.headers()["content-type"] || "").toContain("spreadsheetml");
  });
});
