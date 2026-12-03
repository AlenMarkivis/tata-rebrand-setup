"""Designer-level fixes on a PDF in place (rebrand-design-qa D2/D5/D3): drop faded background layers, turn pale
filled cards into clean white cards with a thin outline, and map decorative gradient images onto palette colours.
Text, photos and logos are never touched.

  python -P tools/inplace/design.py list  <in.pdf>                 # every top-level paint op (Do / sh) per page,
                                                                   #   with the area it covers and how it changes it
  python -P tools/inplace/design.py apply <in.pdf> <out.pdf> <design.json>

design.json:
  {"remove":  [[page, op], ...],                    # ops from `list` to drop (faded textures, washes)
   "card":    [[page, op], [page, op, [x0,y0,x1,y1]], ...],   # drop the pale fill, draw a rounded outline at its
                                                    #   area (measured, or the given rect when the fill fades out)
   "outline": {"color": "#00AAFF", "width": 0.75, "radius": 8},
   "gradient_images": {"2552x1138": ["#003080", "#144CA7"]},   # image WxH (or xref) -> [dark, light]: luminance mapped onto the ramp
   "solid":   [[page, op, "#003080"]],          # faded/masked fill in a rectangle -> one solid palette colour
   "screen":  [[page, op]],                      # photo on a dark background -> Screen blend into the band
   "crush_black": ["2250x1266"],                 # ...and its near-black backdrop set to black (no rectangle)
   "whiten":  [[page, [x0,y0,x1,y1], ["#144CA7"]]],   # icon parts in these colours inside the area -> white
   "dedupe_links": true,
   "text_layer": [[page, [x0,y0,x1,y1], "text"]]}  # invisible, searchable text over outlined (vector) text                            # D12: overlapping link areas -> one per item (the largest area's
                                                    #   URL on the smallest area); dropped URLs are printed
shortcut: ops are found by regex on top-level page content (`/Name Do`, `/Name sh`); ops inside forms are reached by
removing the form. Upgrade to a form-aware walk when a PDF needs it.
"""
import json, re, sys
import numpy as np
import pymupdf

OP = re.compile(rb'/([A-Za-z0-9_.+-]+)\s+(Do|sh)\b')


def page_stream(doc, page):
    page.clean_contents()                     # one content stream per page
    return page.get_contents()[0]


def ops(data):
    return list(OP.finditer(data))


CLIP = re.compile(rb'([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) re\s+W\s+n')


def without(data, drop, solid=None, screen=()):
    """Drop ops; `solid` {i: (r,g,b)}: fill the op's rectangular clip with one colour instead (no fade/mask);
    `screen`: draw those ops with Screen blending (a photo's black background disappears into the band)."""
    solid = solid or {}
    out, last = [], 0
    for i, m in enumerate(ops(data)):
        if i in drop: out.append(data[last:m.start()]); last = m.end()
        elif i in solid:
            clip = list(CLIP.finditer(data, 0, m.start()))[-1]        # shortcut: rectangular clips only
            end = data.index(b'Q', m.end()) + 1
            rgb = b' '.join(b'%.4f' % v for v in solid[i])
            out.append(data[last:clip.end()] + b' q ' + rgb + b' rg ' + b' '.join(clip.groups()) + b' re f Q')
            last = end
        elif i in screen: out.append(data[last:m.start()] + b'/GSscreen gs '); last = m.start()
    out.append(data[last:])
    return b''.join(out)


def render(page, dpi=36):
    pix = page.get_pixmap(dpi=dpi, alpha=False)
    return np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, 3).astype(np.int16)


def effect(doc, pno, xref, data, i, thr=6):
    """Area (in points) and mean brightness change that op i makes on its page."""
    base = render(doc[pno])
    doc.update_stream(xref, without(data, {i}))
    test = render(doc[pno])
    doc.update_stream(xref, data)
    d = np.abs(base - test).max(axis=2) > thr
    if not d.any(): return None, 0.0, 0.0
    ys, xs = np.where(d)
    k = 72 / 36
    bbox = pymupdf.Rect(xs.min() * k, ys.min() * k, (xs.max() + 1) * k, (ys.max() + 1) * k)
    lum_with, lum_without = base[d].mean(), test[d].mean()
    return bbox, float(lum_with), float(lum_without)


