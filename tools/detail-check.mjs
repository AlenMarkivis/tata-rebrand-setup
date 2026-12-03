#!/usr/bin/env node
// Fine-detail checks that QC used to do by hand (PASS-QC §8), measured instead of eyeballed:
//   1. Font weight: every source line vs the output line at the same place (bold vs regular, bold words in mixed lines)
//   2. Graphics: edges in the text-stripped source render that are missing in the output (dropped icons, figures,
//      lines, outlines), and edges the output adds (shapes the source doesn't have). Colour changes don't count.
//   3. Logos: visible-ink box of every logo region in auto-config.json, source vs output (±0.3 pt)
// Every suspicious graphics region gets a side-by-side crop in <qc>/detail/, so QC looks at crops, not whole pages.
// Usage: node tools/detail-check.mjs <jobDir> [qcDir=03-qc1] [--max 12] [--pages 2,3]
// --pages: check only those pages (partial recheck).
// Writes <job>/<qc>/detail-checks.md and <job>/<qc>/detail/*.png
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, readJSON, parsePages } from './lib/common.mjs';
import { ensureRenders, pageFile, loadGray, sideBySide, jobPdfs } from './lib/renders.mjs';

const a = process.argv.slice(2);
const [job, qcArg] = a; const qc = qcArg && !qcArg.startsWith('--') ? qcArg : '03-qc1';
const MAX = a.includes('--max') ? +a[a.indexOf('--max') + 1] : 12;
const PAGES = parsePages(a); const onPage = (p) => !PAGES || PAGES.has(+p);
if (!job) { console.error('Usage: detail-check.mjs <jobDir> [qcDir] [--max N]'); process.exit(1); }
const J = path.resolve(job); const Q = path.join(J, qc); fs.mkdirSync(Q, { recursive: true });
const D = path.join(Q, 'detail'); fs.rmSync(D, { recursive: true, force: true }); fs.mkdirSync(D, { recursive: true });
const pdfs = jobPdfs(J);
const extractTo = (pdf, dir) => { const f = path.join(dir, 'extract.json'); if (!fs.existsSync(f) || !readJSON(f).pages[0]?.lines?.[0]?.weight) execFileSync('node', [path.join(ROOT, 'tools/extract.mjs'), pdf, dir]); return readJSON(f); };
const S = extractTo(pdfs.src, path.join(Q, '.source-extract'));
const outEx = path.join(Q, 'output-extract');
const O = fs.existsSync(path.join(outEx, 'extract.json')) && fs.statSync(path.join(outEx, 'extract.json')).mtimeMs > fs.statSync(pdfs.out).mtimeMs ? extractTo(pdfs.out, outEx) : (fs.rmSync(path.join(outEx, 'extract.json'), { force: true }), extractTo(pdfs.out, outEx));
let md = `# Detail checks: ${path.basename(J)} / ${qc}\n\nOutput: \`${path.basename(pdfs.out)}\`. ${PAGES ? `**PARTIAL: pages ${[...PAGES].join(', ')} only.** ` : ''}Measured, not eyeballed. Each row is a **candidate**: confirm it on the crop, then classify it in QC-REPORT.md (an approved change-map row, e.g. a removed shadow, makes it OK).\n`;
const summary = [];

