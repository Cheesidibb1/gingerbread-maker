import './styles.css';
import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { fetchBuildings, geocode, type GeocodeResult } from './geo/api';
import { groupVolumes, parseOverpass, type BuildingGroup } from './geo/osmBuildings';
import { LocalProjection } from './geo/projection';
import { buildBuildingsGeometry, defaultRoofHeight } from './model/buildingGeometry';
import { loadModelFile, sourceFromFile, SUPPORTED_EXTENSIONS, type LoadedFile, type ModelUnit } from './model/importModel';
import {
  cmPerMeter, DEFAULT_SCALE, formatLen, formatMeters, fromCm, ratioLabel, scaledDimensions, scaleWarnings, toCm,
  type Dimensions, type LenUnit, type ScaleSettings,
} from './model/scale';
import { centeringOffset, DEFAULT_TEMPLATE, shiftSpecs, sourceFromBuildings, templateSpec, type TemplateParams } from './model/sources';
import { ROOF_SHAPES, type BuildingSpec, type RoofShape, type SourceModel } from './model/types';
import { Viewer, type ViewerItem } from './viewer/viewer';
import { detailParams, gbMmToRealM } from './analysis/detail';
import { analyzeModel, explodeDirection, piecePositions, type Analysis, type CurveMode } from './analysis/pieces';
import { clusterSimplify, simplifySpecs } from './analysis/simplify';
import { curvedListHtml, pieceColor, piecesListHtml, summaryHtml } from './ui/piecesPanel';
import { buildPlan, type Plan } from './plan/assembly';
import { estimate, fraction, type Estimate } from './plan/estimate';
import { bakingSheets, buildTemplates, type SheetLayout } from './plan/templates';
import { PAPER, pagesToPdf, pageToSvg } from './plan/draw';
import { instructionsHtml } from './ui/instructions';
import {
  buildCutter, defaultHeightMm, openingCutterSpecs, pieceCutterSpecs, type Cutter, type CutterOptions, type HandleStyle,
} from './cutters/cutter';
import { stlBinary, zipFiles } from './cutters/files';
import { CUTTER_COLOR, cutterFileName, cuttersListHtml, cuttersReadme, cuttersSummaryHtml, OPENING_COLOR } from './ui/cuttersPanel';
import { packShelves } from './plan/layout';

// ---------- state ----------

interface VolumeOverride { totalHeight?: number; roofShape?: RoofShape; roofHeight?: number }

const state = {
  mode: 'address' as 'address' | 'file' | 'template',
  // address
  place: undefined as GeocodeResult | undefined,
  groups: [] as BuildingGroup[],
  selected: new Set<string>(),
  // file
  file: undefined as LoadedFile | undefined,
  // template
  template: { ...DEFAULT_TEMPLATE } as TemplateParams,
  // shared
  overrides: new Map<string, VolumeOverride>(),
  scale: { ...DEFAULT_SCALE } as ScaleSettings,
  source: undefined as SourceModel | undefined,
  fitKey: '',
  // pieces
  detail: 3,
  curveMode: 'formed' as CurveMode,
  curveOverrides: new Map<string, CurveMode>(),
  thicknessCm: 0.6,
  sheet: { widthCm: 40, heightCm: 30 },
  view: 'pieces' as 'model' | 'pieces' | 'exploded' | 'assembly' | 'cutters' | 'instructions',
  compensate: true,
  paper: 'a4' as keyof typeof PAPER,
  plan: undefined as Plan | undefined,
  estimate: undefined as Estimate | undefined,
  sheets: undefined as SheetLayout | undefined,
  assemblyStep: 0,
  docKey: '',
  analysis: undefined as Analysis | undefined,
  pieceGeoms: [] as THREE.BufferGeometry[],
  selectedGroup: undefined as number | undefined,
  listLimit: 30,
  modelItems: [] as ViewerItem[],
  // cookie cutters
  cutter: {
    wallMm: 1.2,
    heightMm: undefined as number | undefined, // undefined: from the dough thickness
    handle: 'rim' as HandleStyle,
    bed: { widthMm: 220, depthMm: 220 },
    openings: true,
  },
  cutters: undefined as Cutter[] | undefined,
  cutterGeoms: new Map<string, THREE.BufferGeometry>(),
  selectedCutter: undefined as string | undefined,
};

// ---------- dom helpers ----------

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string) => Array.from(document.querySelectorAll<T>(sel));
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const roofOptions = (current: RoofShape) =>
  ROOF_SHAPES.map((r) => `<option value="${r}"${r === current ? ' selected' : ''}>${r[0].toUpperCase() + r.slice(1)}</option>`).join('');

function setStatus(el: HTMLElement, text: string, kind: 'info' | 'error' | 'busy' = 'info') {
  el.textContent = text;
  el.dataset.kind = kind;
}

let viewer: Viewer | undefined;
function getViewer(): Viewer {
  if (!viewer) {
    viewer = new Viewer($('#stage'));
    viewer.onPick = (id) => {
      if (id.startsWith('cutter-')) selectCutter(id.slice(7), true);
      else if (id.startsWith('piece-')) {
        const p = state.analysis?.pieces.find((x) => x.id === id);
        if (p) selectPieceGroup(p.shapeGroup, true);
      } else toggleGroup(id);
    };
  }
  return viewer;
}

// ---------- tabs ----------