def cmd_list(src):
    doc = pymupdf.open(src)
    for page in doc:
        xref = page_stream(doc, page)
        data = doc.xref_stream(xref)
        print(f'--- page {page.number + 1}')
        for i, m in enumerate(ops(data)):
            bbox, lw, lo = effect(doc, page.number, xref, data, i)
            if bbox is None: print(f'  op {i:3} {m.group(1).decode():8} {m.group(2).decode():2}  (no visible effect)'); continue
            print(f'  op {i:3} {m.group(1).decode():8} {m.group(2).decode():2}  area=({bbox.x0:.0f},{bbox.y0:.0f},'
                  f'{bbox.x1:.0f},{bbox.y1:.0f})  lum with={lw:5.1f} without={lo:5.1f}')


def gradient_map(doc, xref, dark, light):
    pix = pymupdf.Pixmap(doc, xref)
    if pix.alpha: pix = pymupdf.Pixmap(pix, 0)            # the SMask stays a separate object
    a = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)[:, :, :3].astype(np.float32)
    lum = a @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    t = ((lum - lum.min()) / max(1.0, lum.max() - lum.min()))[..., None]
    c0, c1 = (np.array(pymupdf.sRGB_to_rgb(int(h[1:], 16)), np.float32) for h in (dark, light))
    out = (c0 + (c1 - c0) * t).clip(0, 255).astype(np.uint8)
    doc.update_stream(xref, out.tobytes(), compress=True)
    for k in ('DecodeParms', 'Decode'): doc.xref_set_key(xref, k, 'null')
    doc.xref_set_key(xref, 'ColorSpace', '/DeviceRGB'); doc.xref_set_key(xref, 'BitsPerComponent', '8')
    doc.xref_set_key(xref, 'Width', str(pix.width)); doc.xref_set_key(xref, 'Height', str(pix.height))


def dedupe_links(page):
    links = page.get_links()
    groups = []
    for l in links:
        r = l['from']
        g = next((g for g in groups if any((r & m['from']).get_area() > 0.3 * min(r.get_area(), m['from'].get_area())
                                           for m in g)), None)
        (g.append(l) if g else groups.append([l]))
    for g in groups:
        if len(g) < 2: continue
        keep = max(g, key=lambda l: l['from'].get_area())
        rect = min(g, key=lambda l: l['from'].get_area())['from']
        for l in g: page.delete_link(l)
        page.insert_link({'kind': pymupdf.LINK_URI, 'from': rect, 'uri': keep.get('uri')})
        for l in g:
            if l.get('uri') != keep.get('uri'): print(f"  p{page.number + 1} dropped duplicate link {l.get('uri')}")


def crush_black(doc, xref):
    """A photo used on a band with Screen blending: its near-black backdrop (measured on the image border) is set
    to pure black so it vanishes into the band and leaves no visible rectangle (D5). Mid-tones and the subject keep
    their colours (levels from the border's 95th percentile)."""
    pix = pymupdf.Pixmap(doc, xref)
    if pix.alpha: pix = pymupdf.Pixmap(pix, 0)
    a = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, pix.n)[:, :, :3].astype(np.float32)
    border = np.concatenate([a[:8].reshape(-1, 3), a[-8:].reshape(-1, 3), a[:, :8].reshape(-1, 3), a[:, -8:].reshape(-1, 3)])
    bp = np.percentile(border, 95, axis=0) + 2
    out = ((a - bp) * 255 / (255 - bp)).clip(0, 255).astype(np.uint8)
    doc.update_stream(xref, out.tobytes(), compress=True)
    for k in ('DecodeParms', 'Decode'): doc.xref_set_key(xref, k, 'null')
    doc.xref_set_key(xref, 'Filter', '/FlateDecode')
    doc.xref_set_key(xref, 'ColorSpace', '/DeviceRGB'); doc.xref_set_key(xref, 'BitsPerComponent', '8')


def whiten(page, area, colours):
    """Icon glyph parts in `colours` inside `area` are painted white (D4: white glyph on a Royal disc). The shapes
    are redrawn in white on top of themselves, so the icon keeps its exact outline. White detail that sat on top of
    a whitened part (e.g. a chart line on a screen) is redrawn Royal so it stays visible."""
    want = [pymupdf.sRGB_to_pdf(int(h[1:], 16)) for h in colours]
    near = lambda f, w: max(abs(a - b) for a, b in zip(f, w)) < 0.03
    drs = [d for d in page.get_drawings() if d.get('fill') and d['rect'] in area]
    hit = [d for d in drs if any(near(d['fill'], w) for w in want)]
    detail = [d for d in drs if near(d['fill'], (1, 1, 1)) and any(d['seqno'] > h['seqno'] and d['rect'] in h['rect']
                                                                    for h in hit)]
    sh = page.new_shape()
    for group, fill in ((hit, (1, 1, 1)), (detail, pymupdf.sRGB_to_pdf(0x003080))):
        for d in group:
            for it in d['items']:
                if it[0] == 'l': sh.draw_line(it[1], it[2])
                elif it[0] == 'c': sh.draw_bezier(it[1], it[2], it[3], it[4])
                elif it[0] == 're': sh.draw_rect(it[1])
                elif it[0] == 'qu': sh.draw_quad(it[1])
            sh.finish(fill=fill, color=None, even_odd=d.get('even_odd', False), closePath=d.get('closePath', False))
    sh.commit()
    return f'{len(hit)} (+{len(detail)} details kept Royal)'


