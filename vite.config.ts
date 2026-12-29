import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import fs from "fs";

// The site's own PDF reader (client/src/lib/pdfEngine.ts; Michael 2026-12-28, option 2) runs pdf.js with WebAssembly off, since
// the CSP's script-src has no 'wasm-unsafe-eval'. pdf.js then loads its JavaScript JPEG 2000 and JBIG2 decoders, and the standard
// fonts, from the URL it is given: /pdfjs/<pdf.js version>/. This copies those files there at build (same origin, served by the
// static middleware under the same CSP) and serves them in development. The version in the path keeps an old copy from being
// read after an upgrade.
function pdfjsAssets(): Plugin {
  const pkgDir = path.resolve(import.meta.dirname, "node_modules", "pdfjs-dist");
  const version = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")).version as string;
  const files = (): { from: string; to: string }[] => [
    ...fs.readdirSync(path.join(pkgDir, "wasm")).filter((f) => f.endsWith("_nowasm_fallback.js")).map((f) => ({ from: path.join(pkgDir, "wasm", f), to: `wasm/${f}` })),
    ...fs.readdirSync(path.join(pkgDir, "standard_fonts")).map((f) => ({ from: path.join(pkgDir, "standard_fonts", f), to: `standard_fonts/${f}` })),
  ];
  const base = `/pdfjs/${version}/`;
  return {
    name: "vls-pdfjs-assets",
    configureServer(server) {
      const byPath = new Map(files().map((f) => [base + f.to, f.from]));
      server.middlewares.use((req, res, next) => {
        const from = req.url ? byPath.get(req.url.split("?")[0]) : undefined;
        if (!from) return next();
        res.setHeader("Content-Type", from.endsWith(".js") ? "text/javascript" : "application/octet-stream");
        fs.createReadStream(from).pipe(res);
      });
    },
    generateBundle() {
      for (const f of files()) this.emitFile({ type: "asset", fileName: `pdfjs/${version}/${f.to}`, source: fs.readFileSync(f.from) });
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsAssets()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  root: path.resolve(import.meta.dirname, "client"),
  base: "/",
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Isolate the heaviest libs into their own shared chunks so they load
        // only with the (now lazy) authenticated app pages that use them, and
        // are deduped rather than copied into each page chunk. React vendor
        // chunking is left to Rollup's defaults to avoid init-order surprises.
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("recharts") || id.includes("/d3-") || id.includes("victory-vendor")) return "charts";
          if (id.includes("exceljs")) return "exceljs";
          if (id.includes("jspdf") || id.includes("html2canvas") || id.includes("canvg")) return "jspdf";
          // pdf.js: its own chunk, loaded only when a PDF is opened (client/src/lib/pdfEngine.ts is imported dynamically).
          if (id.includes("pdfjs-dist")) return "pdfjs";
        },
      },
    },
  },
  server: {
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});
