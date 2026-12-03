#!/usr/bin/env node
// Runs every automated check for a job and writes one compact summary.
// Includes detail-check.mjs (font weight, missing/added graphics, logo position), colour-check.mjs (every colour,
// raster included, with boxes and the colour scope) and portal-check.mjs
// (the client portal's own rulebook, from `automated checks/`).
// Usage: node tools/qc.mjs <jobDir> <qcFolderName> [--links]
//   e.g. node tools/qc.mjs jobs/acme-case-study 03-qc1 --links
// Expects: <job>/00-source/source.pdf, <job>/approved-change-map.md, <job>/02-build/*.html + matching .pdf
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from './lib/common.mjs';

const [job, qcName = '03-qc1', ...rest] = process.argv.slice(2);
if (!job) { console.error('Usage: qc.mjs <jobDir> <qcFolderName> [--links]'); process.exit(1); }
const J = path.resolve(job); const Q = path.join(J, qcName); fs.mkdirSync(Q, { recursive: true });
const build = path.join(J, '02-build');
const html = fs.readdirSync(build).find((f) => f.endsWith('.html'));
const pdf = fs.readdirSync(build).filter((f) => f.endsWith('.pdf') && !f.endsWith('.bak.pdf')).sort((x, y) => fs.statSync(path.join(build, y)).mtimeMs - fs.statSync(path.join(build, x)).mtimeMs)[0];
if (!html || !pdf) { console.error('02-build must contain the .html and the exported .pdf'); process.exit(1); }
const T = (s) => path.join(ROOT, 'tools', s);
const run = (script, args) => { try { return execFileSync('node', [T(script), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch (e) { return ((e.stdout || '') + (e.stderr || '')).trim(); } };

const log = [];
const srcEx = path.join(J, '01-analysis/source/extract.json');
if (!fs.existsSync(srcEx)) log.push(run('extract.mjs', [path.join(J, '00-source/source.pdf'), path.join(J, '01-analysis/source')]));
log.push(run('extract.mjs', [path.join(build, pdf), path.join(Q, 'output-extract')]));
log.push(run('check-layout.mjs', [path.join(build, html), path.join(Q, 'layout.json')]));
log.push(run('compare.mjs', [srcEx, path.join(Q, 'output-extract/extract.json'), path.join(J, 'approved-change-map.md'), path.join(Q, 'content-compare.md'), '--html', path.join(Q, 'layout.json')]));
log.push(run('check-pdf.mjs', [srcEx, path.join(Q, 'output-extract/extract.json'), path.join(Q, 'pdf-checks.md'), '--map', path.join(J, 'approved-change-map.md'), ...(rest.includes('--links') ? ['--links'] : [])]));
log.push(run('scan.mjs', [path.join(Q, 'output-extract/extract.json'), path.join(Q, 'output-scan.md')]));
const portalLine = run('portal-check.mjs', [srcEx, path.join(Q, 'output-extract/extract.json'), path.join(Q, 'portal-check.md'), path.join(J, 'approved-change-map.md')]);
log.push(portalLine);
log.push(run('visual.mjs', [path.join(J, '00-source/source.pdf'), path.join(build, pdf), path.join(Q, 'visual')]));
log.push(run('detail-check.mjs', [J, qcName]));
log.push(run('colour-check.mjs', [J, qcName]));

const lay = JSON.parse(fs.readFileSync(path.join(Q, 'layout.json'), 'utf8'));
let md = `# Automated checks: ${path.basename(J)} / ${qcName}\n\nRun ${new Date().toISOString().slice(0, 16)} on \`${html}\` + \`${pdf}\`.\n\n**Portal:** ${portalLine.split('\n').pop().replace(/ →.*$/, '')} (see \`portal-check.md\`; a portal FAIL blocks delivery)\n\n## Script output\n\n\`\`\`\n${log.join('\n')}\n\`\`\`\n\n## Layout issues (HTML, Chrome bounding boxes)\n\n`;
md += lay.issues.length ? `| Sev | Type | Page | Element | Detail |\n|---|---|---|---|---|\n` + lay.issues.slice(0, 150).map((i) => `| ${i.sev} | ${i.type} | ${i.page} | ${String(i.el).replace(/\|/g, '/').slice(0, 80)} | ${String(i.detail).replace(/\|/g, '/').slice(0, 160)} |`).join('\n') + (lay.issues.length > 150 ? `\n\n…${lay.issues.length - 150} more in layout.json` : '') : '_none_';
md += `\n\n## Read next\n\n1. \`portal-check.md\`: the client portal's own rulebook and its verdict (BLOCKER/MAJOR = the portal fails the file)\n2. \`content-compare.md\`: missing, extra or changed words, numbers, names, HTML↔PDF parity\n3. \`pdf-checks.md\`: page size, fonts, links, file size (WARN over 5 MB: ask the user), palette (exact hex), printed page numbers, table of contents\n4. \`output-scan.md\`: leftover legacy names, UK spelling, category terms\n5. \`detail-checks.md\`: font weight, missing/added graphics and logo position, measured; each graphics candidate has a crop in \`detail/\`\n6. \`colour-checks.md\`: every non-swatch colour (text, shapes, gradients, inside images, rendered blends) with page, box, nearest swatch and colour scope; verify colours here before opening any image\n7.\`visual/compare-pNN.png\`: look at every page once, source on the left and output on the right; zoom only with \`node tools/crop.mjs\`\n\nThese scripts cannot see image quality, text baked into images or meaning changes; colours inside photos are only sampled (strong accents). The QC pass must inspect those by eye.\n`;
fs.writeFileSync(path.join(Q, 'auto-checks.md'), md);
console.log(log.join('\n')); console.log(`→ ${path.join(Q, 'auto-checks.md')}`);