for (const tab of $$('.tab')) {
  tab.addEventListener('click', () => {
    state.mode = tab.dataset.tab as typeof state.mode;
    $$('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    $$('.tab-panel').forEach((p) => (p.hidden = p.dataset.panel !== state.mode));
    rebuild(true);
  });
}

// ---------- address flow ----------

let searchCtrl: AbortController | undefined;
$('#address-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $<HTMLInputElement>('#address-input').value.trim();
  if (!q) return;
  searchCtrl?.abort();
  searchCtrl = new AbortController();
  const status = $('#address-status');
  $('#geocode-results').innerHTML = '';
  setStatus(status, 'Looking up address…', 'busy');
  try {
    const results = await geocode(q, searchCtrl.signal);
    if (!results.length) {
      setStatus(status, 'No match found. Try adding a city or postcode, or paste "lat, lon".', 'error');
      return;
    }
    if (results.length > 1) {
      $('#geocode-results').innerHTML = `<p class="small">Did you mean:</p>` + results
        .map((r, i) => `<button class="result${i === 0 ? ' active' : ''}" data-i="${i}">${esc(r.displayName)}</button>`)
        .join('');
      $$('#geocode-results .result').forEach((b) =>
        b.addEventListener('click', () => {
          $$('#geocode-results .result').forEach((x) => x.classList.toggle('active', x === b));
          loadPlace(results[Number(b.dataset.i)]);
        }),
      );
    }
    await loadPlace(results[0]);
  } catch (err) {
    if ((err as Error).name !== 'AbortError') setStatus(status, (err as Error).message, 'error');
  }
});

async function loadPlace(place: GeocodeResult) {
  const status = $('#address-status');
  state.place = place;
  setStatus(status, 'Downloading building outlines from OpenStreetMap…', 'busy');
  const radius = Number($<HTMLSelectElement>('#radius').value);
  try {
    const elements = await fetchBuildings(place, radius, searchCtrl?.signal);
    const proj = new LocalProjection(place);
    state.groups = parseOverpass(elements, proj);
    state.overrides.clear();
    state.selected.clear();
    if (!state.groups.length) {
      setStatus(status, 'No buildings are mapped here yet. Try a larger radius, load a 3D file, or use the Simple house.', 'error');
      rebuild(true);
      return;
    }
    // Prefer the exact building Nominatim matched, else the one at / nearest the point.
    const exact = place.osmType && place.osmType !== 'node'
      ? state.groups.find((g) => g.id === `${place.osmType}/${place.osmId}`)
      : undefined;
    state.selected.add((exact ?? state.groups[0]).id);
    setStatus(status, `Found ${state.groups.length} building${state.groups.length > 1 ? 's' : ''} nearby. Click grey buildings in the 3D view to add them.`);
    rebuild(true);
  } catch (err) {
    if ((err as Error).name !== 'AbortError') setStatus(status, (err as Error).message, 'error');
  }
}

function toggleGroup(id: string) {
  if (state.mode !== 'address') return;
  if (state.selected.has(id)) {
    if (state.selected.size > 1) state.selected.delete(id);
  } else state.selected.add(id);
  rebuild(true);
}

function renderBuildingList() {
  const host = $('#building-list');
  if (state.mode !== 'address' || !state.groups.length) {
    host.innerHTML = '';
    return;
  }
  const shown = state.groups.slice(0, 12);
  host.innerHTML = `<p class="small"><strong>Buildings included</strong></p>` + shown
    .map((g) => `<label class="check"><input type="checkbox" data-id="${esc(g.id)}"${state.selected.has(g.id) ? ' checked' : ''} />
      <span>${esc(g.label)}</span><span class="muted">${g.distance < 0.5 ? 'here' : `${Math.round(g.distance)} m`}${g.parts.length ? ` · ${g.parts.length} parts` : ''}</span></label>`)
    .join('') + (state.groups.length > shown.length ? `<p class="small muted">+${state.groups.length - shown.length} more — click them in the 3D view.</p>` : '');
  host.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach((cb) =>
    cb.addEventListener('change', () => toggleGroup(cb.dataset.id!)),
  );
}

// ---------- file flow ----------

const fileUnit = $<HTMLSelectElement>('#file-unit');
const fileUp = $<HTMLSelectElement>('#file-up');

async function handleFile(file: File) {
  const status = $('#file-status');
  if (!SUPPORTED_EXTENSIONS.some((ext) => file.name.toLowerCase().endsWith(ext))) {
    setStatus(status, `Unsupported file. Use ${SUPPORTED_EXTENSIONS.join(', ')}.`, 'error');
    return;
  }
  setStatus(status, `Reading ${file.name}…`, 'busy');
  try {
    state.file = await loadModelFile(file);
    fileUnit.value = state.file.options.unit;
    fileUp.value = state.file.options.zUp ? 'z' : 'y';
    const tris = state.file.raw.attributes.position.count / 3;
    setStatus(status, `Loaded ${file.name} — ${Math.round(tris).toLocaleString()} triangles. Check the units: the real size is shown below.`);
    if (state.mode !== 'file') ($$('.tab').find((t) => t.dataset.tab === 'file')!).click();
    else rebuild(true);
  } catch (err) {
    setStatus(status, `Could not read this file: ${(err as Error).message}`, 'error');
  }
}

$<HTMLInputElement>('#file-input').addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) handleFile(f);
});
for (const el of [fileUnit, fileUp]) {
  el.addEventListener('change', () => {
    if (!state.file) return;
    state.file.options = { unit: fileUnit.value as ModelUnit, zUp: fileUp.value === 'z' };
    rebuild(true);
  });
}
const stage = $('#stage');
stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('dragging'); });
stage.addEventListener('dragleave', () => stage.classList.remove('dragging'));
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('dragging');
  const f = e.dataTransfer?.files?.[0];
  if (f) handleFile(f);
});

// ---------- template flow ----------

$<HTMLSelectElement>('#t-roof').innerHTML = roofOptions(state.template.roofShape);
const templateInputs: [string, keyof TemplateParams][] = [
  ['#t-width', 'width'], ['#t-depth', 'depth'], ['#t-wall', 'wallHeight'], ['#t-pitch', 'pitch'], ['#t-roof', 'roofShape'],
  ['#t-footprint', 'footprint'],
];
for (const [sel, key] of templateInputs) {
  $(sel).addEventListener('input', (e) => {
    const v = (e.target as HTMLInputElement).value;
    if (key === 'roofShape') state.template.roofShape = v as RoofShape;
    else if (key === 'footprint') {
      state.template.footprint = v as TemplateParams['footprint'];
      const round = v === 'round';
      $('#t-depth-wrap').hidden = round;
      $('#t-width-label').textContent = round ? 'Diameter (m)' : 'Width (m)';
      if (round && state.template.roofShape === 'gabled') {
        state.template.roofShape = 'cone';
        $<HTMLSelectElement>('#t-roof').value = 'cone';
      }
    } else if (Number(v) > 0) (state.template[key] as number) = Number(v);
    rebuild(true);
  });
}

