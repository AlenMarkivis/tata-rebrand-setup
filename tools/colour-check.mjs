#!/usr/bin/env node
// Every colour in the output, in one text report, so colours are verified from text and not by viewing page images.
//   1. HTML (Chrome DOM, the source of truth): text, fills, borders, shadows, SVG fill/stroke, CSS + SVG gradient stops,
//      each with its page, box in pt (top-left origin, as crop.mjs) and element (tag.class[line id]).
//   2. Embedded raster images: dominant colours of flat areas (antialiasing, near-white and near-black ignored); photos
//      (continuous tone) report only strong colour accents.
//   3. Rendered output PDF (Chrome render, cached): flat colours that no HTML colour explains (opacity, blends).
//   4. Output PDF vector colours (as check-pdf.mjs) that the HTML pass did not see.
// Swatches = CLAUDE.md "Colour palette" (tools/lib/colours.mjs). Logos (class/id "logo", data-logo, data-art="keep", brand
// alt text) are listed apart: never recoloured, never asked. The job's colour scope (the S- COLOUR row,
// "Colour scope: all | none | <sections>") is printed at the top; each row says whether it is in scope (page level).
// Usage: node tools/colour-check.mjs jobs/<slug> [qcDir=03-qc1] [--scale 1.5] [--pages 2,3]
// --pages: report only those pages (partial recheck).
// Writes <job>/<qcDir>/colour-checks.md. Exit code 2 when an old-palette colour (ours to fix) is in scope.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { CHROME, mdEsc, parsePages } from './lib/common.mjs';
import { openPdf, pageGraphics } from './lib/pdf.mjs';
import { jobPdfs, ensureRenders, pageFile } from './lib/renders.mjs';
import { PALETTE, OLD, OLD_ROLE, rgb, toHex, dist, sat, isSwatch, nearestSwatch, swatchLabel, swatchBlend, readColourScope, scopeOf } from './lib/colours.mjs';
import { scanHtml, alignDom, inLogo, describe } from './lib/html.mjs';

const a = process.argv.slice(2);
const [job, qcName = '03-qc1'] = a.filter((x, i) => !x.startsWith('--') && !(i > 0 && ['--scale', '--pages'].includes(a[i - 1])));
const PAGES = parsePages(a); const onPage = (p) => !PAGES || PAGES.has(+p);
if (!job) { console.error('Usage: colour-check.mjs jobs/<slug> [qcDir] [--scale 1.5]'); process.exit(1); }
const SCALE = a.includes('--scale') ? +a[a.indexOf('--scale') + 1] : 1.5;
const J = path.resolve(job); const Q = path.join(J, qcName); fs.mkdirSync(Q, { recursive: true });
const B = path.join(J, '02-build');
const { out: pdfFile } = jobPdfs(J);
const htmls = fs.readdirSync(B).filter((f) => f.endsWith('.html') && !/\.v\d+(?:[-.][^/]*)?\.html$|\.(bak|pre-[\w-]+)\.html$/.test(f));
const htmlName = htmls.find((f) => f.replace(/\.html$/, '') === path.basename(pdfFile, '.pdf')) || htmls[0];
if (!htmlName) { console.error('no .html in 02-build'); process.exit(1); }
const htmlFile = path.join(B, htmlName);
const scope = readColourScope(path.join(J, 'approved-change-map.md'));

