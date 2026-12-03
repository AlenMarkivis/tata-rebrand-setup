---
name: rebrand-inplace
description: Rebrand one Tata Communications PDF by editing the source PDF in place (PyMuPDF scripts in tools/inplace/) instead of rebuilding it as HTML. Layout, fonts and photos stay the source's; colours, wording and the designer-level clean-up change. Covers the change map, colour map, design settings, build, and QA. Use for every in-place build or QA job.
---

# In-place rebrand (one PDF)

Reference settings (Network Fabric v3, approved look): `tools/inplace/examples/network-fabric/` (`colour-map.json`,
`design.json`); the delivered PDF is `network/network-fabric-brochure/updated v3 - network-fabric-brochure.pdf` (local only). Visual target: the look of
`network/network-fabric-brochure/updated - network-fabric-brochure.pdf` (the HTML version the user liked): white pages,
Royal→Cobalt hero/bands/footer, solid Royal tiles, white cards with a thin Azure outline, white icon glyphs on dark discs.

Work only inside `jobs/<slug>/` (and the delivery folder). Python: always `python -P -E`; setup once:
`python -m pip install -r tools/inplace/requirements.txt` (PyMuPDF is AGPL: fine for this internal tool, check before
shipping it to anyone else). Keep any helper script in
`jobs/<slug>/02-inplace/`.

## User rules (2026-12-03, they override older notes)
- **Wording only, format stays.** Font, size, weight, line positions **and capitals** are the source's. ALL-CAPS stays ALL-CAPS, Title Case stays Title Case. A change-map row that only changes capitals is `Rejected` with reason "keep source capitals, wording only (CLAUDE.md)". `text_edit.py` also enforces this (`keep_case`).
- Names, minor language fixes (typos, compound hyphens, en dashes, consistent spelling) as CLAUDE.md § Decisions and the NAME-MAP say.
- Colours: only Royal `#003080`, Cobalt `#144CA7`, Azure `#00AAFF`, Grey `#717171` (body text), white. No tints, no teal, no near-black navies. Logos and photos keep their colours.
- Design QA: every rule of `.claude/skills/rebrand-design-qa/SKILL.md` (D1–D12).

## Step 1: change map (builder)
Follow `passes/PASS-1-analyse-build.md` Step 0 and Step 1a items 1, 4, 5, 6, 7 only (no HTML, no auto-build, no reference
redesign). Source: `01-analysis/source/text.md`, `layout.md`, the page images, `01-analysis/scan-candidates.md`.
Write `approved-change-map.md`. `Original` must be the exact text of one line (text_edit finds it per line, case-sensitive);
a change that crosses a line break is two rows (`L-005` and `L-005b`), one per line. Flagged items get an OPEN client question.

## Step 2: settings (builder)
1. **Colour map** `02-inplace/colour-map.json` (format: `tools/inplace/examples/network-fabric/colour-map.json`):
   `text` (text colour), `fill` (paths, strokes, gradients), `text_dark` (text that sits on a dark background → usually
   white). Start from the source colours in `jobs/SURVEY.md` (the row for this PDF) and the example map. Run recolor once; its
   last line lists "left unchanged" colours: map every non-palette one by role (dark navies/teals → Royal, mid teals/blues →
   Cobalt, light tints → Azure or white, greys for text → Grey). Leave logo colours (`#3D85C6` Tata wordmark, customer logos),
   pure black/white/grey in masks (`#000000`, `#FFFFFF`, greys in soft masks) alone.
2. **Design settings** `02-inplace/design.json`: start it as `{"dedupe_links": true}` and run `run.sh` once, then run `python -P -E tools/inplace/design.py list <02-inplace/vN-text.pdf>`.
   It lists every top-level paint layer per page with its area and how it changes brightness. Then pick:
   - `remove`: faded textures and washes (large area, small brightness change, makes the page lighter when removed),
     faded photos behind content, drop shadows, decorative squares/blocks in heroes, icon-tile shadows, dark pictures
     behind diagrams.
   - `card`: pale filled cards/boxes → white with Azure outline (give `[page, op, [x0,y0,x1,y1]]` when the fill fades out).
   - `solid`: a faded/masked bar or tile that must become one solid palette colour (e.g. label tiles).
   - `screen` + `crush_black`: a photo with a black/dark backdrop on a blue hero (no visible rectangle).
   - `gradient_images`: a decorative gradient picture (by `WIDTHxHEIGHT`) → `[dark, light]` palette ramp.
   - `whiten`: icon parts in Cobalt (or other non-white) on Royal discs/bands → white.
   - `text_layer`: invisible searchable text over outlined (vector) text the change map lists as image text.
   - `dedupe_links: true` always.
   Every field is documented at the top of `tools/inplace/design.py`. Op numbers only stay valid for the same input
   (`vN-text.pdf`); after you change the colour map, re-run `list`.

## Step 3: build and QA loop
```
bash tools/inplace/run.sh <slug> v1      # recolour -> wording -> design -> QA (about 20 s)
```
- `02-inplace/qa/QA.md`: automatic checks (content, links, portal, WCAG contrast, palette, overlap, link areas).
- `02-inplace/qa/sheet-pNN.png`: source left, output right. Walk every sheet once against D1–D12 and the visual target.
  Zoom only doubtful spots (render a clip with PyMuPDF `get_pixmap(clip=...)` into `02-inplace/`).
- Fix by changing the settings (colour map, design.json, change map), never by hand-editing the PDF. Re-run `run.sh`.
- Known, accepted results to list rather than "fix": dropped duplicate link URLs (one link per visible item), legacy names
  inside protected customer quotes, logo colours.
- Append to `02-inplace/qa/QA.md` (after the last run): "Known, accepted" and a **Design QA** table (page, rules,
  PASS / FIXED what / FAIL why).

## Step 4: deliver
Copy into `network/<slug>/`: `original - <slug>.pdf` (from `00-source/source.pdf`), `updated vN - <slug>.pdf`,
`QA - vN.md`. Update `STATUS.md`.

## Limits of the tools (say so, don't work around them silently)
- `text_edit.py` uses Windows Trebuchet (other fonts: report it). One-line labels are not re-wrapped; paragraphs are.
- Text inside raster images can't be edited: Flag it.
- Type 0 (sampled) gradients are reported by recolor, not changed.