// ---------- per-volume adjustments ----------

function applyOverride(spec: BuildingSpec): BuildingSpec {
  const ov = state.overrides.get(spec.id);
  if (!ov) return spec;
  const shape = ov.roofShape ?? spec.roofShape;
  let roofHeight = ov.roofHeight ?? (shape !== spec.roofShape ? defaultRoofHeight(spec.outer, shape, spec.roofOrientation) : spec.roofHeight);
  if (shape === 'flat') roofHeight = 0;
  const eaveHeight = ov.totalHeight !== undefined
    ? Math.max(spec.minHeight + 0.5, ov.totalHeight - roofHeight)
    : spec.eaveHeight;
  return { ...spec, roofShape: shape, roofHeight, eaveHeight };
}

function renderVolumeList(specs: BuildingSpec[]) {
  const host = $('#volume-list');
  const section = $('#step-adjust');
  section.hidden = state.mode !== 'address' || !specs.length;
  if (section.hidden) return;
  const MAX = 10;
  host.innerHTML = specs.slice(0, MAX).map((raw) => {
    const s = applyOverride(raw);
    const ov = state.overrides.get(s.id) ?? {};
    const badge = (g: boolean, overridden: boolean) => (g && !overridden ? '<span class="badge">guess</span>' : '');
    const part = s.tags?.['building:part'];
    const kind = s.tags?.['building'];
    const title = s.name ?? (part ? (part === 'yes' ? 'Main part' : part) : kind && kind !== 'yes' ? kind : 'Building');
    return `<div class="volume" data-id="${esc(s.id)}">
      <div class="volume-title">${esc(title[0].toUpperCase() + title.slice(1))} <span class="muted">${esc(s.id)}</span></div>
      <div class="grid3">
        <label>Height (m) ${badge(s.guessed.height, ov.totalHeight !== undefined)}
          <input type="number" data-field="totalHeight" min="1" step="0.5" value="${(s.eaveHeight + s.roofHeight).toFixed(1)}" /></label>
        <label>Roof ${badge(s.guessed.roofShape, ov.roofShape !== undefined)}
          <select data-field="roofShape">${roofOptions(s.roofShape)}</select></label>
        <label>Roof rise (m) ${badge(s.guessed.roofHeight, ov.roofHeight !== undefined)}
          <input type="number" data-field="roofHeight" min="0" step="0.25" value="${s.roofHeight.toFixed(1)}"${s.roofShape === 'flat' ? ' disabled' : ''} /></label>
      </div>
    </div>`;
  }).join('') + (specs.length > MAX ? `<p class="small muted">${specs.length - MAX} more parts use their mapped values.</p>` : '');

  host.querySelectorAll<HTMLElement>('.volume').forEach((row) => {
    const id = row.dataset.id!;
    row.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-field]').forEach((input) => {
      input.addEventListener('change', () => {
        const ov = { ...(state.overrides.get(id) ?? {}) };
        const field = input.dataset.field as keyof VolumeOverride;
        if (field === 'roofShape') {
          ov.roofShape = input.value as RoofShape;
          delete ov.roofHeight; // let the rise follow the new shape
        } else if (input.value !== '' && Number(input.value) >= 0) {
          ov[field] = Number(input.value);
        }
        state.overrides.set(id, ov);
        rebuild(false);
      });
    });
  });
}

// ---------- scale ----------

const scaleMode = $<HTMLSelectElement>('#scale-mode');
const scaleRange = $<HTMLInputElement>('#scale-value');
const scaleNum = $<HTMLInputElement>('#scale-value-num');

function syncScaleInputs() {
  const s = state.scale;
  const ratio = s.mode === 'ratio';
  $('#scale-value-caption').textContent = ratio ? 'Ratio 1 :' : s.mode === 'height' ? `Total height (${s.unit})` : `Longest side (${s.unit})`;
  const [min, max, step] = ratio ? [10, 500, 1] : s.unit === 'in' ? [2, 32, 0.25] : [5, 80, 0.5];
  Object.assign(scaleRange, { min, max, step });
  scaleNum.step = String(step);
  scaleRange.value = String(s.value);
  scaleNum.value = String(+s.value.toFixed(2));
  $$('#unit-toggle button').forEach((b) => b.classList.toggle('active', b.dataset.unit === s.unit));
}

scaleMode.addEventListener('change', () => {
  // Keep the current gingerbread size when switching modes.
  const real = realDims();
  const f = real ? cmPerMeter(real, state.scale) : 0;
  const next = scaleMode.value as ScaleSettings['mode'];
  state.scale.mode = next;
  if (real && f > 0) {
    const d = scaledDimensions(real, f);
    state.scale.value = next === 'ratio' ? Math.round(100 / f)
      : +fromCm(next === 'height' ? d.height : Math.max(d.width, d.depth), state.scale.unit).toFixed(2);
  }
  syncScaleInputs();
  rebuild(false);
});
for (const input of [scaleRange, scaleNum]) {
  input.addEventListener('input', () => {
    const v = Number(input.value);
    if (!(v > 0)) return;
    state.scale.value = v;
    (input === scaleRange ? scaleNum : scaleRange).value = String(v);
    rebuild(false);
  });
}
// Re-frame the camera once the user lets go of the slider.
scaleRange.addEventListener('change', () => rebuild(true));
scaleNum.addEventListener('change', () => rebuild(true));
$$('#unit-toggle button').forEach((b) =>
  b.addEventListener('click', () => {
    const unit = b.dataset.unit as LenUnit;
    if (unit === state.scale.unit) return;
    if (state.scale.mode !== 'ratio') state.scale.value = +fromCm(toCm(state.scale.value, state.scale.unit), unit).toFixed(2);
    state.scale.unit = unit;
    if (!paperTouched) {
      state.paper = unit === 'in' ? 'letter' : 'a4';
      $<HTMLSelectElement>('#paper').value = state.paper;
    }
    syncScaleInputs();
    syncPieceInputs();
    rebuild(false);
  }),
);

