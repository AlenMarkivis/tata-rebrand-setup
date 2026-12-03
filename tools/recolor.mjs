#!/usr/bin/env node
// Recolour the job HTML (the source of truth; re-export the PDF afterwards) within a scope, without touching logos.
// Covers inline styles (color, background, borders, shadows, CSS gradients), <style> rules, SVG fill/stroke/stop-color
// attributes and gradient stops; with --images also the pixels of embedded raster images (PNG/JPEG/WebP): pixels near a
// source colour are shifted by (target − source), antialiased edges and tints against white/black proportionally, so
// texture, alpha and smooth edges are kept (no posterising).
// Usage: node tools/recolor.mjs <html> --map "#195ED0=#003080,#3877DD=#144CA7" [--page N[,M]] [--selector "<css>"]
//          [--exclude "<css>" | "pN:x0,y0,x1,y1;…"] [--images] [--tolerance N] [--no-tints] [--dry-run]
//   --page       only elements inside <section data-page="N">. <style> rules and <defs> outside the pages are global:
//                they are left alone (and listed) when --page/--selector/--exclude narrow the scope
//   --selector   only elements matching the CSS selector (or inside one), e.g. ".t[data-line^='P2.']", "svg rect"
//   --exclude    skip elements matching a CSS selector, or regions in pt from the page top-left ("p1:0,780,595,842");
//                in a region, image pixels are protected too (logos baked into a page image)
//   --tolerance  RGB distance that still counts as the source colour: vector default 0 (exact hex), images default 32
//   --no-tints   images: only shift pixels within the tolerance (no antialias/tint handling)
// Logos are always skipped: class/id "logo", data-logo, data-art="keep", url(#…logo…) filters, brand alt text (see
// tools/lib/html.mjs). Backs up the HTML as <name>.vN.html before writing. Prints a per-page summary.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { CHROME } from './lib/common.mjs';
import { rgb, toHex, dist, parseColour, COLOUR_RE } from './lib/colours.mjs';
import { scanHtml, getAttr, inLogo, describe, alignDom, backupHtml, splice } from './lib/html.mjs';

const a = process.argv.slice(2); const opt = (k) => (a.includes(k) ? a[a.indexOf(k) + 1] : null);
const file = a[0]; const mapArg = opt('--map');
if (!file || !mapArg || !fs.existsSync(file)) { console.error('Usage: recolor.mjs <html> --map "#OLD=#NEW,…" [--page N[,M]] [--selector css] [--exclude css|pN:x0,y0,x1,y1] [--images] [--tolerance N] [--no-tints] [--dry-run]'); process.exit(1); }
const MAP = mapArg.split(',').map((p) => p.split('=').map((s) => s.trim())).map(([f, t]) => {
  const F = parseColour(f), T = parseColour(t); if (!F || !T) { console.error(`bad --map entry "${f}=${t}"`); process.exit(1); }
  return { from: F.hex, to: T.hex, fr: rgb(F.hex), tr: rgb(T.hex) };
});
const pages = opt('--page') ? new Set(opt('--page').split(',').map(Number)) : null;
const selector = opt('--selector'); const excl = opt('--exclude');
const regions = excl && /^p\d+:/.test(excl) ? excl.split(';').map((r) => { const m = r.trim().match(/^p(\d+):\s*([\d.]+),([\d.]+),([\d.]+),([\d.]+)$/); if (!m) { console.error(`bad region "${r}"`); process.exit(1); } return { page: +m[1], b: m.slice(2).map(Number) }; }) : [];
const exclSel = excl && !regions.length ? excl : null;
const doImages = a.includes('--images'); const tints = !a.includes('--no-tints'); const dry = a.includes('--dry-run');
const tolV = opt('--tolerance') != null ? +opt('--tolerance') : 0; const tolI = opt('--tolerance') != null ? +opt('--tolerance') : 32;
const narrowed = !!(pages || selector || excl);

const html = fs.readFileSync(file, 'utf8'); const tags = scanHtml(html);