// ---------- 1. font weight ----------
const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sim = (x, y) => { const A = new Set(norm(x).split(' ')), B = new Set(norm(y).split(' ')); let i = 0; for (const w of A) if (B.has(w)) i++; return i / Math.max(1, Math.max(A.size, B.size)); };
const boldSet = (l) => new Set(norm(l.weight === 'b' ? l.text : l.weight === 'm' ? l.boldText || '' : '').split(' ').filter((w) => w.length >= 3));
const fontRows = [];
for (const sp of S.pages) {
  if (!onPage(sp.page)) continue;
  const op = O.pages.find((p) => p.page === sp.page); if (!op) continue;
  sp.lines.forEach((sl, i) => {
    let best = null, bs = 0;
    for (const ol of op.lines) { const near = Math.abs(ol.y - sl.y) < 4 && Math.abs(ol.x - sl.x) < 14; const s = sim(sl.text, ol.text) + (near ? 0.5 : 0); if ((near || s >= 0.9) && s > bs) { bs = s; best = ol; } }
    if (!best || bs < 0.8) return; // unmatched lines are content-compare's job
    const sb = boldSet(sl), ob = boldSet(best);
    const lost = [...sb].filter((w) => !ob.has(w)), gained = [...ob].filter((w) => !sb.has(w));
    if (sl.weight !== best.weight && !(sl.weight === 'm' || best.weight === 'm')) fontRows.push([`P${sp.page}.L${i + 1}`, sl.text.slice(0, 70), `${sl.weight === 'b' ? 'bold' : 'regular'} (${sl.fontNames.join('/')})`, `${best.weight === 'b' ? 'bold' : 'regular'} (${best.fontNames.join('/')})`]);
    else if ((lost.length || gained.length) && (sl.weight === 'm' || best.weight === 'm')) fontRows.push([`P${sp.page}.L${i + 1}`, sl.text.slice(0, 70), `bold: ${[...sb].join(' ') || '-'}`, `${lost.length ? 'lost bold: ' + lost.join(' ') : ''}${gained.length ? ' gained bold: ' + gained.join(' ') : ''}`]);
  });
}
md += `\n## 1. Font weight (${fontRows.length})\n\nSource line vs the output line in the same place. Bold = Bold/Black/Medium/Semibold font names.\n\n`;
md += fontRows.length ? '| Line | Text | Source | Output |\n|---|---|---|---|\n' + fontRows.map((r) => `| ${r.map((c) => String(c).replace(/\|/g, '/')).join(' | ')} |`).join('\n') + '\n' : '_no differences_\n';
summary.push(`font weight ${fontRows.length}`);

