#!/usr/bin/env node
// Lists filled vector shapes (boxes, bands, bars) with exact positions and colours, for rebuilding layouts precisely.
// Usage: node tools/dump-shapes.mjs <file.pdf> [page] [--min 6]
// Output: colour  x0-x1  top-bottom (pt from top-left)  w×h   — gradients are reported as SHADING with their clip box.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openPdf } from './lib/pdf.mjs';

const a = process.argv.slice(2); const [file, pageArg] = a;
const MIN = a.includes('--min') ? +a[a.indexOf('--min') + 1] : 6;
if (!file) { console.error('Usage: dump-shapes.mjs <file.pdf> [page] [--min N]'); process.exit(1); }
const O = pdfjs.OPS; const doc = await openPdf(file);
const pages = pageArg && !pageArg.startsWith('--') ? [+pageArg] : [...Array(doc.numPages).keys()].map((i) => i + 1);
const mul = (m, n) => [m[0]*n[0]+m[2]*n[1], m[1]*n[0]+m[3]*n[1], m[0]*n[2]+m[2]*n[3], m[1]*n[2]+m[3]*n[3], m[0]*n[4]+m[2]*n[5]+m[4], m[1]*n[4]+m[3]*n[5]+m[5]];
const hex = (args) => (typeof args[0] === 'string' ? args[0] : '#' + [...args].slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')).toUpperCase();
for (const pn of pages) {
  const page = await doc.getPage(pn); const H = page.getViewport({ scale: 1 }).height; const ops = await page.getOperatorList();
  let ctm = [1, 0, 0, 1, 0, 0], fill = '#000000', alpha = 1, box = null; const st = []; const out = [];
  const bbox = (mm) => { const p = [[mm[0], mm[1]], [mm[2], mm[3]], [mm[0], mm[3]], [mm[2], mm[1]]].map(([x, y]) => [ctm[0]*x+ctm[2]*y+ctm[4], ctm[1]*x+ctm[3]*y+ctm[5]]); const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]); return { x0: Math.min(...xs), x1: Math.max(...xs), top: H - Math.max(...ys), bot: H - Math.min(...ys) }; };
  const fmt = (b) => `x${b.x0.toFixed(1)}-${b.x1.toFixed(1)}  y${b.top.toFixed(1)}-${b.bot.toFixed(1)}  (${(b.x1 - b.x0).toFixed(1)}×${(b.bot - b.top).toFixed(1)})`;
  for (let i = 0; i < ops.fnArray.length; i++) {
    const f = ops.fnArray[i], g = ops.argsArray[i];
    if (f === O.save) st.push([ctm, fill, alpha]);
    else if (f === O.restore) [ctm, fill, alpha] = st.pop() || [ctm, fill, alpha];
    else if (f === O.transform) ctm = mul(ctm, g);
    else if (f === O.setFillRGBColor) fill = hex(g);
    else if (f === O.setGState) { for (const [k, v] of g[0] || []) if (k === 'ca') alpha = v; }
    else if (f === O.constructPath) box = g[2] ? bbox(g[2]) : null;
    else if ((f === O.fill || f === O.eoFill || f === O.fillStroke || f === O.eoFillStroke) && box) {
      if (box.x1 - box.x0 >= MIN && box.bot - box.top >= MIN) out.push(`${fill}${alpha < 1 ? ` α${alpha}` : ''}  ${fmt(box)}`); box = null;
    } else if ((f === O.clip || f === O.eoClip) && box) { /* clip box kept for shading */ }
    else if (f === O.shadingFill) out.push(`SHADING  ${box ? fmt(box) : '(page)'}`);
  }
  console.log(`== page ${pn}`); console.log([...new Set(out)].join('\n'));
}
