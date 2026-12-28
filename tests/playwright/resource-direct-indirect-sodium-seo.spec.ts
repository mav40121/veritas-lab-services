// tests/playwright/resource-direct-indirect-sodium-seo.spec.ts
//
// SSR SEO guard for the direct and indirect sodium resource article (/resources/direct-indirect-sodium-explained),
// published 2026-12-28. Same class of protection as the order of draw guard: the article renders client-side, but its
// server-injected <title> must be its own, not the generic VeritaAssure shell (a missing seoMetadataMap entry serves the
// shell and drops the page from the sitemap). The LinkedIn first comment on 1/14/2027 links here with UTM tags, so the
// tagged address is checked too.
//
// Public, no auth. Runs in the BLOCKING public gate against a fresh local build.

import { test, expect } from "@playwright/test";

const PATHS = [
  "/resources/direct-indirect-sodium-explained",
  "/resources/direct-indirect-sodium-explained?utm_source=linkedin&utm_medium=comment&utm_campaign=direct-indirect-sodium-explained&utm_content=post-20270114",
];

test.describe("Direct and indirect sodium resource article: server-injected SEO title", () => {
  for (const p of PATHS) {
    test(`SSR title is the article's own: ${p.includes("?") ? "with UTM tags" : "plain"}`, async ({ request }) => {
      const res = await request.get(p);
      expect(res.ok(), "route responds 2xx").toBeTruthy();
      const html = await res.text();
      const m = html.match(/<title>([^<]*)<\/title>/i);
      expect(m, "HTML has a <title>").toBeTruthy();
      const title = (m ? m[1] : "").trim();
      expect(title, `SSR title should be the sodium article title (got: ${title})`).toContain("Direct vs Indirect Sodium");
      expect(title, "SSR title must not be the generic VeritaAssure shell").not.toMatch(/^VeritaAssure/i);
    });
  }
});
