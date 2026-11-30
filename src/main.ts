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
    viewer.onPick = (id) => toggleGroup(id);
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
  rebuild(false);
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
];
for (const [sel, key] of templateInputs) {
  $(sel).addEventListener('input', (e) => {
    const v = (e.target as HTMLInputElement).value;
    if (key === 'roofShape') state.template.roofShape = v as RoofShape;
    else if (Number(v) > 0) (state.template[key] as number) = Number(v);
    rebuild(false);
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
    syncScaleInputs();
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

// ---------- rebuild pipeline ----------

function rebuild(refit: boolean) {
  const items: ViewerItem[] = [];
  let source: SourceModel | undefined;

  if (state.mode === 'address' && state.groups.length && state.selected.size) {
    const selectedSpecs = state.groups.filter((g) => state.selected.has(g.id)).flatMap(groupVolumes).map(applyOverride);
    const name = state.groups.find((g) => state.selected.has(g.id))!.label;
    source = sourceFromBuildings(name, selectedSpecs, 'osm');
    const o = centeringOffset(selectedSpecs);
    const radius = Number($<HTMLSelectElement>('#radius').value);
    for (const g of state.groups) {
      if (g.distance > radius) continue;
      const specs = shiftSpecs(groupVolumes(g).map(applyOverride), o.dx, o.dy, o.dz);
      items.push({ id: g.id, geometry: buildBuildingsGeometry(specs), selected: state.selected.has(g.id) });
    }
    renderVolumeList(selectedSpecs);
  } else {
    renderVolumeList([]);
    if (state.mode === 'file' && state.file) {
      source = sourceFromFile(state.file);
    } else if (state.mode === 'template') {
      source = sourceFromBuildings('Simple house', [templateSpec(state.template)], 'template');
    }
    if (source) items.push({ id: 'model', geometry: source.geometry, selected: true });
  }

  state.source?.geometry.dispose();
  state.source = source;
  renderBuildingList();
  renderSize();
  $('#attribution').innerHTML = source?.attribution
    ? 'Building data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> (ODbL). Geocoding by Nominatim.'
    : '';

  $('#empty-state').hidden = !!source;
  $('#stage-hint').hidden = !source;
  if (!source) {
    viewer?.clear();
    return;
  }
  const real = realDims()!;
  if (refit) state.fitKey = `${state.mode}:${Date.now()}`;
  getViewer().setScene(items, cmPerMeter(real, state.scale), state.scale.unit, state.fitKey);
}

syncScaleInputs();
rebuild(true);

// Handy for automated checks and debugging from the console.
(window as unknown as { gingerbread: unknown }).gingerbread = { state, rebuild };