// ---------- 2. graphics edges ----------
const SC = 2, CELL = 8 * SC, R = 3;
const edges = (im, T = 30) => { const { w, h, g } = im; const e = new Uint8Array(w * h); for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) { const i = y * w + x; if (Math.abs(g[i + 1] - g[i]) + Math.abs(g[i + w] - g[i]) > T) e[i] = 1; } return e; };
const dilate = (e, w, h, r) => { const t = new Uint8Array(w * h), o = new Uint8Array(w * h); for (let y = 0; y < h; y++) { let run = -1e9; for (let x = 0; x < w; x++) { if (e[y * w + x]) run = x; if (x - run <= r) t[y * w + x] = 1; } run = 1e9; for (let x = w - 1; x >= 0; x--) { if (e[y * w + x]) run = x; if (run - x <= r) t[y * w + x] = 1; } } for (let x = 0; x < w; x++) { let run = -1e9; for (let y = 0; y < h; y++) { if (t[y * w + x]) run = y; if (y - run <= r) o[y * w + x] = 1; } run = 1e9; for (let y = h - 1; y >= 0; y--) { if (t[y * w + x]) run = y; if (run - y <= r) o[y * w + x] = 1; } } return o; };
const regions = (a, b, w, h, minPx) => { // pixels in a not near b → grid cells → connected boxes
  const bd = dilate(b, w, h, R); const gw = Math.ceil(w / CELL), gh = Math.ceil(h / CELL); const cnt = new Uint32Array(gw * gh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (a[i] && !bd[i]) cnt[((y / CELL) | 0) * gw + ((x / CELL) | 0)]++; }
  const seen = new Uint8Array(gw * gh); const out = [];
  for (let c = 0; c < gw * gh; c++) { if (seen[c] || cnt[c] < minPx) continue; const st = [c]; seen[c] = 1; let x0 = 1e9, y0 = 1e9, x1 = 0, y1 = 0, n = 0;
    while (st.length) { const k = st.pop(); const cx = k % gw, cy = (k / gw) | 0; n += cnt[k]; x0 = Math.min(x0, cx); y0 = Math.min(y0, cy); x1 = Math.max(x1, cx); y1 = Math.max(y1, cy);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = cx + dx, ny = cy + dy; if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue; const kk = ny * gw + nx; if (!seen[kk] && cnt[kk] >= minPx) { seen[kk] = 1; st.push(kk); } } }
    out.push({ x0: x0 * 8, y0: y0 * 8, x1: (x1 + 1) * 8, y1: (y1 + 1) * 8, px: n }); }
  return out.sort((p, q) => q.px - p.px);
};
const sg = ensureRenders(J, qc, 'src', 'gfx', SC), og = ensureRenders(J, qc, 'out', 'gfx', SC);
const sf = ensureRenders(J, qc, 'src', 'full', 4), of = ensureRenders(J, qc, 'out', 'full', 4);
const miss = [], extra = [];
const crop = (im, w, h) => { if (im.w === w && im.h === h) return im; const g = new Float32Array(w * h); for (let y = 0; y < h; y++) g.set(im.g.subarray(y * im.w, y * im.w + w), y * w); return { w, h, g }; };
for (const sp of S.pages) {
  if (!onPage(sp.page) || !fs.existsSync(pageFile(og, sp.page))) continue;
  const A = await loadGray(pageFile(sg, sp.page)), B = await loadGray(pageFile(og, sp.page));
  if (Math.abs(A.w - B.w) > 3 || Math.abs(A.h - B.h) > 3) { miss.push({ page: sp.page, x0: 0, y0: 0, x1: sp.widthPt, y1: sp.heightPt, px: 0, note: 'page size differs' }); continue; }
  const w = Math.min(A.w, B.w), h = Math.min(A.h, B.h);
  const Ac = crop(A, w, h), Bc = crop(B, w, h);
  const ea = edges(Ac), eb = edges(Bc), ew = edges(Ac, 10), fw = edges(Bc, 10); // strong edges must find a strong-or-weak edge on the other side (recolouring to a pale tint is not a loss)
  // ignore text: blank every source and output text-line box (some PDFs keep outlined text after strip-text)
  const op = O.pages.find((q) => q.page === sp.page);
  for (const l of [...sp.lines, ...(op ? op.lines : [])]) {
    const x0 = Math.max(0, Math.floor((l.x - 2) * SC)), x1 = Math.min(w, Math.ceil((l.x + l.w + 2) * SC));
    const y0 = Math.max(0, Math.floor((l.y - l.size - 2) * SC)), y1 = Math.min(h, Math.ceil((l.y + l.size * 0.35 + 2) * SC));
    if (x1 > x0) for (let y = y0; y < y1; y++) { for (const m of [ea, eb, ew, fw]) m.fill(0, y * w + x0, y * w + x1); }
  }
  for (const r of regions(ea, fw, w, h, 14)) miss.push({ page: sp.page, ...r });
  for (const r of regions(eb, ew, w, h, 14)) extra.push({ page: sp.page, ...r });
}
const pad = (r, p) => ({ x0: Math.max(0, r.x0 - p), y0: Math.max(0, r.y0 - p), x1: r.x1 + p, y1: r.y1 + p });
const crops = async (list, tag) => { const rows = []; for (const [i, r] of list.entries()) { let file = ''; if (i < MAX) { file = `detail/${tag}-p${String(r.page).padStart(2, '0')}-${i + 1}.png`; await sideBySide(pageFile(sf, r.page), pageFile(of, r.page), 4, pad(r, 10), path.join(Q, file), { maxW: 900, label: `p${r.page}` }); } rows.push(`| ${i + 1} | ${r.page} | ${r.x0},${r.y0} – ${r.x1},${r.y1} | ${r.px}${r.note ? ' ' + r.note : ''} | ${file ? '`' + file + '`' : '(no crop: beyond --max; use crop.mjs)'} |`); } return rows; };
miss.sort((p, q) => q.px - p.px); extra.sort((p, q) => q.px - p.px);
md += `\n## 2a. Graphics in the source, missing in the output (${miss.length})\n\nText-stripped renders compared by edges (colour changes ignored). Likely: dropped icon/figure detail, missing line or outline, lost shadow/frame. Largest first.\n\n`;
md += miss.length ? '| # | Page | Region pt (x0,y0 – x1,y1) | Missing edge px | Crop (source left, output right) |\n|---|---|---|---|---|\n' + (await crops(miss, 'missing')).join('\n') + '\n' : '_none_\n';
md += `\n## 2b. Graphics in the output, not in the source (${extra.length})\n\nExpected for the new template (footer, page numbers, gradients, bullets). Anything else is an added shape: check it.\n\n`;
md += extra.length ? '| # | Page | Region pt | Extra edge px | Crop |\n|---|---|---|---|---|\n' + (await crops(extra, 'extra')).join('\n') + '\n' : '_none_\n';
summary.push(`graphics missing ${miss.length}, added ${extra.length}`);

