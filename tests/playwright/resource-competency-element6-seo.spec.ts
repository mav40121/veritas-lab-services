// tests/playwright/resource-competency-element6-seo.spec.ts
//
// SSR SEO guard for the CLIA competency element 6 resource article (/resources/clia-competency-element-6-problem-solving),
// published 2026-12-30. Same class of protection as the sodium and order of draw guards: the article renders client-side,
// but its server-injected <title> must be its own, not the generic VeritaAssure shell (a missing seoMetadataMap entry serves
// the shell and drops the page from the sitemap).
//
// Public, no auth. Runs in the BLOCKING public gate against a fresh local build.

import { test, expect } from "@playwright/test";

const PATH = "/resources/clia-competency-element-6-problem-solving";

test.describe("CLIA competency element 6 resource article: server-injected SEO title", () => {
  test("SSR title is the article's own", async ({ request }) => {
    const res = await request.get(PATH);
    expect(res.ok(), "route responds 2xx").toBeTruthy();
    const html = await res.text();
    const m = html.match(/<title>([^<]*)<\/title>/i);
    expect(m, "HTML has a <title>").toBeTruthy();
    const title = (m ? m[1] : "").trim();
    expect(title, `SSR title should be the element 6 article title (got: ${title})`).toContain("CLIA Competency Element 6");
    expect(title, "SSR title must not be the generic VeritaAssure shell").not.toMatch(/^VeritaAssure/i);
  });
});
