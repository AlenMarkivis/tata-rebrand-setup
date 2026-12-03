#!/usr/bin/env node
// Footer social icons per CLAUDE.md decisions: plain white icons (inline SVG), no tile behind them; the source's own set
// of networks and links (nothing added; old twitter.com URLs kept, shown with the X icon). Exception (user 2026-12-01):
// on a DARK footer the source icons stay exactly as they are (tiles included); the tool says so and changes nothing.
// How it works: finds every <a href> to linkedin / instagram / twitter|x / facebook / youtube inside a page, measures the
// footer background around the row of icons (Chrome render, icons hidden), removes the icon/tile elements drawn over each
// link and the link's own tile styling, paints out an icon baked into an underlying <img> (row-wise interpolation of the
// surrounding pixels) and puts a white SVG icon inside the <a>. Idempotent: links already holding svg.social-icon are skipped.
// Usage: node tools/fix-socials.mjs <html> [--dry-run] [--dark 40] [--force] [--size 0.72]
//   --dark   background luminance (0–255) below which the footer counts as dark (keep source icons). Default 40:
//            navy #002159 / black footers are dark; Royal #003080 (lum 43) / Cobalt #144CA7 / the brand gradient are not
//   --force  apply even on a dark or light (white icons would vanish) footer
//   --size   icon size as a share of the link box (default 0.72)
// Backs up the HTML as <name>.vN.html before writing. Re-export the PDF afterwards and check with crop.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { CHROME } from './lib/common.mjs';
import { toHex, lum } from './lib/colours.mjs';
import { scanHtml, getAttr, describe, alignDom, backupHtml, splice } from './lib/html.mjs';

const a = process.argv.slice(2); const opt = (k, d) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
const file = a[0]; if (!file || !fs.existsSync(file)) { console.error('Usage: fix-socials.mjs <html> [--dry-run] [--dark 40] [--force] [--size 0.72]'); process.exit(1); }
const DARK = +opt("--dark", 40), SIZE = +opt('--size', 0.72), force = a.includes('--force'), dry = a.includes('--dry-run');

const W = '#FFFFFF';
const ICONS = { // 24×24, white, no tile
  x: `<path fill="${W}" d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/>`,
  linkedin: `<path fill="${W}" d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452z"/>`,
  instagram: `<rect x="2.2" y="2.2" width="19.6" height="19.6" rx="5.6" fill="none" stroke="${W}" stroke-width="2.2"/><circle cx="12" cy="12" r="4.5" fill="none" stroke="${W}" stroke-width="2.2"/><circle cx="17.7" cy="6.3" r="1.4" fill="${W}"/>`,
  facebook: `<path fill="${W}" d="M13.5 22v-8.2h2.8l.4-3.3h-3.2V8.4c0-.9.3-1.6 1.6-1.6h1.7V3.9c-.3 0-1.3-.1-2.5-.1-2.5 0-4.2 1.5-4.2 4.3v2.4H7.3v3.3h2.8V22h3.4z"/>`,
  youtube: `<path fill="${W}" fill-rule="evenodd" d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8zM9.6 15.6V8.4l6.2 3.6-6.2 3.6z"/>`,
};
const netOf = (u) => (/linkedin\./i.test(u) ? 'linkedin' : /instagram\./i.test(u) ? 'instagram' : /(twitter\.com|\/\/(www\.)?x\.com)/i.test(u) ? 'x' : /facebook\./i.test(u) ? 'facebook' : /youtube\.|youtu\.be/i.test(u) ? 'youtube' : null);