// ---------- 1. HTML colours via Chrome
const html = fs.readFileSync(htmlFile, 'utf8'); const tags = scanHtml(html);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
const pg = await browser.newPage();
await pg.setViewport({ width: 1600, height: 1200 });
await pg.goto(pathToFileURL(htmlFile).href, { waitUntil: 'load', timeout: 180000 });
const dom = await pg.evaluate(() => {
  const hex = (s) => { const m = String(s).match(/rgba?\(([^)]+)\)/); if (!m) return null; const v = m[1].split(/[,\s/]+/).filter(Boolean).map(Number); const al = v.length > 3 ? v[3] : 1; return { hex: '#' + v.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, '0')).join('').toUpperCase(), alpha: al }; };
  const all = [...document.querySelectorAll('*')]; const names = all.map((e) => e.tagName.toLowerCase());
  const opac = new Map(); const op = (el) => { if (!el || el.nodeType !== 1) return 1; if (opac.has(el)) return opac.get(el); const v = +getComputedStyle(el).opacity * op(el.parentElement); opac.set(el, v); return v; };
  const srcs = []; const srcId = (s) => { let i = srcs.indexOf(s); if (i < 0) { srcs.push(s); i = srcs.length - 1; } return i; };
  const stopsOf = (id) => { let g = document.getElementById(id); const seen = new Set(); while (g && !g.querySelector('stop') && g.href && g.href.baseVal && !seen.has(g)) { seen.add(g); g = document.getElementById(g.href.baseVal.replace(/^#/, '')); } return g ? [...g.querySelectorAll('stop')].map((s) => { const c = hex(getComputedStyle(s).stopColor); if (c) c.alpha *= +getComputedStyle(s).stopOpacity; return c; }).filter(Boolean) : null; };
  const SHAPES = new Set(['rect', 'circle', 'ellipse', 'path', 'polygon', 'polyline', 'line', 'text', 'tspan', 'use', 'textpath']);
  const pages = [...document.querySelectorAll('section.page')].map((s) => { const r = s.getBoundingClientRect(); return { page: +s.dataset.page, w: r.width * 0.75, h: r.height * 0.75 }; });
  const els = [];
  all.forEach((el, d) => {
    const sec = el.closest('section.page'); if (!sec || el === sec && false) return;
    const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const r = el.getBoundingClientRect(); const sr = sec.getBoundingClientRect();
    if (r.width < 0.5 && r.height < 0.5) return;
    const box = [(r.left - sr.left) * 0.75, (r.top - sr.top) * 0.75, (r.right - sr.left) * 0.75, (r.bottom - sr.top) * 0.75].map((v) => +v.toFixed(1));
    const o = op(el); const items = []; const add = (type, prop, c) => { if (c && c.alpha * o > 0.02) items.push({ type, prop, hex: c.hex, alpha: +(c.alpha * o).toFixed(2) }); };
    const tag = el.tagName.toLowerCase(); const isSvg = el instanceof SVGElement;
    if (!isSvg && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) add('text', 'color', hex(cs.color));
    if (!isSvg || tag === 'svg') {
      const bg = hex(cs.backgroundColor); const masked = cs.webkitMaskImage && cs.webkitMaskImage !== 'none' || cs.maskImage && cs.maskImage !== 'none';
      if (bg && bg.alpha > 0) add(masked ? 'shape (masked)' : el === sec ? 'page background' : 'shape', 'background', bg);
      const sides = ['Top', 'Right', 'Bottom', 'Left'].filter((s) => parseFloat(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== 'none');
      for (const c of new Set(sides.map((s) => cs[`border${s}Color`]))) add('border', 'border', hex(c));
      for (const sh of [cs.boxShadow, cs.textShadow]) if (sh && sh !== 'none') for (const m of sh.match(/rgba?\([^)]+\)/g) || []) add('shadow', 'shadow', hex(m));
      const bi = cs.backgroundImage;
      if (bi && bi !== 'none') {
        if (/gradient\(/.test(bi)) for (const m of bi.match(/rgba?\([^)]+\)/g) || []) add('gradient', 'background-image', hex(m));
        for (const m of bi.matchAll(/url\("?(data:image\/[^")]+)"?\)/g)) items.push({ type: 'image', prop: 'background-image', src: srcId(m[1]) });
      }
    }
    if (isSvg && SHAPES.has(tag)) {
      for (const prop of ['fill', 'stroke']) {
        const v = cs[prop]; if (!v || v === 'none') continue; if (prop === 'stroke' && parseFloat(cs.strokeWidth) === 0) continue;
        const u = v.match(/url\("?#([^")]+)"?\)/);
        if (u) { const st = stopsOf(u[1]); if (st) st.forEach((c) => add('gradient', `${prop} url(#${u[1]})`, { hex: c.hex, alpha: c.alpha * +cs[`${prop}Opacity`] })); }
        else { const c = hex(v); if (c) { c.alpha *= +cs[`${prop}Opacity`]; add(tag === 'text' || tag === 'tspan' ? 'text' : 'svg', prop, c); } }
      }
    }
    if (tag === 'img' && /^data:image\//.test(el.getAttribute('src') || '')) items.push({ type: 'image', prop: 'img', src: srcId(el.getAttribute('src')), natural: [el.naturalWidth, el.naturalHeight] });
    if (tag === 'image') { const h = el.getAttribute('href') || el.getAttribute('xlink:href') || ''; if (/^data:image\//.test(h)) items.push({ type: 'image', prop: 'svg image', src: srcId(h) }); }
    if (items.length) els.push({ d, page: +sec.dataset.page, box, items, text: (el.textContent || '').trim().slice(0, 32) });
  });
  return { names, els, srcs, pages };
});
await browser.close();
let tagOf = () => null;
try { const map = alignDom(dom.names, tags); tagOf = (d) => (map[d] >= 0 ? tags[map[d]] : null); } catch (e) { console.warn(`colour-check: ${e.message}; logo detection off`); }
const pageH = Object.fromEntries(dom.pages.map((p) => [p.page, p.h]));
dom.els = dom.els.filter((e) => onPage(e.page)); dom.pages = dom.pages.filter((p) => onPage(p.page));
for (const e of dom.els) { const t = tagOf(e.d); e.logo = t ? !!inLogo(html, tags, t) : false; e.desc = t ? describe(html, t) : dom.names[e.d]; }

// ---------- clustering of raster pixels (images and renders)
// Flat pixels only (all 4 neighbours within 6 per channel): antialiasing and edges drop out. Near-white/near-black ignored.
function clusters(d, w, h, { flat = true, skip = null, merge = 18, minAlpha = 200 } = {}) {
  const bins = new Map(); let counted = 0, opaque = 0;
  const near = (i, j) => Math.abs(d[i] - d[j]) <= 6 && Math.abs(d[i + 1] - d[j + 1]) <= 6 && Math.abs(d[i + 2] - d[j + 2]) <= 6;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = (y * w + x) * 4; if (d[i + 3] < minAlpha) continue; opaque++;
    if (skip && skip(x, y)) continue;
    const r = d[i], g = d[i + 1], b = d[i + 2]; const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if ((mn >= 235 && mx - mn < 14) || mx <= 35) continue;
    if (flat && !(near(i, i - 4) && near(i, i + 4) && near(i, i - w * 4) && near(i, i + w * 4))) continue;
    counted++;
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3); let B = bins.get(k);
    if (!B) bins.set(k, (B = { n: 0, s: [0, 0, 0], x0: x, y0: y, x1: x, y1: y }));
    B.n++; B.s[0] += r; B.s[1] += g; B.s[2] += b; if (x < B.x0) B.x0 = x; if (x > B.x1) B.x1 = x; if (y < B.y0) B.y0 = y; if (y > B.y1) B.y1 = y;
  }
  const cl = [];
  for (const B of [...bins.values()].sort((p, q) => q.n - p.n)) {
    const m = B.s.map((v) => v / B.n); const c = cl.find((c) => dist(c.s.map((v) => v / c.n), m) <= merge);
    if (c) { c.n += B.n; c.s = c.s.map((v, k) => v + B.s[k]); c.x0 = Math.min(c.x0, B.x0); c.y0 = Math.min(c.y0, B.y0); c.x1 = Math.max(c.x1, B.x1); c.y1 = Math.max(c.y1, B.y1); }
    else cl.push({ ...B, s: [...B.s] });
  }
  return { counted, opaque, list: cl.map((c) => ({ hex: toHex(c.s.map((v) => v / c.n)), n: c.n, share: c.n / Math.max(1, counted), box: [c.x0, c.y0, c.x1 + 1, c.y1 + 1] })) };
}
async function pixels(buf, maxSide) {
  const im = await loadImage(buf); const k = Math.min(1, maxSide / Math.max(im.width, im.height));
  const w = Math.max(3, Math.round(im.width * k)), h = Math.max(3, Math.round(im.height * k));
  const c = createCanvas(w, h); const x = c.getContext('2d'); x.drawImage(im, 0, 0, w, h);
  return { w, h, d: x.getImageData(0, 0, w, h).data };
}
const dataBuf = (src) => { const m = src.match(/^data:([^;,]+)(;base64)?,(.*)$/s); return m ? (m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]))) : null; };

