#!/usr/bin/env node
// Local rebrand app: one process = task queue + worker pool + page at http://localhost:4000 (this PC only).
// Tasks run headless Claude sessions (claude -p) with the project agents, N at a time, one task per job at a time:
//   intake (new-job.mjs) → build (rebrand-build) → qc (rebrand-qc)          chained automatically
//   apply (answers → HTML) · fix (QC "Back to build" list) → qc · custom (bulk instruction) · deliver (collect-final)
// State: jobs/QUEUE.json (tasks) and jobs/APP-CONFIG.json; logs in jobs/<slug>/logs/. Safe to stop and restart:
// a task that was running is queued again. Only this app writes CLAUDE.md § Decisions (answers marked "standing").
// Usage: node tools/app.mjs [--port 4000]      (or double-click start.bat)
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROOT } from './lib/common.mjs';

const JD = path.join(ROOT, 'jobs');
const INPUT = path.join(ROOT, 'input');
const QF = path.join(JD, 'QUEUE.json');
const CF = path.join(JD, 'APP-CONFIG.json');
const today = () => new Date().toISOString().slice(0, 10);
const slugOf = (f) => path.basename(f, '.pdf').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60); // same as batch.mjs
const isJob = (s) => typeof s === 'string' && /^[a-z0-9-]+$/.test(s) && fs.existsSync(path.join(JD, s, 'STATUS.md'));
const KINDS = ['intake', 'build', 'qc', 'apply', 'fix', 'custom', 'deliver'];
const AGENT = { build: 'rebrand-build', fix: 'rebrand-build', qc: 'rebrand-qc' };
const NEXT = { build: 'qc', fix: 'qc' }; // chained on success

