// SUMMARY.md for a qc.mjs run: one short "what needs attention" view built from the reports qc.mjs just wrote
// (portal-check.md, content-compare.md, pdf-checks.md, layout.json, output-scan.md, detail-checks.md, colour-checks.md, contrast-checks.md).
// Read-only on the reports: it parses their tables and points back to the report + section that holds the detail.
// Used by qc.mjs; not a CLI of its own.
import fs from 'node:fs';
import path from 'node:path';

const MAX_ITEMS = 14; // per list; the rest is counted with a pointer to the report

const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
const cells = (l) => l.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim().replace(/\\\|/g, '|'));
// Rows of the first markdown table after `heading` (or the first table in the text), header row dropped.
function table(md, heading) {
  if (!md) return [];
  let s = md; if (heading) { const i = md.indexOf(heading); if (i < 0) return []; s = md.slice(i); }
  const out = []; let started = false;
  for (const [k, l] of s.split('\n').entries()) {
    if (heading && k > 0 && !started && /^#{1,3} /.test(l)) break; // this section has no table
    if (/^\|/.test(l)) { started = true; if (!/^\|\s*-/.test(l)) out.push(cells(l)); }
    else if (started) break;
  }
  return out.slice(1);
}
const short = (s, n = 110) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const pagesTxt = (ps) => { const u = [...new Set(ps.filter((p) => p && p !== '-' && p !== '0').map(String))].sort((a, b) => a - b); return u.length ? `p${u.join(', p')}` : 'doc'; };

// Group rows with the same severity + check; keep pages and the first details.
function group(rows, { sev, check, page, detail }) {
  const g = new Map();
  for (const r of rows) {
    const k = `${r[sev]}|${r[check]}`;
    if (!g.has(k)) g.set(k, { sev: r[sev], check: r[check], pages: [], details: [], n: 0 });
    const x = g.get(k); x.n++; x.pages.push(r[page]); if (x.details.length < 2 && r[detail] && !x.details.includes(r[detail])) x.details.push(r[detail]);
  }
  return [...g.values()];
}

// Missing/extra words → line ids in the source / output extract (P<page>.L<n>, as in text.md)
function locate(words, ex, page) {
  const pg = ex?.pages?.find((p) => p.page === +page); if (!pg) return [];
  const ids = [];
  for (const w of words.split(',').map((x) => x.trim().replace(/\s×\d+$/, '')).filter(Boolean).slice(0, 6)) {
    const re = new RegExp(`(^|[^\\w])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w]|$)`, 'i');
    const i = pg.lines.findIndex((l) => re.test(l.text));
    if (i >= 0 && !ids.includes(`P${page}.L${i + 1}`)) ids.push(`P${page}.L${i + 1}`);
  }
  return ids.slice(0, 3);
}

export function writeSummary(Q, { job, qcName, qcBase = qcName, html, pdf, pages = null, skipped = [], srcExtract, outExtract }) {
  const R = (f) => read(path.join(Q, f));
  const blockers = [], errors = [], warns = [], questions = [], status = [];
  const item = (list, txt) => list.push(txt);
  const ex = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const SX = ex(srcExtract), OX = ex(outExtract);

  // ---- portal
  const portal = R('portal-check.md'); let verdict = 'not run';
  if (portal) {
    const m = portal.match(/\*\*Portal verdict: (.+?)\*\*\s*·\s*BLOCKER (\d+) · MAJOR (\d+) · REVIEW (\d+) · MINOR (\d+)/);
    verdict = m ? `${m[1]} (BLOCKER ${m[2]} · MAJOR ${m[3]} · REVIEW ${m[4]} · MINOR ${m[5]})` : 'unreadable';
    const rows = table(portal, '| Sev | Rule');
    for (const r of rows.filter((r) => /BLOCKER|MAJOR/.test(r[0]))) {
      const issue = r[5].replace(/\s*_….*$/, '');
      item(blockers, `**${r[0]}** ${r[1]} · p${r[2] || '?'} · "${short(r[4], 50)}": ${short(issue, 110)}${r[7] ? ` (${r[7]}: Flagged/approved on purpose? then "portal will FAIL until answered")` : ''} → \`portal-check.md\``);
    }
    const rest = group(rows.filter((r) => /REVIEW|MINOR/.test(r[0])), { sev: 0, check: 1, page: 2, detail: 4 });
    for (const g of rest) item(warns,`portal ${g.sev} ${g.check} ×${g.n} · ${pagesTxt(g.pages)} · "${short(g.details.join('", "'), 70)}"${g.sev === 'REVIEW' ? ': explain in TRACKER-NOTES' : ''} → \`portal-check.md\``);
    status.push(['portal-check', m ? m[1] : '?', `B${m?.[2] ?? '?'} M${m?.[3] ?? '?'} R${m?.[4] ?? '?'} m${m?.[5] ?? '?'}`, 'portal-check.md']);
  } else status.push(['portal-check', 'not run', '', '']);

  // ---- content compare
  const cc = R('content-compare.md');
  if (cc) {
    const rows = table(cc, '| Sev | Check');
    for (const g of group(rows.filter((r) => /ERROR|WARN/.test(r[0])), { sev: 0, check: 1, page: 2, detail: 3 })) {
      let where = '';
      if (/MISSING words|EXTRA words/.test(g.check)) {
        const missing = /MISSING/.test(g.check);
        const ids = g.pages.flatMap((p, i) => (i < 2 ? locate(rows.find((r) => r[1] === g.check && r[2] === p)?.[3] || '', missing ? SX : OX, p) : []));
        where = `${ids.length ? ` [${missing ? 'source' : 'output'} ${ids.join(', ')}]` : ''} → \`content-compare.md § Word-sequence diff › Page ${g.pages[0]}\``;
      } else where = ' → `content-compare.md`';
      item(g.sev === 'ERROR' ? errors : warns, `${g.sev === 'ERROR' ? '**ERROR**' : 'WARN'} ${g.check}${g.n > 1 ? ` ×${g.n}` : ''} · ${pagesTxt(g.pages)} · ${short(g.details.join(' | '), 140)}${where}`);
    }
    const e = rows.filter((r) => r[0] === 'ERROR').length, w = rows.filter((r) => r[0] === 'WARN').length;
    status.push(['content-compare', e ? 'ERRORS' : 'OK', `${e} errors, ${w} warnings`, 'content-compare.md']);
  } else status.push(['content-compare', 'not run', '', '']);

  // ---- pdf checks
  const pc = R('pdf-checks.md');
  if (pc) {
    // partial recheck: check-pdf ran on the whole document; list only the rechecked pages + document-level rows (page "-")
    const rows = table(pc, '| Sev | Check').filter((r) => !pages || !/^\d+$/.test(r[2]) || pages.has(+r[2]));
    for (const g of group(rows.filter((r) => /ERROR|WARN/.test(r[0])), { sev: 0, check: 1, page: 2, detail: 3 })) {
      // palette rows: just the hex list (colour-checks.md has the boxes and the action per colour)
      const det = /colour/.test(g.check) ? [...new Set(rows.filter((r) => r[1] === g.check).map((r) => (r[3].match(/#[0-9A-F]{6}/i) || [''])[0]))].join(' ') + ' (boxes in `colour-checks.md`)' : g.details.join(' | ');
      item(g.sev === 'ERROR' ? errors : warns, `${g.sev === 'ERROR' ? '**ERROR**' : 'WARN'} ${g.check}${g.n > 1 ? ` ×${g.n}` : ''} · ${pagesTxt(g.pages)} · ${short(det, 160)} → \`pdf-checks.md\``);
    }
    const e = rows.filter((r) => r[0] === 'ERROR').length, w = rows.filter((r) => r[0] === 'WARN').length;
    status.push(['pdf-checks', e ? 'ERRORS' : 'OK', `${e} errors, ${w} warnings${pages ? ' on these pages + document level (the report covers the whole document)' : ''}`, 'pdf-checks.md']);
  } else status.push(['pdf-checks', 'not run', '', '']);

  // ---- layout (HTML)
  const lj = (() => { try { return JSON.parse(R('layout.json')); } catch { return null; } })();
  if (lj) {
    const rows = lj.issues.map((i) => [i.sev, i.type, String(i.page), `${/^[\w+/=-]{30,}$/.test(String(i.el)) ? 'embedded image' : i.el}: ${i.detail}`]); // el of a data-URI image is a base64 tail
    for (const g of group(rows, { sev: 0, check: 1, page: 2, detail: 3 }))
      item(g.sev === 'ERROR' ? errors : warns, `${g.sev === 'ERROR' ? '**ERROR**' : 'WARN'} layout ${g.check}${g.n > 1 ? ` ×${g.n}` : ''} · ${pagesTxt(g.pages)} · ${short(g.details[0], 120)} → \`auto-checks.md § Layout issues\``);
    const e = lj.issues.filter((i) => i.sev === 'ERROR').length;
    status.push(['layout (HTML)', e ? 'ERRORS' : 'OK', `${e} errors, ${lj.issues.length - e} warnings, ${lj.pageCount} pages`, 'auto-checks.md § Layout issues']);
  } else status.push(['layout (HTML)', 'not run', '', '']);

  // ---- output scan (candidates; the guards that matter are in content-compare)
  const os = R('output-scan.md');
  if (os) {
    const cnt = (h) => +(os.match(new RegExp(`## ${h}[^\\n]*\\((\\d+)\\)`)) || [0, 0])[1];
    // a hit inside the approved new name ("Global VPN" in "Tata Communications Global VPN") or a KEEP/FLAG name is not a leftover
    const legacy = table(os, '## Legacy / old product names').filter((r) => { const m = r[1].match(/→ (.+?) \[(\w+)\]/); return !(m && (m[2] !== 'CHANGE' || r[2].toLowerCase().includes(m[1].toLowerCase()))); });
    if (legacy.length) item(warns, `WARN output-scan: ${legacy.length} legacy/old-name hit(s) left in the output: ${short(legacy.slice(0, 3).map((r) => `${r[0].split(' ')[0]} ${r[1]}`).join('; '), 160)} → \`output-scan.md § Legacy / old product names\``);
    status.push(['output-scan', legacy.length ? 'CHECK' : 'OK', `legacy ${legacy.length}, category ${cnt('Category terms')}, spelling candidates ${cnt('UK spelling candidates')} (judge by the doc's variant)`, 'output-scan.md']);
  } else status.push(['output-scan', skipped.some((s) => s.startsWith('output-scan')) ? 'skipped' : 'not run', skipped.some((s) => s.startsWith('output-scan')) ? 'partial recheck: run the full qc' : '', '']);

  // ---- detail checks
  const dc = R('detail-checks.md');
  if (dc) {
    const n = (h) => +(dc.match(new RegExp(`## ${h}[^\\n]*\\((\\d+)\\)`)) || [0, 0])[1];
    const fw = table(dc, '## 1. Font weight'), miss = table(dc, '## 2a.'), add = table(dc, '## 2b.'), logos = table(dc, '## 3. Logos');
    if (fw.length) item(warns, `CHECK font weight ×${fw.length}: ${short(fw.slice(0, 3).map((r) => `${r[0]} "${short(r[1], 30)}" ${short(r[2], 20)} → ${short(r[3], 20)}`).join('; '), 200)} → \`detail-checks.md § 1\``);
    if (miss.length) item(warns, `CHECK graphics missing ×${miss.length} (${pagesTxt(miss.map((r) => r[1]))}); largest: ${miss.slice(0, 3).map((r) => `p${r[1]} ${r[2].replace(/\s/g, '')} ${r[4].replace(/`/g, '').replace(/^\(no crop.*\)$/, '(no crop)')}`).join('; ')} → \`detail-checks.md § 2a\``);
    if (add.length) item(warns, `CHECK graphics added ×${add.length} (${pagesTxt(add.map((r) => r[1]))}); expected for template parts, check the rest → \`detail-checks.md § 2b\``);
    for (const r of logos.filter((r) => !/^OK$/.test(r[4] || ''))) item(errors, `**LOGO** p${r[0]} ${r[1]}: ${short(r[4].replace(/\*/g, ''), 80)} (crop \`detail/logo-p${String(r[0]).padStart(2, '0')}-${r[1]}.png\`) → \`detail-checks.md § 3\``);
    const off = logos.filter((r) => !/^OK$/.test(r[4] || '')).length;
    status.push(['detail-check', off ? 'LOGO OFF' : fw.length || miss.length || add.length ? 'CHECK' : 'OK', `font ${n('1. Font weight')}, gfx missing ${n('2a.')}, added ${n('2b.')}, logos ${logos.length} (${off} off)`, 'detail-checks.md']);
  } else status.push(['detail-check', 'not run', '', '']);

  // ---- colour checks
  const col = R('colour-checks.md');
  if (col) {
    const rows = table(col, '## Non-swatch colours');
    const errRows = rows.filter((r) => /ERROR/.test(r[9])), flag = rows.filter((r) => /^FLAG \+ ask/.test(r[9])), near = rows.filter((r) => /near-miss|not in the source|check: a blend/.test(r[9]) && !/ERROR/.test(r[9]));
    const eg = new Map();
    for (const r of errRows) { const k = `${r[0]}|${r[9]}`; if (!eg.has(k)) eg.set(k, { hex: r[0].replace(/`/g, ''), act: r[9].replace(/\*/g, '').replace(/^ERROR\s*/, ''), rows: [] }); eg.get(k).rows.push(r); }
    for (const g of eg.values()) item(errors, `**ERROR** colour ${g.hex}${g.rows.length > 1 ? ` ×${g.rows.length}` : ''} · ${g.rows.slice(0, 3).map((r) => `p${r[3]} ${r[2]} [${short(r[4].split(';')[0], 28)}]`).join('; ')}${g.rows.length > 3 ? '; …' : ''}: ${short(g.act, 80)} → \`colour-checks.md § Non-swatch colours\``);
    for (const g of group(near, { sev: 9, check: 0, page: 3, detail: 2 }).slice(0, 5)) item(warns, `WARN colour ${g.check.replace(/`/g, '')} ×${g.n} · ${pagesTxt(g.pages)} · ${short(g.details.join('/'), 40)}: ${short(g.sev, 70)} → \`colour-checks.md\``);
    const byHex = new Map(); for (const r of flag) { const h = r[0].replace(/`/g, ''); if (!byHex.has(h)) byHex.set(h, { near: r[1], pages: [], types: new Set() }); byHex.get(h).pages.push(r[3]); byHex.get(h).types.add(r[2]); }
    if (byHex.size) item(questions, `${byHex.size} non-swatch colour(s) to FLAG + ask (unless the change map already answers): ${[...byHex].slice(0, 12).map(([h, v]) => `${h} (${pagesTxt(v.pages)} ${[...v.types].join('/')})`).join(', ')}${byHex.size > 12 ? `, +${byHex.size - 12} more` : ''} → \`colour-checks.md § Non-swatch colours\``);
    const res = (col.match(/\*\*Result:\*\* ([^\n]+)/) || [0, ''])[1].replace(/\*\*/g, '').replace(/✅\s*/, '');
    status.push(['colour-check', errRows.length ? 'ERRORS' : byHex.size ? 'ASK' : 'OK', short(res, 120), 'colour-checks.md']);
  } else status.push(['colour-check', 'not run', '', '']);

  // ---- contrast (readability, user 2026-12-03)
  const con = R('contrast-checks.md');
  if (con) {
    const rows = table(con, '## Low-contrast text');
    const err = rows.filter((r) => /^ERROR/.test(r[0])), src = rows.filter((r) => /^WARN/.test(r[0]));
    const bare = (s) => String(s).replace(/`/g, '');
    for (const g of group(err, { sev: 6, check: 7, page: 1, detail: 3 }).slice(0, 8)) item(errors, `**CONTRAST** text ${bare(g.sev)} on ${bare(g.check)} ×${g.n} · ${pagesTxt(g.pages)} · "${short(g.details.join('" / "'), 50)}" → \`contrast-checks.md\``);
    if (src.length) item(questions, `${src.length} low-contrast text run(s) outside the colour scope (source colours, kept): ask the user whether to fix them (${pagesTxt(src.map((r) => r[1]))}) → \`contrast-checks.md\``);
    const res = (con.match(/\*\*Result:\*\* ([^\n]+)/) || [0, ''])[1].replace(/\*\*/g, '').replace(/✅\s*/, '');
    status.push(['contrast-check', err.length ? 'ERRORS' : src.length ? 'ASK' : 'OK', short(res, 120), 'contrast-checks.md']);
  } else status.push(['contrast-check', 'not run', '', '']);

  // ---- visual
  const vis = fs.existsSync(path.join(Q, 'visual')) ? fs.readdirSync(path.join(Q, 'visual')).filter((f) => /^compare-p\d+\.png$/.test(f)) : [];
  status.push(['visual', vis.length ? 'LOOK' : 'not run', vis.length ? `${vis.length} page(s): ${vis.map((f) => f.match(/p(\d+)/)[1].replace(/^0/, '')).join(', ')}` : '', 'visual/compare-pNN.png']);

  // ---- write
  const cap = (list) => (list.length > MAX_ITEMS ? [...list.slice(0, MAX_ITEMS), `…${list.length - MAX_ITEMS} more: see the reports in the table below`] : list);
  const rel = (job || '').replace(/\\/g, '/');
  const pl = pages ? `page${pages.size > 1 ? 's' : ''} ${[...pages].join(', ')}` : '';
  let md = `# QC summary: ${path.basename(job)} / ${qcName}${pages ? ` (PARTIAL RECHECK, ${pl})` : ''}\n\n`;
  md += `Run ${new Date().toISOString().slice(0, 16)} on \`${html}\` + \`${pdf}\`. Read this first; open a report only for a listed finding.\n\n`;
  if (pages) md += `> **PARTIAL recheck, not a delivery gate.** Restricted to ${pl}. ${skipped.length ? `Skipped: ${skipped.join(', ')}. ` : ''}Portal and pdf checks ran on the whole document. Run the full \`node tools/qc.mjs ${rel} ${qcBase}\` once more before handover/delivery.\n\n`;
  md += `**Portal: ${verdict}**${/FAIL/.test(verdict) ? ' (a BLOCKER/MAJOR fails the file)' : ''}\n\n`;
  if (!blockers.length && !errors.length && !warns.length && !questions.length) md += `**All automated checks clean.** Still look at each \`visual/compare-pNN.png\` once (image quality, baked-in text, meaning).\n\n`;
  if (blockers.length) md += `## Portal BLOCKER / MAJOR (${blockers.length})\n\n${cap(blockers).map((x) => `- ${x}`).join('\n')}\n\n`;
  if (errors.length) md += `## Errors: fix (${errors.length})\n\n${cap(errors).map((x) => `- ${x}`).join('\n')}\n\n`;
  if (questions.length) md += `## Questions for the user\n\n${questions.map((x) => `- ${x}`).join('\n')}\n\n`;
  if (warns.length) md += `## Warnings and candidates: confirm (${warns.length})\n\n${cap(warns).map((x) => `- ${x}`).join('\n')}\n\n`;
  md += `## Checks\n\n| Check | Status | Counts | Detail in |\n|---|---|---|---|\n${status.map((r) => `| ${r[0]} | ${r[1]} | ${String(r[2]).replace(/\|/g, '/')} | ${r[3] ? `\`${r[3]}\`` : ''} |`).join('\n')}\n`;
  md += `\nThe scripts cannot see image quality, text baked into images or meaning changes: look at each changed page's \`visual/compare-pNN.png\` once; zoom with \`node tools/crop.mjs\`.\n`;
  fs.writeFileSync(path.join(Q, 'SUMMARY.md'), md);
  return md;
}
