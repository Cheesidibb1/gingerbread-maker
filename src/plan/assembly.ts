import type { Joint } from '../analysis/joints';
import { groupLabel, type Analysis, type Piece, type PieceRole } from '../analysis/pieces';

export interface Step {
  kind: 'place' | 'wait' | 'decorate';
  title: string;
  /** Plain-text paragraphs. */
  text: string[];
  tips: string[];
  /** Pieces added in this step (indices into analysis.pieces). */
  add: number[];
}

export interface Plan {
  /** Pieces to bake, in assembly order. */
  order: number[];
  /** Per piece index: its label (e.g. "B2"), '' for icing/candy details. */
  labels: string[];
  /** Per shape group: its template letter. */
  letters: Map<number, string>;
  steps: Step[];
}

const RANK: Record<PieceRole, number> = { base: 0, wall: 1, underside: 2, roof: 3, decoration: 9 };

/** A, B, …, Z, AA, AB, … */
export function letterFor(i: number): string {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * Work out a building order: base, then walls going round from the biggest
 * one, then overhangs and roofs from the lowest up. A piece is only placed
 * once something already standing (or the ground) supports it, so upper
 * floors wait for the roof they sit on.
 */
export function assemblyOrder(a: Analysis): number[] {
  const P = a.pieces;
  const bake = P.map((_, i) => i).filter((i) => P[i].role !== 'decoration');
  if (!bake.length) return [];
  const ground = Math.min(...bake.map((i) => P[i].yRange[0]));
  const top = Math.max(...bake.map((i) => P[i].yRange[1]));
  const eps = Math.max(1e-4, (top - ground) * 0.02);
  const nb = neighbors(a.joints, P.length);
  const placed = new Set<number>();
  const order: number[] = [];
  let last = -1;
  const supported = (i: number) =>
    P[i].yRange[0] - ground < eps || [...nb[i]].some((j) => placed.has(j) && P[j].yRange[0] <= P[i].yRange[0] + eps);
  const bucket = (i: number) => Math.round((P[i].yRange[0] - ground) / (eps * 2.5));
  while (order.length < bake.length) {
    const open = bake.filter((i) => !placed.has(i));
    let cands = open.filter(supported);
    if (!cands.length) cands = open; // disconnected part: just take the lowest
    cands.sort((x, y) =>
      RANK[P[x].role] - RANK[P[y].role]
      || bucket(x) - bucket(y)
      || Number(!(last >= 0 && nb[last].has(x))) - Number(!(last >= 0 && nb[last].has(y)))
      || P[y].areaCm2 - P[x].areaCm2
      || x - y);
    last = cands[0];
    placed.add(last);
    order.push(last);
  }
  return order;
}

function neighbors(joints: Joint[], n: number): Set<number>[] {
  const nb = Array.from({ length: n }, () => new Set<number>());
  for (const j of joints) {
    nb[j.a].add(j.b);
    nb[j.b].add(j.a);
  }
  return nb;
}

export function buildPlan(a: Analysis): Plan {
  const P = a.pieces;
  const order = assemblyOrder(a);
  const letters = new Map<number, string>();
  for (const i of order) if (!letters.has(P[i].shapeGroup)) letters.set(P[i].shapeGroup, letterFor(letters.size));
  const labels = P.map(() => '');
  const counter = new Map<number, number>();
  for (const i of order) {
    const g = P[i].shapeGroup;
    const n = (counter.get(g) ?? 0) + 1;
    counter.set(g, n);
    labels[i] = P[i].quantity > 1 ? `${letters.get(g)}${n}` : letters.get(g)!;
  }

  // Consecutive pieces of the same shape become one step.
  const chunks: number[][] = [];
  for (const i of order) {
    const prev = chunks[chunks.length - 1];
    if (prev && P[prev[0]].shapeGroup === P[i].shapeGroup && RANK[P[prev[0]].role] === RANK[P[i].role]) prev.push(i);
    else chunks.push([i]);
  }
  // Very detailed models: merge runs of the same kind so the list stays readable.
  let merged = chunks;
  if (chunks.length > 24) {
    merged = [];
    for (const c of chunks) {
      const prev = merged[merged.length - 1];
      const same = prev && P[prev[0]].role === P[c[0]].role && P[prev[0]].formed === P[c[0]].formed && P[prev[0]].yRange[0] === P[c[0]].yRange[0];
      if (same && prev.length < 12) prev.push(...c);
      else merged.push([...c]);
    }
  }

  const steps: Step[] = [];
  const done = new Set<number>();
  const nb = neighbors(a.joints, P.length);
  const jointOf = new Map<string, Joint>();
  for (const j of a.joints) jointOf.set(`${Math.min(j.a, j.b)},${Math.max(j.a, j.b)}`, j);
  const ctx: Ctx = { a, labels, done, nb, jointOf };
  let wallsSinceWait = false;
  for (const c of merged) {
    const role = P[c[0]].role;
    if (role === 'roof' && wallsSinceWait) {
      steps.push({
        kind: 'wait', add: [], tips: [],
        title: 'Let the walls set',
        text: ['Leave the walls to dry for at least 1 hour (overnight is best) before adding the roof. Keep the props in place.'],
      });
      wallsSinceWait = false;
    }
    if (role === 'wall' || role === 'underside') wallsSinceWait = true;
    steps.push(placeStep(ctx, c));
    c.forEach((i) => done.add(i));
  }

  const decos = P.filter((p) => p.role === 'decoration');
  const seams = a.joints.filter((j) => j.kind !== 'covers').length;
  steps.push({
    kind: 'decorate',
    add: P.map((_, i) => i).filter((i) => P[i].role === 'decoration'),
    title: 'Finish and decorate',
    text: [
      'Let the house set for 1–2 hours. Then pipe a line of icing along every seam: it hides the joins and makes the house much stronger.',
      decos.length
        ? `Small details are too small to cut from dough. Pipe them with icing or use candy: ${summarizeNames(decos)}.`
        : 'Add windows, doors, snow and candy as you like.',
    ],
    tips: seams ? ['Fill the small V-grooves at the ridges and curved seams with icing and smooth them with a wet finger.'] : [],
  });
  return { order, labels, letters, steps };
}

interface Ctx {
  a: Analysis;
  labels: string[];
  done: Set<number>;
  nb: Set<number>[];
  jointOf: Map<string, Joint>;
}

function summarizeNames(ps: Piece[]): string {
  const counts = new Map<string, number>();
  for (const p of ps) {
    const base = p.name.replace(/ \d+$/, '').toLowerCase();
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  return [...counts].map(([n, c]) => (c > 1 ? `${c} × ${n}` : n)).join(', ');
}

const listJoin = (xs: string[]) =>
  xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

function placeStep(ctx: Ctx, idx: number[]): Step {
  const { a, labels } = ctx;
  const P = a.pieces;
  const p = P[idx[0]];
  const many = idx.length > 1;
  const labs = many ? `${labels[idx[0]]}–${labels[idx[idx.length - 1]]}` : labels[idx[0]];
  const name = many ? groupLabel(idx.map((i) => P[i])) : p.name.replace(/ \d+$/, '');
  const what = many ? `the ${idx.length} ${name.toLowerCase()} (${labs})` : `the ${name.toLowerCase()} (${labs})`;

  // Partners: pieces already standing that this step's pieces touch.
  const partners = new Set<number>();
  for (const i of idx) for (const j of ctx.nb[i]) if (ctx.done.has(j)) partners.add(j);
  const onBase = [...partners].some((j) => P[j].role === 'base');
  const others = [...partners].filter((j) => P[j].role !== 'base');
  const partnerText = listJoin(others.slice(0, 4).map((j) => labels[j])) + (others.length > 4 ? ' and the pieces around it' : '');

  const tips: string[] = [];
  // Joint notes (first piece is representative).
  let tucks = 0, mitres = 0;
  for (const i of idx) for (const j of ctx.nb[i]) {
    const jt = ctx.jointOf.get(`${Math.min(i, j)},${Math.max(i, j)}`);
    if (!jt) continue;
    if (jt.kind === 'mitre') mitres++;
    if (jt.kind === 'covers' && P[j].role !== 'base' && jt.winner !== i) tucks++;
  }
  if (tucks && p.role !== 'roof') tips.push('Pieces are cut a little shorter where they tuck behind a neighbor, so the outside corners come out flush.');
  if (mitres && p.role === 'roof') tips.push('Where two roof panels meet at the ridge, leave a small V-groove on top and fill it with icing later.');

  let title: string;
  const text: string[] = [];
  switch (p.role) {
    case 'base':
      title = 'Lay the base';
      text.push(`Put the base (${labs}) on a sturdy cake board or tray, leaving room around it for decorating. Everything else stands on it.`);
      break;
    case 'wall': {
      title = `Stand up the ${name.toLowerCase()}`;
      const plural = idx.length > 1 || others.length > 1;
      const edges = others.length ? ` and the side edge${plural ? 's' : ''} that meet${plural ? '' : 's'} ${partnerText}` : '';
      text.push(`Pipe a thick line of icing along the bottom edge${edges}. Stand ${what} upright${onBase ? ' on the base' : ''}, outside face out${others.length ? `, pressing ${many ? 'them' : 'it'} against ${partnerText}` : ''}.`);
      if (p.formed) text.push('These are curved panels: stand them with the curve bulging outward and line the seam edges up with their neighbors.');
      if (many) text.push('Work your way around, one piece at a time.');
      text.push('Hold each piece for a minute, then prop it with a can or jar until the icing sets.');
      if (p.warnings.some((w) => w.startsWith('Tall'))) tips.push('Tall wall: glue a strip of gingerbread inside as a brace.');
      break;
    }
    case 'underside':
      title = 'Add the overhang';
      text.push(`Glue ${what} in place from below${partnerText ? `, against ${partnerText}` : ''}. Support it with a can or a stack of books until the icing hardens.`);
      break;
    case 'roof':
    default: {
      title = p.surface === 'dome' && p.formed ? 'Build the dome' : p.surface === 'cone' && p.formed ? 'Add the cone roof' : `Add the ${name.toLowerCase()}`;
      if (p.surface === 'dome' && p.formed) {
        text.push(`Pipe icing along the top rim${partnerText ? ` of ${partnerText}` : ''}. Add the dome sections (${labs}) one at a time, points up, gluing each to the one before. The last section closes the dome.`);
        tips.push('Hold the first sections up with a small upturned bowl or crumpled foil until the ring is complete.');
      } else {
        text.push(`Pipe icing along the top edges${partnerText ? ` of ${partnerText}` : ''}. Lay ${what} on top${p.formed ? ', curve facing out,' : ''} and press gently.`);
        text.push('Hold for a few minutes until it stays put.');
      }
      const steep = p.pitchDeg !== undefined && p.pitchDeg > 45;
      if (steep) tips.push(`It's steep (${Math.round(p.pitchDeg!)}°): prop it from below with a jar or skewers while the icing sets.`);
      break;
    }
  }
  return { kind: 'place', title, text, tips, add: idx };
}
