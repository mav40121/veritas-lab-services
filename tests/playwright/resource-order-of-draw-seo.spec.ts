// tests/playwright/resource-order-of-draw-seo.spec.ts
//
// SSR SEO guard for the order of draw resource article (/resources/order-of-draw-explained), published 2026-12-21.
// Same class of protection as the Post-Analytical guard: the article renders client-side, but its server-injected
// <title> must be its own, not the generic VeritaAssure shell (a missing seoMetadataMap entry serves the shell and drops
// the page from the sitemap). The LinkedIn first comment on 1/7/2027 links here with UTM tags, so the tagged address is
// checked too.
//
// Public, no auth. Runs in the BLOCKING public gate against a fresh local build.

import { test, expect } from "@playwright/test";

const PATHS = [
  "/resources/order-of-draw-explained",
  "/resources/order-of-draw-explained?utm_source=linkedin&utm_medium=comment&utm_campaign=order-of-draw-explained&utm_content=post-20270107",
];

test.describe("Order of draw resource article: server-injected SEO title", () => {
  for (const p of PATHS) {
    test(`SSR title is the article's own: ${p.includes("?") ? "with UTM tags" : "plain"}`, async ({ request }) => {
      const res = await request.get(p);
      expect(res.ok(), "route responds 2xx").toBeTruthy();
      const html = await res.text();
      const m = html.match(/<title>([^<]*)<\/title>/i);
      expect(m, "HTML has a <title>").toBeTruthy();
      const title = (m ? m[1] : "").trim();
      expect(title, `SSR title should be the order of draw article title (got: ${title})`).toContain("Order of Draw Explained");
      expect(title, "SSR title must not be the generic VeritaAssure shell").not.toMatch(/^VeritaAssure/i);
    });
  }
});
