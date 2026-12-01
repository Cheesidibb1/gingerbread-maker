import { formNote, groupLabel, type Analysis, type Piece } from '../analysis/pieces';
import { formatLen, fromCm, type Dimensions, type LenUnit } from '../model/scale';
import type { Plan } from '../plan/assembly';
import type { Estimate } from '../plan/estimate';
import { fraction } from '../plan/estimate';
import { cylinderFormName, sheetSvg, templateGroups, type SheetLayout } from '../plan/templates';
import { outlineSvg, pieceColor } from './piecesPanel';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface DocInput {
  title: string;
  analysis: Analysis;
  plan: Plan;
  estimate: Estimate;
  sheets: SheetLayout;
  sheetSize: { widthCm: number; heightCm: number };
  unit: LenUnit;
  size: Dimensions; // cm of gingerbread
  ratio: string;
  templatePages: number;
  paperLabel: string;
  attribution?: string;
}

export function thicknessLabel(cm: number, unit: LenUnit): string {
  if (unit === 'in') {
    const inch = fromCm(cm, 'in');
    const sixteenths = Math.round(inch * 16);
    const map: Record<number, string> = { 2: '⅛', 4: '¼', 6: '⅜', 8: '½', 12: '¾', 16: '1' };
    return map[sixteenths] ? `${map[sixteenths]} in` : `${inch.toFixed(2)} in`;
  }
  return `${+(cm * 10).toFixed(1)} mm`;
}

function grams(g: number, unit: LenUnit): string {
  if (unit === 'in') {
    const lb = g / 453.6;
    return lb >= 1 ? `${lb.toFixed(1)} lb` : `${Math.round(g / 28.35)} oz`;
  }
  return g >= 1000 ? `${(g / 1000).toFixed(1)} kg` : `${Math.round(g)} g`;
}

const batchText = (n: number) => `${fraction(n)} batch${n > 1 ? 'es' : ''}`;

function partList(a: Analysis, plan: Plan, idx: number[]): string {
  return idx.map((i) => `<span class="tag">${esc(plan.labels[i])}</span>`).join(' ') +
    (idx.length === 1 ? ` <span class="muted">${esc(a.pieces[idx[0]].name)}</span>` : '');
}

function formsNeeded(a: Analysis, plan: Plan, unit: LenUnit): { text: string; pieces: string }[] {
  const seen = new Map<string, { p: Piece; labels: string[] }>();
  for (const i of plan.order) {
    const p = a.pieces[i];
    if (!p.formed || !p.form || !p.curveKey) continue;
    const e = seen.get(p.curveKey) ?? { p, labels: [] };
    e.labels.push(plan.labels[i]);
    seen.set(p.curveKey, e);
  }
  return [...seen.values()].map(({ p, labels }) => {
    const f = p.form!;
    const d = formatLen(2 * f.radiusCm, unit);
    const text = f.kind === 'bowl' ? `an oven-safe bowl or ball ${d} across`
      : f.kind === 'cone' ? `a card cone ${formatLen(2 * (f.radius2Cm ?? f.radiusCm), unit)} across at the base (pattern in the templates)`
      : `${cylinderFormName(2 * f.radiusCm)} ${d} across${2 * f.radiusCm < 3 || 2 * f.radiusCm > 32 ? ' (or the card tube in the templates)' : ''}`;
    return { text, pieces: labels.length > 2 ? `${labels[0]}–${labels[labels.length - 1]}` : labels.join(', ') };
  });
}