def image_xref(doc, key):
    """Image by "WIDTHxHEIGHT" (stable across saves; xref numbers are not) or by xref number."""
    if 'x' not in key: return int(key)
    w, h = key.split('x')
    hits = [x for x in range(1, doc.xref_length()) if doc.xref_get_key(x, 'Subtype')[1] == '/Image'
            and doc.xref_get_key(x, 'Width')[1] == w and doc.xref_get_key(x, 'Height')[1] == h
            and doc.xref_get_key(x, 'ColorSpace')[1] != '/DeviceGray']
    assert len(hits) == 1, f'image {key}: {len(hits)} matches'
    return hits[0]


def cmd_apply(src, dst, spec):
    cfg = json.load(open(spec, encoding='utf-8'))
    o = cfg.get('outline', {})
    col = pymupdf.sRGB_to_pdf(int(o.get('color', '#00AAFF')[1:], 16))
    doc = pymupdf.open(src)
    for key, (dark, light) in cfg.get('gradient_images', {}).items(): gradient_map(doc, image_xref(doc, key), dark, light)
    for key in cfg.get('crush_black', []): crush_black(doc, image_xref(doc, key))
    for page in doc:
        p = page.number + 1
        if cfg.get('dedupe_links'): dedupe_links(page)
        for pg, box, cols in cfg.get('whiten', []):
            if pg == p: print(f'  p{p} whitened {whiten(page, pymupdf.Rect(box), cols)} icon shapes')
        for pg, box, text in cfg.get('text_layer', []):
            if pg != p: continue
            r = pymupdf.Rect(box)
            fs = r.width / pymupdf.Font(fontfile='C:/Windows/Fonts/trebuc.ttf').text_length(text, 1)
            page.insert_text((r.x0, r.y1), text, fontsize=fs, fontname='TrebR', fontfile='C:/Windows/Fonts/trebuc.ttf', render_mode=3)
        rem = {i for pg, i in cfg.get('remove', []) if pg == p}
        given = {c[1]: pymupdf.Rect(c[2]) for c in cfg.get('card', []) if c[0] == p and len(c) > 2}
        cards = {c[1] for c in cfg.get('card', []) if c[0] == p}
        solid = {c[1]: pymupdf.sRGB_to_pdf(int(c[2][1:], 16)) for c in cfg.get('solid', []) if c[0] == p}
        screen = {i for pg, i in cfg.get('screen', []) if pg == p}
        if not rem and not cards and not solid and not screen: continue
        xref = page_stream(doc, page)
        data = doc.xref_stream(xref)
        boxes = [given.get(i) or effect(doc, page.number, xref, data, i, thr=1)[0] for i in sorted(cards)]  # faint fill edges count
        doc.update_stream(xref, without(data, rem | cards, solid, screen))
        if screen:                            # after clean_contents, which drops resources not yet used
            gs = doc.get_new_xref(); doc.update_object(gs, '<</Type/ExtGState/BM/Screen>>')
            t, v = doc.xref_get_key(page.xref, 'Resources/ExtGState')
            if t == 'xref': doc.xref_set_key(int(v.split()[0]), 'GSscreen', f'{gs} 0 R')
            else: doc.xref_set_key(page.xref, 'Resources/ExtGState/GSscreen', f'{gs} 0 R')
        for r in boxes:
            if r is None: continue
            page.draw_rect(r, color=col, width=o.get('width', 0.75), radius=o.get('radius', 8) / min(r.width, r.height))
    doc.save(dst, garbage=3, deflate=True)
    print('design ->', dst)


if __name__ == '__main__':
    {'list': lambda a: cmd_list(*a), 'apply': lambda a: cmd_apply(*a)}[sys.argv[1]](sys.argv[2:])
