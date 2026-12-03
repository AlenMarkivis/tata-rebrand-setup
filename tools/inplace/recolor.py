"""In-place recolour of a PDF: rewrites colour operators in page and form content streams, and shading
function colours, from a role map. Nothing else in the PDF is touched (layout, fonts, images stay byte-identical).

Usage: python -P tools/inplace/recolor.py <in.pdf> <out.pdf> <map.json>
map.json: {"text": {"#434142": "#717171", ...},   # colour used to SHOW text (Tj/TJ/'/")
           "fill": {"#009D9A": "#144CA7", ...},   # colour used for paths (fill and stroke) and shadings
           "tolerance": 6}                         # max per-channel difference to count as a match
Colours not in a map stay as they are (logos: just leave their colours out of the map).
shortcut: DeviceRGB/DeviceGray/DeviceCMYK operators and 3-component sc/scn only; ICC/Separation/Pattern colours
and sampled (Type 0) shading functions are reported, not changed. Upgrade when a PDF needs them.
"""
import json, re, sys
import pymupdf

TOK = re.compile(rb"""
    (?P<ws>\s+) | (?P<com>%[^\r\n]*) |
    (?P<str>\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)) |
    (?P<hex><[0-9A-Fa-f\s]*>) | (?P<dict><<|>>) | (?P<arr>[\[\]]) |
    (?P<name>/[^\s/\[\]()<>{}%]*) | (?P<num>[+-]?(?:\d+\.?\d*|\.\d+)) |
    (?P<op>[A-Za-z'"*0-9]+|[^\s])
""", re.X | re.S)


def hexrgb(h): return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def to_hex(rgb): return '#%02X%02X%02X' % tuple(max(0, min(255, round(c))) for c in rgb)


class Mapper:
    def __init__(self, cfg):
        self.tol = cfg.get('tolerance', 6)
        self.maps = {k: [(hexrgb(a), b.upper()) for a, b in cfg.get(k, {}).items()] for k in ('text', 'text_dark', 'fill')}
        self.hits, self.unmapped = {}, {}

    def look(self, kind, rgb255):
        for src, dst in self.maps.get(kind, []):
            if all(abs(a - b) <= self.tol for a, b in zip(src, rgb255)):
                self.hits[(kind, to_hex(src), dst)] = self.hits.get((kind, to_hex(src), dst), 0) + 1
                return dst
        self.unmapped[to_hex(rgb255)] = self.unmapped.get(to_hex(rgb255), 0) + 1
        return None


def rgb_of(op, nums):
    if op in (b'rg', b'RG', b'sc', b'scn', b'SC', b'SCN') and len(nums) == 3: return [v * 255 for v in nums]
    if op in (b'g', b'G') and len(nums) == 1: return [nums[0] * 255] * 3
    if op in (b'k', b'K') and len(nums) == 4:
        c, m, y, k = nums; return [255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k)]
    return None


def op_for(hexc, stroke):
    r, g, b = (v / 255 for v in hexrgb(hexc))
    return b'%.4f %.4f %.4f %s' % (r, g, b, b'RG' if stroke else b'rg')


def mul(a, b):  # PDF matrices [a b c d e f], row-vector convention: result = a then b
    return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2],
            a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]]


ID = [1, 0, 0, 1, 0, 0]


class Ctx:
    """Per-page context: background sampler (text removed) and form XObjects to follow at Do."""
    def __init__(self, page, bg, forms):
        self.T = list(page.transformation_matrix)  # PDF user space -> page coords (y down)
        self.bg, self.forms = bg, forms           # bg: Pixmap at 72 dpi; forms: {b'/Name': xref}

    def dark_at(self, m):
        x, y = m[4], m[5]
        px, py = x * self.T[0] + y * self.T[2] + self.T[4], x * self.T[1] + y * self.T[3] + self.T[5]
        px, py = int(min(max(px, 0), self.bg.width - 1)), int(min(max(py, 0), self.bg.height - 1))
        r, g, b = self.bg.pixel(px, py)[:3]
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.45