// ---------- pure helpers (tested in app.test.mjs) ----------
const cells = (line) => line.split(/(?<!\\)\|/);
/** Write `text` into the Answer cell of question `qid` in a change map's "## Client questions" table. */
export function setAnswer(md, qid, text) {
  const lines = md.split('\n'); const start = lines.findIndex((l) => /^## Client questions/.test(l));
  if (start < 0) throw new Error('no "## Client questions" section');
  for (let i = start + 1; i < lines.length && !/^## /.test(lines[i]); i++) {
    const c = cells(lines[i]);
    if (c.length >= 6 && c[1].trim() === qid) { c[4] = ` ${text.replace(/\|/g, '/')} `; lines[i] = c.join('|'); return lines.join('\n'); }
  }
  throw new Error(`${qid} not found`);
}
/** Append a bullet at the end of CLAUDE.md "## Decisions" (the section runs to the next "## " or EOF). */
export function addDecision(md, bullet) {
  const i = md.search(/^## Decisions/m); if (i < 0) throw new Error('no "## Decisions" section');
  const j = md.indexOf('\n## ', i + 3); const end = j < 0 ? md.length : j;
  const head = md.slice(0, end).replace(/\n*$/, '\n');
  return `${head}- ${bullet.replace(/\n/g, ' ')}\n${md.slice(end)}`;
}
export function prompt(t) {
  const only = `Work only inside jobs/${t.job}. Don't edit CLAUDE.md. Return a short summary.`;
  switch (t.kind) {
    case 'build': return `Job: jobs/${t.job}\nColour scope: ${t.colour || 'all'}\nRedesign pages: ${t.redesign || 'none'}\nDecisions from chat: ${t.decisions || 'none'}`;
    case 'qc': return `Job: jobs/${t.job}`;
    case 'fix': return `Job: jobs/${t.job}\nFix list: every item marked "Back to build" in jobs/${t.job}/03-qc1/QC-REPORT.md. QC has already started, so edit the HTML in place (never re-run auto-build), back up first, re-export, and self-check the changed pages.`;
    case 'apply': return `Job: jobs/${t.job}\nThe user answered client questions in approved-change-map.md (answers marked "user, app <date>"). Apply them as CLAUDE.md "Running a batch" step 5 says: update each answered Flagged row (Approved with Source "user, app <date>", or unchanged if the answer says keep), make targeted HTML edits, re-export the PDF, re-run node tools/qc.mjs jobs/${t.job} 03-qc1/recheck-${today()}, refresh 05-final/, update CHANGE-LOG.md and STATUS.md. ${only}`;
    case 'custom': return `Job: jobs/${t.job}\nBulk task from the user (${today()}): ${t.text}\n\nFollow CLAUDE.md, the brief and the rules: edit the HTML with targeted edits (never re-run auto-build), back up first as <slug>.vN.html, re-export the PDF, re-check the changed pages with node tools/qc.mjs jobs/${t.job} 03-qc1 --pages <pages>, log every change in CHANGE-LOG.md, refresh 05-final/ if it holds files. If the task breaks a rule or would change Protected content, don't do it and say why. ${only}`;
  }
  return '';
}

// ---------- state ----------
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
let cfg = { workers: 3, paused: false, model: '', maxBudgetUsd: 0, timeoutMin: 120, ...readJson(CF, {}) };
let queue = readJson(QF, []);
const procs = new Map(); // task id → child process
const save = () => { fs.writeFileSync(QF, JSON.stringify(queue, null, 1)); fs.writeFileSync(CF, JSON.stringify(cfg, null, 1)); };
let seq = queue.reduce((m, t) => Math.max(m, t.id), 0);
function enqueue(t) {
  if (queue.some((x) => x.status === 'queued' && x.kind === t.kind && x.job === t.job && x.pdf === t.pdf && x.text === t.text)) return null; // no duplicate waiting tasks
  const task = { id: ++seq, status: 'queued', created: new Date().toISOString(), ...t }; queue.push(task); save(); return task;
}

function inbox() { // PDFs under input/ with no job and no waiting intake task
  if (!fs.existsSync(INPUT)) return [];
  const known = new Set(fs.readdirSync(JD).flatMap((j) => { const f = path.join(JD, j, '00-source/ORIGINAL-NAME.txt'); return fs.existsSync(f) ? [fs.readFileSync(f, 'utf8').trim().toLowerCase()] : []; }));
  const pending = new Set(queue.filter((t) => t.kind === 'intake' && t.status !== 'failed' && t.status !== 'cancelled').map((t) => t.pdf));
  return fs.readdirSync(INPUT, { recursive: true }).map(String).filter((f) => /\.pdf$/i.test(f))
    .filter((f) => !known.has(path.basename(f).toLowerCase()) && !fs.existsSync(path.join(JD, slugOf(f))) && !pending.has(f))
    .map((f) => ({ pdf: f, slug: slugOf(f) }));
}

// ---------- runner ----------
function finish(t, ok, note) {
  procs.delete(t.id); if (t.status === 'cancelled') return save();
  t.status = ok ? 'done' : 'failed'; t.ended = new Date().toISOString(); if (note) t.note = note;
  if (ok && t.kind === 'intake') { fs.writeFileSync(path.join(JD, t.job, 'RUN-SETTINGS.json'), JSON.stringify({ colour: t.colour, redesign: t.redesign, decisions: t.decisions }, null, 1)); enqueue({ kind: 'build', job: t.job, colour: t.colour, redesign: t.redesign, decisions: t.decisions }); }
  if (ok && NEXT[t.kind]) enqueue({ kind: NEXT[t.kind], job: t.job });
  save();
}
function start(t) {
  t.status = 'running'; t.started = new Date().toISOString(); t.attempts = (t.attempts || 0) + 1; save();
  const logDir = path.join(JD, t.job, 'logs'); let args; let input = '';
  if (t.kind === 'intake') args = ['node', [path.join(ROOT, 'tools/new-job.mjs'), path.join(INPUT, t.pdf), t.job]];
  else if (t.kind === 'deliver') args = ['node', [path.join(ROOT, 'tools/collect-final.mjs'), '--only', t.job]];
  else {
    args = ['claude', ['-p', '--permission-mode', 'acceptEdits', '--allowedTools', 'Read,Edit,Write,Bash,Glob,Grep',
      ...(AGENT[t.kind] ? ['--agent', AGENT[t.kind]] : []), ...(cfg.model ? ['--model', cfg.model] : []),
      ...(cfg.maxBudgetUsd > 0 ? ['--max-budget-usd', String(cfg.maxBudgetUsd)] : [])]];
    input = prompt(t);
  }
  const p = spawn(args[0], args[1], { cwd: ROOT, windowsHide: true }); procs.set(t.id, p);
  const chunks = [`$ ${args[0]} ${args[1].join(' ')}\n${input ? `--- prompt ---\n${input}\n--- output ---\n` : ''}`];
  p.stdout.on('data', (d) => chunks.push(d)); p.stderr.on('data', (d) => chunks.push(d));
  p.stdin.end(input);
  const timer = setTimeout(() => { t.note = `timeout after ${cfg.timeoutMin} min`; kill(p); }, cfg.timeoutMin * 60000);
  p.on('error', (e) => { clearTimeout(timer); chunks.push(String(e)); writeLog(); finish(t, false, e.message); });
  p.on('close', (code) => {
    clearTimeout(timer); writeLog();
    finish(t, code === 0, code === 0 ? t.note : (t.note || `exit ${code}`));
  });
  function writeLog() { // intake has no job folder until new-job.mjs made it
    const dir = fs.existsSync(path.join(JD, t.job)) ? logDir : path.join(JD, '_logs'); fs.mkdirSync(dir, { recursive: true });
    t.log = path.relative(JD, path.join(dir, `${t.id}-${t.kind}.log`)); fs.writeFileSync(path.join(JD, t.log), Buffer.concat(chunks.map((c) => Buffer.from(c))));
  }
}
// taskkill /T also ends the node/Chrome children a session started
const kill = (p) => (process.platform === 'win32' ? execFile('taskkill', ['/pid', String(p.pid), '/T', '/F'], () => {}) : p.kill());
function tick() {
  if (cfg.paused) return;
  const busy = new Set(queue.filter((t) => t.status === 'running').map((t) => t.job));
  for (const t of queue) {
    if (busy.size >= cfg.workers) break;
    if (t.status === 'queued' && !busy.has(t.job)) { busy.add(t.job); start(t); }
  }
}

// ---------- status (tools/status.mjs --json, cached 5 s) ----------
let st = { at: 0, data: { jobs: [], questions: [] } };
function status() {
  if (Date.now() - st.at > 5000 && !st.loading) {
    st.loading = true;
    execFile('node', [path.join(ROOT, 'tools/status.mjs'), '--json'], { cwd: ROOT, maxBuffer: 1 << 24 }, (e, out) => {
      st.loading = false; st.at = Date.now(); if (!e) try { st.data = JSON.parse(out); } catch {}
    });
  }
  return st.data;
}

// ---------- API ----------
function api(req, body) {
  const u = new URL(req.url, 'http://x'); const m = req.method;
  if (m === 'GET' && u.pathname === '/api/state') return { cfg, queue: queue.slice(-400), ...status(), inbox: inbox() };
  if (m === 'POST' && u.pathname === '/api/config') {
    const b = body; if (b.workers != null) cfg.workers = Math.max(1, Math.min(8, Number(b.workers) || 1));
    for (const k of ['paused']) if (k in b) cfg[k] = !!b[k];
    if ('model' in b) cfg.model = String(b.model).replace(/[^\w.-]/g, '');
    if ('maxBudgetUsd' in b) cfg.maxBudgetUsd = Math.max(0, Number(b.maxBudgetUsd) || 0);
    if ('timeoutMin' in b) cfg.timeoutMin = Math.max(5, Number(b.timeoutMin) || 120);
    save(); return { ok: true };
  }
  if (m === 'POST' && u.pathname === '/api/intake') {
    const ok = new Set(inbox().map((x) => x.pdf)); let n = 0;
    for (const it of body.items || []) {
      if (!ok.has(it.pdf)) continue; // only PDFs found under input/
      enqueue({ kind: 'intake', pdf: it.pdf, job: slugOf(it.pdf), colour: String(it.colour || 'all').slice(0, 300), redesign: String(it.redesign || 'none').slice(0, 200), decisions: String(it.decisions || 'none').slice(0, 2000) }) && n++;
    }
    return { queued: n };
  }
  if (m === 'POST' && u.pathname === '/api/enqueue') {
    const kind = body.kind; if (!KINDS.includes(kind) || kind === 'intake') throw new Error('bad kind');
    const text = String(body.text || '').trim().slice(0, 8000); if (kind === 'custom' && !text) throw new Error('custom task needs text');
    let n = 0;
    for (const job of body.jobs || []) {
      if (!isJob(job)) continue;
      const s = kind === 'build' ? readJson(path.join(JD, job, 'RUN-SETTINGS.json'), {}) : {};
      enqueue({ kind, job, ...(kind === 'custom' ? { text } : {}), ...s }) && n++;
    }
    return { queued: n };
  }
  const tm = u.pathname.match(/^\/api\/task\/(\d+)\/(cancel|retry|log)$/);
  if (tm) {
    const t = queue.find((x) => x.id === Number(tm[1])); if (!t) throw new Error('no such task');
    if (tm[2] === 'log') return { log: t.log ? fs.readFileSync(path.join(JD, t.log), 'utf8') : '(no log yet)' };
    if (tm[2] === 'cancel' && (t.status === 'queued' || t.status === 'running')) { const was = t.status; t.status = 'cancelled'; if (was === 'running' && procs.get(t.id)) kill(procs.get(t.id)); }
    if (tm[2] === 'retry' && (t.status === 'failed' || t.status === 'cancelled')) { const { id, status, created, started, ended, note, log, attempts, ...rest } = t; enqueue(rest); }
    save(); return { ok: true };
  }
  if (m === 'POST' && u.pathname === '/api/answer') {
    const answer = String(body.answer || '').trim().slice(0, 2000); if (!answer) throw new Error('empty answer');
    const stamp = `${answer} (user, app ${today()})`; const jobs = new Set();
    for (const r of body.refs || []) {
      if (!isJob(r.job) || !/^Q-\d+$/.test(r.q)) continue;
      const f = path.join(JD, r.job, 'approved-change-map.md');
      fs.writeFileSync(f, setAnswer(fs.readFileSync(f, 'utf8'), r.q, stamp)); jobs.add(r.job);
    }
    if (body.standing) {
      const f = path.join(ROOT, 'CLAUDE.md');
      fs.writeFileSync(f, addDecision(fs.readFileSync(f, 'utf8'), `"${String(body.orig || '').slice(0, 120)}" (user, app ${today()}, ${[...jobs].join(', ')}): ${String(body.question || '').slice(0, 300)} → **${answer}**. Not a question.`));
    }
    if (body.apply !== false) for (const job of jobs) enqueue({ kind: 'apply', job });
    st.at = 0; return { updated: [...jobs] };
  }
  return null;
}

// ---------- server ----------
const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  for (const t of queue) if (t.status === 'running') { t.status = 'queued'; t.note = 'requeued after restart'; }
  save();
  const page = path.join(path.dirname(fileURLToPath(import.meta.url)), 'app.html');
  const portArg = process.argv.indexOf('--port'); const PORT = portArg > 0 ? Number(process.argv[portArg + 1]) : 4000;
  http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(page)); }
    let raw = ''; req.on('data', (d) => { raw += d; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try {
        const out = api(req, raw ? JSON.parse(raw) : {});
        if (!out) { res.writeHead(404); return res.end('not found'); }
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
      } catch (e) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); }
    });
  }).listen(PORT, '127.0.0.1', () => console.log(`Rebrand app: http://localhost:${PORT}  (Ctrl+C to stop; running tasks resume on restart)`));
  setInterval(tick, 2000); tick();
}
