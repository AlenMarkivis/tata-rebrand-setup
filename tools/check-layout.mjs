#!/usr/bin/env node
// Bounding-box and CSS checks on the HTML in real Chrome layout.
// Usage: node tools/check-layout.mjs <file.html> <out.json> [--pages 2,3]
// --pages: keep only issues on those pages (and document-level ones); pagesText stays complete for compare.mjs.
// HTML contract: each page is <section class="page" data-page="N">; text is live DOM text.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { CHROME, parsePages } from './lib/common.mjs';

const [html, out] = process.argv.slice(2); const PAGES = parsePages(process.argv.slice(2));
if (!html || !out) { console.error('Usage: check-layout.mjs <file.html> <out.json>'); process.exit(1); }
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();
await page.goto(pathToFileURL(path.resolve(html)).href, { waitUntil: 'networkidle0', timeout: 120000 });
await page.evaluate(() => document.fonts.ready);
await page.emulateMediaType('print');

const res = await page.evaluate(() => {
  const issues = []; const seenI = new Set(); const add = (sev, type, page, el, detail) => { const k = type + '|' + page + '|' + el; if (seenI.has(k)) return; seenI.add(k); issues.push({ sev, type, page, el, detail }); };
  const desc = (e) => (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).join('.') : '') + ' "' + (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60) + '"';
  const pages = [...document.querySelectorAll('section.page, .page')];
  if (!pages.length) add('ERROR', 'contract', 0, 'document', 'No .page elements were found. The HTML must use <section class="page" data-page="N">');
  const textRects = [];
  pages.forEach((pg, pi) => {
    const pn = +(pg.dataset.page || pi + 1); const pr = pg.getBoundingClientRect();
    const walker = document.createTreeWalker(pg, NodeFilter.SHOW_TEXT);
    const els = new Set();
    while (walker.nextNode()) { const n = walker.currentNode; if (n.textContent.trim()) els.add(n.parentElement); }
    for (const el of els) {
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) { add('WARN', 'hidden-text', pn, desc(el), 'Text exists but is hidden. Is it intended?'); continue; }
      // overflow/clipping on self and ancestors up to page
      for (let a = el; a && a !== pg; a = a.parentElement) { // the page box itself is checked by the off-page test
        const acs = getComputedStyle(a);
        if ((a.scrollHeight > a.clientHeight + 1 || a.scrollWidth > a.clientWidth + 1) && /hidden|clip|auto|scroll/.test(acs.overflow + acs.overflowX + acs.overflowY) && a.clientHeight > 0)
          { add('ERROR', 'clipped', pn, desc(a), `content ${a.scrollWidth}×${a.scrollHeight} > box ${a.clientWidth}×${a.clientHeight}`); break; }
        if (a === pg) break;
      }
      const range = document.createRange(); range.selectNodeContents(el);
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue;
        if (r.left < pr.left - 0.5 || r.right > pr.right + 0.5 || r.top < pr.top - 0.5 || r.bottom > pr.bottom + 0.5) add('ERROR', 'off-page', pn, desc(el), `text rect ${Math.round(r.left - pr.left)},${Math.round(r.top - pr.top)} ${Math.round(r.width)}×${Math.round(r.height)} outside page`);
        textRects.push({ pn, el, r: { l: r.left, t: r.top, r: r.right, b: r.bottom } });
      }
      if (cs.textShadow && cs.textShadow !== 'none') add('ERROR', 'text-shadow', pn, desc(el), 'text-shadow duplicates text in some PDF viewers');
      const fam = cs.fontFamily.toLowerCase();
      if (!fam.includes('trebuchet')) add('WARN', 'font', pn, desc(el), `font-family is ${cs.fontFamily}`);
      if (parseFloat(cs.fontSize) < 6) add('WARN', 'tiny-text', pn, desc(el), cs.fontSize);
    }
  });
  // overlapping text from different elements
  for (let i = 0; i < textRects.length; i++) for (let j = i + 1; j < textRects.length; j++) {
    const a = textRects[i], b = textRects[j]; if (a.pn !== b.pn || a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
    const ox = Math.min(a.r.r, b.r.r) - Math.max(a.r.l, b.r.l), oy = Math.min(a.r.b, b.r.b) - Math.max(a.r.t, b.r.t);
    if (ox > 2 && oy > Math.max(2, 0.2 * Math.min(a.r.b - a.r.t, b.r.b - b.r.t))) add('ERROR', 'overlap', a.pn, desc(a.el), `overlaps ${desc(b.el)} by ${Math.round(ox)}×${Math.round(oy)}`);
  }
  // CSS that breaks PDF viewers
  for (const el of document.querySelectorAll('*')) {
    const cs = getComputedStyle(el); const bg = cs.backgroundImage;
    if (bg && bg !== 'none' && /gradient/.test(bg) && /rgba\(|hsla\(|transparent/.test(bg)) add('ERROR', 'rgba-gradient', 0, desc(el), 'A semi-transparent CSS gradient can render pink in some viewers. Use solid stops, an SVG gradient or a PNG');
  }
  // images
  for (const im of document.querySelectorAll('img')) {
    const pg = im.closest('.page'); const pn = pg ? +(pg.dataset.page || 0) : 0; const r = im.getBoundingClientRect();
    if (!im.complete || im.naturalWidth === 0) add('ERROR', 'broken-image', pn, im.src.slice(0, 80), 'not loaded');
    else if (r.width > 20) {
      const pageW = pg ? pg.getBoundingClientRect().width : 1;
      const ratioNat = im.naturalWidth / im.naturalHeight, ratioBox = r.width / r.height;
      if (getComputedStyle(im).objectFit === 'fill' && Math.abs(ratioNat - ratioBox) / ratioNat > 0.02) add('ERROR', 'distorted-image', pn, im.src.slice(-60), `aspect ${ratioNat.toFixed(3)} shown at ${ratioBox.toFixed(3)}`);
      const upscale = r.width / im.naturalWidth; if (upscale > 1.6) add('WARN', 'low-res-image', pn, im.src.slice(-60), `upscaled ×${upscale.toFixed(2)} (${im.naturalWidth}px shown at ${Math.round(r.width)}css px, page ${Math.round(pageW)})`);
    }
    if (im.src.startsWith('file:') || /^[a-z]:/i.test(im.getAttribute('src') || '')) add('WARN', 'external-image', pn, im.src.slice(-60), 'not embedded (self-contained HTML needs data: URIs)');
  }
  const links = [...document.querySelectorAll('a[href]')].map((a) => ({ href: a.href, text: a.textContent.trim().slice(0, 40), page: +(a.closest('.page')?.dataset.page || 0) }));
  const pagesText = pages.map((pg) => pg.innerText);
  return { title: document.title, pageCount: pages.length, issues, links, pagesText, fontsOk: document.fonts.check('16px "Trebuchet MS"') };
});
await browser.close();
if (PAGES) { res.issues = res.issues.filter((i) => !i.page || PAGES.has(i.page)); res.pagesFilter = [...PAGES]; }
fs.writeFileSync(out, JSON.stringify(res, null, 1));
const e = res.issues.filter((i) => i.sev === 'ERROR').length, w = res.issues.length - e;
console.log(`layout: ${res.pageCount} pages, ${e} errors, ${w} warnings, Trebuchet available: ${res.fontsOk} → ${out}`);
