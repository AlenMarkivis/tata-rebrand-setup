#!/usr/bin/env node
// Text contrast (readability) of every live text run in the job HTML against what is actually painted behind it
// (user 2026-12-03: "make sure that contrast is maintained throughout").
// How: Chrome loads the HTML; every text node gives its colour, size, weight and line boxes; then all text is made
// transparent and each page is rendered, so the pixels inside each line box are the real background (fills, gradients,
// images, overlays). The ratio reported is the WCAG 2.x contrast against the 20th-percentile background pixel (80 % of
// the background is at least that readable), so gradients and photos are judged fairly.
// Thresholds (WCAG AA): 4.5:1, large text (≥ 18 pt, or ≥ 14 pt bold) 3:1.
// Scope: a failure inside the job's colour scope is ours (ERROR: fix with an approved pair, see TEXT_ON in lib/colours.mjs);
// outside the scope the source colours are kept, so it is a WARN to put to the user (source contrast problem).
// Text baked into raster images is not seen (the visual pass covers it). Logos (class/id logo, data-logo, data-art) skipped.
// Usage: node tools/contrast-check.mjs jobs/<slug> [qcDir=03-qc1] [--pages 2,3] [--scale 2]
// Writes <job>/<qcDir>/contrast-checks.md. Exit code 2 when an in-scope text run fails.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { CHROME, mdEsc, parsePages } from './lib/common.mjs';
import { jobPdfs } from './lib/renders.mjs';
import { PALETTE, TEXT_ON, contrast, minContrast, toHex, nearestSwatch, readColourScope, scopeOf } from './lib/colours.mjs';

const a = process.argv.slice(2);
const [job, qcName = '03-qc1'] = a.filter((x, i) => !x.startsWith('--') && !(i > 0 && ['--scale', '--pages'].includes(a[i - 1])));
if (!job) { console.error('Usage: contrast-check.mjs jobs/<slug> [qcDir] [--pages 2,3] [--scale 2]'); process.exit(1); }
const PAGES = parsePages(a); const onPage = (p) => !PAGES || PAGES.has(+p);
const SCALE = a.includes('--scale') ? +a[a.indexOf('--scale') + 1] : 2;
const J = path.resolve(job); const Q = path.join(J, qcName); fs.mkdirSync(Q, { recursive: true });
const B = path.join(J, '02-build');
let pdfFile = ''; try { pdfFile = jobPdfs(J).out; } catch { /* no PDF yet: the HTML is what is checked */ }
const htmls = fs.readdirSync(B).filter((f) => f.endsWith('.html') && !/\.v\d+(?:[-.][^/]*)?\.html$|\.(bak|pre-[\w-]+)\.html$/.test(f));
const htmlName = (pdfFile && htmls.find((f) => f.replace(/\.html$/, '') === path.basename(pdfFile, '.pdf'))) || htmls[0];
if (!htmlName) { console.error('no .html in 02-build'); process.exit(1); }
const htmlFile = path.join(B, htmlName);
const scope = readColourScope(path.join(J, 'approved-change-map.md'));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
const pg = await browser.newPage();
await pg.setViewport({ width: 1600, height: 1200, deviceScaleFactor: SCALE });
await pg.goto(pathToFileURL(htmlFile).href, { waitUntil: 'load', timeout: 180000 });
await pg.evaluate(() => document.fonts && document.fonts.ready);

