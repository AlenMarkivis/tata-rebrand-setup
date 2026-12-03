// Client swatch palette (CLAUDE.md § Decisions "Colour palette", user 2026-12-02) and colour helpers.
// Shared by check-pdf.mjs, colour-check.mjs and recolor.mjs. Update here when the palette decision changes.
import fs from 'node:fs';

export const PALETTE = {
  '#2569A7': 'Tata Communications Blue', '#80B5E7': 'Tata Communications Blue 2', '#C6E3FF': 'Tata Communications Blue 3',
  '#195ED0': 'Royal', '#5E99FF': 'Royal 2', '#A7C7FF': 'Royal 3',
  '#3877DD': 'Cobalt', '#7AAAF9': 'Cobalt 2', '#B6D1FB': 'Cobalt 3',
  '#40BEFF': 'Azure', '#9BDCFF': 'Azure 2', '#C9ECFF': 'Azure 3',
  '#000000': 'black', '#666666': 'grey', '#A5A7AA': 'grey 2', '#E5E6E7': 'grey 3', '#F0F0F1': 'grey 4', '#FFFFFF': 'white',
};
// Colours of the withdrawn palettes: they can only come from our own build, so they are ours to fix.
export const OLD = ['#002159', '#00AAFF', '#F4F9FF', '#E2E8F0', '#F1FAFF', '#D6F1FF', '#3D86C6', '#021135', '#0069B1', '#0097E6', '#3EBFFF', '#E4F3FD', '#CDEDFF', '#BCE9FF', '#002963', '#00A0F3'];
export const OLD_ROLE = { '#002159': '#195ED0 (headings) or #2569A7 (dark bands)', '#00AAFF': '#3877DD Cobalt', '#3D86C6': '#2569A7 Tata Communications Blue', '#F4F9FF': '#F0F0F1 (card fill)', '#E2E8F0': '#C6E3FF (borders)', '#F1FAFF': '#C9ECFF (panels)', '#D6F1FF': '#C9ECFF (panels)' };

export const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const toHex = (c) => '#' + c.slice(0, 3).map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('').toUpperCase();
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const lum = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
export const sat = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b);
export const isSwatch = (h) => !!PALETTE[h.toUpperCase()];
export function nearestSwatch(h) {
  const c = typeof h === 'string' ? rgb(h) : h;
  return Object.keys(PALETTE).map((p) => [p, dist(c, rgb(p))]).sort((x, y) => x[1] - y[1])[0]; // [hex, distance]
}
// A raster colour that lies on the line between two swatches (incl. white/black): a gradient step, tint or antialiased
// blend of approved colours, not a colour of its own. Used for raster pixels only.
const SW = Object.keys(PALETTE).map(rgb);
export function swatchBlend(c, tol = 6) {
  for (let i = 0; i < SW.length; i++) for (let j = i + 1; j < SW.length; j++) {
    const A = SW[i], B = SW[j]; const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]]; const L = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
    const t = Math.max(0, Math.min(1, ((c[0] - A[0]) * ab[0] + (c[1] - A[1]) * ab[1] + (c[2] - A[2]) * ab[2]) / L));
    if (dist(c, [A[0] + t * ab[0], A[1] + t * ab[1], A[2] + t * ab[2]]) <= tol) return true;
  }
  return false;
}
export const swatchLabel =(h) => { const [p, d] = nearestSwatch(h); return `${p} ${PALETTE[p]} (Δ${Math.round(d)})`; };

