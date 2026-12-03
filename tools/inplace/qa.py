"""QA for an in-place rebranded PDF. Runs the repo's content checks and adds PDF-level checks the HTML tools can't do.

  python -P tools/inplace/qa.py jobs/<slug> <out.pdf> [qaDir=jobs/<slug>/02-inplace/qa]

Writes <qaDir>/QA.md (one table, ERROR / WARN / OK per check) and <qaDir>/sheet-pNN.png (source | output, for the
visual design pass with .claude/skills/rebrand-design-qa). Checks:
  content   tools/compare.mjs (every word vs source + approved map)        links   tools/check-pdf.mjs --links
  portal    tools/portal-check.mjs (client rulebook)                       contrast  every text span vs the pixels
  palette   text colours outside the 5 brand colours                                 behind it (WCAG AA)
  overlap   text spans that collide, or run off the page                   linkarea  overlapping link areas (D12)
Exit code 1 when any ERROR.
"""
import os, subprocess, sys
import numpy as np
import pymupdf

PALETTE = {'#003080', '#144CA7', '#00AAFF', '#717171', '#FFFFFF'}
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def node(*args):
    r = subprocess.run(['node', *args], cwd=ROOT, capture_output=True, text=True)
    return (r.stdout.strip().splitlines() or [r.stderr.strip()])[-1]


def lum(c):
    c = np.asarray(c, float) / 255
    c = np.where(c <= 0.03928, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * c[..., 0] + 0.7152 * c[..., 1] + 0.0722 * c[..., 2]


def ratio(a, b):
    hi, lo = max(a, b), min(a, b)
    return (hi + 0.05) / (lo + 0.05)


def spans(page):
    for b in page.get_text('dict')['blocks']:
        for ln in b.get('lines', []):
            for s in ln['spans']:
                if s['text'].strip() and s['alpha'] > 0: yield s


def background(doc, pno, dpi=96):
    """Page render with all text removed: what the text actually sits on."""
    tmp = pymupdf.open(); tmp.insert_pdf(doc, from_page=pno, to_page=pno)
    p = tmp[0]
    p.add_redact_annot(p.rect)
    p.apply_redactions(images=0, graphics=0, text=0)
    pix = p.get_pixmap(dpi=dpi, alpha=False)
    return np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, 3), dpi / 72


