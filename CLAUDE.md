# TATA Communications PDF rebrand

Rebrand existing PDFs to the new Tata Communications style **without changing content**. Two passes per document: build (Pass 1), then one independent QC pass (Pass 2).

## Golden rules (full text in `rules/01-change-control.md`)
1. **Nothing lost, nothing invented, nothing rewritten.** Only rows marked `Approved` in the job's `approved-change-map.md` may differ from the source.
2. **A product name is not a company name.** Tata Communications (corporate), customers, third parties, quotes, numbers, legal text and category terms are **Protected**.
3. **Rename a product only if `reference/NAME-MAP.md` says CHANGE**, using the client-exact spelling. Anything else is **Flagged**: leave it untouched and ask.
4. **No rule = no change.** When in doubt, flag it.

## Where things are
| Path | What | Read it? |
|---|---|---|
| `passes/PASS-1-analyse-build.md` | Pass 1 instructions | at the start of Pass 1 |
| `passes/PASS-QC-verify.md` | Pass 2 (the single QC pass) instructions | at the start of QC |
| `reference/CLAUDE-REBRAND-BRIEF-3.md` | **the master brief: the rulebook** (content, names, language, design, layout) | every pass |
| `rules/01-change-control.md` | change-control manifest and the permission table | every pass |
| `rules/02-decisions-and-known-errors.md` | user decisions + the 6 known errors and their guards | every pass |
| `reference/NAME-MAP.md` | compiled name map + client names (generated, 67 KB) | **grep it, don't read it whole** (`scan-candidates.md` already resolves every hit); never open the .xlsx |
| `reference/profile/<ref>/` | reference PDFs measured: `layout.md`, `text.md`, `pages/*.png` | Pass 1 design; QC visual |
| (logos) | never changed. Only alignment is checked (rules/02) | QC |
| `reference/pdfs/`, `reference/sheets/` | originals | no; use the profiles and NAME-MAP |
| `tools/` | Node scripts (see below) | run them; don't read them |
| `automated checks/` | the client portal's own QC code (`qcRules.ts`, `nameMap.data.ts`), run by `portal-check.mjs` via `tools/portal/` | no; read `portal-check.md`. Replace the folder when the portal updates |
| `jobs/<slug>/` | one folder per PDF | the work |

Job layout: `00-source/` → `01-analysis/` (extract, renders, scan) → `approved-change-map.md` → `02-build/` (HTML, PDF, assets) → `03-qc1/` → `05-final/` (deliverables) + `CHANGE-LOG.md` + `STATUS.md`.