const NAMED = { white: '#FFFFFF', black: '#000000', red: '#FF0000', green: '#008000', blue: '#0000FF', navy: '#000080', grey: '#808080', gray: '#808080', silver: '#C0C0C0', orange: '#FFA500', yellow: '#FFFF00', purple: '#800080', teal: '#008080', aqua: '#00FFFF', cyan: '#00FFFF', fuchsia: '#FF00FF', magenta: '#FF00FF', lime: '#00FF00', maroon: '#800000', olive: '#808000' };
// Parse one CSS colour token (#rgb, #rrggbb, rgb(), rgba(), a basic named colour) → { hex, alpha } or null.
export function parseColour(s) {
  s = String(s).trim();
  let m = s.match(/^#([0-9a-f]{3})$/i); if (m) return { hex: ('#' + [...m[1]].map((c) => c + c).join('')).toUpperCase(), alpha: 1 };
  m = s.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i); if (m) return { hex: ('#' + m[1]).toUpperCase(), alpha: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  m = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
  if (m) { const a = m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4]; return { hex: toHex([+m[1], +m[2], +m[3]]), alpha: a }; }
  if (NAMED[s.toLowerCase()]) return { hex: NAMED[s.toLowerCase()], alpha: 1 };
  return null;
}
// Colour tokens inside a CSS/attribute string (skips url(...) contents, so #ids and data URIs are never touched).
export const COLOUR_RE = /url\([^)]*\)|#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?(?![0-9a-zA-Z_-])|#[0-9a-fA-F]{3}(?![0-9a-zA-Z_-])|rgba?\([^)]*\)|\b(?:white|black|red|green|blue|navy|grey|gray|silver|orange|yellow|purple|teal|aqua|cyan|fuchsia|magenta|lime|maroon|olive)\b/g;

// The job's colour scope: the S- row of Type COLOUR ("Colour scope: all | none | <sections>"), PASS-1 Step 2b.
export function readColourScope(mapFile) {
  if (!mapFile || !fs.existsSync(mapFile)) return null;
  const md = fs.readFileSync(mapFile, 'utf8');
  for (const line of md.split('\n')) {
    if (!/^\|\s*S-\d+/.test(line)) continue;
    const c = line.split(/(?<!\\)\|/).slice(1, -1).map((x) => x.trim());
    const m = line.match(/colou?r scope:\s*([^|]+)/i);
    if (c.length >= 6 && /^COLOU?R$/i.test(c[5]) && m) return { raw: m[1].trim().replace(/[`"]/g, ''), row: c[0] };
  }
  const m = md.match(/colou?r scope:\s*([^|\n]+)/i); return m ? { raw: m[1].trim().replace(/[`"*]/g, ''), row: 'header' } : null;
}
// Is a colour at (page, bbox in pt) inside the scope? Page-level and header/footer bands only; returns 'yes' | 'no' | '?'.
export function scopeOf(scope, page, bbox, pageH) {
  if (!scope) return '?';
  const s = scope.raw.toLowerCase();
  if (/^all\b/.test(s)) return 'yes';
  if (/^none\b/.test(s)) return 'no';
  const pages = new Set();
  for (const m of s.matchAll(/(?:pages?|p\.?)\s*(\d+(?:\s*(?:,|and|&|-|–|to)\s*\d+)*)/g)) {
    const parts = m[1].split(/\s*(?:,|and|&)\s*/);
    for (const p of parts) { const r = p.match(/(\d+)\s*(?:-|–|to)\s*(\d+)/); if (r) for (let i = +r[1]; i <= +r[2]; i++) pages.add(i); else if (/^\d+$/.test(p.trim())) pages.add(+p.trim()); }
  }
  if (/\bcover\b/.test(s)) pages.add(1);
  const footer = /footer/.test(s), header = /header/.test(s);
  const band = bbox && pageH ? (bbox[1] >= pageH * 0.85 ? 'footer' : bbox[3] <= pageH * 0.18 ? 'header' : 'body') : null;
  if (pages.size) {
    if (!pages.has(page)) return /every page|all pages/.test(s) && ((footer && band === 'footer') || (header && band === 'header')) ? 'yes' : 'no';
    const rest = s.replace(/(?:pages?|p\.?)\s*\d+(?:\s*(?:,|and|&|-|–|to)\s*\d+)*/g, '').replace(/\b(only|the|and|whole|all of|entire|cover|sections?|some)\b|[^a-z]/g, '');
    if (!footer && !header) return rest ? '?' : 'yes';
    return band && ((footer && band === 'footer') || (header && band === 'header')) ? 'yes' : '?';
  }
  if (footer || header) return band ? ((footer && band === 'footer') || (header && band === 'header') ? 'yes' : 'no') : '?';
  return '?';
}