// ---------- 2. embedded images
const imgInfo = [];
for (let s = 0; s < dom.srcs.length; s++) {
  try {
    const P = await pixels(dataBuf(dom.srcs[s]), 500);
    const flat = clusters(P.d, P.w, P.h, { merge: 24 });
    const photo = flat.opaque > 0 && flat.counted / flat.opaque < 0.35;
    let list;
    if (!photo) list = flat.list.filter((c) => c.share >= 0.01 && c.n >= 40);
    else { const all = clusters(P.d, P.w, P.h, { flat: false, merge: 40 }); list = all.list.filter((c) => c.share >= 0.03 && sat(rgb(c.hex)) >= 60); }
    // raster: within Δ4 of a swatch = the swatch; on the line between two swatches = gradient/tint/antialiasing
    const blends = list.filter((c) => nearestSwatch(c.hex)[1] > 4 && swatchBlend(rgb(c.hex))).length;
    list = list.map((c) => (nearestSwatch(c.hex)[1] <= 4 ? { ...c, hex: nearestSwatch(c.hex)[0] } : c)).filter((c) => isSwatch(c.hex) || !swatchBlend(rgb(c.hex)));
    const off = list.filter((c) => !isSwatch(c.hex)); const minor = Math.max(0, off.length - 6);
    list = [...list.filter((c) => isSwatch(c.hex)), ...off.slice(0, 6)];
    imgInfo[s] = { w: P.w, h: P.h, photo, list, blends, minor, kb: Math.round(dom.srcs[s].length * 0.75 / 1024) };
  } catch (e) { imgInfo[s] = { err: e.message.slice(0, 80) }; }
}

