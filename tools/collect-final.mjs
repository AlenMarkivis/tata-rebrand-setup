#!/usr/bin/env node
// Delivery: for every job with a PDF in jobs/<slug>/05-final/, writes <root>/<portfolio>/<pdf name>/ holding
//   original - <name>.pdf   (jobs/<slug>/00-source copy of the client's PDF)
//   updated - <name>.pdf    (the rebranded 05-final PDF)
// Portfolio = "Portfolio" of the asset in the design-assets workbook (matched on the Original PDF file name),
// "network" whenever Network is one of its portfolios; else the first one; else "uncategorised". Lower-case folder names.
// Copies (never moves): 05-final stays the pipeline's source of truth. Re-run after any refresh of 05-final.
// Usage: node tools/collect-final.mjs [--only <slug>] [--workbook <xlsx>] [--out <dir>]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ROOT } from './lib/common.mjs';

const require = createRequire(import.meta.url);
const ExcelJS = require('exceljs');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const only = arg('--only');
const wbPath = arg('--workbook') || fs.readdirSync(ROOT).find((f) => /^Tata_.*Design_Assets.*\.xlsx$/i.test(f));
const outRoot = path.resolve(ROOT, arg('--out') || '.');

const portfolioByFile = new Map();
if (wbPath) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path.resolve(ROOT, wbPath));
  const ws = wb.getWorksheet('All assets');
  const hdr = ws.getRow(1).values.map((v) => String(v ?? '').trim());
  const cPort = hdr.indexOf('Portfolio'), cPdf = hdr.indexOf('Original PDF');
  ws.eachRow((r, n) => {
    if (n < 2) return;
    const v = r.getCell(cPdf).value, url = v?.hyperlink || v?.text || v;
    if (typeof url !== 'string') return;
    const ports = String(r.getCell(cPort).value ?? '').split(/[;,]/).map((s) => s.trim()).filter(Boolean);
    const p = ports.find((x) => /^network$/i.test(x)) || ports[0];
    if (p) portfolioByFile.set(path.basename(url.split('?')[0]).toLowerCase(), p);
  });
}

const safe = (s) => s.replace(/[<>:"/\\|?*]/g, '-').trim();
const jobsDir = path.join(ROOT, 'jobs');
let n = 0;
for (const slug of fs.readdirSync(jobsDir)) {
  if (only && slug !== only) continue;
  const fin = path.join(jobsDir, slug, '05-final');
  const pdf = fs.existsSync(fin) && fs.readdirSync(fin).find((f) => /\.pdf$/i.test(f));
  if (!pdf) continue;
  const origNameFile = path.join(jobsDir, slug, '00-source/ORIGINAL-NAME.txt');
  const orig = fs.existsSync(origNameFile) ? fs.readFileSync(origNameFile, 'utf8').trim() : pdf;
  const name = path.basename(orig, path.extname(orig));
  const port = safe((portfolioByFile.get(orig.toLowerCase()) || 'uncategorised').toLowerCase());
  const dir = path.join(outRoot, port, safe(name));
  fs.mkdirSync(dir, { recursive: true });
  const src = fs.readdirSync(path.join(jobsDir, slug, '00-source')).find((f) => /\.pdf$/i.test(f));
  if (src) fs.copyFileSync(path.join(jobsDir, slug, '00-source', src), path.join(dir, `original - ${name}.pdf`));
  else console.warn(`WARN ${slug}: no source PDF in 00-source`);
  fs.copyFileSync(path.join(fin, pdf), path.join(dir, `updated - ${name}.pdf`));
  console.log(`${port}/${safe(name)}/`);
  n++;
}
console.log(`${n} job(s) → ${outRoot}`);