// ---------- DOM (only when a selector, an exclusion or image boxes are needed)
let inSel = null, inExcl = null, boxOf = null;
if (selector || exclSel || regions.length) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true }); const pg = await browser.newPage();
  await pg.goto(pathToFileURL(path.resolve(file)).href, { waitUntil: 'load', timeout: 180000 });
  const r = await pg.evaluate((sel, ex) => {
    const all = [...document.querySelectorAll('*')];
    const test = (s) => { if (!s) return null; try { document.querySelector(s); } catch { return 'bad'; } return all.map((e) => !!e.closest(s)); };
    const boxes = all.map((e) => { const s = e.closest('section.page'); if (!s) return null; const r = e.getBoundingClientRect(), q = s.getBoundingClientRect(); return [(r.left - q.left) * 0.75, (r.top - q.top) * 0.75, (r.right - q.left) * 0.75, (r.bottom - q.top) * 0.75]; });
    return { names: all.map((e) => e.tagName.toLowerCase()), sel: test(sel), ex: test(ex), boxes };
  }, selector, exclSel);
  await browser.close();
  if (r.sel === 'bad' || r.ex === 'bad') { console.error('invalid CSS selector'); process.exit(1); }
  const map = alignDom(r.names, tags); const at = (arr) => { const s = new Array(tags.length).fill(null); map.forEach((k, d) => { if (k >= 0) s[k] = arr[d]; }); return s; };
  if (r.sel) inSel = at(r.sel); if (r.ex) inExcl = at(r.ex); boxOf = at(r.boxes);
}
const inRegion = (t) => { const b = boxOf?.[t.i]; if (!b || !regions.length) return false; const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2; return regions.some((g) => g.page === t.page && cx >= g.b[0] && cx <= g.b[2] && cy >= g.b[1] && cy <= g.b[3]); };

