#!/usr/bin/env node
// Intake for a batch: creates a job (new-job.mjs: extract + render + scan) for the next PDFs in a folder that have
// no job yet, in parallel, then refreshes jobs/DASHBOARD.md.
// A batch is at most 3 files (user decision, 2026-11-26). Run it again for the next 3 once the current batch is done.
// Usage: node tools/batch.mjs "<folder with PDFs>"
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { ROOT } from './lib/common.mjs';

const MAX_BATCH = 3;
const a = process.argv.slice(2); const dir = a[0];
const par = MAX_BATCH;
if (!dir || !fs.existsSync(dir)) { console.error('Usage: batch.mjs "<folder>"'); process.exit(1); }
const slugOf = (f) => path.basename(f, '.pdf').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const jobsDir = path.join(ROOT, 'jobs'); fs.mkdirSync(jobsDir, { recursive: true });
const known = new Set(fs.readdirSync(jobsDir).flatMap((j) => { const f = path.join(jobsDir, j, '00-source/ORIGINAL-NAME.txt'); return fs.existsSync(f) ? [fs.readFileSync(f, 'utf8').trim().toLowerCase()] : []; }));
const pdfs = fs.readdirSync(dir).filter((f) => /\.pdf$/i.test(f));
const fresh = pdfs.filter((f) => !known.has(f.toLowerCase()) && !fs.existsSync(path.join(jobsDir, slugOf(f))));
const todo = fresh.slice(0, MAX_BATCH);
console.log(`batch: ${pdfs.length} PDFs, ${pdfs.length - fresh.length} already have a job, ${fresh.length} new; this batch: ${todo.length} (max ${MAX_BATCH})${fresh.length > todo.length ? `; ${fresh.length - todo.length} wait for the next batch` : ''}`);
const results = [];
const runOne = (f) => new Promise((res) => {
  const t0 = Date.now(); let out = '';
  const p = spawn('node', [path.join(ROOT, 'tools/new-job.mjs'), path.join(dir, f)], { cwd: ROOT });
  p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  p.on('close', (code) => { results.push({ f, slug: slugOf(f), ok: code === 0, s: ((Date.now() - t0) / 1000).toFixed(0), line: out.split('\n').find((l) => l.startsWith('OK ') || l.startsWith('scan:')) || out.trim().split('\n').pop() }); res(); });
});
const queue = [...todo];
await Promise.all(Array.from({ length: Math.min(par, queue.length) }, async () => { while (queue.length) await runOne(queue.shift()); }));
for (const r of results) console.log(`${r.ok ? 'OK  ' : 'FAIL'} jobs/${r.slug} (${r.s}s) ${r.line}`);
console.log(execFileSync('node', [path.join(ROOT, 'tools/status.mjs')], { encoding: 'utf8' }).trim());
