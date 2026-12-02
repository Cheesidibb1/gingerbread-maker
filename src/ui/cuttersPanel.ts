import { filamentGrams, type Cutter, type CutterOptions, type CutterSpec, type HandleStyle } from '../cutters/cutter';
import type { Vec2 } from '../model/polygon';
import { formatLen, type LenUnit } from '../model/scale';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const HANDLE_LABELS: Record<HandleStyle, string> = {
  rim: 'Rim to press on',
  bars: 'Rim + handle bars',
  none: 'Blade only',
};

export const CUTTER_COLOR = 0x5b9bd5;
export const OPENING_COLOR = 0x7cbf8e;

function size(spec: CutterSpec) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of spec.outer) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  return { minX, minY, w: maxX - minX, h: maxY - minY };
}

/** The dough shape the cutter makes, as seen from above while cutting. */
function shapeSvg(spec: CutterSpec, color: number, px = 72): string {
  const pad = 6;
  const b = size(spec);
  const s = (px - 2 * pad) / Math.max(b.w, b.h, 1e-6);
  const ox = pad + (px - 2 * pad - b.w * s) / 2, oy = pad + (px - 2 * pad - b.h * s) / 2;
  const ring = (r: Vec2[]) => r.map(([x, y], i) => `${i ? 'L' : 'M'}${(ox + (x - b.minX) * s).toFixed(1)} ${(px - oy - (y - b.minY) * s).toFixed(1)}`).join('') + 'Z';
  const d = [spec.outer, ...spec.holes].filter((r) => r.length >= 3).map(ring).join('');
  const hex = `#${color.toString(16).padStart(6, '0')}`;
  return `<svg class="piece-svg" viewBox="0 0 ${px} ${px}" width="${px}" height="${px}" aria-hidden="true">
    <path d="${d}" fill="none" fill-rule="evenodd" stroke="${hex}" stroke-width="3" stroke-linejoin="round"/></svg>`;
}

const mm = (v: number) => `${Math.round(v)}`;

export function cuttersSummaryHtml(cutters: Cutter[]): string {
  const pieces = cutters.filter((c) => c.spec.kind === 'piece');
  const openings = cutters.length - pieces.length;
  const big = cutters.filter((c) => !c.fitsBed).length;
  const grams = cutters.filter((c) => c.fitsBed).reduce((g, c) => g + filamentGrams(c.volumeMm3), 0);
  const items = [
    `<strong>${pieces.length}</strong> cutter${pieces.length === 1 ? '' : 's'} for the pieces${openings ? `, <strong>${openings}</strong> for windows &amp; doors` : ''}`,
    big ? `<strong>${big}</strong> too big for your print bed (use the paper template for ${big === 1 ? 'that one' : 'those'})` : 'All fit your print bed',
    `About <strong>${Math.max(1, Math.round(grams))} g</strong> of filament`,
  ];
  return `<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul>`;
}

export function cuttersListHtml(cutters: Cutter[], unit: LenUnit, selected: string | undefined): string {
  return cutters.map((c) => {
    const s = c.spec;
    const b = size(s);
    const color = s.kind === 'opening' ? OPENING_COLOR : CUTTER_COLOR;
    const qty = s.quantity > 1 ? ` <span class="qty">cut ×${s.quantity}</span>` : '';
    const what = s.kind === 'opening' ? 'Cut as many as you like, before baking' : `Makes a ${formatLen(b.w, unit)} × ${formatLen(b.h, unit)} piece${s.formed ? ' (then bake it over its form)' : ''}`;
    const warn = c.warnings.length ? `<ul class="piece-warn">${c.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '';
    return `<div class="piece-card cutter-card${selected === s.key ? ' active' : ''}${c.fitsBed ? '' : ' too-big'}" data-cutter="${esc(s.key)}">
      ${shapeSvg(s, color)}
      <div class="piece-info">
        <div class="piece-name">${esc(s.label)} · ${esc(s.name)}${qty}</div>
        <div class="small">${what}</div>
        <div class="small muted">Cutter ${mm(c.sizeMm[0])} × ${mm(c.sizeMm[1])} × ${mm(c.sizeMm[2])} mm · ${Math.max(1, Math.round(filamentGrams(c.volumeMm3)))} g${c.bars ? ` · ${c.bars} bar${c.bars === 1 ? '' : 's'}` : ''}</div>
        ${warn}
        <button class="link-btn" data-dl="${esc(s.key)}">Download STL</button>
      </div>
    </div>`;
  }).join('');
}

/** File name for one cutter's STL. */
export function cutterFileName(c: Cutter): string {
  const name = c.spec.name.replace(/&/g, 'and').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');
  return `${c.spec.label}_${name || 'cutter'}.stl`;
}

/** Plain-text notes that go into the ZIP next to the STL files. */
export function cuttersReadme(cutters: Cutter[], opts: CutterOptions & { title: string; unit: LenUnit; doughCm: number }): string {
  const pad = (s: string, n: number) => (s.length >= n ? `${s} ` : s + ' '.repeat(n - s.length));
  const lines: string[] = [];
  lines.push(`${opts.title} - 3D-printable cookie cutters`, 'Made with Gingerbread Maker.', '');
  lines.push(`Blade ${opts.wallMm} mm thick, ${opts.heightMm} mm tall. Handle: ${HANDLE_LABELS[opts.handle].toLowerCase()}. Print bed ${opts.bed.widthMm} x ${opts.bed.depthMm} mm.`, '');
  lines.push('CUTTERS', '');
  for (const c of cutters) {
    const b = size(c.spec);
    const cut = c.spec.kind === 'opening' ? 'as needed' : `cut ${c.spec.quantity}`;
    lines.push(
      pad(cutterFileName(c), 34) + pad(cut, 11) + pad(`piece ${formatLen(b.w, opts.unit)} x ${formatLen(b.h, opts.unit)}`, 26)
      + `cutter ${mm(c.sizeMm[0])} x ${mm(c.sizeMm[1])} x ${mm(c.sizeMm[2])} mm, ~${Math.max(1, Math.round(filamentGrams(c.volumeMm3)))} g`,
    );
    for (const w of c.warnings) lines.push(`    ! ${w}`);
  }
  lines.push(
    '',
    'PRINTING',
    '- The files are already the right way up: rim down on the bed, blade pointing up. No supports needed.',
    '- 0.2 mm layers and at least 3 perimeters (walls) so the blade is solid. PLA or PETG.',
    '- The shapes are mirrored on purpose. Turn the cutter over to use it and it matches the paper templates.',
    '',
    'USING THEM',
    `- Roll the dough ${formatLen(opts.doughCm, opts.unit)} thick, as planned: the outlines already allow for that thickness.`,
    '- Dip the blade in flour, press straight down, wiggle a little and lift. Push the piece out through the open top.',
    '- Cut on the baking paper and lift the waste away, so the pieces keep their shape.',
    '- Window and door cutters: cut the openings in the wall pieces before baking. Fill them with crushed boiled sweets for stained glass if you like.',
    '- Curved pieces are cut flat, then laid over their baking form (see the instructions).',
    '',
    'FOOD SAFETY',
    '- Wash by hand in lukewarm water. PLA softens at about 55 C: no dishwasher, no hot water.',
    '- Printed layer lines can trap bits of dough. For regular use pick a food-safe filament, or lay cling film over the dough and cut through it.',
    '',
  );
  return lines.join('\r\n');
}
