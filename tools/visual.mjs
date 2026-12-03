#!/usr/bin/env node
// Side-by-side PNG per page (left = source, right = output) for visual inspection.
// Default engine: pdf.js inside Chrome (accurate transparency). --engine node uses the Node canvas (can mis-render soft masks).
// Usage: node tools/visual.mjs <source.pdf> <output.pdf> <outDir> [--width 1400] [--engine chrome|node] [--pages 2,3]
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openPdf, renderPage, ensureDir } from './lib/pdf.mjs';
import { parsePages } from './lib/common.mjs';

const a = process.argv.slice(2); const [sf, of, dir] = a;
const W = a.includes('--width') ? +a[a.indexOf('--width') + 1] : 1400;
const ENGINE = a.includes('--engine') ? a[a.indexOf('--engine') + 1] : 'chrome'; // chrome (default, accurate transparency) | node
const PAGES = parsePages(a);
if (!dir) { console.error('Usage: visual.mjs <source.pdf> <output.pdf> <outDir> [--width N]'); process.exit(1); }
ensureDir(dir); const tmp = ensureDir(path.join(dir, '.tmp'));
const S = await openPdf(sf), O = await openPdf(of);
const chromeDirs = {};
if (ENGINE === 'chrome') { const rc = path.join(path.dirname(fileURLToPath(import.meta.url)), 'render-chrome.mjs'); for (const [f, tag] of [[sf, 's'], [of, 'o']]) { const d = path.join(tmp, 'c' + tag); execFileSync('node', [rc, f, d, '--scale', '2', ...(PAGES ? ['--pages', [...PAGES].join(',')] : [])]); chromeDirs[tag] = d; } }
const n = Math.max(S.numPages, O.numPages);
let made = 0;
for (let p = 1; p <= n; p++) {
  if (PAGES && !PAGES.has(p)) continue; made++;
  const half = W / 2 - 10; const imgs = [];
  for (const [doc, tag] of [[S, 's'], [O, 'o']]) {
    if (p > doc.numPages) { imgs.push(null); continue; }
    const pg = await doc.getPage(p); const vp = pg.getViewport({ scale: 1 });
    const f = path.join(tmp, `${tag}-${p}.png`); if (ENGINE === 'chrome') { const src = await loadImage(fs.readFileSync(path.join(chromeDirs[tag], `page-${String(p).padStart(2, '0')}.png`))); const cv = createCanvas(Math.round(half), Math.round(half * src.height / src.width)); cv.getContext('2d').drawImage(src, 0, 0, cv.width, cv.height); imgs.push(cv); } else { await renderPage(pg, half / vp.width, f); imgs.push(await loadImage(fs.readFileSync(f))); }
  }
  const h = Math.max(...imgs.filter(Boolean).map((i) => i.height));
  const c = createCanvas(W, h + 30); const ctx = c.getContext('2d');
  ctx.fillStyle = '#888'; ctx.fillRect(0, 0, W, h + 30); ctx.fillStyle = '#fff'; ctx.font = '16px sans-serif';
  ctx.fillText(`SOURCE p${p} (${ENGINE})`, 8, 20); ctx.fillText(`OUTPUT p${p} (${ENGINE})`, W / 2 + 8, 20);
  imgs.forEach((im, i) => { if (im) ctx.drawImage(im, i ? W / 2 + 5 : 5, 28); else { ctx.fillStyle = '#c00'; ctx.fillText('MISSING PAGE', i ? W / 2 + 40 : 40, 80); } });
  fs.writeFileSync(path.join(dir, `compare-p${String(p).padStart(2, '0')}.png`), c.toBuffer('image/png'));
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`visual: ${made} side-by-side pages → ${dir}`);
