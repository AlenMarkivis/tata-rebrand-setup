#!/usr/bin/env node
// PDF-level checks on the output compared with the source: metadata, fonts, embedding, links, selectable text.
// Usage: node tools/check-pdf.mjs <source extract.json> <output extract.json> <out.md> [--links]
// --links sends a HEAD/GET to each URL in the document (no data is sent) and reports status and redirects.
import fs from 'node:fs';
import { readJSON, mdEsc } from './lib/common.mjs';

const a = process.argv.slice(2); const [sf, of, outF] = a; const doLinks = a.includes('--links');
if (!outF) { console.error('Usage: check-pdf.mjs <src extract.json> <out extract.json> <out.md> [--links]'); process.exit(1); }
const S = readJSON(sf), O = readJSON(of); const R = []; const add = (sev, check, page, detail) => R.push({ sev, check, page, detail });

add(S.pageCount === O.pageCount ? 'OK' : 'ERROR', 'page count', 0, `source ${S.pageCount}, output ${O.pageCount}`);
for (const op of O.pages) {
  const sp = S.pages.find((p) => p.page === op.page);
  if (sp) add(Math.abs(sp.widthPt - op.widthPt) <= 1 && Math.abs(sp.heightPt - op.heightPt) <= 1 ? 'OK' : 'ERROR', 'page size', op.page, `${sp.widthPt}×${sp.heightPt} → ${op.widthPt}×${op.heightPt} pt (${op.widthMm}×${op.heightMm} mm)`);
  if (sp && sp.lines.length && !op.lines.length) add('ERROR', 'no selectable text', op.page, 'The source page has text but the output has none. Is the text outlined or flattened?');
  if (sp && op.lines.length < sp.lines.length * 0.5) add('WARN', 'far fewer text lines', op.page, `${sp.lines.length} → ${op.lines.length}`);
  for (const f of op.fonts) {
    if (f.embedded === false) add('ERROR', 'font not embedded', op.page, f.name);
    if (!/trebuchet/i.test(f.name)) add('WARN', 'non-Trebuchet font', op.page, `${f.name}`);
  }
  if (sp && op.images.length < sp.images.length) add('WARN', 'fewer images than source', op.page, `${sp.images.length} → ${op.images.length} (OK if an image was rebuilt as SVG/HTML; confirm it)`);
  const bigFlat = op.images.find((im) => im.w >= op.widthPt * 0.98 && im.h >= op.heightPt * 0.98);
  if (bigFlat && op.lines.length < 3) add('ERROR', 'flattened page?', op.page, 'A full-page image with almost no live text');
}
// links: every source URL must exist in the output
const srcLinks = S.pages.flatMap((p) => p.links.map((l) => l.url)).filter(Boolean);
const outLinks = O.pages.flatMap((p) => p.links.map((l) => ({ url: l.url, page: p.page }))).filter((l) => l.url);
for (const u of new Set(srcLinks)) if (!outLinks.some((l) => l.url.replace(/\/$/, '') === u.replace(/\/$/, ''))) add('ERROR', 'source link missing in output', 0, u);
for (const l of outLinks) if (!srcLinks.some((u) => u.replace(/\/$/, '') === l.url.replace(/\/$/, ''))) add('WARN', 'new link (not in source); confirm it is from the reference footer', l.page, l.url);
for (const l of outLinks) if (/twitter\.com/.test(l.url)) add('ERROR', 'Twitter link. Use X (x.com) per the brief', l.page, l.url);
if (doLinks) {
  for (const u of new Set(outLinks.map((l) => l.url).filter((u) => /^https?:/.test(u)))) {
    try {
      const r = await fetch(u, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'Mozilla/5.0 link-check' } });
      const loc = r.headers.get('location');
      add(r.status < 300 ? 'OK' : r.status < 400 ? 'WARN' : 'ERROR', 'link status', 0, `${u} → ${r.status}${loc ? ' → ' + loc : ''}${loc && /login|signin|auth/i.test(loc) ? ' (LOGIN REDIRECT: flag it)' : ''}`);
    } catch (e) { add('WARN', 'link unreachable from this machine', 0, `${u}: ${e.message}`); }
  }
}
const E = R.filter((r) => r.sev === 'ERROR').length;
const md = `# PDF checks\n\n**Result: ${E ? `❌ ${E} errors` : '✅ no errors'}**\n\n| Sev | Check | Page | Detail |\n|---|---|---|---|\n` + R.map((r) => `| ${r.sev} | ${r.check} | ${r.page || '-'} | ${mdEsc(r.detail)} |`).join('\n') + '\n';
fs.writeFileSync(outF, md);
console.log(`check-pdf: ${E} errors, ${R.filter((r) => r.sev === 'WARN').length} warnings → ${outF}`);
process.exitCode = E ? 2 : 0;