def rewrite(data, M, ctx=None, ctm0=ID, done=None):
    out, operands = [], []           # operands: list of (kind, bytes) since the last operator
    fill_src = None                  # current source fill colour (0-255 rgb) as set by the content
    stack, in_inline = [], False
    ctm, tm, tlm, TL, fs = list(ctm0), list(ID), list(ID), 0.0, 10.0
    for m in TOK.finditer(data):
        kind, tok = m.lastgroup, m.group()
        if in_inline:                # inline image body: copy raw until EI
            if kind == 'op' and tok == b'EI': in_inline = False
            out.append(tok); continue
        if kind in ('ws', 'com'):
            out.append(tok); continue
        if kind != 'op':
            operands.append((kind, tok)); continue
        nums = [float(t) for k, t in operands if k == 'num']
        raw_operands = b' '.join(t for _, t in operands)
        emitted = None
        if tok == b'q': stack.append((fill_src, list(ctm)))
        elif tok == b'Q': fill_src, ctm = stack.pop() if stack else (None, list(ctm0))
        elif tok == b'ID': in_inline = True
        elif tok == b'cm' and len(nums) == 6: ctm = mul(nums, ctm)
        elif tok == b'BT': tm, tlm = list(ID), list(ID)
        elif tok == b'Tm' and len(nums) == 6: tm, tlm = list(nums), list(nums)
        elif tok in (b'Td', b'TD') and len(nums) == 2:
            if tok == b'TD': TL = -nums[1]
            tlm = mul([1, 0, 0, 1, nums[0], nums[1]], tlm); tm = list(tlm)
        elif tok in (b'T*', b"'", b'"'): tlm = mul([1, 0, 0, 1, 0, -TL], tlm); tm = list(tlm)
        elif tok == b'TL' and nums: TL = nums[0]
        elif tok == b'Tf' and nums: fs = nums[-1]
        elif tok == b'Do' and ctx and operands and operands[0][1] in ctx.forms:
            fx = ctx.forms[operands[0][1]]
            if done is not None and fx not in done:   # recolour the form with the CTM it is drawn with
                done.add(fx)
                fm = ctx.doc.xref_get_key(fx, 'Matrix')
                fmat = [float(v) for v in fm[1].strip('[]').split()] if fm[0] == 'array' else list(ID)
                fdata = ctx.doc.xref_stream(fx)
                fnew = rewrite(fdata, M, ctx, mul(fmat, ctm), done)
                if fnew != fdata: ctx.doc.update_stream(fx, fnew)
        rgb = rgb_of(tok, nums) if all(k == 'num' for k, _ in operands) else None
        if rgb is not None:
            stroke = tok in (b'RG', b'G', b'K', b'SC', b'SCN')
            if not stroke: fill_src = rgb
            dst = M.look('fill', rgb)
            if dst and tok in (b'sc', b'scn', b'SC', b'SCN'):
                r, g, b = (v / 255 for v in hexrgb(dst)); emitted = b'%.4f %.4f %.4f %s' % (r, g, b, tok)
            elif dst: emitted = op_for(dst, stroke)
        if tok in (b'Tj', b'TJ', b"'", b'"') and fill_src is not None:
            # sample the background a little above the baseline, in text space
            on_dark = ctx is not None and ctx.dark_at(mul([1, 0, 0, 1, 0, 0.3 * fs], mul(tm, ctm)))
            tdst = M.look('text_dark' if on_dark and M.maps.get('text_dark') else 'text', fill_src)
            if on_dark and tdst is None and M.maps.get('text_dark'): tdst = M.look('text', fill_src)
            if tdst:                 # show text in its text colour, then restore the path colour
                fdst = None
                for src, d in M.maps['fill']:
                    if all(abs(a - b) <= M.tol for a, b in zip(src, fill_src)): fdst = d; break
                restore = op_for(fdst, False) if fdst else b'%.4f %.4f %.4f rg' % tuple(v / 255 for v in fill_src)
                out.append(op_for(tdst, False) + b' ' + raw_operands + b' ' + tok + b' ' + restore)
                operands = []; continue
        out.append((emitted if emitted else (raw_operands + b' ' + tok if raw_operands else tok)))
        operands = []
    if operands: out.append(b' '.join(t for _, t in operands))
    return _join(out)