export function instructionsHtml(d: DocInput): string {
  const { analysis: a, plan, estimate: e, unit } = d;
  const t = thicknessLabel(a.thicknessCm, unit);
  const groups = templateGroups(a, plan);
  const forms = formsNeeded(a, plan, unit);
  const bakeCount = plan.order.length;
  const hours = Math.max(3, Math.round(2 + bakeCount * 0.15 + a.summary.formedCount * 0.1));
  const base = a.pieces.find((p) => p.role === 'base');
  const board = base ? `${formatLen(base.cut.widthCm + 10, unit)} × ${formatLen(base.cut.heightCm + 10, unit)}` : 'large';

  const stats = [
    ['Finished size', `${formatLen(d.size.width, unit)} × ${formatLen(d.size.depth, unit)} × ${formatLen(d.size.height, unit)} tall`],
    ['Pieces to bake', `${bakeCount} (${groups.length} templates)`],
    ['Template pages', `${d.templatePages} × ${d.paperLabel}`],
    ['Baking sheets', `${d.sheets.sheets.length} sheet load${d.sheets.sheets.length === 1 ? '' : 's'}`],
    ['Dough', `${grams(e.doughGrams, unit)} · ${batchText(e.doughBatches)}`],
    ['Royal icing', `${batchText(e.icingBatches)}`],
    ['Time', `about ${hours} hours plus drying overnight`],
    ['Difficulty', a.summary.difficulty],
  ];

  const ingredientTable = (rows: Estimate['dough']) => `<table class="doc-table"><tbody>${rows.map((r) =>
    `<tr><td>${esc(r.name)}</td><td class="r">${esc(unit === 'in' ? r.us : r.metric || r.us)}</td><td class="r muted">${esc(unit === 'in' ? r.metric : r.us)}</td></tr>`).join('')}</tbody></table>`;

  const pieceRows = groups.map((g) => {
    const p = g.pieces[0];
    const idx = a.pieces.indexOf(p);
    const notes: string[] = [];
    if (p.form) notes.push(formNote(p.form, unit));
    notes.push(...p.warnings);
    const nm = groupLabel(g.pieces);
    return `<tr>
      <td><span class="tag big">${esc(g.letter)}</span></td>
      <td class="thumb">${outlineSvg({ ...p, outer: p.cut.outer, holes: p.cut.holes, widthCm: p.cut.widthCm, heightCm: p.cut.heightCm }, pieceColor(p, idx), 44)}</td>
      <td><strong>${esc(nm)}</strong><div class="muted small">${esc(g.indices.map((i) => plan.labels[i]).join(', '))}</div></td>
      <td class="r">${g.pieces.length}</td>
      <td class="r">${formatLen(p.cut.widthCm, unit)} × ${formatLen(p.cut.heightCm, unit)}</td>
      <td class="small">${notes.map(esc).join('<br>')}</td>
    </tr>`;
  }).join('');

  const sheetsHtml = d.sheets.sheets.map((s, i) => `<figure class="sheet">${sheetSvg(a, plan, d.sheetSize, s)}<figcaption>Sheet ${i + 1}: ${s.pieces.map((x) => esc(plan.labels[x.index])).join(', ')}</figcaption></figure>`).join('');
  const tooBig = d.sheets.tooBig.length
    ? `<p class="callout">${d.sheets.tooBig.map((i) => esc(plan.labels[i])).join(', ')} ${d.sheets.tooBig.length === 1 ? 'is' : 'are'} bigger than your baking sheet. Bake ${d.sheets.tooBig.length === 1 ? 'it' : 'them'} in two parts and join with icing, or make the house smaller.</p>`
    : '';

  const steps = plan.steps.map((s, i) => {
    const pieces = s.kind === 'place' && s.add.length ? `<p class="small">Pieces: ${partList(a, plan, s.add)}</p>` : '';
    const tips = s.tips.length ? `<ul class="tips">${s.tips.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
    return `<li class="doc-step" data-kind="${s.kind}">
      <img class="step-img" data-step="${i}" alt="Step ${i + 1}" />
      <div class="step-body">
        <h3><span class="step-num">${i + 1}</span>${esc(s.title)}</h3>
        ${s.text.map((x) => `<p>${esc(x)}</p>`).join('')}
        ${pieces}${tips}
      </div>
    </li>`;
  }).join('');

  const formedBake = forms.length
    ? `<p><strong>Curved pieces</strong> are baked over a form so they come out of the oven already bent:</p>
       <ul>${forms.map((f) => `<li><strong>${esc(f.pieces)}</strong>: ${esc(f.text)}.</li>`).join('')}</ul>
       <p>Wrap the form in foil and grease it. Cut the piece on parchment, then lift it with the parchment and lay it over the form, dough side up, smoothing it gently so it touches all over. Bake 2–3 minutes longer than flat pieces and let it cool completely on the form before lifting it off.</p>`
    : '';

  return `<article class="doc">
  <header class="doc-head">
    <div>
      <p class="eyebrow">Gingerbread instructions</p>
      <h1>${esc(d.title)}</h1>
      <p class="muted">Scale ${esc(d.ratio)} · ${t} dough</p>
    </div>
    <button class="primary no-print" data-action="print">Print / save as PDF</button>
  </header>

  <dl class="stats">${stats.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>

  <section>
    <h2>Shopping list</h2>
    <div class="cols">
      <div>
        <h3>Construction gingerbread × ${fraction(e.doughBatches)}</h3>
        ${ingredientTable(e.dough)}
        <p class="small muted">About ${grams(e.doughGrams, unit)} of dough for ${formatArea(e.doughAreaCm2, unit)} of pieces at ${t}, including scraps.</p>
      </div>
      <div>
        <h3>Royal icing × ${fraction(e.icingBatches)}</h3>
        ${ingredientTable(e.icing)}
        <p class="small muted">Beat until stiff peaks form (5–7 minutes). Keep it covered with a damp cloth: it dries fast. Enough to glue ${formatLen(e.seamCm, unit, 0)} of seams and decorate.</p>
      </div>
    </div>
    <h3>Tools</h3>
    <ul class="checklist">
      <li>Rolling pin and two ${t} guide sticks (or rolling-pin spacer rings) so every piece is the same thickness</li>
      <li>Parchment paper, a sharp knife or pizza cutter</li>
      <li>${d.sheets.sheets.length > 1 ? `Baking sheets (${d.sheets.sheets.length} loads)` : 'A baking sheet'}, about ${formatLen(d.sheetSize.widthCm, unit)} × ${formatLen(d.sheetSize.heightCm, unit)}</li>
      <li>Printer and ${d.templatePages} sheet${d.templatePages === 1 ? '' : 's'} of ${esc(d.paperLabel)} paper${forms.length ? ', plus card for the form patterns' : ''}</li>
      ${forms.map((f) => `<li>For ${esc(f.pieces)}: ${esc(f.text)}, and foil</li>`).join('')}
      <li>A piping bag with a small round tip, a cake board about ${board}</li>
      <li>Cans or jars to prop up walls while the icing sets</li>
    </ul>
  </section>

  <section>
    <h2>1. Print the templates</h2>
    <p>Download the templates PDF and print it at <strong>100% / “Actual size”</strong> (not “Fit to page”). Measure the scale bar at the top of a page to check. Cut the templates out along the solid lines.</p>
    <p>The templates already allow for ${t} dough: where one piece tucks behind another it's cut a little shorter, so the outside corners still come out flush. The dashed line shows the finished outside face.</p>
    <table class="doc-table pieces-table">
      <thead><tr><th></th><th></th><th>Piece</th><th class="r">Cut</th><th class="r">Size</th><th>Notes</th></tr></thead>
      <tbody>${pieceRows}</tbody>
    </table>
  </section>

  <section>
    <h2>2. Roll and cut</h2>
    <p>Make the dough, wrap it and chill it for at least an hour. Roll it out <em>directly on parchment</em> between your ${t} guides, so pieces don't stretch when you move them. Lay the templates on top, cut around them, and peel away the scraps (re-roll them for the next sheet). Chill the cut pieces for 10 minutes before baking to stop them spreading.</p>
    <div class="sheets">${sheetsHtml}</div>
    ${tooBig}
  </section>

  <section>
    <h2>3. Bake</h2>
    <p>Bake at <strong>${e.bakeTempC} °C / ${e.bakeTempF} °F</strong> for about <strong>${e.bakeMinutes[0]}–${e.bakeMinutes[1]} minutes</strong>, until firm and slightly darker at the edges. Small pieces are done sooner, so bake them together.</p>
    <p>Right after baking, lay the template back on each warm piece and trim any spread with a sharp knife — straight edges make assembly much easier. Let the pieces cool flat on the sheet.</p>
    ${formedBake}
  </section>

  <section>
    <h2>4. Assemble</h2>
    <p>Pipe icing generously: it's the glue. Let each stage set before loading the next one on top.</p>
    <ol class="doc-steps">${steps}</ol>
  </section>
  ${d.attribution ? `<footer class="small muted">${d.attribution}</footer>` : ''}
</article>`;
}

function formatArea(cm2: number, unit: LenUnit): string {
  return unit === 'in' ? `${Math.round(cm2 / 6.4516)} sq in` : `${Math.round(cm2).toLocaleString()} cm²`;
}
