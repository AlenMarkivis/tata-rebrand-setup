#!/usr/bin/env node
// Zoomed side-by-side crop of one region: SOURCE left, OUTPUT right (latest PDF in 02-build), from cached Chrome renders.
// Use this instead of writing ad-hoc crop scripts. Region in pt from the top-left (same as text.md / dump-shapes).
// Usage: node tools/crop.mjs <jobDir> <page> <x0> <y0> <x1> <y1> [--scale 4] [--qc 03-qc1] [--name label] [--gfx]
//   --gfx  crop the text-stripped renders (shows icons/lines/shapes only)
// Writes <job>/<qc>/crops/<name or pNN-x0-y0>.png and prints the path. Look at it at its saved size.
import fs from 'node:fs';
import path from 'node:path';
import { ensureRenders, pageFile, sideBySide } from './lib/renders.mjs';

const a = process.argv.slice(2);
const opt = (k, d) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
const [job, page, x0, y0, x1, y1] = a;
if (!y1) { console.error('Usage: crop.mjs <jobDir> <page> <x0> <y0> <x1> <y1> [--scale 4] [--qc 03-qc1] [--name label] [--gfx]'); process.exit(1); }
const scale = +opt('--scale', 4), qc = opt('--qc', '03-qc1'), mode = a.includes('--gfx') ? 'gfx' : 'full';
const J = path.resolve(job); const p = +page;
const sd = ensureRenders(J, qc, 'src', mode, scale), od = ensureRenders(J, qc, 'out', mode, scale);
const dir = path.join(J, qc, 'crops'); fs.mkdirSync(dir, { recursive: true });
const name = opt('--name', `p${String(p).padStart(2, '0')}-${Math.round(+x0)}-${Math.round(+y0)}${mode === 'gfx' ? '-gfx' : ''}`);
const out = path.join(dir, `${name}.png`);
await sideBySide(pageFile(sd, p), pageFile(od, p), scale, { x0: +x0, y0: +y0, x1: +x1, y1: +y1 }, out, { label: `p${p} ${x0},${y0}–${x1},${y1}pt` });
console.log(out);