// ---------- rows
let blendCount = 0; const minorNotes = [];
const rows = []; const logoRows = []; const swUse = new Map(); const photos = []; const undecoded = [];
const srcEx = path.join(J, '01-analysis/source/extract.json');
const srcCols = fs.existsSync(srcEx) ? Object.fromEntries(JSON.parse(fs.readFileSync(srcEx, 'utf8')).pages.map((p) => [p.page, new Set((p.colours || []).map(([h]) => h.toUpperCase()))])) : null;
const srcAll = srcCols ? new Set(Object.values(srcCols).flatMap((s) => [...s])) : null;
const pageHex = new Map(); // page → Set(hex) declared in HTML (for the render pass)
function addRow(r) {
  (pageHex.get(r.page) || pageHex.set(r.page, new Set()).get(r.page)).add(r.hex);
  if (isSwatch(r.hex)) { const u = swUse.get(r.hex) || swUse.set(r.hex, { types: {}, pages: new Set() }).get(r.hex); u.types[r.type] = (u.types[r.type] || 0) + 1; u.pages.add(r.page); return; }
  const list = r.logo ? logoRows : rows;
  const key = `${r.hex}|${r.page}|${r.type}`; let g = list.find((x) => x.key === key);
  if (!g) list.push((g = { key, hex: r.hex, page: r.page, type: r.type, n: 0, boxes: [], descs: [], alphas: new Set(), share: 0, inSrc: r.inSrc }));
  g.n++; if (g.boxes.length < 3) g.boxes.push(r.box); else g.more = (g.more || 0) + 1;
  if (r.desc && g.descs.length < 2 && !g.descs.includes(r.desc)) g.descs.push(r.desc);
  if (r.alpha != null && r.alpha < 0.98) g.alphas.add(r.alpha); if (r.share) g.share = Math.max(g.share, r.share); if (r.note) g.note = r.note;
}
const coverBoxes = new Map(); // page → boxes of images / gradients / logos (excluded from the render pass)
const cover = (p, b) => (coverBoxes.get(p) || coverBoxes.set(p, []).get(p)).push(b);
for (const e of dom.els) {
  const desc = `${e.desc}${e.text && !/^(img|image|svg)/.test(e.desc) ? ` "${e.text}"` : ''}`;
  if (e.logo) cover(e.page, e.box);
  for (const it of e.items) {
    if (it.type === 'image') {
      cover(e.page, e.box); const I = imgInfo[it.src];
      if (!I || I.err) { undecoded.push(`p${e.page} ${e.desc} [${e.box.join(', ')}]: ${I?.err || 'not decoded'}`); continue; }
      if (I.photo) photos.push({ page: e.page, box: e.box, desc: e.desc, kb: I.kb, accents: I.list.map((c) => c.hex), logo: e.logo });
      const [x0, y0, x1, y1] = e.box; const sx = (x1 - x0) / I.w, sy = (y1 - y0) / I.h;
      blendCount += I.blends; if (I.minor) minorNotes.push(`p${e.page} ${e.desc}: ${I.minor} more minor non-swatch colour(s) not listed`);
      for (const c of I.list) addRow({ hex: c.hex, page: e.page, type: I.photo ? 'image (photo accent)' : 'image', box: [x0 + c.box[0] * sx, y0 + c.box[1] * sy, x0 + c.box[2] * sx, y0 + c.box[3] * sy].map((v) => +v.toFixed(0)), desc: `${e.desc} (${it.prop})`, share: c.share, logo: e.logo, inSrc: '-' });
      continue;
    }
    if (it.type === 'gradient') cover(e.page, e.box);
    addRow({ hex: it.hex, page: e.page, type: it.type, box: e.box, desc, alpha: it.alpha, logo: e.logo, inSrc: srcCols ? (srcCols[e.page]?.has(it.hex) ? 'yes' : srcAll.has(it.hex) ? 'other page' : 'no') : '?' });
  }
}

