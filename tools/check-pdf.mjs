#!/usr/bin/env node
// PDF-level checks on the output compared with the source: metadata, fonts, embedding, links, selectable text,
// file size (WARN over 5 MB, never a blocker), printed page numbers and table-of-contents entries.
// Palette: every vector/text colour in the output must be an exact palette hex (CLAUDE.md decision 2026-12-01).
// Usage: node tools/check-pdf.mjs <source extract.json> <output extract.json> <out.md> [--links] [--map approved-change-map.md]
// --links sends a HEAD/GET to each URL in the document (no data is sent) and reports status and redirects.
// --map: a "KEEP DESIGN (content-only)" row skips the palette check (the source colours are kept on purpose).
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
// Twitter URLs stay as in the source (CLAUDE.md decision 2026-11-27); a source twitter.com link swapped for x.com shows up above as "missing" + "new".

// File size (CLAUDE.md decision 2026-12-01): aim ≤ 5 MB, 7 MB at most. Never a blocker: over 5 MB, ask the user.
{ const mb = fs.statSync(O.file).size / 1048576; const t = `${mb.toFixed(2)} MB`;
  add(mb <= 5 ? 'OK' : 'WARN', 'PDF file size', 0, mb <= 5 ? `${t} (≤ 5 MB)` : mb <= 7 ? `${t}: over 5 MB. Compress images; if it stays over, ask the user before delivery` : `${t}: over 7 MB. Compress images; ask the user before delivery`); }