def _join(parts):
    # tokens were stripped of separators only between operands and operator; whitespace tokens were kept as-is
    return b''.join(parts)


def recolor_functions(doc, M):
    changed = 0
    for x in range(1, doc.xref_length()):
        try: t = doc.xref_get_key(x, 'FunctionType')
        except Exception: continue
        if t[1] == '2':
            for key in ('C0', 'C1'):
                typ, val = doc.xref_get_key(x, key)
                if typ != 'array': continue
                nums = [float(v) for v in val.strip('[]').split()]
                if len(nums) != 3: continue
                dst = M.look('fill', [v * 255 for v in nums])
                if dst:
                    r, g, b = (v / 255 for v in hexrgb(dst))
                    doc.xref_set_key(x, key, '[%.4f %.4f %.4f]' % (r, g, b)); changed += 1
        elif t[1] == '0':
            print(f'  NOTE sampled shading function xref {x} not recoloured')
    return changed


def background(doc):
    """72-dpi render of every page with all text removed (what sits behind the text)."""
    tmp = pymupdf.open(); tmp.insert_pdf(doc); pix = []
    for p in tmp:
        p.add_redact_annot(p.rect)
        p.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                           text=pymupdf.PDF_REDACT_TEXT_REMOVE)
        pix.append(p.get_pixmap(dpi=72))
    return pix


def form_names(doc, owner_xref):
    """{b'/Name': xref} of form XObjects in the resources of a page or form."""
    names = {}
    for key in ('Resources/XObject',):
        typ, val = doc.xref_get_key(owner_xref, key)
        if typ == 'dict':
            for n, x in re.findall(r'/([^\s/<>\[\]]+)\s+(\d+)\s+0\s+R', val):
                if doc.xref_get_key(int(x), 'Subtype')[1] == '/Form': names[('/' + n).encode()] = int(x)
        elif typ == 'xref':
            sub = doc.xref_object(int(val.split()[0]))
            for n, x in re.findall(r'/([^\s/<>\[\]]+)\s+(\d+)\s+0\s+R', sub):
                if doc.xref_get_key(int(x), 'Subtype')[1] == '/Form': names[('/' + n).encode()] = int(x)
    return names


def main(src, dst, mapfile):
    cfg = json.load(open(mapfile, encoding='utf-8'))
    M = Mapper(cfg)
    doc = pymupdf.open(src)
    bgs = background(doc)
    done = set()
    for page in doc:
        ctx = Ctx(page, bgs[page.number], form_names(doc, page.xref)); ctx.doc = doc
        # nested forms: let every form also resolve its own XObjects
        for x in list(ctx.forms.values()): ctx.forms.update(form_names(doc, x))
        for x in page.get_contents():
            data = doc.xref_stream(x)
            new = rewrite(data, M, ctx, ID, done)
            if new != data: doc.update_stream(x, new)
    left = 0
    for x in range(1, doc.xref_length()):     # forms never drawn from a page content: recolour without position
        if x not in done and doc.xref_is_stream(x) and doc.xref_get_key(x, 'Subtype')[1] == '/Form':
            data = doc.xref_stream(x); new = rewrite(data, M)
            if new != data: doc.update_stream(x, new); left += 1
    nf = recolor_functions(doc, M)
    doc.save(dst, garbage=3, deflate=True)
    print(f'recoloured {doc.page_count} pages, {len(done)} forms in place (+{left} unplaced), {nf} shading colours -> {dst}')
    for (k, s_, d), n in sorted(M.hits.items()): print(f'  {k:9} {s_} -> {d}  x{n}')
    top = sorted(M.unmapped.items(), key=lambda kv: -kv[1])[:12]
    print('  left unchanged (not in map):', ', '.join(f'{h} x{n}' for h, n in top))


if __name__ == '__main__':
    main(*sys.argv[1:4])