// 1. text runs
const runs = await pg.evaluate(() => {
  const rgba = (s) => { const m = String(s).match(/rgba?\(([^)]+)\)/); if (!m) return null; const v = m[1].split(/[,\s/]+/).filter(Boolean).map(Number); return { c: v.slice(0, 3), a: v.length > 3 ? v[3] : 1 }; };
  const opac = (el) => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= +getComputedStyle(e).opacity; return o; };
  const out = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent.trim()) continue;
    const el = n.parentElement; const sec = el && el.closest('section.page'); if (!sec) continue;
    if (el.closest('.logo,[data-logo],[data-art],[id*="logo" i],[class*="logo" i],style,script,title')) continue;
    const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const isSvg = el instanceof SVGElement;
    const col = rgba(isSvg ? cs.fill : (cs.webkitTextFillColor && !/rgba\(0, 0, 0, 0\)/.test(cs.webkitTextFillColor) ? cs.webkitTextFillColor : cs.color));
    if (!col) continue; const alpha = col.a * opac(el); if (alpha < 0.05) continue;
    const r = document.createRange(); r.selectNodeContents(n);
    const sr = sec.getBoundingClientRect();
    const rects = [...r.getClientRects()].filter((q) => q.width > 1 && q.height > 1).map((q) => [q.left - sr.left, q.top - sr.top, q.right - sr.left, q.bottom - sr.top]);
    if (!rects.length) continue;
    const key = el; let e = out.get(key);
    if (!e) out.set(key, (e = { page: +sec.dataset.page, line: (el.closest('[data-line]') || {}).dataset?.line || '', tag: el.tagName.toLowerCase(), text: '', rgb: col.c, alpha, sizePx: parseFloat(cs.fontSize), bold: (parseInt(cs.fontWeight, 10) || 400) >= 600, rects: [] }));
    e.text += n.textContent.replace(/\s+/g, ' '); e.rects.push(...rects);
  }
  return [...out.values()].map((e) => ({ ...e, text: e.text.trim().slice(0, 48), rects: e.rects.slice(0, 12) }));
});

// 2. backgrounds: hide all text, render each page
await pg.addStyleTag({ content: '*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important;caret-color:transparent!important} svg text,svg tspan,svg textPath{fill:transparent!important;stroke:transparent!important}' });
const pagesN = [...new Set(runs.map((r) => r.page))].filter(onPage).sort((x, y) => x - y);
const shots = {};
for (const p of pagesN) {
  const h = await pg.$(`section.page[data-page="${p}"]`); if (!h) continue;
  const im = await loadImage(await h.screenshot({ type: 'png' }));
  const c = createCanvas(im.width, im.height); const x = c.getContext('2d'); x.drawImage(im, 0, 0);
  shots[p] = { w: im.width, h: im.height, d: x.getImageData(0, 0, im.width, im.height).data };
}
await browser.close();

// 3. ratios
const rows = []; let checked = 0, glyphs = 0;
const DECOR = /^[\s•·▪▫■□●○◆◇►▶▸»›✓✔–—\-*|]+$/u; // bullet/arrow glyphs only: decoration, not text
for (const r of runs.filter((r) => onPage(r.page))) {
  const S = shots[r.page]; if (!S) continue;
  if (DECOR.test(r.text)) { glyphs++; continue; }
  const bgs = [];
  for (const [x0, y0, x1, y1] of r.rects) {
    const X0 = Math.max(0, Math.floor(x0 * SCALE)), Y0 = Math.max(0, Math.floor(y0 * SCALE)), X1 = Math.min(S.w, Math.ceil(x1 * SCALE)), Y1 = Math.min(S.h, Math.ceil(y1 * SCALE));
    const step = Math.max(1, Math.round(Math.sqrt(((X1 - X0) * (Y1 - Y0)) / 400)));
    for (let y = Y0; y < Y1; y += step) for (let x = X0; x < X1; x += step) { const i = (y * S.w + x) * 4; bgs.push([S.d[i], S.d[i + 1], S.d[i + 2]]); }
  }
  if (!bgs.length) continue; checked++;
  const fg = (bg) => r.rgb.map((v, k) => v * r.alpha + bg[k] * (1 - r.alpha)); // text alpha over its background
  const scored = bgs.map((bg) => ({ bg, cr: contrast(fg(bg), bg) })).sort((p, q) => p.cr - q.cr);
  const p20 = scored[Math.floor(scored.length * 0.2)];
  const counts = new Map(); for (const bg of bgs) { const k = toHex(bg.map((v) => Math.round(v / 8) * 8)); counts.set(k, (counts.get(k) || 0) + 1); }
  const dom = [...counts].sort((p, q) => q[1] - p[1])[0];
  const varied = dom[1] / bgs.length < 0.6;
  const sizePt = r.sizePx * 0.75; const need = minContrast(sizePt, r.bold);
  if (p20.cr >= need) continue;
  const inScope = scope ? scopeOf(scope, r.page, r.rects[0].map((v) => v * 0.75), null) : 'yes';
  const bgHex = toHex(p20.bg); const [bgSw, bgD] = nearestSwatch(bgHex);
  const fix = bgD <= 12 && TEXT_ON[bgSw] ? `text ${TEXT_ON[bgSw].map((h) => `${h} ${PALETTE[h]}`).join(' / ')} on ${bgSw}` : varied ? 'busy background: add a Royal/Cobalt band or overlay behind the text, or move it' : `use an approved pair (lib/colours.mjs TEXT_ON)`;
  rows.push({ ...r, sizePt, need, cr: p20.cr, bgHex, dom: dom[0], varied, inScope, fix, box: r.rects[0].map((v) => +(v * 0.75).toFixed(1)) });
}