def main(job, out_pdf, qa=None):
    qa = qa or os.path.join(job, '02-inplace', 'qa')
    os.makedirs(qa, exist_ok=True)
    rows = []
    src_extract = os.path.join(job, '01-analysis', 'source', 'extract.json')
    node('tools/extract.mjs', out_pdf, os.path.join(qa, 'out'))
    out_extract = os.path.join(qa, 'out', 'extract.json')
    cmap = os.path.join(job, 'approved-change-map.md')
    rows.append(('content', node('tools/compare.mjs', src_extract, out_extract, cmap, os.path.join(qa, 'content-compare.md')), 'content-compare.md'))
    rows.append(('links + fonts', node('tools/check-pdf.mjs', src_extract, out_extract, os.path.join(qa, 'pdf-checks.md'), '--links', '--map', cmap), 'pdf-checks.md'))
    rows.append(('portal', node('tools/portal-check.mjs', src_extract, out_extract, os.path.join(qa, 'portal.md'), cmap), 'portal.md'))

    doc = pymupdf.open(out_pdf)
    low, offpal, clash, linkov = [], {}, [], []
    for page in doc:
        bg, k = background(doc, page.number)
        ss = list(spans(page))
        for s in ss:
            x0, y0, x1, y1 = (int(v * k) for v in s['bbox'])
            patch = bg[max(0, y0):max(y0 + 1, y1), max(0, x0):max(x0 + 1, x1)].reshape(-1, 3)
            if not len(patch): continue
            col = [(s['color'] >> sh) & 255 for sh in (16, 8, 0)]
            lb = lum(patch)
            # judge against the worst 20 % of the background, like contrast-check.mjs
            ref = np.percentile(lb, 80) if lum(col) < np.median(lb) else np.percentile(lb, 20)
            r = ratio(float(lum(col)), float(ref))
            large = s['size'] >= 18 or (s['size'] >= 14 and (s['flags'] & 16 or 'Bold' in s['font']))
            need = 3.0 if large else 4.5
            if r < need: low.append(f"p{page.number + 1} {r:.1f}:1 (needs {need}) '{s['text'].strip()[:40]}'")
            h = '#%02X%02X%02X' % tuple(col)
            if h not in PALETTE: offpal.setdefault(h, []).append(f"p{page.number + 1} '{s['text'].strip()[:30]}'")
            if s['bbox'][2] > page.rect.width - 5 or s['bbox'][0] < 5:
                clash.append(f"p{page.number + 1} off page edge: '{s['text'].strip()[:40]}'")
        boxes = [pymupdf.Rect(s['bbox']) for s in ss]
        for i, a in enumerate(boxes):
            for j in range(i + 1, len(boxes)):
                inter = a & boxes[j]
                if inter.is_valid and inter.width > 2 and inter.height > 0.5 * min(a.height, boxes[j].height) \
                        and ss[i]['text'].strip() != ss[j]['text'].strip():
                    clash.append(f"p{page.number + 1} text overlaps: '{ss[i]['text'].strip()[:25]}' / '{ss[j]['text'].strip()[:25]}'")
        links = page.get_links()
        for i, a in enumerate(links):
            for b in links[i + 1:]:
                if (a['from'] & b['from']).get_area() > 1: linkov.append(f"p{page.number + 1} {a.get('uri')} / {b.get('uri')}")
    rows.append(('contrast (WCAG AA)', f'{len(low)} text spans below AA' if low else 'all text spans pass AA', None))
    rows.append(('text palette', f'{len(offpal)} off-palette text colours: ' + ', '.join(offpal) if offpal else 'all text in palette colours', None))
    rows.append(('overlap / overflow', f'{len(clash)} found' if clash else 'none', None))
    rows.append(('link areas (D12)', f'{len(linkov)} overlapping' if linkov else 'no overlaps', None))

    src = pymupdf.open(os.path.join(job, '00-source', 'source.pdf'))
    for i in range(len(doc)):
        sheet = pymupdf.open(); w, h = doc[i].rect.width, doc[i].rect.height
        pg = sheet.new_page(width=2 * w + 10, height=h)
        if i < len(src): pg.show_pdf_page(pymupdf.Rect(0, 0, w, h), src, i)
        pg.show_pdf_page(pymupdf.Rect(w + 10, 0, 2 * w + 10, h), doc, i)
        pg.get_pixmap(dpi=80).save(os.path.join(qa, f'sheet-p{i + 1:02}.png'))

    errors = 0
    lines = [f'# QA: {os.path.basename(out_pdf)}', '', '| check | result | detail |', '|---|---|---|']
    for name, res, det in rows:
        bad = ('error' in res.lower() and not res.lower().startswith('compare: 0 errors')) or 'FAIL' in res or \
              (name.startswith(('contrast', 'overlap', 'link areas')) and not res.startswith(('all', 'none', 'no ')))
        errors += bad
        lines.append(f"| {name} | {'ERROR' if bad else 'OK'}: {res} | {det or ''} |")
    for title, items in (('Low contrast', low), ('Off-palette text', [f'{k}: {", ".join(v[:4])}' for k, v in offpal.items()]),
                         ('Overlap / overflow', clash), ('Overlapping links', linkov)):
        if items: lines += ['', f'## {title}', *[f'- {t}' for t in items[:60]]]
    lines += ['', 'Visual pass: walk every sheet-pNN.png (left source, right output) against rules D1-D12 of '
              '.claude/skills/rebrand-design-qa/SKILL.md and add the Design QA table below.']
    open(os.path.join(qa, 'QA.md'), 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
    print('\n'.join(lines[:4 + len(rows)]))
    return errors


if __name__ == '__main__':
    sys.exit(1 if main(*sys.argv[1:4]) else 0)