// ---------- 3. rendered output pages: flat colours no HTML colour explains
const rdir = ensureRenders(J, qcName, 'out', 'full', SCALE);
for (const p of dom.pages) {
  const f = pageFile(rdir, p.page); if (!fs.existsSync(f)) continue;
  const P = await pixels(fs.readFileSync(f), 1e9); const k = SCALE; // px per pt
  const boxes = (coverBoxes.get(p.page) || []).map((b) => b.map((v) => v * SCALE));
  const cl = clusters(P.d, P.w, P.h, { skip: (x, y) => boxes.some((b) => x >= b[0] - 1 && x <= b[2] + 1 && y >= b[1] - 1 && y <= b[3] + 1) });
  const declared = [...(pageHex.get(p.page) || [])].map(rgb);
  for (const c of cl.list) {
    if (c.n < 60) continue; const cr = rgb(c.hex);
    if (nearestSwatch(cr)[1] <= 7 || declared.some((d) => dist(d, cr) <= 7)) continue;
    if (swatchBlend(cr)) { blendCount++; continue; }
    addRow({ hex: c.hex, page: p.page, type: 'render only', box: c.box.map((v) => +(v / k).toFixed(0)), desc: 'rendered pixels (opacity / blend / overlap: not a declared colour)', share: c.share, inSrc: '-' });
  }
}