// ---------- colour tokens
const TYPE = (prop) => (/^(color)$/.test(prop) ? 'text' : /^background/.test(prop) ? 'shape' : /^(border|outline)/.test(prop) ? 'border' : /^(fill|stroke)$/.test(prop) ? 'svg' : /stop-color/.test(prop) ? 'gradient' : /shadow/.test(prop) ? 'shadow' : prop || 'other');
const matchEntry = (hex) => { const c = rgb(hex); let best = null; for (const e of MAP) { const d = tolV ? dist(c, e.fr) : hex === e.from ? 0 : Infinity; if (d <= tolV && (!best || d < best.d)) best = { e, d }; } return best?.e || null; };
const fmt = (tok, P, e) => (P.alpha < 1 ? (/^#/.test(tok) ? e.to + tok.slice(7, 9) : `rgba(${e.tr.join(', ')}, ${+P.alpha.toFixed(3)})`) : e.to);
// Recolour every colour token in a CSS text (style attribute, <style> block). prop = property context for counting.
function recolourCss(text, offset, prop0, onHit) {
  const blank = text.replace(/url\([^)]*\)/g, (m) => 'u'.repeat(m.length)); const edits = [];
  for (const m of text.matchAll(COLOUR_RE)) {
    if (m[0].startsWith('url(')) continue; const P = parseColour(m[0]); if (!P) continue; const e = matchEntry(P.hex); if (!e) continue;
    let prop = prop0; if (!prop) { const pm = blank.slice(Math.max(0, m.index - 400), m.index).match(/([a-z-]+)\s*:[^:;{}]*$/i); prop = pm ? pm[1].toLowerCase() : 'other'; }
    const grad = /gradient\(/.test(blank.slice(Math.max(0, m.index - 300), m.index).split(/[;{}]/).pop());
    edits.push({ start: offset + m.index, end: offset + m.index + m[0].length, text: fmt(m[0], P, e) }); onHit(e, grad ? 'gradient' : TYPE(prop));
  }
  return edits;
}

// ---------- images
async function recolourImage(src, protect) {
  const m = src.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/); if (!m) return null;
  const im = await loadImage(Buffer.from(m[2], 'base64')); const W = im.width, H = im.height;
  const c = createCanvas(W, H); const x = c.getContext('2d'); x.drawImage(im, 0, 0); const id = x.getImageData(0, 0, W, H); const d = id.data;
  const counts = new Map(); const ENDS = [[255, 255, 255], [0, 0, 0]];
  for (let y = 0; y < H; y++) for (let X = 0; X < W; X++) {
    const i = (y * W + X) * 4; if (d[i + 3] === 0) continue; if (protect && protect(X / W, y / H)) continue;
    const p = [d[i], d[i + 1], d[i + 2]]; let best = null;
    for (const e of MAP) {
      // a pixel counts as the source colour only if it is nearer to it than to pure white/black (keeps paper and ink)
      const dd = dist(p, e.fr); if (dd <= tolI && dd < dist(p, ENDS[0]) && dd < dist(p, ENDS[1]) && (!best || dd < best.res)) best = { e, k: 1, res: dd };
      if (!tints) continue;
      for (const E of ENDS) { // p ≈ E + k·(from − E): an antialiased edge or tint of the source colour
        const v = [e.fr[0] - E[0], e.fr[1] - E[1], e.fr[2] - E[2]]; const L = v[0] ** 2 + v[1] ** 2 + v[2] ** 2; if (L < 3600) continue; // source too close to white/black for tints
        const k = ((p[0] - E[0]) * v[0] + (p[1] - E[1]) * v[1] + (p[2] - E[2]) * v[2]) / L; if (k < 0.05 || k > 1) continue;
        const res = dist(p, [E[0] + k * v[0], E[1] + k * v[1], E[2] + k * v[2]]);
        if (res <= Math.max(4, tolI * k * 0.5) && (!best || res < best.res)) best = { e, k, res };
      }
    }
    if (!best) continue;
    const { e, k } = best; for (let j = 0; j < 3; j++) d[i + j] = Math.max(0, Math.min(255, Math.round(p[j] + k * (e.tr[j] - e.fr[j]))));
    counts.set(e, (counts.get(e) || 0) + 1);
  }
  if (!counts.size) return null;
  x.putImageData(id, 0, 0);
  const jpg = /jpe?g/.test(m[1]); const buf = jpg ? c.toBuffer('image/jpeg', 92) : c.toBuffer('image/png');
  return { src: `data:image/${jpg ? 'jpeg' : 'png'};base64,${buf.toString('base64')}`, counts };
}

// ---------- walk the tags
const sum = new Map(); // page → Map(from→to → {type: n})
const hit = (page, e, type, n = 1) => { const P = sum.get(page) || sum.set(page, new Map()).get(page); const k = `${e.from}→${e.to}`; const T = P.get(k) || P.set(k, {}).get(k); T[type] = (T[type] || 0) + n; };
const skipped = { logo: new Map(), excluded: 0, global: [] };
const edits = []; const imgJobs = [];
const COLOUR_ATTRS = ['fill', 'stroke', 'stop-color', 'color', 'bgcolor', 'flood-color', 'lighting-color'];
for (const t of tags) {
  const global = t.page === 0;
  const outOfScope = (pages && !pages.has(t.page)) || (inSel && !inSel[t.i]) || (inExcl && inExcl[t.i]) || inRegion(t);
  const logo = inLogo(html, tags, t);
  const local = []; const counts = [];
  const onHit = (e, type) => counts.push([e, type]);
  if (t.name === 'style' && t.inner) local.push(...recolourCss(html.slice(t.inner[0], t.inner[1]), t.inner[0], null, (e, type) => onHit(e, `css rule (${type})`)));
  const st = getAttr(html, t, 'style'); if (st) local.push(...recolourCss(st.value, st.start, null, onHit));
  for (const an of COLOUR_ATTRS) { const v = getAttr(html, t, an); if (v) local.push(...recolourCss(v.value, v.start, an === 'color' && t.name === 'font' ? 'color' : an, onHit)); }
  if (local.length) {
    if (logo) { const k = describe(html, logo) + ` p${t.page}`; skipped.logo.set(k, (skipped.logo.get(k) || 0) + local.length); }
    else if ((global && narrowed) || (!global && outOfScope)) { if (global) skipped.global.push(`${describe(html, t)}: ${counts.map(([e, ty]) => `${e.from} (${ty})`).join(', ')}`); else skipped.excluded += local.length; }
    else { edits.push(...local); counts.forEach(([e, ty]) => hit(global ? 'global' : t.page, e, ty)); }
  }
  if (doImages && !logo && !global && !outOfScope) {
    const srcs = [];
    if (t.name === 'img') { const v = getAttr(html, t, 'src'); if (v) srcs.push(v); }
    if (t.name === 'image') { const v = getAttr(html, t, 'href') || getAttr(html, t, 'xlink:href'); if (v) srcs.push(v); }
    if (st) for (const m of st.value.matchAll(/(background(?:-image)?\s*:[^;]*?)url\((["']?)(data:image\/[^)"']+)\2\)/gi)) srcs.push({ value: m[3], start: st.start + m.index + m[0].length - 1 - m[2].length - m[3].length, end: st.start + m.index + m[0].length - 1 - m[2].length });
    for (const s of srcs) if (/^data:image\/(png|jpe?g|webp);base64,/.test(s.value)) imgJobs.push({ t, s });
  }
}
const cache = new Map(); let imgChanged = 0;
for (const { t, s } of imgJobs) {
  const b = boxOf?.[t.i]; const regs = regions.filter((g) => g.page === t.page);
  const protect = b && regs.length ? (fx, fy) => { const X = b[0] + fx * (b[2] - b[0]), Y = b[1] + fy * (b[3] - b[1]); return regs.some((g) => X >= g.b[0] && X <= g.b[2] && Y >= g.b[1] && Y <= g.b[3]); } : null;
  const key = protect ? null : s.value; let r = key && cache.get(key);
  if (r === undefined || r === null && !key) { try { r = await recolourImage(s.value, protect); } catch (e) { console.warn(`p${t.page} ${describe(html, t)}: image not decoded (${e.message})`); r = null; } if (key) cache.set(key, r); }
  if (!r) continue; imgChanged++;
  edits.push({ start: s.start, end: s.end, text: r.src });
  for (const [e, n] of r.counts) hit(t.page, e, 'image px', n);
  hit(t.page, { from: 'images', to: '' }, 'recoloured', 1);
}

// ---------- report
const used = new Set(); const lines = [];
for (const [p, P] of [...sum.entries()].sort((x, y) => (x[0] === 'global' ? -1 : y[0] === 'global' ? 1 : x[0] - y[0]))) {
  lines.push(`${p === 'global' ? 'global (<style>, <defs>)' : `p${p}`}:`);
  for (const [k, T] of P) { used.add(k.split('→')[0]); if (k === 'images→') { lines.push(`  images recoloured: ${T.recoloured}`); continue; } lines.push(`  ${k}  ${Object.entries(T).map(([ty, n]) => `${ty} ${n}`).join(', ')}`); }
}
console.log(`recolor${dry ? ' (dry run)' : ''}: ${edits.length} change(s)${doImages ? `, ${imgChanged} image(s) recoloured` : ''} in ${path.basename(file)}${pages ? ` [pages ${[...pages].join(',')}]` : ''}${selector ? ` [selector ${selector}]` : ''}${excl ? ` [exclude ${excl}]` : ''}`);
console.log(lines.length ? lines.join('\n') : '  nothing matched');
const unused = MAP.filter((e) => !used.has(e.from)).map((e) => e.from); if (unused.length) console.log(`no match in scope: ${unused.join(', ')}`);
if (skipped.logo.size) console.log(`skipped (logos, never changed): ${[...skipped.logo.entries()].map(([k, n]) => `${k} ×${n}`).join('; ')}`);
if (skipped.excluded) console.log(`skipped (outside --page/--selector or --exclude): ${skipped.excluded} colour token(s)`);
if (skipped.global.length) console.log(`NOT changed (global <style>/<defs>, shared by all pages; run without --page/--selector to change them, or give the element its own colour):\n  ${[...new Set(skipped.global)].join('\n  ')}`);
if (!doImages) console.log('images: not touched (add --images to recolour pixels inside embedded images)');
if (!dry && edits.length) {
  const bak = backupHtml(file); fs.writeFileSync(file, splice(html, edits));
  console.log(`backup: ${bak}\nwritten: ${file}\nnext: node tools/export-pdf.mjs <html> <pdf> --source <source.pdf>, then node tools/colour-check.mjs jobs/<slug> <qcDir>`);
}