// Palette (decision 2026-12-02): only the client swatch colours, exact hex; every other colour is flagged for the user. Raster images (photos, customer logos) are not seen here; vector
// logos and artwork are, so an off-palette colour is a WARN to classify (a logo is fine) unless it is an old-palette
// colour, which can only come from our build (ERROR).
{
  const mapI = a.indexOf('--map'); const mapTxt = mapI >= 0 && fs.existsSync(a[mapI + 1]) ? fs.readFileSync(a[mapI + 1], 'utf8') : '';
  const keep = /KEEP DESIGN/i.test(mapTxt);
  {
    const PALETTE = { '#2569A7': 'Tata Communications Blue', '#80B5E7': 'Tata Communications Blue 2', '#C6E3FF': 'Tata Communications Blue 3', '#195ED0': 'Royal', '#5E99FF': 'Royal 2', '#A7C7FF': 'Royal 3', '#3877DD': 'Cobalt', '#7AAAF9': 'Cobalt 2', '#B6D1FB': 'Cobalt 3', '#40BEFF': 'Azure', '#9BDCFF': 'Azure 2', '#C9ECFF': 'Azure 3',
      '#000000': 'black', '#666666': 'grey', '#A5A7AA': 'grey 2', '#E5E6E7': 'grey 3', '#F0F0F1': 'grey 4', '#FFFFFF': 'white' };
    const OLD = ['#002159', '#00AAFF', '#F4F9FF', '#E2E8F0', '#F1FAFF', '#D6F1FF', '#3D86C6', '#021135', '#0069B1', '#0097E6', '#3EBFFF', '#E4F3FD', '#CDEDFF', '#BCE9FF', '#002963', '#00A0F3'];
    const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const near = (h) => Object.keys(PALETTE).map((p) => [p, Math.hypot(...rgb(h).map((v, i) => v - rgb(p)[i]))]).sort((x, y) => x[1] - y[1])[0];
    let bad = 0;
    for (const op of O.pages) for (const [hex, n] of op.colours || []) {
      const h = hex.toUpperCase(); if (PALETTE[h] || !/^#[0-9A-F]{6}$/.test(h)) continue; bad++;
      const [p, d] = near(h);
      const old = OLD.includes(h) && !keep;
      const ROLE = { '#002159': '#195ED0 (headings) or #2569A7 (dark bands)', '#00AAFF': '#3877DD Cobalt', '#3D86C6': '#2569A7 Tata Communications Blue', '#F4F9FF': '#F0F0F1 (card fill)', '#E2E8F0': '#C6E3FF (borders)', '#F1FAFF': '#C9ECFF (panels)', '#D6F1FF': '#C9ECFF (panels)' };
      add(old ? 'ERROR' : 'WARN', old ? 'old-palette colour (replace with its swatch role)' : 'colour not in swatches: FLAG + ask user', op.page, `${h} ×${n}; ${old && ROLE[h] ? 'use ' + ROLE[h] : 'nearest ' + p + ' ' + PALETTE[p]}${d < 6 ? ' (near-miss: use the exact hex)' : ''}. ${old ? '' : 'Unless it is a vector logo, list it as an OPEN question (user 2026-12-02) and leave it unchanged until answered'}`);
    }
    if (!bad) add('OK', 'palette', 0, 'every vector and text colour is an exact client swatch hex');
  }
}

// Printed page numbers (decision 2026-12-01): a bare number (or "Page N", "N / M", "N of M") in the top 10% or bottom 15% of the page.
const pageNo = (pg) => {
  const c = pg.lines.filter((l) => l.size <= 14 && (l.y > pg.heightPt * 0.85 || l.y < pg.heightPt * 0.1))
    .map((l) => l.text.trim().match(/^(?:page\s*)?0*(\d{1,3})(?:\s*(?:\/|of)\s*\d{1,3})?$/i)).filter(Boolean);
  return c.length === 1 ? +c[0][1] : c.length > 1 ? +c.sort((a, b) => a[0].length - b[0].length)[0][1] : null;
};
const offs = [];
for (const op of O.pages) {
  const sp = S.pages.find((p) => p.page === op.page); const sn = sp ? pageNo(sp) : null, on = pageNo(op);
  if (sn != null && on == null) add('ERROR', 'page number missing', op.page, `the source shows "${sn}", the output shows none`);
  else if (sn != null && on !== sn) add('ERROR', 'page number differs from source', op.page, `source ${sn}, output ${on}`);
  else if (sn == null && on != null) add('INFO', 'page number added (not in source)', op.page, `${on}: OK if it follows the reference footer`);
  if (on != null) offs.push([op.page, on - op.page]);
}
if (offs.length > 1 && new Set(offs.map(([, o]) => o)).size > 1) add('ERROR', 'page numbers out of sequence', 0, offs.map(([p, o]) => `p${p}→${p + o}`).join(', '));
else if (offs.length) add('OK', 'page numbers', 0, `${offs.length} page(s) numbered, in sequence (printed = physical ${offs[0][1] >= 0 ? '+' : ''}${offs[0][1]})`);

// Table of contents (decision 2026-12-01): each entry "Heading …… N" must name a heading found on page N (offset by the
// printed-number offset). Checked on the output and the source: an entry already wrong in the source is a WARN (flag it), not an ERROR.
const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
function tocCheck(D) {
  const res = []; const off = (() => { const o = D.pages.map((p) => [p.page, pageNo(p)]).filter(([, n]) => n != null).map(([p, n]) => n - p); return o.length ? o[0] : 0; })();
  for (const pg of D.pages.slice(0, 4)) {
    const h = pg.lines.find((l) => /^(table of )?contents$/i.test(l.text.trim())); if (!h) continue;
    const rows = []; for (const l of [...pg.lines].filter((l) => l.y > h.y + 1).sort((a, b) => a.y - b.y || a.x - b.x)) { const r = rows.find((r) => Math.abs(r.y - l.y) < 2.5); if (r) r.parts.push(l); else rows.push({ y: l.y, parts: [l] }); }
    for (const r of rows) {
      const txt = r.parts.sort((a, b) => a.x - b.x).map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
      const m = txt.match(/^(.*?[A-Za-z].*?)[\s.·…_–-]*\s(\d{1,3})$/) || txt.match(/^(\d{1,3})\s+(.*[A-Za-z].*)$/); if (!m) continue;
      const [title, n] = /^\d/.test(m[1]) ? [m[2], +m[1]] : [m[1], +m[2]]; const key = norm(title).slice(0, 30); if (key.length < 3) continue;
      const target = n - off; const hit = (p) => p.page !== pg.page && p.lines.some((l) => norm(l.text).includes(key) || (norm(l.text).length >= 8 && key.startsWith(norm(l.text))));
      const tp = D.pages.find((p) => p.page === target);
      res.push({ toc: pg.page, title, n, ok: !!(tp && hit(tp)), found: D.pages.filter(hit).map((p) => p.page + off) });
    }
  }
  return res;
}
const tocO = tocCheck(O), tocS = tocCheck(S);
for (const e of tocO) {
  if (e.ok) continue; const s = tocS.find((x) => norm(x.title) === norm(e.title));
  add(s && !s.ok ? 'WARN' : 'ERROR', s && !s.ok ? 'TOC entry already wrong in the source: flag it, don\'t fix' : 'TOC entry does not match its page', e.toc, `"${e.title}" → ${e.n}; ${e.found.length ? `heading found on page ${e.found.join(', ')}` : 'heading not found anywhere'}`);
}
if (tocO.length) add('OK', 'table of contents', 0, `${tocO.length} entries checked, ${tocO.filter((e) => e.ok).length} match`);
else if (tocS.length) add('ERROR', 'table of contents missing', 0, `the source has a TOC with ${tocS.length} entries; none found in the output`);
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