## Running a batch (the default for more than one PDF)
The main session is the **orchestrator only**: it never builds or audits a job itself, so its context stays small.
**A batch is at most 3 PDFs (user, 2026-11-26).** Finish a batch (built, QC'd, questions asked) before starting the next one.
1. `node tools/batch.mjs "<folder>"`: creates jobs for the next 3 new PDFs at most (extract, render, scan, in parallel) and writes `jobs/DASHBOARD.md`.
1b. **Colour question, before any build (user, 2026-12-03).** Ask the user for each job, all jobs of the batch in one AskUserQuestion dialog: change the colours to the client swatches? Options: **All** (whole document to swatches), **None** (keep every source colour), **Only some sections** (the user names them in "Other", e.g. "page 1 header band and the footer"). Skip the question only if the user already said it in chat for that job. Pass the answer to the build agent as `Colour scope: all | none | <sections>`.
1c. **Redesign question, in the same dialog (user, 2026-12-03).** Ask the user to look at each PDF and say which pages, if any, need a redesign. Options: **None (keep the source layout)** (the default), or the user names the pages in "Other" (e.g. "p2, p4"). Skip it only if the user already said it in chat for that job. Pass it as `Redesign pages: none | <page list>`. Never redesign a page the user didn't name.
2. Pass 1: one **`rebrand-build`** subagent per job, given only the job path, its colour scope, its redesign pages and any decisions from chat. All 3 run at once, in the background.
3. **Ask each job's OPEN questions as soon as that job's QC finishes** (user, 2026-11-27), not after the whole batch. Check `jobs/DASHBOARD.md` first: a question already answered for another job is not asked again. Write each answer into the jobs' change maps; add standing ones to § Decisions below so later jobs don't ask again.
4. QC: one **`rebrand-qc`** subagent per job (fresh context, job path only), at most 3 at once. A job goes to QC as soon as its build is done; it does not wait for the answers (Flagged rows stay unchanged).
5. Answers that change a row after QC: apply them in the HTML with targeted edits, re-run `qc.mjs` into `03-qc1/recheck-<date>`, refresh `05-final/`.
5b. QC stops after two fix-and-rerun rounds (user, 2026-12-03). Items it lists as **Back to build** go to one `rebrand-build` agent as a single fix list, then one QC recheck; never loop QC on them.
6. Report from `jobs/DASHBOARD.md` and the agents' summaries; don't open job files in the main session unless something needs a decision.

## Commands (run from the project root)
```
node tools/batch.mjs "<folder>"                 # intake for the next batch (max 3 PDFs), then the dashboard
node tools/status.mjs                            # jobs/DASHBOARD.md: stage, portal verdict, grouped open questions
node tools/new-job.mjs "<pdf>"                  # Pass 1 start for one PDF: job folder + extract + render + scan
node tools/extract-images.mjs <pdf> <dir>        # original images at native resolution
node tools/dump-shapes.mjs <pdf> [page]          # exact boxes/bands/bars with colours (rebuild layouts precisely)
node tools/render-chrome.mjs <pdf> <dir>         # accurate render (use when the Node render shows black boxes)
node tools/strip-text.mjs <pdf> <out.pdf>        # graphics-only copy (for cutting icons/logos without text)
node tools/auto-build.mjs jobs/<slug>             # first build from source shapes/images/text + 02-build/auto-config.json
node tools/export-pdf.mjs <html> <pdf> --source <source.pdf>
node tools/qc.mjs jobs/<slug> <03-qc1|02-build/selfcheck> [--links]   # all automated checks (incl. portal-check, detail-check, colour-check, contrast-check); read SUMMARY.md first
node tools/qc.mjs jobs/<slug> <qcDir> --pages 2,3   # partial recheck of changed pages → <qcDir>/recheck-p2-3/ (not a delivery gate)
node tools/detail-check.mjs jobs/<slug> [qcDir]  # font weight, missing/added graphics (with crops), logo position
node tools/crop.mjs jobs/<slug> <page> <x0> <y0> <x1> <y1> [--gfx] [--scale 4]   # zoomed source|output crop (pt, top-left)
node tools/html-find.mjs <html> "<regex>"        # search the HTML with base64 images collapsed
node tools/colour-check.mjs jobs/<slug> [qcDir]  # every non-swatch colour (text/shape/gradient/image/render) with page, box, scope → colour-checks.md
node tools/contrast-check.mjs jobs/<slug> [qcDir] # every text run's contrast against its real background (WCAG AA) → contrast-checks.md
node tools/recolor.mjs <html> --map "#A=#B,…" [--page N] [--selector css] [--exclude css|pN:x0,y0,x1,y1] [--images] [--tolerance N] [--dry-run]   # recolour, logos skipped, .vN backup
node tools/fix-socials.mjs <html> [--dry-run] [--force]   # footer social icons → plain white SVG, no tiles (dark footer: kept)
node tools/portal-check.mjs <src extract.json> <out extract.json> <out.md> [change-map]   # the client portal's rulebook + verdict
node tools/build-reference.mjs                   # after any workbook change
node tools/usage.mjs [--since YYYY-MM-DD]        # jobs/USAGE.md: tokens, turns, images, qc runs per job and phase (from the transcripts)
```
The individual checks (`compare.mjs`, `check-pdf.mjs`, `check-layout.mjs`, `scan.mjs`, `visual.mjs`, `extract.mjs`) are run by `qc.mjs`. Usage is in each file's header.

## Token discipline
Measured on the first 3 jobs: one session that built tools and 3 jobs grew to 745k tokens of context (≈300M cache-read tokens over 667 turns); each QC agent took 150–220 turns, re-wrote its own crop/font/ink scripts and viewed 16–43 images. Cost grows with turns × context size, so:
- **One job per agent.** Builds in `rebrand-build`, QC in `rebrand-qc`, never in the main session or the building context. Give each only the job path.
- Read `text.md` and the generated `.md` reports. Never read `extract.json`, the workbooks, raw PDFs or `NAME-MAP.md` whole (grep it).
- **Never cat/grep/sed the job HTML**: it is 1–15 MB of base64. Use `node tools/html-find.mjs`.
- Images: each page image or `visual/compare-pNN.png` once at its saved size, the `detail/` crops, and `crop.mjs` for anything else. Never write ad-hoc crop, font or ink scripts: if a check is missing, add it to `tools/` once.
- Don't re-read files already in context. Edit the HTML with targeted edits, never full rewrites after the first build.
- Tool development happens in its own session, not in a session that runs jobs.

## Decisions (user standing approvals; add here with the date)
- **Colour palette** (user, 2026-12-03, client meeting; replaces the 2026-12-02 swatches): **only five colours, exact hex**: Royal Blue `#003080`, Cobalt Blue `#144CA7`, Azure Blue `#00AAFF`, Tata Communications Grey `#717171`, white `#FFFFFF`. No tints, no black, no other greys; every earlier palette colour (`#2569A7`, `#195ED0`, `#3877DD`, `#40BEFF`, `#C9ECFF`, `#666666`, `#002159` …) is withdrawn. Roles: the blues for headings, graphics, overlays, icons and icon backgrounds (headings Royal; sub-heads, labels, KPI figures, links, buttons Cobalt; dark bands/footer Royal or Cobalt, gradient `#003080` → `#144CA7`; borders, rules, light panels Azure); **Grey for body/paragraph text, on white only**; **white for text on Royal or Cobalt**. Light source panels/cards become white with an Azure border (or Azure with Royal text). Full roles: brief §6. **Contrast (user, 2026-12-03): text must stay readable**: WCAG AA, 4.5:1 (3:1 for ≥ 18 pt or ≥ 14 pt bold). Approved pairs only: Royal/Cobalt/Grey on white; white on Royal/Cobalt; Royal on Azure. Never Azure text on white, white on Azure, or grey on a blue. `contrast-check.mjs` (in `qc.mjs`) measures every text run; an in-scope failure is ours to fix; where no approved pair fits the design, ask. **Any other colour found** (in the source, kept artwork, images, legends, content-only pages or the output) is **Flagged: leave it unchanged and ask the user** (an OPEN question listing the hex, where it is and the nearest swatch), except earlier palette colours and black/greys, which are recoloured by role inside the scope. Logos are never recoloured and are not asked about. `check-pdf.mjs` lists every non-swatch colour, also on content-only jobs. **The colour scope asked before the build (user, 2026-12-03) limits all of this**: colours outside the scope stay exactly as in the source and are **not** Flagged or asked about (the user already answered); swatch roles and the Flag-and-ask rule apply only inside the scope.
- Footer social icons (user, 2026-11-26): plain white Instagram / LinkedIn / X icons, **no blue tile behind them** (overrides the brief's "bright-blue social tiles"). **Exception (user, 2026-12-01, multi-cloud brochure):** where the footer background is dark, keep the source's social icons exactly as they are (tiles included); approved, not a question.
- Names: in the client file = CHANGE; the sheet says hold/TBD/awaiting = FLAG; no rename in sheet = KEEP (user, 2026-11-26).
- Bare sub-brand with no direct mapping ("IZO™ SDWAN"): remove it and use the approved name or a descriptive reference, logged (user, 2026-11-26).
- Logos: never change any logo. Check alignment only (user, 2026-11-26).
- Header/footer wording when the source differs from the reference: keep the source wording and flag it.
- Portal checks (user, 2026-11-26): `portal-check.md` (the portal's own rulebook) runs in every QC. A portal BLOCKER/MAJOR blocks delivery unless it comes from a Flagged item, which stays unchanged and is listed as "portal will FAIL until answered".
- Spelling variant (user, 2026-11-27): **follow the document's own English.** If the source is written in American English, keep American spelling; if it is in British English, keep British spelling. Only fix words that break the document's majority variant (e.g. a lone "centre" in a US document), one LANGUAGE row each, Source "CLAUDE.md decision 2026-11-27". Record the variant in the change map header. This overrides brief §5 "UK spelling" and the K5 guard; US-spelling hits in `scan-candidates.md` / `content-compare.md` are not errors in a US document.
- "IZO™ SDWAN" (user, 2026-11-27; spelling updated 2026-11-29): after removing IZO™, write "Tata Communications’ SD-WAN" (with the apostrophe, so the category term isn't branded; a bare heading "IZO™ SDWAN" → "SD-WAN"). Always hyphenate the category term **SD-WAN**: the client portal fails "SDWAN" (R-7.6). Approved; no client question.
- "IZO™ Private Connect" (user, 2026-11-26, Americas brochure Q-2; confirmed 2026-11-27): write "Private Connect" (IZO™ dropped; no approved name exists). Approved; no client question.
- "Vayu SDWAN" (user, 2026-11-27, InterGlobe Q-1): drop "Vayu" only: "Vayu SDWAN" → "SDWAN"; "Tata Communications Vayu SDWAN" → "Tata Communications SDWAN" (confirmed 2026-11-27; no apostrophe form). Customer quotes stay Protected (unchanged). Approved; no client question.
- Vayu sub-brand logos (user, 2026-11-27): keep unchanged; not a question.
- **Sentence case for titles and headings** (user, 2026-11-30, Americas case study 1; replaces the 2026-11-27 "keep ALL-CAPS headings"): convert the title, section headings and sub-headings (ALL-CAPS or Title Case in the source) to sentence case: first word capitalised, everything else lower case except proper nouns, product/brand names (official capitals), customer and third-party names, and acronyms (e.g. "Our USP", "secure MPLS connectivity", "Tata Communications"). Also the PDF `<title>`. One Approved LANGUAGE row per heading, Source "CLAUDE.md decision 2026-11-30 (sentence case)". Customer quotes, body text and logos stay unchanged. Overrides brief §2 "flag them rather than change them"; not a question.
- Product phrases not in the name map (e.g. "Tata Communications Managed Cloud Services for Azure") (user, 2026-11-27): keep per the name map, i.e. unchanged; not a question.
- Generic service labels (e.g. "Managed Hosting Services") (user, 2026-11-27): keep as generic labels; don't rename to a product name.
- Old Twitter URLs (user, 2026-11-27): keep the source Twitter URL exactly as it is; don't swap in the X link.
- "IZO™ Private Cloud" / "IZO™ Cloud Object Storage" (user, 2026-11-27, Marico Q-1/Q-2): drop IZO™ only → "Private Cloud" / "Cloud Object Storage" (article follows: "an IZO™ Cloud Object Storage platform" → "a Cloud Object Storage platform"). Approved; no client question.
- Copyright year (user, 2026-11-27): keep the source year (e.g. "© 2021"); Protected, not a question.
- **Minor grammar fixes** (user, 2026-12-01; replaces the 2026-11-27/11-30 "keep as source" decisions): fix **minor** errors only, one Approved LANGUAGE row each, Source "CLAUDE.md decision 2026-12-01 (minor grammar)": clear spelling mistakes and typos; doubled or missing small words; "a"/"an"; subject–verb agreement; "it’s" used for the possessive "its"; missing closing full stops; stray or doubled commas and spaces; inconsistent hyphenation within the document ("a third-party" vs "third party" as a noun, "fully-integrated" → "fully integrated", backup/back-up made consistent); possessives ("dollars-worth" → "dollars’ worth"); capitalisation that is not part of an official name. **Never**: rewording, restyling, reordering or "improving" sentences. A fix that could change technical, legal or intended meaning is Flagged with a client question, not made. Customer quotes, legal text and titles stay Protected (typos and all). Not a question otherwise.
- "IZO™ Internet WAN" / "IZO™+ Internet WAN" (user, 2026-11-30, DNV Q-1; first answered Americas brochure Q-1; reconfirmed 2026-12-01): → "Tata Communications Global Internet WAN" (headings in sentence case keep the name's capitals). Approved, overrides the name map's FLAG; not a question. Where this doubles the company name, drop the extra words (user, 2026-11-30, DNV Q-4): "A Tata Communications hybrid IZO™ Internet WAN" → "A Tata Communications hybrid Global Internet WAN"; "…Global Internet WAN by Tata Communications" → drop "by Tata Communications".
- **Company and product name on one line** (user, 2026-12-01): never break a line inside "Tata Communications" or inside an approved product name ("Tata Communications Global VPN"); use non-breaking spaces (`&nbsp;`) or `white-space:nowrap` in the HTML. Where the source itself breaks it, re-wrap the line if it fits; otherwise leave it and note it. `compare.mjs` warns on every split.
- **Content-only mode** (user, 2026-12-01): if the source is **already on-brand** (Tata blue/white palette, Trebuchet MS, current Tata Communications logo and footer), don't redesign or recolour it: keep its layout, images and footer (and its colours where they are swatch colours: any other colour is Flagged and asked, per the palette decision); apply only the Approved text rows (names, language, headings). The builder decides in Step 1a and logs one `S-` row, Type `LAYOUT`, Original "source design", Proposed "KEEP DESIGN (content-only)", with the reason. The user may also ask for content-only on any job. In auto-build set `"keepColours": true`. QC then judges design against the source, not the reference.
- **PDF file size** (user, 2026-12-01): aim for **≤ 5 MB** (target range 5–7 MB at most). It is **not a hard check**: over 5 MB, try compressing images first; if it stays over, ask the user before delivery (an OPEN question on the dashboard) and note the size in the CHANGE-LOG. `check-pdf.mjs` warns on it.
- **Always embed fonts** (user, 2026-12-02, Multi Cloud Connect Flex brochure): every font in the delivered PDF must be embedded (subset is fine), including when the source PDF didn't embed its own. A non-embedded font blocks delivery; `check-pdf.mjs` reports it as an ERROR. Not a question.
- **Page numbers and table of contents** (user, 2026-12-01): printed page numbers must match the source and run in sequence; table-of-contents entries must name a real heading on the page they give. `check-pdf.mjs` checks both. A TOC that is already wrong in the source is Flagged, not fixed.
- Footer social networks (user, 2026-11-27): keep the source's own set of networks (as plain white icons) and don't add links/CONTACT the source lacks; not a question.
- Name spelling (user, 2026-11-26): where the client sheet has a typo the portal name map corrects (capitals, spacing, final "s": e.g. "Tata Communication Managed Hosting", "Whatsapp", "Kubernetes as a Services"), use the portal spelling. `build-reference.mjs` applies this and lists it in NAME-MAP.md.
- "Tata Communications - Internal" classification label (user, 2026-11-29, insurance-company network case study): **remove it** from the page (one Approved row, Source "CLAUDE.md decision 2026-11-29"). Overrides the earlier "keep the label" answers (Indian Bank Q-5). Not a question.
- **Redesign mode** (user, 2026-11-30; **user-chosen pages only since 2026-12-03**): the default is to **keep the original design and layout and make small fixes only**. Before the build the user is asked which pages need a redesign (batch step 1c); only those pages are redesigned, and the builder never picks pages itself (a page it thinks is poorly formatted gets a note in its summary, not a redesign). For a page the user named: **redesign that page completely from the reference PDFs** (`reference/profile/*`) instead of copying the source layout. **The content stays exactly the same**: every word, number, quote, link, diagram, chart, content image, logo and image text, in the same reading order. All the content rules (names, Protected, change map) still apply. Decorative background images may be dropped or replaced with reference-style treatment. Page size and orientation stay; page count stays unless the content cannot fit, in which case flag it. The builder logs one `S-` row per user-named page, Type `LAYOUT`, Original "source layout", Proposed "REDESIGN per reference <ref>", Source "user, chat <date>". QC then checks those pages against the reference design, not the source positions (see brief §8a). Not a question.
- **Legacy names inside customer quotes** (user, 2026-12-01, Multi Cloud Connect brochures, Clariant quote "IZO™ Multi Cloud Connect"): keep the quote exactly as it is (Protected). The portal's R-3.1 BLOCKER on it is accepted: save the portal link with the error noted. Not a question.
- "SDWAN" spelling (user, 2026-11-29, SDWAN IT-company case study): write the category term as **"SD-WAN"** everywhere (titles incl. ALL-CAPS, body, results, PDF title metadata), one Approved LANGUAGE row each, Source "CLAUDE.md decision 2026-11-29". **Customer quotes stay Protected** (keep "SDWAN" inside quotes). Third-party casing next to it stays as source (e.g. "versa SD-WAN"). Overrides brief §4 "stay as they are" for this spelling only; not a question.