// ---------- 4. output PDF vector colours the HTML pass did not see
const doc = await openPdf(pdfFile);
for (let p = 1; p <= doc.numPages; p++) {
  if (!onPage(p)) continue;
  const g = await pageGraphics(await doc.getPage(p)); const seen = pageHex.get(p) || new Set();
  for (const [h, n] of g.colours) { const H = h.toUpperCase(); if (!/^#[0-9A-F]{6}$/.test(H) || isSwatch(H) || seen.has(H)) continue; addRow({ hex: H, page: p, type: 'pdf vector', box: null, desc: `${n} paint op(s) in the PDF, not found in the HTML`, inSrc: srcCols ? (srcCols[p]?.has(H) ? 'yes' : 'no') : '?' }); }
}

// ---------- report
const scopeTxt = scope ? `\`${scope.raw}\` (${scope.row})` : 'not set in the change map: treat the whole document as in scope and say "colour scope not given"';
const fb = (b) => (b ? `${b[0]},${b[1]}–${b[2]},${b[3]}` : '-');
const action = (r, inScope) => {
  const old = OLD.includes(r.hex);
  if (inScope === 'no') return r.inSrc === 'no' ? '**ERROR**: out of scope but not in the source (recoloured by us?): restore the source colour' : 'keep as source (out of scope, no question)';
  if (old) return r.inSrc === 'no' || r.type.startsWith('image') ? `**ERROR** (ours): use ${OLD_ROLE[r.hex] || swatchLabel(r.hex)}` : `**ERROR**: source colour inside the scope, recolour by role: ${OLD_ROLE[r.hex] || swatchLabel(r.hex)}`;
  if (r.type === 'render only') return 'check: a blend of declared colours (opacity/overlap). If visible as its own colour, flag it';
  if (nearestSwatch(r.hex)[1] < 6 && r.type !== 'image' && !r.type.startsWith('image')) return `near-miss: use the exact swatch ${nearestSwatch(r.hex)[0]}`;
  if (r.inSrc === 'no' && !r.type.startsWith('image')) return 'not in the source: ours? use a swatch, or FLAG + ask';
  return `FLAG + ask (OPEN question)${inScope === '?' ? '; scope unclear' : ''}`;
};
let errors = 0;
const body = rows.sort((x, y) => x.page - y.page || x.hex.localeCompare(y.hex)).map((r) => {
  const inScope = scope ? scopeOf(scope, r.page, r.boxes[0], pageH[r.page]) : 'yes';
  const act = action(r, inScope); if (/ERROR/.test(act)) errors++;
  const extra = [r.alphas.size ? `α ${[...r.alphas].slice(0, 3).join('/')}` : '', r.share ? `${Math.round(r.share * 100)}% of ${r.type === 'render only' ? 'flat page px' : 'image'}` : '', r.note || ''].filter(Boolean).join('; ');
  return `| \`${r.hex}\` | ${swatchLabel(r.hex)} | ${r.type} | ${r.page} | ${r.boxes.map(fb).join('; ')}${r.more ? ` (+${r.more})` : ''} | ${mdEsc(r.descs.join('; '))}${extra ? ` (${extra})` : ''} | ${r.n} | ${inScope} | ${r.inSrc} | ${act} |`;
});
const distinct = new Set(rows.map((r) => r.hex)).size;
let md = `# Colour checks: ${path.basename(J)} / ${qcName}\n\n${PAGES ? `**PARTIAL: pages ${[...PAGES].join(', ')} only.**\n\n` : ''}Run ${new Date().toISOString().slice(0, 16)} on \`${htmlName}\` + \`${path.basename(pdfFile)}\` (render ×${SCALE}).\n\n`;
md += `**Colour scope:** ${scopeTxt}\n\n**Result:** ${rows.length ? `${distinct} non-swatch colour(s) in ${rows.length} row(s)` : '✅ every colour outside logos is a client swatch'}${errors ? `, **${errors} ERROR row(s)** (ours to fix)` : ''}; ${logoRows.length} logo row(s) (never changed, not asked); ${photos.length} photo(s).\n\n`;
md += `Boxes are pt from the top-left (zoom with \`node tools/crop.mjs ${job.replace(/\\/g, '/')} <page> <x0> <y0> <x1> <y1>\`). "In source": the hex is a vector/text colour of the same source page (yes), another page, or not (no); \`-\` = raster, not compared. Raster rows are dominant colours of flat areas: tints of a swatch inside images still count as non-swatch.\n\n`;
md += `## Non-swatch colours\n\n` + (body.length ? `| Hex | Nearest swatch | Type | Page | Box pt (x0,y0–x1,y1) | Element | n | In scope | In source | Action |\n|---|---|---|---|---|---|---|---|---|---|\n${body.join('\n')}\n` : '_none_\n');
md += `\n## Logos (never recoloured, never asked)\n\n` + (logoRows.length ? `| Hex | Type | Page | Box pt | Element |\n|---|---|---|---|---|\n` + logoRows.map((r) => `| \`${r.hex}\` | ${r.type} | ${r.page} | ${r.boxes.map(fb).join('; ')} | ${mdEsc(r.descs.join('; '))} |`).join('\n') + '\n' : '_none detected_ (logos are recognised by class/id "logo", data-logo, data-art="keep" or a brand alt text; logos baked into a page image are not)\n');
md += `\n## Photos (continuous tone; only strong colour accents ≥ 3% are listed above)\n\n` + (photos.length ? photos.map((p) => `- p${p.page} ${p.desc} [${fb(p.box.map(Math.round))}] ${p.kb} kB${p.accents.length ? `: accents ${p.accents.map((h) => `\`${h}\``).join(' ')}` : ': no strong accents'}${p.logo ? ' (logo)' : ''}`).join('\n') + '\n' : '_none_\n');
md += `\n_Raster colours not listed: ${blendCount} cluster(s) that are blends of swatches (gradient steps, tints, antialiasing; neutral greys included)._${minorNotes.length ? '\n' + minorNotes.map((n) => `- ${n}`).join('\n') : ''}\n`;
if (undecoded.length) md += `\n## Images not decoded (check by eye)\n\n${undecoded.map((u) => `- ${u}`).join('\n')}\n`;
md += `\n## Swatch colours used\n\n| Hex | Name | Uses by type | Pages |\n|---|---|---|---|\n` + [...swUse.entries()].sort((x, y) => Object.keys(PALETTE).indexOf(x[0]) - Object.keys(PALETTE).indexOf(y[0])).map(([h, u]) => `| \`${h}\` | ${PALETTE[h]} | ${Object.entries(u.types).map(([t, n]) => `${t} ${n}`).join(', ')} | ${[...u.pages].sort((x, y) => x - y).join(', ')} |`).join('\n') + '\n';
md += `\n## Fix with\n\n- Vector/CSS/SVG/gradient colours: \`node tools/recolor.mjs ${path.relative(process.cwd(), htmlFile).replace(/\\/g, '/')} --map "#OLD=#NEW" [--page N] [--selector "<css>"] --dry-run\`, then without \`--dry-run\`.\n- Colours inside images: the same with \`--images\` (shifts pixels near the source colour, keeps antialiasing; logos skipped).\n- Re-export the PDF and re-run this check. FLAG rows are questions for the user, not fixes.\n`;
fs.writeFileSync(path.join(Q, 'colour-checks.md'), md);
console.log(`colour-check: ${distinct} non-swatch colour(s), ${errors} error row(s), ${logoRows.length} logo row(s) → ${path.join(Q, 'colour-checks.md')}`);
process.exitCode = errors ? 2 : 0;