// ---------- 3. logos ----------
const cfgF = path.join(J, '02-build/auto-config.json');
const logoRows = [];
if (fs.existsSync(cfgF)) {
  const cfg = readJSON(cfgF);
  for (const [pg, pc] of Object.entries(cfg.pages || {})) for (const art of pc.artwork || []) {
    if (!/logo/i.test(`${art.name} ${art.alt}`)) continue;
    const p = +pg; if (!onPage(p)) continue; const reg = { x0: art.x - 3, y0: art.y - 3, x1: art.x + art.w + 3, y1: art.y + art.h + 3 };
    const ink = async (file) => { const im = await loadGray(file); const k = 4; const X0 = Math.max(0, Math.round(reg.x0 * k)), Y0 = Math.max(0, Math.round(reg.y0 * k)), X1 = Math.min(im.w - 1, Math.round(reg.x1 * k)), Y1 = Math.min(im.h - 1, Math.round(reg.y1 * k));
      const border = []; for (let x = X0; x <= X1; x++) border.push(im.g[Y0 * im.w + x], im.g[Y1 * im.w + x]); for (let y = Y0; y <= Y1; y++) border.push(im.g[y * im.w + X0], im.g[y * im.w + X1]); border.sort((u, v) => u - v); const bg = border[border.length >> 1];
      let bx0 = 1e9, by0 = 1e9, bx1 = -1, by1 = -1; for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) if (Math.abs(im.g[y * im.w + x] - bg) > 50) { bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y); }
      return bx1 < 0 ? null : { x0: bx0 / k, y0: by0 / k, x1: (bx1 + 1) / k, y1: (by1 + 1) / k }; };
    const s = await ink(pageFile(sf, p)), o = await ink(pageFile(of, p));
    const f = (v) => v.toFixed(2);
    if (!s || !o) { logoRows.push([p, art.name, s ? 'ink found' : 'NO INK', o ? 'ink found' : 'NO INK (logo missing?)', 'CHECK']); continue; }
    const d = { x: o.x0 - s.x0, y: o.y0 - s.y0, w: (o.x1 - o.x0) - (s.x1 - s.x0), h: (o.y1 - o.y0) - (s.y1 - s.y0) };
    const bad = Object.values(d).some((v) => Math.abs(v) > 0.5); // render precision is 0.25 pt (scale 4): ≤0.5 pt = same placement
    logoRows.push([p, art.name, `${f(s.x0)},${f(s.y0)} ${f(s.x1 - s.x0)}×${f(s.y1 - s.y0)}`, `${f(o.x0)},${f(o.y0)} ${f(o.x1 - o.x0)}×${f(o.y1 - o.y0)}`, bad ? `**OFF** dx ${f(d.x)} dy ${f(d.y)} dw ${f(d.w)} dh ${f(d.h)}` : 'OK']);
    if (bad) await sideBySide(pageFile(sf, p), pageFile(of, p), 4, pad(reg, 6), path.join(D, `logo-p${String(p).padStart(2, '0')}-${art.name}.png`), { maxW: 900, label: art.name });
  }
}
md += `\n## 3. Logos (visible ink at 4×: precision 0.25 pt, OFF above 0.5 pt)\n\n`;
md += !fs.existsSync(cfgF) ? '_no auto-config.json (hand build): measure each logo with `crop.mjs` at --scale 4_\n' : logoRows.length ? '| Page | Logo | Source ink x,y w×h (pt) | Output ink | Result |\n|---|---|---|---|---|\n' + logoRows.map((r) => `| ${r.join(' | ')} |`).join('\n') + '\n' : '_no logo regions named in auto-config.json: measure each logo with `crop.mjs`_\n';
const off = logoRows.filter((r) => r[4] !== 'OK').length; summary.push(`logos ${logoRows.length} checked, ${off} off`);
md += `\n## Not covered here\n\nColour accuracy, image sharpness, text over images, label/line collisions and meaning: look at \`visual/compare-pNN.png\` once per page, then zoom only with \`node tools/crop.mjs\`.\n`;
fs.writeFileSync(path.join(Q, 'detail-checks.md'), md);
console.log(`detail-check: ${summary.join('; ')} → ${path.join(Q, 'detail-checks.md')}`);
