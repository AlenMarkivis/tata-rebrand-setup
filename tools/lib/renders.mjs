// Cached page renders for a job (source / output, full / graphics-only), shared by detail-check.mjs and crop.mjs.
// Cache: <job>/<qcDir>/.renders/<tag>-s<scale>/page-NN.png, rebuilt when the PDF is newer than the stamp.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { ROOT } from './common.mjs';

const tool = (s) => path.join(ROOT, 'tools', s);

export function jobPdfs(job) {
  const build = path.join(job, '02-build');
  const out = fs.readdirSync(build).filter((f) => f.endsWith('.pdf') && !/\.(bak|v\d+)\.pdf$/.test(f))
    .sort((x, y) => fs.statSync(path.join(build, y)).mtimeMs - fs.statSync(path.join(build, x)).mtimeMs)[0];
  if (!out) throw new Error('no output PDF in 02-build');
  return { src: path.join(job, '00-source/source.pdf'), out: path.join(build, out) };
}

// kind: 'src' | 'out'; mode: 'full' | 'gfx' (text stripped)
export function ensureRenders(job, qcDir, kind, mode, scale) {
  const pdfs = jobPdfs(job); const pdf = pdfs[kind];
  const base = path.join(job, qcDir, '.renders'); fs.mkdirSync(base, { recursive: true });
  const dir = path.join(base, `${kind}-${mode}-s${scale}`); const stamp = path.join(dir, '.stamp');
  const sig = `${pdf}|${fs.statSync(pdf).mtimeMs}`;
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === sig) return dir;
  // a recheck folder (<qc>/recheck-…, from qc.mjs --pages) reuses the parent run's renders while the PDF is unchanged (the source always is)
  if (/(^|[\\/])recheck-[^\\/]*$/.test(qcDir)) {
    const pdir = path.join(job, path.dirname(qcDir), '.renders', `${kind}-${mode}-s${scale}`); const pst = path.join(pdir, '.stamp');
    if (fs.existsSync(pst) && fs.readFileSync(pst, 'utf8') === sig) return pdir;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  let file = pdf;
  if (mode === 'gfx') { file = path.join(base, `${kind}-gfx.pdf`); execFileSync('node', [tool('strip-text.mjs'), pdf, file]); }
  execFileSync('node', [tool('render-chrome.mjs'), file, dir, '--scale', String(scale)]);
  fs.writeFileSync(stamp, sig);
  return dir;
}

export const pageFile = (dir, p) => path.join(dir, `page-${String(p).padStart(2, '0')}.png`);

export async function loadGray(file) {
  const im = await loadImage(fs.readFileSync(file));
  const c = createCanvas(im.width, im.height); const ctx = c.getContext('2d'); ctx.drawImage(im, 0, 0);
  const d = ctx.getImageData(0, 0, im.width, im.height).data;
  const g = new Float32Array(im.width * im.height);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return { w: im.width, h: im.height, g, rgba: d, img: im };
}

// Side-by-side crop: source left, output right, region in pt (top-left origin).
export async function sideBySide(srcFile, outFile, scale, box, outPng, { maxW = 1100, label = '' } = {}) {
  const [a, b] = await Promise.all([loadImage(fs.readFileSync(srcFile)), loadImage(fs.readFileSync(outFile))]);
  const sx = Math.max(0, Math.floor(box.x0 * scale)), sy = Math.max(0, Math.floor(box.y0 * scale));
  const sw = Math.min(a.width - sx, Math.ceil((box.x1 - box.x0) * scale)), sh = Math.min(a.height - sy, Math.ceil((box.y1 - box.y0) * scale));
  const k = Math.min(1, (maxW / 2 - 6) / sw); const cw = Math.round(sw * k), ch = Math.round(sh * k);
  const c = createCanvas(cw * 2 + 12, ch + 22); const ctx = c.getContext('2d');
  ctx.fillStyle = '#777'; ctx.fillRect(0, 0, c.width, c.height); ctx.fillStyle = '#fff'; ctx.font = '13px sans-serif';
  ctx.fillText(`SOURCE ${label}`, 4, 15); ctx.fillText('OUTPUT', cw + 16, 15);
  ctx.drawImage(a, sx, sy, sw, sh, 4, 20, cw, ch); ctx.drawImage(b, sx, sy, sw, sh, cw + 8, 20, cw, ch);
  fs.writeFileSync(outPng, c.toBuffer('image/png'));
}
