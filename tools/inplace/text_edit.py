"""In-place text edits on a PDF: wording changes only, the format stays the source's. For each approved edit it finds
the old text in its line (case-sensitive), removes the glyphs from the match to the end of the line, and writes the
new text back on the same baseline in Trebuchet (Windows fonts), keeping every character's size, colour, weight and
the line's letter spacing. If the new line would run past the paragraph's measure, the rest of the paragraph is
re-wrapped onto its own baselines (one extra line is added below only if the space is free). Graphics and images are
never touched.

Usage: python -P tools/inplace/text_edit.py <in.pdf> <out.pdf> <change-map.md | edits.json>
From a change map: rows "| ID | page | ... | Original | Proposed | Type | ... | Approved |". Split rows (L-002 /
L-002b) are each a one-line edit. Image-text rows ("(image text)") are reported as SKIPPED.
"""
import json, re, sys
import pymupdf

FONTS = {(False, False): 'C:/Windows/Fonts/trebuc.ttf', (True, False): 'C:/Windows/Fonts/trebucbd.ttf',
         (False, True): 'C:/Windows/Fonts/trebucit.ttf', (True, True): 'C:/Windows/Fonts/trebucbi.ttf'}
FONT_OBJ = {k: pymupdf.Font(fontfile=v) for k, v in FONTS.items()}
FONT_NAME = {(False, False): 'TrebR', (True, False): 'TrebB', (False, True): 'TrebI', (True, True): 'TrebBI'}


def edits_from_map(path):
    rows = []
    for line in open(path, encoding='utf-8'):
        c = [x.strip() for x in line.split('|')]
        if len(c) < 10 or not re.match(r'^(N|L)-\d+[a-z]?$', c[1]) or c[-2] != 'Approved': continue
        rid, page, orig, prop = c[1], c[2], c[4], c[5]
        if not page.isdigit() or orig.startswith('('): rows.append({'id': rid, 'skip': 'image text, not live text'}); continue
        rows.append({'id': rid, 'page': int(page), 'old': orig, 'new': prop})
    return rows


def keep_case(old, new):
    """User 2026-12-03: the source's capitalisation is format, not wording. ALL-CAPS stays all caps; a word that is
    in the source keeps the source's casing; only new/changed words come from the map."""
    if any(c.isalpha() for c in old) and old.upper() == old: return new.upper()
    olds = [w for w in re.findall(r'[A-Za-z0-9™®]+', old)]
    out, k = [], 0
    for tok in re.split(r'([A-Za-z0-9™®]+)', new):
        hit = next((j for j in range(k, len(olds)) if olds[j].lower() == tok.lower()), None) if tok else None
        if hit is not None: out.append(olds[hit]); k = hit + 1
        else: out.append(tok)
    return ''.join(out)


assert keep_case('NETWORK FABRIC', 'Network Fabric') == 'NETWORK FABRIC'
assert keep_case('Key Use Cases', 'Key use cases') == 'Key Use Cases'
assert keep_case('First time right deployment', 'First-time-right deployment') == 'First-time-right deployment'
assert keep_case('IZO™+ Multi Cloud Connect', 'Tata Communications Multi Cloud Connect') == 'Tata Communications Multi Cloud Connect'


def style(span):
    return (bool(span['flags'] & 16) or 'Bold' in span['font'], bool(span['flags'] & 2) or 'Italic' in span['font'])


def width(chars):
    return sum(FONT_OBJ[style(s)].text_length(ch, s['size']) for ch, s in chars)


def lines_of(page):
    out = []
    for b in page.get_text('dict')['blocks']:
        for ln in b.get('lines', []):
            spans = [s for s in ln['spans'] if s['text']]
            if spans: out.append(spans)
    return out


def tracking(spans):
    """Extra advance per character the source line uses (letter spacing / justification)."""
    chars = [(ch, s) for s in spans for ch in s['text']]
    natural = width(chars)
    real = spans[-1]['bbox'][2] - spans[0]['origin'][0]
    return (real - natural) / max(1, len(chars) - 1) if abs(real - natural) > 0.3 else 0.0


def following(lines, spans):
    """Lines that continue the same paragraph below `spans`: same left edge (or the paragraph's), same size."""
    size, y, x = spans[0]['size'], spans[0]['origin'][1], spans[0]['origin'][0]
    out = []
    while True:
        nxt = [l for l in lines if abs(l[0]['size'] - size) < 0.2 and 0.9 * size < l[0]['origin'][1] - y < 1.9 * size
               and abs(l[0]['origin'][0] - x) < 3]
        if not nxt: return out
        l = min(nxt, key=lambda l: l[0]['origin'][1]); out.append(l); y = l[0]['origin'][1]


def draw(page, x, y, chars, tc):
    for ch, s in chars:
        st = style(s)
        col = tuple(((s['color'] >> sh) & 255) / 255 for sh in (16, 8, 0))
        page.insert_text((x, y), ch, fontsize=s['size'], fontfile=FONTS[st], fontname=FONT_NAME[st], color=col)
        x += FONT_OBJ[st].text_length(ch, s['size']) + tc


