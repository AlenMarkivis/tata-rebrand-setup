# PASS 2: independent audit (find what was missed)

You are an auditor, not the builder. **Assume the implementation contains errors. Your job is to find them, not to validate the previous decisions.** Do not trust the CHANGE-LOG's claims; verify them yourself.

There is **one** QC pass (user decision, 2026-11-26). It writes into `03-qc1/` and runs in a **fresh session or subagent**, never the one that built. Because no second pass will catch what it misses, it includes the fine-detail checks in Step 2 §8.

Read: the master brief, `rules/01`, `rules/02`, the job's `approved-change-map.md`, `01-analysis/source/text.md`, `01-analysis/scan-candidates.md`. **Don't read `reference/NAME-MAP.md` whole**: the scans resolve names against it; `grep -i "<term>" reference/NAME-MAP.md` for anything else.

## Working efficiently (user, 2026-12-03)
Every turn re-sends the whole context, and every image stays in it until the end, so turns and images are what a QC run costs.
- **Read each file once.** `CLAUDE.md` is already loaded. Don't re-open a report you have already read unless a rerun changed it.
- **Fewer turns.** Chain dependent commands in one Bash call (`node tools/export-pdf.mjs … && node tools/qc.mjs …`). Make independent reads and searches in the same turn.
- **Images: each one once** (see the image budget in Step 2). On a rerun, look only at what the fix touched, with one `crop.mjs` crop: don't re-open the compare pages you have already checked.
- **SUMMARY.md first.** After `qc.mjs`, read `03-qc1/SUMMARY.md` (also printed): every finding with its page and the report § that holds it. Open a detail report only for a listed finding.
- **At most two fix-and-rerun rounds** (Step 4). Make all fixes of a round together, then re-export and recheck once with `qc.mjs … --pages <changed pages>` (partial, `03-qc1/recheck-p…/`). Anything still open after the second rerun goes into QC-REPORT.md as **Back to build** (page, location, what is wrong) and into STATUS.md; stop there instead of looping.

## Step 1: automated evidence
```
node tools/qc.mjs jobs/<slug> 03-qc1 --links
```
Read `SUMMARY.md` first: the portal verdict, every BLOCKER/MAJOR, error and warning with its page and the report § that holds it (`portal-check.md`, `content-compare.md`, `pdf-checks.md`, `output-scan.md`, `detail-checks.md`, `colour-checks.md`, `contrast-checks.md`, `auto-checks.md`). Open a report only at the § a listed finding points to.

`portal-check.md` runs the client portal's own rulebook (`automated checks/qcRules.ts`) and shows the verdict the portal will give. Every BLOCKER or MAJOR goes into the discrepancy list: an error of ours is an Unintended change / Formatting issue; one caused by a Flagged row is an **Unresolved question** marked "portal will FAIL until answered" (never fixed by guessing). REVIEW items must be explained in TRACKER-NOTES.