const html = fs.readFileSync(file, 'utf8'); const tags = scanHtml(html);
const links = tags.filter((t) => t.name === 'a' && t.page > 0).map((t) => ({ t, href: getAttr(html, t, 'href')?.value || '' })).map((l) => ({ ...l, net: netOf(l.href) })).filter((l) => l.net);
if (!links.length) { console.log('fix-socials: no social links (linkedin/instagram/twitter|x/facebook/youtube) inside the pages; nothing to do'); process.exit(0); }

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true }); const pg = await browser.newPage();
await pg.setViewport({ width: 1600, height: 1200, deviceScaleFactor: 2 });
await pg.goto(pathToFileURL(path.resolve(file)).href, { waitUntil: 'load', timeout: 180000 });
const names = await pg.evaluate(() => [...document.querySelectorAll('*')].map((e) => e.tagName.toLowerCase()));
const map = alignDom(names, tags); const domOf = new Map(map.map((k, d) => [k, d]).filter(([k]) => k >= 0));
const linkD = links.map((l) => domOf.get(l.t.i));
// boxes, overlapping icon/tile elements, raster underneath
const info = await pg.evaluate((ds) => {
  const all = [...document.querySelectorAll('*')];
  const rel = (e) => { const s = e.closest('section.page'); const r = e.getBoundingClientRect(), q = s.getBoundingClientRect(); return [(r.left - q.left) * 0.75, (r.top - q.top) * 0.75, (r.right - q.left) * 0.75, (r.bottom - q.top) * 0.75]; };
  return ds.map((d) => {
    const A = all[d]; const sec = A.closest('section.page'); const b = rel(A); const area = (b[2] - b[0]) * (b[3] - b[1]);
    const cs = getComputedStyle(A);
    const over = []; // elements drawn over the link box: icons and tiles (not text, not big backgrounds, not the link's ancestors)
    for (const e of sec.querySelectorAll('img, svg, div, span, image, i, a')) {
      if (e === A || e.contains(A) || e.closest('svg') && e.tagName.toLowerCase() !== 'svg') continue;
      if (e.classList.contains('social-icon')) continue;
      const r = rel(e); const cx = (r[0] + r[2]) / 2, cy = (r[1] + r[3]) / 2; const ea = (r[2] - r[0]) * (r[3] - r[1]);
      if (cx < b[0] - 3 || cx > b[2] + 3 || cy < b[1] - 3 || cy > b[3] + 3 || ea > area * 2.5 || ea < 1) continue;
      if ([...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      if (e.tagName.toLowerCase() === 'a' && e.getAttribute('href')) continue;
      over.push(all.indexOf(e));
    }
    return { d, b, bg: cs.backgroundColor, radius: cs.borderRadius, hasIcon: !!A.querySelector('svg.social-icon'), over, sec: sec.dataset.page };
  });
}, linkD);
// hide icons/tiles, then measure what is left under each link
const hideList = [...new Set(info.flatMap((i) => i.over))];
await pg.evaluate((ds, hs) => { const all = [...document.querySelectorAll('*')]; hs.forEach((h) => (all[h].style.visibility = 'hidden')); ds.forEach((d) => { const s = all[d].style; s.background = 'transparent'; s.border = '0'; s.boxShadow = 'none'; [...all[d].children].forEach((c) => (c.style.visibility = 'hidden')); }); }, linkD, hideList);
const under = await pg.evaluate((ds) => {
  const all = [...document.querySelectorAll('*')];
  return ds.map((d) => { const A = all[d]; A.scrollIntoView({ block: 'center', inline: 'center' }); const r = A.getBoundingClientRect(); A.style.pointerEvents = 'none';
    const stack = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2).filter((e) => e.style.visibility !== 'hidden' && !e.closest('[style*="visibility: hidden"]'));
    const img = stack.find((e) => (e.tagName === 'IMG' && /^data:image\/(png|jpe?g|webp)/.test(e.getAttribute('src') || '')) || (e.tagName.toLowerCase() === 'image' && /^data:image/.test(e.getAttribute('href') || '')));
    A.style.pointerEvents = ''; if (!img) return null; const s = img.closest('section.page'); const q = s.getBoundingClientRect(), b = img.getBoundingClientRect();
    return { d: all.indexOf(img), box: [(b.left - q.left) * 0.75, (b.top - q.top) * 0.75, (b.right - q.left) * 0.75, (b.bottom - q.top) * 0.75] };
  });
}, linkD);
// group into rows per page and screenshot each row
async function shot(page, box) {
  const r = await pg.evaluate((n) => { const s = document.querySelector(`section.page[data-page="${n}"]`); const q = s.getBoundingClientRect(); return { x: q.left + window.scrollX, y: q.top + window.scrollY }; }, page);
  const buf = await pg.screenshot({ clip: { x: r.x + box[0] / 0.75, y: r.y + box[1] / 0.75, width: (box[2] - box[0]) / 0.75, height: (box[3] - box[1]) / 0.75 }, captureBeyondViewport: true });
  const im = await loadImage(buf); const c = createCanvas(im.width, im.height); const x = c.getContext('2d'); x.drawImage(im, 0, 0);
  return { w: im.width, h: im.height, d: x.getImageData(0, 0, im.width, im.height).data, k: im.width / (box[2] - box[0]) };
}
links.forEach((l, i) => Object.assign(l, info[i], { under: under[i] }));
const rows = [];
for (const l of links) { const cy = (l.b[1] + l.b[3]) / 2; const r = rows.find((r) => r.page === l.t.page && Math.abs(r.cy - cy) < 8); if (r) r.links.push(l); else rows.push({ page: l.t.page, cy, links: [l] }); }
for (const r of rows) {
  const bx = [Math.min(...r.links.map((l) => l.b[0])), Math.min(...r.links.map((l) => l.b[1])), Math.max(...r.links.map((l) => l.b[2])), Math.max(...r.links.map((l) => l.b[3]))];
  const pad = 6; const box = [bx[0] - pad, bx[1] - pad, bx[2] + pad, bx[3] + pad].map((v) => Math.max(0, v));
  const S = await shot(r.page, box); const ring = [];
  const inLink = (x, y) => r.links.some((l) => x >= l.b[0] - 1 && x <= l.b[2] + 1 && y >= l.b[1] - 1 && y <= l.b[3] + 1);
  for (let y = 0; y < S.h; y += 2) for (let x = 0; x < S.w; x += 2) { const X = box[0] + x / S.k, Y = box[1] + y / S.k; if (inLink(X, Y)) continue; const i = (y * S.w + x) * 4; ring.push([S.d[i], S.d[i + 1], S.d[i + 2]]); }
  ring.sort((p, q) => lum(p) - lum(q)); const bg = ring[Math.floor(ring.length / 2)] || [255, 255, 255];
  // leftover ink inside each link box (an icon baked into an image underneath)?
  for (const l of r.links) {
    let worst = 0;
    for (let y = Math.ceil((l.b[1] - box[1]) * S.k) + 2; y < (l.b[3] - box[1]) * S.k - 2; y += 2) {
      const xl = Math.max(0, Math.floor((l.b[0] - box[0]) * S.k) - 3), xr = Math.min(S.w - 1, Math.ceil((l.b[2] - box[0]) * S.k) + 3);
      const L = (y * S.w + xl) * 4, R = (y * S.w + xr) * 4;
      for (let x = xl + 4; x < xr - 3; x += 2) { const t = (x - xl) / (xr - xl); const i = (y * S.w + x) * 4; for (let j = 0; j < 3; j++) worst = Math.max(worst, Math.abs(S.d[i + j] - (S.d[L + j] * (1 - t) + S.d[R + j] * t))); }
    }
    l.baked = worst > 40;
    // a baked tile can be larger than the link box: grow the area to paint out until its edges show plain background
    const p = [...l.b]; const off = (x, y) => { const X = Math.round((x - box[0]) * S.k), Y = Math.round((y - box[1]) * S.k); if (X < 0 || Y < 0 || X >= S.w || Y >= S.h) return 0; const i = (Y * S.w + X) * 4; return Math.max(Math.abs(S.d[i] - bg[0]), Math.abs(S.d[i + 1] - bg[1]), Math.abs(S.d[i + 2] - bg[2])); };
    const busy = (pts) => pts.filter(([x, y]) => off(x, y) > 35).length > pts.length * 0.1;
    const line = (x0, y0, x1, y1) => Array.from({ length: 24 }, (_, k) => [x0 + (x1 - x0) * k / 23, y0 + (y1 - y0) * k / 23]);
    for (let s = 0; s < 8 && busy(line(p[0], p[1], p[2], p[1])); s++) p[1] -= 0.5;
    for (let s = 0; s < 8 && busy(line(p[0], p[3], p[2], p[3])); s++) p[3] += 0.5;
    for (let s = 0; s < 8 && busy(line(p[0], p[1], p[0], p[3])); s++) p[0] -= 0.5;
    for (let s = 0; s < 8 && busy(line(p[2], p[1], p[2], p[3])); s++) p[2] += 0.5;
    l.paint = p;
  }
  r.bg = toHex(bg); r.lum = Math.round(lum(bg));
  r.mode = r.links.every((l) => l.hasIcon) ? 'done' : r.lum < DARK ? 'dark' : r.lum > 200 ? 'light' : 'apply';
}
await browser.close();

// ---------- edits
const edits = []; const report = []; const removed = new Set(); const imgEdits = new Map();
const tagOfD = (d) => tags[map[d]];
for (const r of rows) {
  const nets = r.links.map((l) => l.net + (l.net === 'x' && /twitter\.com/i.test(l.href) ? ' (twitter.com URL kept)' : '')).join(', ');
  const head = `p${r.page} row y≈${Math.round(r.cy)}pt [${nets}]; footer background ${r.bg} (luminance ${r.lum})`;
  if (r.mode === 'done') { report.push(`${head}: already fixed (svg.social-icon present), skipped`); continue; }
  if (r.mode === 'dark' && !force) { report.push(`${head}: DARK footer (< ${DARK}): source icons kept exactly, tiles included (CLAUDE.md exception 2026-12-01). Nothing changed`); continue; }
  if (r.mode === 'light' && !force) { report.push(`${head}: LIGHT footer: plain white icons would not show. Nothing changed; ask the user (or --force)`); continue; }
  const notes = [];
  for (const l of r.links) {
    if (l.hasIcon) { notes.push(`${l.net}: already fixed`); continue; }
    // remove icon/tile elements over the link (outermost only)
    const over = l.over.map(tagOfD).filter(Boolean).filter((t) => !l.over.map(tagOfD).some((o) => o && o !== t && o.start < t.start && o.close && o.close[1] >= (t.close ? t.close[1] : t.end)));
    for (const t of over) { if (removed.has(t.i)) continue; removed.add(t.i); edits.push({ start: t.start, end: t.close ? t.close[1] : t.end, text: '' }); }
    // strip tile styling from the link itself
    const st = getAttr(html, l.t, 'style'); let tile = '';
    if (st) { const s2 = st.value.replace(/(^|;)\s*(background(-color|-image)?|border(-[a-z-]+)?|box-shadow|outline)\s*:[^;]*/gi, (m, p1) => { tile = 'tile style'; return p1; }).replace(/;{2,}/g, ';'); if (s2 !== st.value) edits.push({ start: st.start, end: st.end, text: s2 }); }
    // icon baked into an image underneath: paint it out
    let baked = '';
    if (l.baked && l.under) {
      const it = tagOfD(l.under.d); const sa = it && (getAttr(html, it, 'src') || getAttr(html, it, 'href'));
      if (sa) { const e = imgEdits.get(it.i) || imgEdits.set(it.i, { t: it, attr: sa, box: l.under.box, rects: [] }).get(it.i); e.rects.push(l.paint); baked = 'baked icon painted out of the image below'; }
    } else if (l.baked) baked = 'WARNING: something is still drawn under the link (not an <img>): check by eye';
    // white SVG icon inside the link
    const bw = l.b[2] - l.b[0], bh = l.b[3] - l.b[1]; const s = Math.min(bw, bh) * SIZE;
    const svg = `<svg class="social-icon" data-net="${l.net}" viewBox="0 0 24 24" style="position:absolute;left:${((bw - s) / 2).toFixed(2)}pt;top:${((bh - s) / 2).toFixed(2)}pt;width:${s.toFixed(2)}pt;height:${s.toFixed(2)}pt" aria-hidden="true">${ICONS[l.net]}</svg>`;
    const at = l.t.close ? l.t.close[0] : l.t.end; edits.push({ start: at, end: at, text: svg });
    if (!/position\s*:\s*absolute/.test(st?.value || '') && !/\babs\b/.test(getAttr(html, l.t, 'class')?.value || '')) notes.push(`${l.net}: link is not absolutely positioned; check the icon position`);
    notes.push(`${l.net}: white icon ${s.toFixed(1)}pt${over.length ? `, removed ${over.map((t) => describe(html, t)).join(' + ')}` : ''}${tile ? ', link tile styling removed' : ''}${baked ? `, ${baked}` : ''}`);
  }
  report.push(`${head}: plain white icons, no tiles\n    ${notes.join('\n    ')}`);
}
for (const e of imgEdits.values()) {
  const m = e.attr.value.match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/s); if (!m) continue;
  const im = await loadImage(Buffer.from(m[2], 'base64')); const c = createCanvas(im.width, im.height); const x = c.getContext('2d'); x.drawImage(im, 0, 0);
  const d = x.getImageData(0, 0, im.width, im.height); const D = d.data; const [bx0, by0, bx1, by1] = e.box; const kx = im.width / (bx1 - bx0), ky = im.height / (by1 - by0);
  for (const rb of e.rects) {
    const X0 = Math.max(0, Math.floor((rb[0] - 1 - bx0) * kx)), X1 = Math.min(im.width - 1, Math.ceil((rb[2] + 1 - bx0) * kx)), Y0 = Math.max(0, Math.floor((rb[1] - 1 - by0) * ky)), Y1 = Math.min(im.height - 1, Math.ceil((rb[3] + 1 - by0) * ky));
    const L = Math.max(0, X0 - 2), R = Math.min(im.width - 1, X1 + 2);
    for (let y = Y0; y <= Y1; y++) for (let xx = X0; xx <= X1; xx++) { const t = (xx - L) / Math.max(1, R - L); const i = (y * im.width + xx) * 4, li = (y * im.width + L) * 4, ri = (y * im.width + R) * 4; for (let j = 0; j < 4; j++) D[i + j] = Math.round(D[li + j] * (1 - t) + D[ri + j] * t); }
  }
  x.putImageData(d, 0, 0); const jpg = /jpe?g/.test(m[1]);
  edits.push({ start: e.attr.start, end: e.attr.end, text: `data:image/${jpg ? 'jpeg' : 'png'};base64,${(jpg ? c.toBuffer('image/jpeg', 92) : c.toBuffer('image/png')).toString('base64')}` });
}
console.log(`fix-socials${dry ? ' (dry run)' : ''}: ${links.length} social link(s) in ${rows.length} row(s), ${path.basename(file)}`);
console.log(report.map((r) => '  ' + r).join('\n'));
if (!dry && edits.length) { const bak = backupHtml(file); fs.writeFileSync(file, splice(html, edits)); console.log(`backup: ${bak}\nwritten: ${file}\nnext: re-export the PDF, then look once: node tools/crop.mjs jobs/<slug> <page> <x0> <y0> <x1> <y1>`); }
else if (!edits.length) console.log('nothing changed');
