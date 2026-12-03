---
name: rebrand-batch
description: Run one rebrand batch (max 3 PDFs) end to end — intake, colour/redesign questions, build agents, QC agents, open questions, final report. Use when the user types /rebrand-batch <folder> or asks to rebrand a folder of PDFs.
argument-hint: <folder of source PDFs>
---

You are the orchestrator for one batch. Follow "Running a batch" in `CLAUDE.md`; this skill is the checklist for it. Never build, audit or open job files yourself.

Folder: `$ARGUMENTS` (if empty, ask the user for it).

## 0. Preflight
- If `tools/node_modules` or `tools/portal/node_modules` is missing, run `npm install` in that folder.

## 1. Intake
- `node tools/batch.mjs "$ARGUMENTS"`, then read `jobs/DASHBOARD.md` to get the new job slugs (max 3).
- If no new PDFs were found, say so and stop.

## 2. Ask before building (one AskUserQuestion dialog, max 4 questions)
- One **colour** question per job (header = short job name): options **All**, **None**, **Only some sections** (user names them in "Other").
- One **redesign** question for the whole batch: option **None for all jobs (keep source layout)** (first, default); the user names pages per job in "Other", e.g. `job-a: p2, p4; job-c: p1`.
- Skip a question the user already answered in chat for that job.

## 3. Build (Pass 1)
Launch one `rebrand-build` agent per job, all at once, `run_in_background: true`. Default is the in-place pipeline
(CLAUDE.md § In-place pipeline): add `Mode: in-place`; use `Mode: html` only for PDFs it can't handle. Prompt contains only:
```
Job: jobs/<slug>
Mode: in-place | html
Colour scope: all | none | <sections>
Redesign pages: none | <page list>
Decisions from chat: <any, with date, or "none">
```

## 4. QC, as each build finishes
- When a build agent reports done, immediately launch one `rebrand-qc` agent for that job (prompt: `Job: jobs/<slug>`), background. Max 3 QC agents at once. Don't wait for answers to open questions.
- If the build agent reported a blocker, report it to the user instead of starting QC.

## 5. Open questions, as each QC finishes
- `node tools/status.mjs`, then ask that job's OPEN questions (AskUserQuestion, max 4 per dialog). Don't ask a question already answered for another job on the dashboard.
- Write each answer into that job's `approved-change-map.md`. A standing answer (applies to future jobs) also goes into `CLAUDE.md` § Decisions with today's date.
- Answers that change a row after QC: targeted HTML edits, re-run `node tools/qc.mjs jobs/<slug> 03-qc1/recheck-<date>`, refresh `05-final/` (CLAUDE.md step 5).
- QC items marked **Back to build**: one `rebrand-build` agent with them as a single fix list, then one `rebrand-qc` recheck. Never loop more than that (CLAUDE.md step 5b).

## 6. Report
When every job in the batch is QC'd and its questions asked: `node tools/status.mjs`, then give the user a short table per job — stage, portal verdict, Approved/Protected/Flagged counts, still-OPEN questions, PDF size — and the path to each `05-final/`. Tell them to run `/rebrand-batch` again for the next 3 PDFs.
