import { formNote, groupLabel, type Analysis, type CurveMode, type Piece, type PieceRole } from '../analysis/pieces';
import type { Vec2 } from '../model/polygon';
import { formatLen, fromCm, type LenUnit } from '../model/scale';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const ROLE_COLORS: Record<PieceRole, number> = {
  base: 0xe3c79f,
  wall: 0xc47a3f,
  roof: 0x8b4a26,
  underside: 0xa0522d,
  decoration: 0xfaf3e8,
};
const FORMED_WALL = 0xdba843;
const FORMED_ROOF = 0xb7832c;

/** Display color for a piece; neighbors get slightly different shades. */
export function pieceColor(p: Piece, index: number): number {
  const base = p.formed ? (p.role === 'roof' ? FORMED_ROOF : FORMED_WALL) : ROLE_COLORS[p.role];
  const shade = [0, 0.07, -0.07][index % 3];
  const r = (base >> 16) & 255, g = (base >> 8) & 255, b = base & 255;
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(c * (1 + shade))));
  return (f(r) << 16) | (f(g) << 8) | f(b);
}

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** Small SVG drawing of a piece outline (y up). */
export function outlineSvg(p: Piece, color: number, size = 72): string {
  const pad = 4;
  const w = Math.max(p.widthCm, 1e-6);
  const h = Math.max(p.heightCm, 1e-6);
  const s = (size - 2 * pad) / Math.max(w, h);
  const ox = pad + ((size - 2 * pad) - w * s) / 2;
  const oy = pad + ((size - 2 * pad) - h * s) / 2;
  const ring = (r: Vec2[]) =>
    r.map(([x, y], i) => `${i ? 'L' : 'M'}${(ox + x * s).toFixed(1)} ${(size - oy - y * s).toFixed(1)}`).join(' ') + 'Z';
  const d = [p.outer, ...p.holes].filter((r) => r.length >= 3).map(ring).join(' ');
  return `<svg class="piece-svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">
    <path d="${d}" fill="${hex(color)}" fill-rule="evenodd" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/></svg>`;
}

function surfaceLabel(p: Piece): string {
  if (p.role === 'decoration') return 'icing / candy';
  if (!p.formed) return 'flat';
  return p.surface === 'dome' ? 'curved (bowl)' : p.surface === 'cone' ? 'curved (cone)' : 'curved';
}

export function summaryHtml(a: Analysis, unit: LenUnit): string {
  const s = a.summary;
  const area = unit === 'in' ? `${fromCm(fromCm(s.doughAreaCm2, 'in'), 'in').toFixed(0)} sq in` : `${Math.round(s.doughAreaCm2).toLocaleString()} cm²`;
  const parts = [
    `<strong>${s.bakeCount}</strong> piece${s.bakeCount === 1 ? '' : 's'} to bake (${s.uniqueShapes} shape${s.uniqueShapes === 1 ? '' : 's'})`,
    s.formedCount ? `<strong>${s.formedCount}</strong> baked over a curved form` : '',
    s.decorationCount ? `<strong>${s.decorationCount}</strong> small detail${s.decorationCount === 1 ? '' : 's'} for icing or candy` : '',
    `about ${area} of rolled dough, roughly <strong>${s.sheetsEstimate}</strong> baking sheet${s.sheetsEstimate === 1 ? '' : 's'}`,
  ].filter(Boolean);
  return `<div class="summary-head"><span class="difficulty" data-level="${s.difficulty}">${s.difficulty}</span></div>
    <ul>${parts.map((x) => `<li>${x}</li>`).join('')}</ul>`;
}

export function curvedListHtml(a: Analysis): string {
  if (!a.curved.length) return '';
  const opt = (v: CurveMode, cur: CurveMode, label: string) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
  return `<p class="small"><strong>Curved surfaces</strong></p>` + a.curved.map((c) => `
    <label class="curved-row">${esc(c.label)}
      <select data-curve="${esc(c.key)}">
        ${opt('formed', c.mode, 'Bake over a form')}
        ${opt('faceted', c.mode, 'Flat facets')}
      </select>
    </label>`).join('');
}

/** One card per distinct shape, with quantity. */
export function piecesListHtml(a: Analysis, unit: LenUnit, selectedGroup: number | undefined, limit: number): string {
  const groups = new Map<number, Piece[]>();
  a.pieces.forEach((p) => {
    const g = groups.get(p.shapeGroup);
    if (g) g.push(p);
    else groups.set(p.shapeGroup, [p]);
  });
  const all = [...groups.values()];
  const cards = all.slice(0, limit).map((ps) => {
    const p = ps[0];
    const idx = a.pieces.indexOf(p);
    const color = pieceColor(p, idx);
    const names = ps.length > 1 ? `<div class="small muted">${esc(ps.map((x) => x.name).join(', '))}</div>` : '';
    const dims = `${formatLen(p.cut.widthCm, unit)} × ${formatLen(p.cut.heightCm, unit)}`;
    const pitch = p.pitchDeg !== undefined ? ` · ${Math.round(p.pitchDeg)}° pitch` : '';
    const form = p.form ? `<div class="form-note">${esc(formNote(p.form, unit))}</div>` : '';
    const warn = p.warnings.length ? `<ul class="piece-warn">${p.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '';
    return `<button class="piece-card${selectedGroup === p.shapeGroup ? ' active' : ''}${p.role === 'decoration' ? ' deco' : ''}" data-group="${p.shapeGroup}">
      ${outlineSvg({ ...p, outer: p.cut.outer, holes: p.cut.holes, widthCm: p.cut.widthCm, heightCm: p.cut.heightCm }, color)}
      <div class="piece-info">
        <div class="piece-name">${esc(groupLabel(ps))}${ps.length > 1 ? ` <span class="qty">×${ps.length}</span>` : ''}</div>
        ${names}
        <div class="small">${dims} · ${surfaceLabel(p)}${pitch}</div>
        ${form}${warn}
      </div>
    </button>`;
  });
  const more = all.length > limit ? `<button class="secondary" id="pieces-more">Show all ${all.length} shapes</button>` : '';
  return cards.join('') + more;
}
