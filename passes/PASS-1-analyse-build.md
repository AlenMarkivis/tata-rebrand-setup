# PASS 1: understand, then rebrand without rewriting

Read first: the master brief, `rules/01` and `rules/02`. **Don't read `reference/NAME-MAP.md` whole** (67 KB): `scan-candidates.md` already resolves every hit against it; look up anything else with `grep -i "<term>" reference/NAME-MAP.md`. Work only inside `jobs/<slug>/`. Update `STATUS.md` as you go. Run as the `rebrand-build` subagent, one job per agent (see CLAUDE.md § Running a batch).

## Working efficiently (user, 2026-12-03)
Every turn re-sends the whole context, and every image stays in it until the end, so turns and images are what a job costs.
- **Read each file once.** `CLAUDE.md` is already loaded. Read the brief, rules and pass file once; don't re-open a report you have already read unless a rerun changed it.
- **Fewer turns.** Chain dependent commands in one Bash call (`node tools/export-pdf.mjs … && node tools/qc.mjs …`). Make independent reads and searches in the same turn.
- **Images: each one once.** Each source page image once (Step 0), each `visual/compare-pNN.png` once. Read the `.md` reports first and open an image only where they point or for that one visual pass. After a fix, check the changed area with one `crop.mjs` crop: don't re-open the full compare pages of pages you didn't change.
- **Fix in batches.** Collect every issue from a check run, make all the edits, then re-export and re-check once. Don't re-export after each single edit.
- **SUMMARY.md first.** After `qc.mjs`, read `<qcDir>/SUMMARY.md` (also printed): every finding with its page and the report § that holds it. Open a detail report only for a listed finding.
- **Recheck only what changed.** While fixing, run `qc.mjs … --pages <changed pages>` (writes `<qcDir>/recheck-p…/`, partial). Before handover, run the full `qc.mjs` once more: that run is the self-check result.

## Step 0: set up and check scope
```
node tools/new-job.mjs "<path to pdf>"            # one PDF: creates jobs/<slug>/, runs extract + render + scan
node tools/batch.mjs "<folder>"                   # a batch: the same for the next 3 new PDFs at most, in parallel
```
- Open `01-analysis/source/text.md` and look at every page image in `01-analysis/source/pages/`. If a render shows black boxes, missing logo parts or a black header, it is a Node-renderer artefact: run `node tools/render-chrome.mjs jobs/<slug>/00-source/source.pdf jobs/<slug>/01-analysis/source/chrome-pages` and trust that view.
- Check for **hidden text layers** (two versions of the same line at the same position, e.g. old © years) and **scrambled text layers** (headings that extract as gibberish). Remove hidden layers (H rows) and repair scrambled ones (G rows) from the visible text.
- Analyst report? Stop and tell the user. Co-branded? Note it: all logos stay.