function realDims(): Dimensions | undefined {
  const g = state.source?.geometry;
  if (!g) return undefined;
  g.computeBoundingBox();
  const s = g.boundingBox!.getSize(new THREE.Vector3());
  return { width: s.x, depth: s.z, height: s.y };
}

function renderSize() {
  const real = realDims();
  $('#step-size').hidden = !real;
  $('#size-num').textContent = $('#step-adjust').hidden ? '2' : '3';
  if (!real) return;
  const f = cmPerMeter(real, state.scale);
  const d = scaledDimensions(real, f);
  const u = state.scale.unit;
  const row = (name: string, r: number, g: number) => `<tr><th>${name}</th><td>${formatMeters(r)}</td><td><strong>${formatLen(g, u)}</strong></td></tr>`;
  $('#dims-body').innerHTML = row('Width', real.width, d.width) + row('Depth', real.depth, d.depth) + row('Height', real.height, d.height);
  $('#ratio-line').textContent = `Scale ${ratioLabel(f)} · 1 m of building = ${formatLen(f, u)} of gingerbread`;
  const warnings = scaleWarnings(d);
  const realMax = Math.max(real.width, real.depth, real.height);
  if (state.source?.kind === 'mesh' && (realMax > 250 || realMax < 2)) {
    warnings.unshift(`This model is ${formatMeters(realMax)} across in real life, which is unusual for a building. Check "File units" above.`);
  }
  $('#warnings').innerHTML = warnings.map((w) => `<li>${esc(w)}</li>`).join('');
}

