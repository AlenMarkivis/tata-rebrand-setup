#!/usr/bin/env node
// Token and turn use per job and phase, from the Claude Code transcripts of this project.
// Transcripts: <home>/.claude/projects/<project key>/<session>.jsonl (main sessions = orchestrator) and
// <session>/subagents/agent-*.jsonl + .meta.json (agentType: rebrand-build / rebrand-qc / other).
// The job slug is parsed from the subagent's first user message (jobs/<slug> or jobs/Uploaded [manual]/<slug>).
// Turns = API calls: streamed assistant messages are logged several times, so usage is de-duplicated by message.id;
// tool calls by tool_use id. Total = input + cache read + cache write + output. Peak = the largest context of one turn.
// Images = Read of .png/.jpg/.gif/.webp plus tool results or user messages that carry image blocks.
// qc.mjs = Bash/PowerShell calls running tools/qc.mjs (partial = with --pages).
// Usage: node tools/usage.mjs [--since YYYY-MM-DD] [--projects-dir <dir>]
// Writes jobs/USAGE.md (and a parse cache jobs/.usage-cache.json, keyed by file size + mtime).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './lib/common.mjs';

const a = process.argv.slice(2);
const since = a.includes('--since') ? a[a.indexOf('--since') + 1] : null;
if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) { console.error('--since needs YYYY-MM-DD'); process.exit(1); }

// Claude Code's project key: the project path with every non-alphanumeric character replaced by "-"
const key = ROOT.replace(/[^A-Za-z0-9]/g, '-');
const base = path.join(os.homedir(), '.claude', 'projects');
let PD = a.includes('--projects-dir') ? a[a.indexOf('--projects-dir') + 1] : path.join(base, key);
if (!fs.existsSync(PD) && fs.existsSync(base)) { const hit = fs.readdirSync(base).find((d) => d.toLowerCase() === key.toLowerCase()); if (hit) PD = path.join(base, hit); }
if (!fs.existsSync(PD)) { console.error(`no transcripts at ${PD}`); process.exit(1); }

const JD = path.join(ROOT, 'jobs');
const jobExists = (s) => fs.existsSync(path.join(JD, s)) || fs.existsSync(path.join(JD, 'Uploaded [manual]', s));
const CACHE = path.join(JD, '.usage-cache.json');
const VERSION = 1;
let cache = {}; try { const c = JSON.parse(fs.readFileSync(CACHE, 'utf8')); if (c.version === VERSION) cache = c.files; } catch {}

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b.type === 'text' ? b.text : '')).join(' ') : '');
const IMG = /\.(png|jpe?g|gif|webp)$/i;

function parse(file) {
  const st = fs.statSync(file); const sig = `${st.size}|${st.mtimeMs}`;
  if (cache[file]?.sig === sig) return cache[file].r;
  const msgs = new Map(); const tools = new Map(); const imgIds = new Set(); const userImgs = new Set();
  let first = null, t0 = null, t1 = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const isA = line.includes('"type":"assistant"'), isU = line.includes('"type":"user"');
    if (!isA && !isU) continue;
    if (isU && !isA && first !== null && !line.includes('"type":"image"')) { const ts = line.match(/"timestamp":"([^"]+)"/); if (ts) t1 = ts[1]; continue; } // skip big tool results
    let x; try { x = JSON.parse(line); } catch { continue; }
    if (x.timestamp) { t0 = t0 || x.timestamp; t1 = x.timestamp; }
    if (x.type === 'assistant' && x.message?.usage) {
      msgs.set(x.message.id || x.uuid, x.message.usage);
      for (const b of x.message.content || []) if (b.type === 'tool_use' && !tools.has(b.id)) tools.set(b.id, { name: b.name, input: b.input || {} });
    } else if (x.type === 'user') {
      const c = x.message?.content;
      if (first === null && !x.isMeta && !x.isCompactSummary) { const t = textOf(c); if (t.trim() && !/^<(system-reminder|command-|local-command)/.test(t.trim())) first = t; }
      if (Array.isArray(c)) for (const b of c) {
        if (b.type === 'tool_result' && Array.isArray(b.content) && b.content.some((k) => k.type === 'image')) imgIds.add(b.tool_use_id);
        if (b.type === 'image') userImgs.add(x.uuid);
      }
    }
  }
  const r = { turns: msgs.size, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, peak: 0, images: 0, qc: 0, qcPartial: 0, first: (first || '').slice(0, 600), t0, t1 };
  for (const u of msgs.values()) {
    const i = u.input_tokens || 0, cr = u.cache_read_input_tokens || 0, cw = u.cache_creation_input_tokens || 0;
    r.input += i; r.cacheRead += cr; r.cacheWrite += cw; r.output += u.output_tokens || 0; r.peak = Math.max(r.peak, i + cr + cw);
  }
  for (const [id, t] of tools) {
    if (t.name === 'Read' && IMG.test(String(t.input.file_path || ''))) imgIds.add(id);
    const cmd = String(t.input.command || '');
    if (/^(Bash|PowerShell)$/.test(t.name)) for (const m of cmd.matchAll(/tools[\\/]qc\.mjs([^;&|\n]*)/g)) { r.qc++; if (/--pages/.test(m[1])) r.qcPartial++; }
  }
  r.images = imgIds.size + userImgs.size;
  cache[file] = { sig, r };
  return r;
}

