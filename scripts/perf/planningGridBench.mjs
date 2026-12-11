// Usage : node scripts/perf/planningGridBench.mjs  (construit le banc avec Vite puis le mesure avec Playwright)
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
// Playwright n'est pas une dépendance du projet : on prend celle du poste (npm root -g) si besoin.
let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = createRequire(path.join(execSync('npm root -g').toString().trim(), 'x'))('playwright')); }

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '.bench-dist');
await build({ root: here, base: './', logLevel: 'warn', plugins: [react(), tailwindcss()], build: { outDir: out, emptyOutDir: true, rollupOptions: { input: path.join(here, 'planningGrid.html') } } });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  const p = path.join(out, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  try { res.writeHead(200, { 'content-type': types[path.extname(p)] ?? 'application/octet-stream' }); res.end(await readFile(p)); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const port = server.address().port;
const browser = await chromium.launch();
const results = [];
for (const [nights, rooms] of [[60, 5], [180, 5], [365, 5], [365, 10]]) {
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`http://localhost:${port}/planningGrid.html?nights=${nights}&rooms=${rooms}`);
    await page.waitForFunction(() => window.__bench, null, { timeout: 120000 });
    const m = await page.evaluate(() => window.__bench);
    // Réactivité : temps d'une saisie directe (clic sur une cellule puis rendu suivant).
    const cell = page.locator('table button, table td [role="button"], table td').nth(40);
    const t = Date.now(); await cell.click({ timeout: 10000 }).catch(() => {}); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    m.clickToPaintMs = Date.now() - t;
    runs.push(m); await page.close();
  }
  runs.sort((a, b) => a.firstPaintMs - b.firstPaintMs);
  results.push(runs[1]);
}
console.table(results);
await browser.close(); server.close();