$('#download-stl').addEventListener('click', () => {
  const real = realDims();
  if (!state.source || !real) return;
  const mm = cmPerMeter(real, state.scale) * 10; // STL is conventionally millimeters
  const g = state.source.geometry.clone();
  g.scale(mm, mm, mm);
  g.rotateX(Math.PI / 2); // Y-up → Z-up for slicers / CAD
  const stl = new STLExporter().parse(new THREE.Mesh(g), { binary: true }) as DataView;
  const blob = new Blob([stl.buffer as ArrayBuffer], { type: 'model/stl' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${state.source.name.replace(/[^\w-]+/g, '_') || 'gingerbread'}_${ratioLabel(mm / 10).replace(':', '-')}.stl`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  g.dispose();
});

// ---------- pieces settings ----------

const detailInput = $<HTMLInputElement>('#detail');
const thicknessInput = $<HTMLInputElement>('#thickness');
const sheetW = $<HTMLInputElement>('#sheet-w');
const sheetH = $<HTMLInputElement>('#sheet-h');

function syncPieceInputs() {
  const u = state.scale.unit;
  detailInput.value = String(state.detail);
  $('#detail-label').textContent = `· ${detailParams(state.detail).label}`;
  $$('.unit-small').forEach((e) => (e.textContent = u === 'in' ? 'in' : 'mm'));
  $$('.unit-len').forEach((e) => (e.textContent = u));
  thicknessInput.step = u === 'in' ? '0.0625' : '0.5';
  thicknessInput.value = u === 'in' ? String(+fromCm(state.thicknessCm, 'in').toFixed(3)) : String(+(state.thicknessCm * 10).toFixed(1));
  sheetW.value = String(+fromCm(state.sheet.widthCm, u).toFixed(1));
  sheetH.value = String(+fromCm(state.sheet.heightCm, u).toFixed(1));
}

detailInput.addEventListener('input', () => {
  state.detail = Number(detailInput.value);
  syncPieceInputs();
  rebuild(false);
});
$<HTMLSelectElement>('#curve-mode').addEventListener('change', (e) => {
  state.curveMode = (e.target as HTMLSelectElement).value as CurveMode;
  state.curveOverrides.clear();
  scheduleAnalysis();
});
thicknessInput.addEventListener('change', () => {
  const v = Number(thicknessInput.value);
  if (!(v > 0)) return;
  state.thicknessCm = state.scale.unit === 'in' ? toCm(v, 'in') : v / 10;
  scheduleAnalysis();
});
for (const [input, key] of [[sheetW, 'widthCm'], [sheetH, 'heightCm']] as const) {
  input.addEventListener('change', () => {
    const v = Number(input.value);
    if (!(v > 0)) return;
    state.sheet[key] = toCm(v, state.scale.unit);
    scheduleAnalysis();
  });
}
$<HTMLInputElement>('#compensate').addEventListener('change', (e) => {
  state.compensate = (e.target as HTMLInputElement).checked;
  scheduleAnalysis();
});
$$('#view-toggle button').forEach((b) =>
  b.addEventListener('click', () => setView(b.dataset.view as typeof state.view)),
);

function setView(view: typeof state.view) {
  state.view = view;
  $$('#view-toggle button').forEach((x) => x.classList.toggle('active', x.dataset.view === view));
  renderView(false);
}

function selectPieceGroup(group: number | undefined, fromViewer = false) {
  state.selectedGroup = state.selectedGroup === group ? undefined : group;
  if (state.view === 'model' && group !== undefined) {
    state.view = 'pieces';
    $$('#view-toggle button').forEach((x) => x.classList.toggle('active', x.dataset.view === 'pieces'));
  }
  renderPiecesPanel();
  renderView(false);
  if (fromViewer && state.selectedGroup !== undefined) {
    $(`.piece-card[data-group="${state.selectedGroup}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function renderPiecesPanel() {
  const a = state.analysis;
  const section = $('#step-pieces');
  section.hidden = !a;
  $('#pieces-num').textContent = String(Number($('#size-num').textContent) + 1);
  if (!a) return;
  const u = state.scale.unit;
  $('#pieces-summary').innerHTML = summaryHtml(a, u);
  $('#curved-list').innerHTML = curvedListHtml(a);
  $('#pieces-list').innerHTML = piecesListHtml(a, u, state.selectedGroup, state.listLimit);
  $$<HTMLSelectElement>('#curved-list select').forEach((sel) =>
    sel.addEventListener('change', () => {
      state.curveOverrides.set(sel.dataset.curve!, sel.value as CurveMode);
      scheduleAnalysis();
    }),
  );
  $$('#pieces-list .piece-card').forEach((card) =>
    card.addEventListener('click', () => selectPieceGroup(Number(card.dataset.group))),
  );
  $('#pieces-more')?.addEventListener('click', () => {
    state.listLimit = 1000;
    renderPiecesPanel();
  });
}

// ---------- analysis ----------

let analysisTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleAnalysis() {
  clearTimeout(analysisTimer);
  analysisTimer = setTimeout(runAnalysis, 120);
}

function runAnalysis() {
  const src = state.source;
  const real = realDims();
  if (!src || !real) return;
  const f = cmPerMeter(real, state.scale);
  if (!(f > 0)) return;
  const prevGroup = state.selectedGroup;
  try {
    state.analysis = analyzeModel(src.geometry.attributes.position.array, {
      detail: detailParams(state.detail),
      cmPerM: f,
      curveMode: state.curveMode,
      curveOverrides: state.curveOverrides,
      thicknessCm: state.thicknessCm,
      sheet: state.sheet,
      compensate: state.compensate,
    });
  } catch (err) {
    console.error(err);
    state.analysis = undefined;
  }
  state.pieceGeoms.forEach((g) => g.dispose());
  state.pieceGeoms = (state.analysis?.pieces ?? []).map((p) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(piecePositions(state.analysis!.mesh, p.tris), 3));
    g.computeVertexNormals();
    return g;
  });
  const groups = new Set(state.analysis?.pieces.map((p) => p.shapeGroup));
  state.selectedGroup = prevGroup !== undefined && groups.has(prevGroup) ? prevGroup : undefined;
  updatePlan();
  renderPiecesPanel();
  renderView(false);
}

// ---------- instructions & templates ----------

let paperTouched = false;
$<HTMLSelectElement>('#paper').addEventListener('change', (e) => {
  paperTouched = true;
  state.paper = (e.target as HTMLSelectElement).value as keyof typeof PAPER;
  state.docKey = '';
  renderPlanPanel();
  if (state.view === 'instructions') renderView(false);
});

function updatePlan() {
  const a = state.analysis;
  state.plan = a ? buildPlan(a) : undefined;
  state.estimate = a ? estimate(a) : undefined;
  state.sheets = a && state.plan ? bakingSheets(a, state.plan, state.sheet) : undefined;
  state.docKey = '';
  clearCutters();
  if (state.plan) state.assemblyStep = Math.max(0, Math.min(state.assemblyStep, state.plan.steps.length - 1));
  renderPlanPanel();
}

function projectTitle(): string {
  return state.source?.name || 'Gingerbread house';
}

function templates() {
  return buildTemplates(state.analysis!, state.plan!, { unit: state.scale.unit, paper: state.paper, title: projectTitle() });
}

let templateCache: { key: string; pages: number; tiled: string[] } | undefined;
function templateInfo() {
  const key = `${state.docKey}:${state.paper}:${state.scale.unit}`;
  if (!templateCache || templateCache.key !== key || !state.docKey) {
    const t = templates();
    if (!state.docKey) state.docKey = String(Date.now());
    templateCache = { key: `${state.docKey}:${state.paper}:${state.scale.unit}`, pages: t.pages.length, tiled: t.tiledPieces };
  }
  return templateCache;
}

function renderPlanPanel() {
  const a = state.analysis, e = state.estimate, plan = state.plan;
  const section = $('#step-plan');
  section.hidden = !a || !plan || !plan.order.length;
  $('#plan-num').textContent = String(Number($('#pieces-num').textContent) + 1);
  renderCuttersPanel();
  if (section.hidden || !a || !e || !plan) return;
  const info = templateInfo();
  const unit = state.scale.unit;
  const weight = unit === 'in' ? `${(e.doughGrams / 453.6).toFixed(1)} lb` : `${(e.doughGrams / 1000).toFixed(2)} kg`;
  const loads = state.sheets?.sheets.length ?? 0;
  const items = [
    `<strong>${weight}</strong> of dough (${fraction(e.doughBatches)} batch${e.doughBatches > 1 ? 'es' : ''}) and <strong>${fraction(e.icingBatches)}</strong> batch${e.icingBatches > 1 ? 'es' : ''} of royal icing`,
    `<strong>${info.pages}</strong> template page${info.pages === 1 ? '' : 's'} (${PAPER[state.paper].label})${info.tiled.length ? `; ${info.tiled.join(', ')} span${info.tiled.length === 1 ? 's' : ''} several pages` : ''}`,
    `<strong>${loads}</strong> baking sheet load${loads === 1 ? '' : 's'}, ${e.bakeMinutes[0]}–${e.bakeMinutes[1]} min at ${unit === 'in' ? `${e.bakeTempF} °F` : `${e.bakeTempC} °C`}`,
    `<strong>${plan.steps.length}</strong> assembly steps`,
  ];
  $('#plan-summary').innerHTML = `<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul>`;
}

function fileBase(): string {
  return projectTitle().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'gingerbread';
}

function saveBlob(name: string, blob: Blob) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}

$('#dl-pdf').addEventListener('click', () => {
  if (!state.analysis || !state.plan) return;
  const bytes = pagesToPdf(templates().pages, `${projectTitle()} - gingerbread templates`);
  saveBlob(`${fileBase()}_templates_${state.paper}.pdf`, new Blob([bytes as BlobPart], { type: 'application/pdf' }));
});
$('#dl-svg').addEventListener('click', () => {
  if (!state.analysis || !state.plan) return;
  saveBlob(`${fileBase()}_templates_1-1.svg`, new Blob([pageToSvg(templates().sheet)], { type: 'image/svg+xml' }));
});
$('#open-instructions').addEventListener('click', () => setView('instructions'));
$('#asm-prev').addEventListener('click', () => stepAssembly(-1));
$('#asm-next').addEventListener('click', () => stepAssembly(1));
document.addEventListener('keydown', (e) => {
  if (state.view !== 'assembly' || (e.target as HTMLElement).closest('input, select, textarea')) return;
  if (e.key === 'ArrowRight') stepAssembly(1);
  if (e.key === 'ArrowLeft') stepAssembly(-1);
});

function stepAssembly(d: number) {
  if (!state.plan) return;
  state.assemblyStep = Math.max(0, Math.min(state.plan.steps.length - 1, state.assemblyStep + d));
  renderView(false);
}

/** Pieces visible after a given step, and the ones added in it. */
function assemblyState(step: number): { shown: Set<number>; current: Set<number> } {
  const plan = state.plan!;
  const shown = new Set<number>();
  for (let i = 0; i <= step; i++) plan.steps[i].add.forEach((x) => shown.add(x));
  return { shown, current: new Set(plan.steps[step].add) };
}

function pieceItems(filter?: (i: number) => boolean, highlight?: (i: number) => boolean): ViewerItem[] {
  const a = state.analysis!;
  const items: ViewerItem[] = [];
  a.pieces.forEach((p, i) => {
    if (filter && !filter(i)) return;
    items.push({
      id: p.id, geometry: state.pieceGeoms[i], selected: true, pickable: true,
      color: pieceColor(p, i), highlight: highlight ? highlight(i) : state.selectedGroup === p.shapeGroup,
    });
  });
  return items;
}

function modelBoxCm(): THREE.Box3 {
  const real = realDims()!;
  const f = cmPerMeter(real, state.scale);
  const bb = state.source!.geometry.boundingBox!.clone();
  bb.min.multiplyScalar(f);
  bb.max.multiplyScalar(f);
  return bb;
}

function renderInstructions() {
  const host = $('#doc-view');
  const a = state.analysis, plan = state.plan, e = state.estimate, sheets = state.sheets;
  const real = realDims();
  if (!a || !plan || !e || !sheets || !real) {
    host.innerHTML = '<p class="doc-empty">Working out the pieces…</p>';
    delete host.dataset.key;
    return;
  }
  const info = templateInfo(); // also makes sure docKey is set
  const key = `${state.docKey}|${state.scale.unit}|${state.paper}`;
  if (host.dataset.key === key) return;
  const f = cmPerMeter(real, state.scale);
  host.innerHTML = instructionsHtml({
    title: projectTitle(),
    analysis: a, plan, estimate: e, sheets,
    sheetSize: state.sheet,
    unit: state.scale.unit,
    size: scaledDimensions(real, f),
    ratio: ratioLabel(f),
    templatePages: info.pages,
    paperLabel: PAPER[state.paper].label,
    attribution: state.source?.attribution ? 'Building data © OpenStreetMap contributors (ODbL).' : undefined,
  });
  host.dataset.key = key;
  host.scrollTop = 0;
  host.querySelector('[data-action="print"]')?.addEventListener('click', () => window.print());
  // Pictures of each assembly step, rendered with the 3D viewer.
  requestAnimationFrame(() => {
    if (state.view !== 'instructions' || host.dataset.key !== key) return;
    const v = getViewer();
    const box = modelBoxCm();
    host.querySelectorAll<HTMLImageElement>('img.step-img').forEach((img) => {
      const k = Number(img.dataset.step);
      if (!plan.steps[k]) return;
      const { shown, current } = assemblyState(k);
      const url = v.snapshot(pieceItems((i) => shown.has(i), (i) => current.has(i)), f, state.scale.unit, box);
      if (url) img.src = url;
    });
    v.setScene(state.modelItems, f, state.scale.unit, state.fitKey);
  });
}

// ---------- cookie cutters ----------

function cutterOptions(): CutterOptions {
  const c = state.cutter;
  return { wallMm: c.wallMm, heightMm: c.heightMm ?? defaultHeightMm(state.thicknessCm), handle: c.handle, bed: c.bed };
}

function clearCutters() {
  state.cutters = undefined;
  state.cutterGeoms.forEach((g) => g.dispose());
  state.cutterGeoms.clear();
}

/** Build the cutters for the current plan (cached until something changes). */
function cutters(): Cutter[] {
  const a = state.analysis, plan = state.plan;
  if (!a || !plan) return [];
  if (state.cutters) return state.cutters;
  const specs = pieceCutterSpecs(a, plan);
  if (state.cutter.openings) specs.push(...openingCutterSpecs(a.cmPerM));
  const opts = cutterOptions();
  const out: Cutter[] = [];
  for (const spec of specs) {
    try {
      out.push(buildCutter(spec, opts));
    } catch (err) {
      console.warn(err);
    }
  }
  state.cutters = out;
  return out;
}

function cutterOptionsChanged() {
  clearCutters();
  renderCuttersPanel();
  if (state.view === 'cutters') renderView(false);
}

function renderCuttersPanel() {
  const section = $('#step-cutters');
  section.hidden = $('#step-plan').hidden;
  $('#cutters-num').textContent = String(Number($('#plan-num').textContent) + 1);
  $<HTMLInputElement>('#cut-height').placeholder = `auto (${defaultHeightMm(state.thicknessCm)})`;
  if (section.hidden) return;
  const list = cutters();
  $('#cutters-summary').innerHTML = cuttersSummaryHtml(list);
  $('#cutters-list').innerHTML = cuttersListHtml(list, state.scale.unit, state.selectedCutter);
  $$('#cutters-list .cutter-card').forEach((card) =>
    card.addEventListener('click', () => selectCutter(card.dataset.cutter!)),
  );
  $$<HTMLButtonElement>('#cutters-list [data-dl]').forEach((b) =>
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const c = cutters().find((x) => x.spec.key === b.dataset.dl);
      if (c) saveBlob(`${fileBase()}_${cutterFileName(c)}`, new Blob([stlBinary(c.triangles) as BlobPart], { type: 'model/stl' }));
    }),
  );
}