def apply_edit(page, e):
    lines = lines_of(page)
    for spans in lines:
        text = ''.join(s['text'] for s in spans)
        i = text.find(e['old'])
        if i < 0: continue
        if e['old'] == e['new']: return 'unchanged'
        chars = [(ch, s) for s in spans for ch in s['text']]
        x0 = spans[0]['origin'][0] + width(chars[:i]) + tracking(spans) * i
        y = spans[0]['origin'][1]
        tc = tracking(spans)
        # new tail, each character keeping the style of the source character it replaces
        old_tail = chars[i:]
        new_tail = []
        for k, ch in enumerate(e['new']):
            src = old_tail[min(k, len(e['old']) - 1)][1]
            new_tail.append((ch, src))
        new_tail += old_tail[len(e['old']):]
        rest = following(lines, spans)
        measure = max([spans[-1]['bbox'][2]] + [l[-1]['bbox'][2] for l in rest]) + 0.5
        right = spans[-1]['bbox'][2]
        page.add_redact_annot(pymupdf.Rect(x0 - 0.2, spans[0]['bbox'][1], right + 0.5, spans[0]['bbox'][3]))
        # fits, or a one-line label / last line (shortcut: those are not re-wrapped; a longer edit there is reported)
        if x0 + width(new_tail) + tc * len(new_tail) <= measure or not rest:
            page.apply_redactions(images=0, graphics=0, text=0)
            draw(page, x0, y, new_tail, tc)
            over = x0 + width(new_tail) + tc * len(new_tail) - measure
            return f'applied, CHECK: {over:.0f} pt longer than the source line' if over > 1 else 'applied'
        # reflow: the edited tail plus the following lines, wrapped onto the paragraph's baselines
        para_x = rest[0][0]['origin'][0] if rest else spans[0]['origin'][0]
        lead = (rest[0][0]['origin'][1] - y) if rest else 1.2 * spans[0]['size']
        stream = list(new_tail)
        for l in rest:
            stream.append((' ', l[0])); stream += [(ch, s) for s in l for ch in s['text']]
            page.add_redact_annot(pymupdf.Rect(l[0]['bbox'][0] - 0.2, l[0]['bbox'][1], l[-1]['bbox'][2] + 0.5, l[0]['bbox'][3]))
        page.apply_redactions(images=0, graphics=0, text=0)
        words, cur = [], []
        for c in stream:
            if c[0] == ' ': words.append(cur); cur = []
            else: cur.append(c)
        words.append(cur)
        out, cur_line, x = [], [], x0
        space = lambda s: FONT_OBJ[style(s)].text_length(' ', s['size']) + tc
        for w in words:
            if not w: continue
            need = (space(w[0][1]) if cur_line else 0) + width(w) + tc * len(w)
            start = x0 if not out else para_x
            if cur_line and start + width(cur_line) + tc * len(cur_line) + need > measure:
                out.append(cur_line); cur_line = []
            if cur_line: cur_line.append((' ', w[0][1]))
            cur_line += w
        out.append(cur_line)
        if len(out) > len(rest) + 1:
            below = pymupdf.Rect(para_x, y + lead * len(rest) + 2, measure, y + lead * (len(rest) + 1) + 2)
            if page.get_text('text', clip=below).strip(): return 'overflow: no room for an extra line'
        for n, ln in enumerate(out):
            draw(page, x0 if n == 0 else para_x, y + lead * n, ln, tc)
        return f'applied (paragraph re-wrapped onto {len(out)} lines)'
    return None


def fix_hyphens(doc):
    """Trebuchet's hyphen glyph serves U+002D and U+2010; the embedded font's text map picks U+2010, so copy/search
    (and our content checks) would see a different character. Map it back to the plain hyphen the source uses."""
    for x in range(1, doc.xref_length()):
        if doc.xref_get_key(x, 'Type')[1] != '/Font' or doc.xref_get_key(x, 'ToUnicode')[0] != 'xref': continue
        tu = int(doc.xref_get_key(x, 'ToUnicode')[1].split()[0])
        s = doc.xref_stream(tu)
        if re.search(rb'<2010>', s): doc.update_stream(tu, re.sub(rb'<2010>', b'<002D>', s))


def main(src, dst, spec):
    edits = edits_from_map(spec) if spec.endswith('.md') else json.load(open(spec, encoding='utf-8'))
    doc = pymupdf.open(src)
    done, missing, skipped = [], [], []
    for e in edits:
        if 'skip' in e: skipped.append(f"{e['id']}: {e['skip']}"); continue
        e = dict(e, new=keep_case(e['old'], e['new']))
        if e['new'] == e['old']: skipped.append(f"{e['id']}: case-only change, source capitals kept"); continue
        r = apply_edit(doc[e['page'] - 1], e)
        (done if r else missing).append(f"{e['id']} p{e['page']}: {e['old']!r} -> {e['new']!r}  {r or ''}")
    doc.subset_fonts()
    fix_hyphens(doc)
    doc.save(dst, garbage=3, deflate=True)
    print(f'applied {len(done)}, not found {len(missing)}, skipped {len(skipped)} -> {dst}')
    for t in done: print('  OK       ', t)
    for t in missing: print('  NOT FOUND', t)
    for t in skipped: print('  SKIPPED  ', t)


if __name__ == '__main__':
    main(*sys.argv[1:4])