## Step 1a: understand before changing (no edits yet)
1. **Text:** `text.md` holds all extractable text with line ids. Compare it against each page image for text the extractor missed (text inside images, diagram labels, captions, footers). Transcribe any of that into `01-analysis/image-text.md` with its page and location.
2. **Layout:** `layout.md` holds page sizes, orientation, images (position and resolution), links and font sizes. Write a short per-page structure note (bands, columns, boxes, images, diagrams) into the change map's *Page structure* section.
2b. **Colour scope first (user, 2026-12-03):** the orchestrator gives `Colour scope: all | none | <sections>` (the user's answer before the build). Record it in the change map header and as one `S-` row, Type `COLOUR`, Proposed "Colour scope: …", Source "user, chat <date>".
   - **none:** keep every source colour; set `"keepColours": true`; no colour rows, no colour questions.
   - **sections:** set `"keepColours": true` and recolour only the named sections (`pages.N.shapeColors`, `lineStyle` colour, or HTML edits); everything else keeps its source colour, with no questions about it.
   - **all:** the palette rule below for the whole document.
   - Not given: apply the palette rule below to the whole document and say "colour scope not given" in your summary.
   **Tools, not ad-hoc scripts:** list colours with `node tools/colour-check.mjs jobs/<slug> 02-build/selfcheck` (read `colour-checks.md` before opening any image), change them with `node tools/recolor.mjs <html> --map "#OLD=#NEW" [--page N] [--selector css] [--images] --dry-run` (logos skipped; mark hand-placed logos `class="logo"` or a brand `alt`), and fix footer social icons with `node tools/fix-socials.mjs <html>`.
   **Palette rule, inside the scope only (user, 2026-12-03):** only Royal `#003080`, Cobalt `#144CA7`, Azure `#00AAFF`, Grey `#717171` (body text) and white are approved, used in the roles of brief §6; earlier palette colours, black and other greys are recoloured by role. **Contrast:** only the approved text/background pairs of brief §6 (Royal/Cobalt/Grey on white, white on Royal/Cobalt, Royal on Azure); `contrast-checks.md` must show 0 ERROR before handover. List every other colour you find (source text, shapes, legends, colours inside images or kept artwork, content-only pages) as a Flagged row with an OPEN question (hex, where, nearest swatch): leave it unchanged until answered. Logos are never recoloured and are not asked about. If a swatch colour would hurt readability, add an OPEN question instead of improvising.
3. **Content-only check first (brief §8b, user 2026-12-01):** is the source already on-brand (Tata blue/white palette, Trebuchet MS, current Tata Communications logo and footer), or did the user ask for content-only work? Then keep the whole design: add one `S-` LAYOUT row "KEEP DESIGN (content-only)" with the reason, say so in the change map header, skip the reference comparison and redesign check below, and set `"keepColours": true` in `auto-config.json` (or hand-build from the source design). Otherwise:
   **Reference comparison:** look at `reference/profile/*/pages/*.png` and note what each source page element becomes (header, title band, call-outs, icons, footer).
   **Redesign pages (brief §8a; user-chosen only since 2026-12-03):** the orchestrator gives `Redesign pages: none | <page list>`, the user's answer. Redesign **only** those pages; every other page keeps the source layout with small fixes only. Never redesign a page on your own judgement: if a page looks poorly formatted, mention it in your summary instead. Not given = none. For each named page, pick the closest reference page type, note the plan in *Page structure*, and add an `S-` LAYOUT row, Source "user, chat <date>". List the redesigned pages in the change map header.
4. **Names:** go through `01-analysis/scan-candidates.md` **and** your own reading. Apply NAME-MAP (CHANGE/KEEP/FLAG) and rules/02 decisions to every product-like name. Search case-insensitively, including ALL-CAPS headings, footnotes, diagrams and the PDF title/file name.
5. **Protected inventory:** add a Protected row for every corporate-name usage, customer, third-party brand, quotation, legal line, title and key number.
6. **Language:** proofread the whole text per brief §5. Fix **minor** errors only (CLAUDE.md "Minor grammar fixes", 2026-12-01), one Approved `L-` row each. Anything that could change technical, legal or intended meaning: Flagged row + client question. Never reword.
   Also note any line break **inside** "Tata Communications" or a product name, and any printed page numbers or table of contents (they are checked in the self-check).
7. Write `approved-change-map.md` (template already in the job): page structure, the Change Control Manifest, and Client questions.

**Self-check before building:** every row has a source and a reason; no Approved row lacks a NAME-MAP ref or a rule ref; every FLAG or unmapped item is Flagged and has a question.

## Step 1b: user gate
Write every client question with `OPEN` in the answer column. **Continue building** with Flagged rows untouched; don't wait. In a batch, the orchestrator collects the questions of all jobs in `jobs/DASHBOARD.md` (`node tools/status.mjs`) and asks the user once. When an answer comes back, replace `OPEN` with the answer and date; if it approves a flagged row, change its status to Approved with Source "user, chat <date>".

## Step 1c: build
**Redesign pages (brief §8a):** don't carry the source shapes, backgrounds or text positions. Lay the page out on the reference grid with the reference components, and place the text from `text.md` verbatim (apart from Approved rows) in the source reading order. Keep content images, diagrams, charts and logos (artwork unchanged). With auto-build, skip that page's source shapes and images and position its lines through `lineStyle`/`addHtml`, or hand-build the page's HTML. Check every line of the page is present before moving on.

**Default method (multi-page / vector-heavy files): auto-build.** It is faster and more faithful than hand-placing.
```
node tools/strip-text.mjs jobs/<slug>/00-source/source.pdf jobs/<slug>/01-analysis/source/graphics-only.pdf
node tools/auto-build.mjs jobs/<slug>     # reads 02-build/auto-config.json
```
Put every decision in `auto-config.json`:
- `replace` (per line id) for Approved text rows
- `skipLines` for removed pieces (IZO/TM, hidden layers)
- `lineStyle` for x, colour or html overrides
- `addText` for image text
- `addHtml` for page numbers and the footer (`under: true` draws it below the existing elements)
- `pages.N.artwork` for logo cut-outs; use `keep` for logos and customer logos, `glyph` for white artwork on colour
- `pages.N.shapeColors` where a mapped colour is wrong, or where colours carry meaning (legends)

Rebuild and check until clean. After the QC pass starts, edit the HTML directly; never re-run auto-build over QC fixes.
Use a hand-written build only for simple 1–2 page files.

```
node tools/extract-images.mjs jobs/<slug>/00-source/source.pdf jobs/<slug>/02-build/assets/src
```
- Build `02-build/<slug>.html` per the master brief (§6–§9), page by page, at the source positions and sizes. Apply **only** Approved rows. Copy every other word exactly from `text.md`.
- **HTML contract (the check scripts depend on it):**
  - Each page is `<section class="page" data-page="N">`, sized exactly to the source page in pt, and `@page { size: <W>pt <H>pt; margin:0 }`.
  - Set `<title>` to the rebranded document title (it becomes the PDF title, see K6).
  - Embed images as `data:` URIs.
  - All text is live DOM text, in the source reading order.
  - Keep every source link as `<a href>`.
  - No `text-shadow`, and no rgba or transparent stops in CSS gradients.
  - After the first build, edit the HTML directly (back up as `<slug>.vN.html`).
- Export:
```
node tools/export-pdf.mjs jobs/<slug>/02-build/<slug>.html jobs/<slug>/02-build/<slug>.pdf --source jobs/<slug>/00-source/source.pdf
```
- Run the automated checks into a scratch folder and fix everything they find **before** handing over to QC:
```
node tools/qc.mjs jobs/<slug> 02-build/selfcheck                 # full run: SUMMARY.md + all reports
node tools/qc.mjs jobs/<slug> 02-build/selfcheck --pages 2,3     # while fixing: only the changed pages → selfcheck/recheck-p2-3/
```
  Then read `selfcheck/SUMMARY.md` first and open `portal-check.md`, `content-compare.md`, `detail-checks.md` etc. only at the § it points to for a listed finding; fix the issues (detail-checks lists font-weight mismatches, graphics missing or added, and logo offsets, each with a crop in `detail/`). Find things in the HTML with `node tools/html-find.mjs <html> "<regex>"`, never grep/cat/sed (the file is megabytes of base64). `portal-check.md` is the client portal's own rulebook: a BLOCKER or MAJOR there means the portal will FAIL the file. Fix it if it is our error. If it comes from an item we leave unchanged on purpose (a Flagged row), do **not** change the text to please the portal: list it in PENDING-CLIENT-ANSWERS / TRACKER-NOTES as "portal will fail this until answered". Look at every `visual/compare-pNN.png`. Finish with one full `qc.mjs` run (no `--pages`) before handover: a partial recheck is never the self-check result.
- `pdf-checks.md` also checks printed page numbers, the table of contents and the file size; `content-compare.md` warns on names split across lines (K8: fix with `&nbsp;`). **File size over 5 MB is not a blocker:** compress images first; if it stays over, add an OPEN question "PDF is N MB: OK to deliver?" and note the size in the CHANGE-LOG.
- Fill `CHANGE-LOG.md`: branding changes, name changes (with the row each is based on), text fixes, flagged items and self-check results.

## Done when
HTML + PDF are in `02-build/`; the change map and CHANGE-LOG are complete; the self-check content comparison shows 0 errors (or each remaining one is explained in the CHANGE-LOG); every portal BLOCKER/MAJOR is fixed or listed as a client question; STATUS.md is updated. **Pass 1 never writes into `03-qc1` or `04-qc2`.**