// 4. report
const sev = (r) => (r.inScope === 'no' ? 'WARN (source colours, out of scope: ask)' : 'ERROR');
const errors = rows.filter((r) => sev(r) === 'ERROR').length;
const scopeTxt = scope ? `\`${scope.raw}\` (${scope.row})` : 'not set: whole document treated as in scope';
let md = `# Contrast checks: ${path.basename(J)}\n\nHTML \`${htmlName}\`${PAGES ? `, pages ${[...PAGES].join(', ')} only (partial)` : ''}. Colour scope: ${scopeTxt}.\n\n`;
md += `**Result:** ${rows.length ? `${rows.length} text run(s) below WCAG AA, **${errors} ERROR** (in scope, ours to fix)` : `✅ all ${checked} text runs meet WCAG AA`} · ${checked} run(s) checked${glyphs ? `; ${glyphs} bullet/arrow glyph(s) skipped (decoration: keep them in a blue that is visible on their background)` : ''}.\n\n`;
md += `Need 4.5:1, or 3:1 for large text (≥ 18 pt, ≥ 14 pt bold). Ratio = against the 20th-percentile background pixel behind the text. Approved pairs: ${Object.entries(TEXT_ON).map(([bg, ts]) => `${ts.join('/')} on ${bg}`).join('; ')}. Boxes in pt from the top-left (zoom: \`node tools/crop.mjs ${job.replace(/\\/g, '/')} <page> <x0> <y0> <x1> <y1>\`). Text inside raster images is not checked here.\n\n`;
md += `## Low-contrast text\n\n` + (rows.length ? `| Sev | Page | Line | Text | Size pt | Bold | Text colour | Background | Ratio | Need | Box pt | Fix |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n` + rows.sort((x, y) => x.page - y.page || x.box[1] - y.box[1]).map((r) => `| ${sev(r)} | ${r.page} | ${r.line || r.tag} | ${mdEsc(r.text)} | ${r.sizePt.toFixed(1)} | ${r.bold ? 'yes' : ''} | \`${toHex(r.rgb)}\`${r.alpha < 1 ? ` α${r.alpha.toFixed(2)}` : ''} | \`${r.bgHex}\`${r.varied ? ' (varied/image)' : ''} | ${r.cr.toFixed(2)} | ${r.need} | ${r.box.join(',')} | ${r.fix} |`).join('\n') + '\n' : '_none_\n');
fs.writeFileSync(path.join(Q, 'contrast-checks.md'), md);
console.log(`contrast-check: ${checked} text run(s), ${rows.length} below AA, ${errors} error(s) → ${path.join(Q, 'contrast-checks.md')}`);
process.exit(errors ? 2 : 0);