function selectCutter(key: string, fromViewer = false) {
  state.selectedCutter = state.selectedCutter === key ? undefined : key;
  if (!fromViewer && state.view !== 'cutters') {
    setView('cutters');
    renderCuttersPanel();
    return;
  }
  renderCuttersPanel();
  renderView(false);
  if (fromViewer && state.selectedCutter) {
    $(`.cutter-card[data-cutter="${CSS.escape(state.selectedCutter)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

/**
 * The cutters laid out side by side, the way they're used: rim on top,
 * blade down. Print coordinates are mm, Z up, mirrored; the viewer wants
 * meters (it scales by cm per meter), Y up.
 */
function cutterItems(): ViewerItem[] {
  const list = cutters();
  const real = realDims();
  if (!list.length || !real) return [];
  const f = cmPerMeter(real, state.scale);
  const toM = 1 / (10 * f);
  const gap = 12;
  const area = list.reduce((s, c) => s + (c.sizeMm[0] + gap) * (c.sizeMm[1] + gap), 0);
  const rowW = Math.max(...list.map((c) => c.sizeMm[0]), Math.sqrt(area) * 1.4);
  const packed = packShelves(list.map((c, id) => ({ id, w: c.sizeMm[0], h: c.sizeMm[1], canRotate: false })), rowW, 1e7, gap);
  const totalW = Math.max(...packed.placed.map((p) => p.x + p.w));
  const totalD = Math.max(...packed.placed.map((p) => p.y + p.h));
  return packed.placed.map((pl) => {
    const c = list[pl.id];
    let g = state.cutterGeoms.get(c.spec.key);
    if (!g) {
      const t = c.triangles;
      const pos = new Float32Array(t.length);
      const H = c.sizeMm[2];
      for (let i = 0; i < t.length; i += 3) {
        // Turned over: (x, y, z) -> (x, H - z, y) in three.js axes.
        pos[i] = t[i] * toM;
        pos[i + 1] = (H - t[i + 2]) * toM;
        pos[i + 2] = t[i + 1] * toM;
      }
      g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.computeVertexNormals();
      state.cutterGeoms.set(c.spec.key, g);
    }
    const ox = (pl.x + pl.w / 2 - totalW / 2) * toM;
    const oz = (pl.y + pl.h / 2 - totalD / 2) * toM;
    return {
      id: `cutter-${c.spec.key}`, geometry: g, selected: true, pickable: true,
      color: c.spec.kind === 'opening' ? OPENING_COLOR : CUTTER_COLOR,
      highlight: state.selectedCutter === c.spec.key,
      offset: [ox, 0, oz] as [number, number, number],
    };
  });
}

$<HTMLInputElement>('#cut-wall').addEventListener('change', (e) => {
  const v = Number((e.target as HTMLInputElement).value);
  if (!(v > 0)) return;
  state.cutter.wallMm = v;
  cutterOptionsChanged();
});
$<HTMLInputElement>('#cut-height').addEventListener('change', (e) => {
  const raw = (e.target as HTMLInputElement).value.trim();
  const v = Number(raw);
  state.cutter.heightMm = raw && v > 0 ? v : undefined;
  cutterOptionsChanged();
});
$<HTMLSelectElement>('#cut-handle').addEventListener('change', (e) => {
  state.cutter.handle = (e.target as HTMLSelectElement).value as HandleStyle;
  cutterOptionsChanged();
});
for (const [id, key] of [['#bed-w', 'widthMm'], ['#bed-d', 'depthMm']] as const) {
  $<HTMLInputElement>(id).addEventListener('change', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (!(v > 0)) return;
    state.cutter.bed[key] = v;
    cutterOptionsChanged();
  });
}
$<HTMLInputElement>('#cut-openings').addEventListener('change', (e) => {
  state.cutter.openings = (e.target as HTMLInputElement).checked;
  cutterOptionsChanged();
});
$('#dl-cutters').addEventListener('click', () => {
  const list = cutters();
  if (!list.length) return;
  const opts = cutterOptions();
  const files = list.map((c) => ({ name: cutterFileName(c), data: stlBinary(c.triangles, `Gingerbread Maker cutter ${c.spec.label}`) }));
  files.push({
    name: 'README.txt',
    data: new TextEncoder().encode(cuttersReadme(list, { ...opts, title: projectTitle(), unit: state.scale.unit, doughCm: state.thicknessCm })),
  });
  saveBlob(`${fileBase()}_cookie_cutters.zip`, new Blob([zipFiles(files) as BlobPart], { type: 'application/zip' }));
});

// ---------- rebuild pipeline ----------

/** Footprint-based sources get simplified for the detail level before meshing. */
function footprintSource(name: string, specs: BuildingSpec[], kind: 'osm' | 'template') {
  const d = detailParams(state.detail);
  const rough = sourceFromBuildings(name, specs, kind);
  rough.geometry.computeBoundingBox();
  const size = rough.geometry.boundingBox!.getSize(new THREE.Vector3());
  rough.geometry.dispose();
  const f = cmPerMeter({ width: size.x, depth: size.z, height: size.y }, state.scale);
  const simplified = simplifySpecs(specs, gbMmToRealM(d.minFeatureMm, f));
  return { source: sourceFromBuildings(name, simplified, kind, { curveSegments: d.curveSegments }), simplified };
}

function rebuild(refit: boolean) {
  const items: ViewerItem[] = [];
  let source: SourceModel | undefined;
  const curve = { curveSegments: detailParams(state.detail).curveSegments };

  if (state.mode === 'address' && state.groups.length && state.selected.size) {
    const selectedSpecs = state.groups.filter((g) => state.selected.has(g.id)).flatMap(groupVolumes).map(applyOverride);
    const name = state.groups.find((g) => state.selected.has(g.id))!.label;
    const built = footprintSource(name, selectedSpecs, 'osm');
    source = built.source;
    const o = centeringOffset(built.simplified);
    const radius = Number($<HTMLSelectElement>('#radius').value);
    for (const g of state.groups) {
      if (g.distance > radius) continue;
      const selected = state.selected.has(g.id);
      const vols = groupVolumes(g).map(applyOverride);
      const specs = selected ? built.simplified.filter((s) => vols.some((v) => v.id === s.id)) : vols;
      items.push({ id: g.id, geometry: buildBuildingsGeometry(shiftSpecs(specs, o.dx, o.dy, o.dz), curve), selected });
    }
    renderVolumeList(selectedSpecs);
  } else {
    renderVolumeList([]);
    if (state.mode === 'file' && state.file) {
      source = sourceFromFile(state.file);
      source.geometry.computeBoundingBox();
      const size = source.geometry.boundingBox!.getSize(new THREE.Vector3());
      const f = cmPerMeter({ width: size.x, depth: size.z, height: size.y }, state.scale);
      const cell = gbMmToRealM(detailParams(state.detail).minFeatureMm, f) * 0.5;
      const simpler = clusterSimplify(source.geometry, cell);
      if (simpler !== source.geometry && simpler.attributes.position.count > 0) {
        source.geometry.dispose();
        source = { ...source, geometry: simpler };
      }
    } else if (state.mode === 'template') {
      source = footprintSource(state.template.footprint === 'round' ? 'Round tower' : 'Simple house', [templateSpec(state.template)], 'template').source;
    }
    if (source) items.push({ id: 'model', geometry: source.geometry, selected: true });
  }

  state.source?.geometry.dispose();
  state.source = source;
  state.modelItems = items;
  renderBuildingList();
  renderSize();
  $('#attribution').innerHTML = source?.attribution
    ? 'Building data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> (ODbL). Geocoding by Nominatim.'
    : '';

  $('#empty-state').hidden = !!source;
  $('#stage-hint').hidden = !source;
  $('#view-toggle').hidden = !source;
  if (!source) {
    state.analysis = undefined;
    updatePlan();
    renderPiecesPanel();
    $('#doc-view').hidden = true;
    $('#assembly-bar').hidden = true;
    viewer?.clear();
    return;
  }
  if (refit) {
    state.fitKey = `${state.mode}:${Date.now()}`;
    state.analysis = undefined; // don't show the previous model's pieces
    state.assemblyStep = 0;
    updatePlan();
  }
  renderView(false);
  scheduleAnalysis();
}

function renderView(refit: boolean) {
  const real = realDims();
  if (!state.source || !real) return;
  if (refit) state.fitKey = `${state.mode}:${Date.now()}`;
  const f = cmPerMeter(real, state.scale);
  const a = state.analysis;
  const ready = !!a && a.pieces.length === state.pieceGeoms.length;
  $('#doc-view').hidden = state.view !== 'instructions';
  $('#assembly-bar').hidden = state.view !== 'assembly' || !ready || !state.plan;
  $('#stage-hint').hidden = state.view === 'instructions' || state.view === 'assembly';
  $('#stage-hint').textContent = state.view === 'cutters'
    ? 'Cutters the way you use them (rim on top) · click one to find it in the list'
    : 'Drag to orbit · scroll to zoom · right-drag to pan · click a piece';
  if (state.view === 'instructions') {
    renderInstructions();
    return;
  }
  if (state.view === 'model' || !ready) {
    getViewer().setScene(state.modelItems, f, state.scale.unit, state.fitKey);
    return;
  }
  if (state.view === 'cutters') {
    const items = cutterItems();
    if (items.length) getViewer().setScene(items, f, state.scale.unit, `${state.fitKey}:cutters`, { showDims: false });
    else getViewer().setScene(state.modelItems, f, state.scale.unit, state.fitKey);
    return;
  }
  if (state.view === 'assembly' && state.plan) {
    const plan = state.plan;
    const k = Math.min(state.assemblyStep, plan.steps.length - 1);
    const step = plan.steps[k];
    const { shown, current } = assemblyState(k);
    $('#asm-count').textContent = `Step ${k + 1} of ${plan.steps.length}`;
    $('#asm-title').textContent = step.title;
    $('#asm-text').textContent = step.text.join(' ');
    $<HTMLButtonElement>('#asm-prev').disabled = k === 0;
    $<HTMLButtonElement>('#asm-next').disabled = k === plan.steps.length - 1;
    const items = pieceItems((i) => shown.has(i), (i) => current.has(i));
    if (items.length) getViewer().setScene(items, f, state.scale.unit, state.fitKey, { showDims: false });
    else getViewer().setScene(state.modelItems, f, state.scale.unit, state.fitKey);
    return;
  }
  if (!a) return;
  const bb = state.source.geometry.boundingBox!; // computed by realDims()
  const center = bb.getCenter(new THREE.Vector3());
  const spread = state.view === 'exploded' ? bb.getSize(new THREE.Vector3()).length() * 0.18 : 0;
  const items: ViewerItem[] = a.pieces.map((p, i) => {
    const dir = explodeDirection(p, [center.x, center.y, center.z]);
    return {
      id: p.id,
      geometry: state.pieceGeoms[i],
      selected: true,
      pickable: true,
      color: pieceColor(p, i),
      highlight: state.selectedGroup === p.shapeGroup,
      offset: spread ? [dir[0] * spread, dir[1] * spread, dir[2] * spread] : undefined,
    };
  });
  getViewer().setScene(items, f, state.scale.unit, state.fitKey, { showDims: state.view !== 'exploded' });
}

syncScaleInputs();
syncPieceInputs();
rebuild(true);

// Handy for automated checks and debugging from the console.
(window as unknown as { gingerbread: unknown }).gingerbread = { state, rebuild, runAnalysis };