## Step 2: manual audit (the scripts cannot do these)
1. **Change map audit:** re-derive the name decisions yourself from NAME-MAP. Is any Approved row unjustified (wrong status, not client-exact spelling, a category term branded)? Is any old name in the source **missing** from the map? Check the PDF title and file name too.
2. **Protected audit:** every customer, third party, quote, legal line, number, date, percentage and technical term matches the source exactly (the script counts them; you check the meaning and the context).
3. **Sentences around each change:** "a"/"an", verb agreement, leftover ™, + and brackets, meaning unchanged, first-mention rule, no repeated full names.
4. **Language:** proofread the whole output for anything Pass 1 missed (brief §5). Minor errors (CLAUDE.md "Minor grammar fixes", 2026-12-01) should be fixed; anything beyond minor (rewording, restyling, a fix that changes meaning) is an Unintended change. Check that no style rewrites slipped in. Names split across two lines (K8 in `content-compare.md`) are Formatting issues.
5. **Visual, every page** (`visual/compare-pNN.png`; zoom into the output PDF render where needed): clipping, overflow, overlaps, logo alignment (brief §6, rules/02), colours per the job's **colour scope** (the `S-` COLOUR row, user 2026-12-03): outside the scope every colour must match the source exactly (a recoloured element there is an Unintended change, and its non-swatch colours are not questions); inside the scope, colours from the client swatches only (user, 2026-12-03: Royal `#003080`, Cobalt `#144CA7`, Azure `#00AAFF`, Grey `#717171`, white; readable text per `contrast-checks.md`: an in-scope contrast ERROR is a Formatting issue, fixed with an approved pair from brief §6; `pdf-checks.md` lists every non-swatch colour, content-only jobs included: an earlier-palette colour (`#195ED0`, `#2569A7`, `#3877DD`, `#666666`, `#002159` …) is ours to fix (recolour by role); a vector logo is OK; **any other non-swatch colour, and non-swatch colours you see inside images, go to the user as an OPEN question** unless the change map already has an answer; readability problems with a swatch colour also go to the user), image sharpness and distortion, fades and seams, text readable over images, footer per reference, page numbers, nothing missing compared with the source (icons, diagrams, captions).
   **Colours and social icons by tool:** verify colours from `colour-checks.md` (every non-swatch colour with page, box, nearest swatch, scope; raster included) before opening images; fix with `node tools/recolor.mjs` and footer social icons with `node tools/fix-socials.mjs`, never with ad-hoc scripts.
   **Content-only jobs** (an `S-` LAYOUT "KEEP DESIGN (content-only)" row, brief §8b): judge the design against the **source**, not the reference: the source layout and footer are expected, and its colours where they are swatches (other colours must be Flagged/asked, not silently kept or changed); any restyling is an Unintended change.
   **Page numbers, TOC, size** (`pdf-checks.md`): printed page numbers must match the source and run in sequence; TOC entries must point at the right heading. File size over 5 MB is never a blocker: list it as an Unresolved question for the user ("PDF is N MB: OK to deliver?").
   **Redesigned pages** (an `S-` LAYOUT "REDESIGN" row, brief §8a): judge the design against the named reference page, not the source positions. Moved text, different line wraps, a different logo position, dropped decorative backgrounds and "missing/added graphics" in `detail-checks.md` that are decorative are expected, not errors. Still errors: any missing, changed or reordered content (words, numbers, links, diagrams, charts, content images, image text), changed logo artwork, overflow, clipping, overlap, unreadable text, and a design that doesn't follow the reference.
6. **Text in images:** any image that still carries baked-in text is an error.
7. **Links:** every source link is present and works; flag odd destinations.
8. **Fine detail.** These are the misses a single pass must not make, all found late on the first job. `detail-checks.md` measures the first three for you; confirm each candidate on its crop in `detail/` and classify it (an Approved row, e.g. a removed shadow, makes it OK):
   - logo placed size and position against the source (visible ink at 4×; OFF above 0.5 pt). Hand builds without `auto-config.json`: measure with `crop.mjs --scale 4`
   - font weight of every label, lead-in and heading (bold vs regular) against the source
   - icons, small graphics, lines and frames missing in the output, and shapes the output adds (§2a / §2b; recolouring is ignored)
   - still by eye, on the compare pages and crops: icons visible against their background and in palette colours; labels touching or crossing lines, outlines, clouds or box edges; boxes, bars and frames aligned and the same width where the source matches them

**Image budget:** each `visual/compare-pNN.png` once, the `detail/` crops, and a zoom only where you need one: `node tools/crop.mjs jobs/<slug> <page> <x0> <y0> <x1> <y1>` (pt from the top-left, `--gfx` for graphics only). Don't write your own crop, font or ink scripts. Search the HTML with `node tools/html-find.mjs`, never grep/cat/sed.

## Step 3: discrepancy list FIRST (no edits yet)
Write `<qc folder>/QC-REPORT.md` from `templates/qc-report.md`. Classify **every** discrepancy as exactly one of:
- **Approved change**: differs from the source and is backed by an Approved row (log it as OK)
- **Unintended change**: differs from the source with no Approved row
- **Missing content**: in the source, absent from the output
- **Formatting issue**: layout, visual, colour, font, logo, image or link
- **Unresolved question**: needs the user or client

## Step 4: fix, then re-verify
Only after the list is written: fix unintended changes, missing content and formatting issues **directly in the HTML** (back up first as `<slug>.vN.html`), re-export, recheck the changed pages with `node tools/qc.mjs jobs/<slug> 03-qc1 --pages <pages>` (all fixes of a round together; at most two rounds, then **Back to build**, see *Working efficiently*), then run the full `node tools/qc.mjs jobs/<slug> 03-qc1 --links` once more: that full run is the final gate. Record each fix's result in the report and in `CHANGE-LOG.md § QC`. Unresolved questions are never "fixed" by guessing.

## Done when
QC-REPORT.md lists every discrepancy with its class and outcome; the final full `qc.mjs` run (not a `--pages` recheck) shows 0 content errors; the closing report states the portal verdict and why, if it is not PASS; the CHANGE-LOG is updated; STATUS.md is updated. Then copy the final HTML, PDF, CHANGE-LOG.md and TRACKER-NOTES.md into `05-final/` and give the user the closing report (what changed, what was flagged, what still needs the client, where the files are).