const runs = []; const mains = [];
const slugOf = (t) => {
  const all = [...String(t).matchAll(/jobs[\\/]+(?:Uploaded \[manual\][\\/]+)?([a-z0-9][a-z0-9-]*[a-z0-9])/g)].map((m) => m[1]);
  return all.find(jobExists) || all[0] || null;
};
for (const f of fs.readdirSync(PD)) {
  const p = path.join(PD, f);
  if (f.endsWith('.jsonl')) { const r = parse(p); if (r.turns) mains.push({ session: f.replace(/\.jsonl$/, ''), ...r, subagents: 0 }); continue; }
  const sd = path.join(p, 'subagents'); if (!fs.existsSync(sd)) continue;
  for (const g of fs.readdirSync(sd).filter((x) => /^agent-.*\.jsonl$/.test(x))) {
    const r = parse(path.join(sd, g)); if (!r.turns) continue;
    let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(sd, g.replace(/\.jsonl$/, '.meta.json')), 'utf8')); } catch {}
    const type = meta.agentType || 'unknown';
    runs.push({ session: f, agent: g.replace(/^agent-|\.jsonl$/g, ''), type, phase: type === 'rebrand-build' ? 'build' : type === 'rebrand-qc' ? 'qc' : 'other', job: slugOf(r.first), ...r });
  }
}
fs.writeFileSync(CACHE, JSON.stringify({ version: VERSION, files: cache }));
for (const m of mains) m.subagents = runs.filter((r) => r.session === m.session).length;

const day = (t) => (t || '').slice(0, 10);
const keep = (r) => !since || day(r.t0) >= since;
const R = runs.filter(keep), M = mains.filter(keep);
const total = (r) => r.input + r.cacheRead + r.cacheWrite + r.output;
const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
const sum = (list, f) => list.reduce((s, r) => s + f(r), 0);

// per job
const jobs = new Map();
for (const r of R.filter((r) => r.job)) { if (!jobs.has(r.job)) jobs.set(r.job, []); jobs.get(r.job).push(r); }
const phaseCell = (list) => (list.length ? `${list.length > 1 ? `${list.length}× ` : ''}${sum(list, (r) => r.turns)}t ${k(sum(list, total))}` : '-');
const jobRows = [...jobs].map(([j, list]) => ({ j, list, tot: sum(list, total), last: list.map((r) => day(r.t1)).sort().pop() })).sort((x, y) => (y.last || '').localeCompare(x.last || '') || x.j.localeCompare(y.j));

let md = `# Token use per job (generated by \`node tools/usage.mjs${since ? ` --since ${since}` : ''}\`, ${new Date().toISOString().slice(0, 16)})\n\n`;
md += `From \`${PD.replace(os.homedir(), '~')}\`: ${R.length} subagent runs, ${M.length} main sessions${since ? ` since ${since}` : ''}. Turns (t) = API calls, de-duplicated by message id. Total = input + cache read + cache write + output (cache reads dominate: cost grows with turns × context). Peak = largest context of one turn. Images = page images / crops opened. qc = \`qc.mjs\` runs (partial = \`--pages\`).\n\n`;
md += `## Per job\n\n| Job | Build | QC | Other | Total tokens | Turns | Images | qc runs (partial) | Last run |\n|---|---|---|---|---|---|---|---|---|\n`;
md += jobRows.map(({ j, list, tot, last }) => `| ${j} | ${phaseCell(list.filter((r) => r.phase === 'build'))} | ${phaseCell(list.filter((r) => r.phase === 'qc'))} | ${phaseCell(list.filter((r) => r.phase === 'other'))} | ${k(tot)} | ${sum(list, (r) => r.turns)} | ${sum(list, (r) => r.images)} | ${sum(list, (r) => r.qc)} (${sum(list, (r) => r.qcPartial)}) | ${last} |`).join('\n') + '\n';
const avg = (ph) => { const l = R.filter((r) => r.phase === ph && r.job); return l.length ? `${ph}: ${l.length} runs, avg ${Math.round(sum(l, (r) => r.turns) / l.length)} turns, ${k(sum(l, total) / l.length)} tokens, peak ${k(Math.max(...l.map((r) => r.peak)))}` : null; };
md += `\n${['build', 'qc'].map(avg).filter(Boolean).join(' · ')}\n`;
md += `\n## Subagent runs\n\n| Date | Job | Agent | Turns | Cache read | Cache write | Output | Input | Total | Peak ctx | Images | qc (partial) |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n`;
md += R.sort((x, y) => (x.t0 || '').localeCompare(y.t0 || '')).map((r) => `| ${day(r.t0)} | ${r.job || '-'} | ${r.type} | ${r.turns} | ${k(r.cacheRead)} | ${k(r.cacheWrite)} | ${k(r.output)} | ${k(r.input)} | ${k(total(r))} | ${k(r.peak)} | ${r.images} | ${r.qc} (${r.qcPartial}) |`).join('\n') + '\n';
md += `\n## Main sessions (orchestrator; subagent tokens not included)\n\n| Date | Session | First message | Turns | Cache read | Cache write | Output | Total | Peak ctx | Images | qc | Subagents |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n`;
md += M.sort((x, y) => (x.t0 || '').localeCompare(y.t0 || '')).map((r) => `| ${day(r.t0)} | ${r.session.slice(0, 8)} | ${r.first.replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 50)} | ${r.turns} | ${k(r.cacheRead)} | ${k(r.cacheWrite)} | ${k(r.output)} | ${k(total(r))} | ${k(r.peak)} | ${r.images} | ${r.qc} | ${r.subagents} |`).join('\n') + '\n';
md += `\nAll: subagents ${k(sum(R, total))} (${sum(R, (r) => r.turns)} turns), main sessions ${k(sum(M, total))} (${sum(M, (r) => r.turns)} turns).\n`;
fs.writeFileSync(path.join(JD, 'USAGE.md'), md);
console.log(`usage: ${R.length} subagent runs over ${jobs.size} jobs, ${M.length} main sessions → ${path.join(JD, 'USAGE.md')}`);
