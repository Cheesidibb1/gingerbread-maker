import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { formatLen, type LenUnit } from '../model/scale';

export interface ViewerItem {
  id: string;
  /** Real-world meters, Y-up. */
  geometry: THREE.BufferGeometry;
  selected: boolean;
  /** Custom color (pieces view). */
  color?: number;
  /** Drawn with a glow (the piece picked in the list). */
  highlight?: boolean;
  /** Displacement in meters (exploded view). */
  offset?: [number, number, number];
  /** Always clickable, even when it's the only item. */
  pickable?: boolean;
}

/**
 * 3D preview. Scene units are centimeters of gingerbread, so the grid and
 * dimension labels show the size of the finished house.
 */
export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  private readonly labels: CSS2DRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100000);
  private readonly controls: OrbitControls;
  private readonly root = new THREE.Group();
  private readonly overlay = new THREE.Group();
  private grid?: THREE.Group;
  private pickables: THREE.Mesh[] = [];
  private lastFitKey = '';
  private readonly raycaster = new THREE.Raycaster();

  private readonly solidMat = new THREE.MeshStandardMaterial({
    color: 0xb86b32, roughness: 0.85, metalness: 0, flatShading: true,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  private readonly ghostMat = new THREE.MeshStandardMaterial({
    color: 0x9aa3ad, roughness: 1, transparent: true, opacity: 0.35, depthWrite: false, flatShading: true,
  });
  private readonly ghostHoverMat = new THREE.MeshStandardMaterial({
    color: 0xd9a066, roughness: 1, transparent: true, opacity: 0.6, depthWrite: false, flatShading: true,
  });
  private readonly edgeMat = new THREE.LineBasicMaterial({ color: 0xfff8ee });
  private readonly colorMats = new Map<string, THREE.MeshStandardMaterial>();

  private colorMat(color: number, highlight: boolean): THREE.MeshStandardMaterial {
    const key = `${color}:${highlight}`;
    let m = this.colorMats.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({
        color, roughness: 0.85, flatShading: true, side: THREE.DoubleSide,
        emissive: highlight ? 0xffc04d : 0x000000, emissiveIntensity: highlight ? 0.55 : 0,
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      });
      this.colorMats.set(key, m);
    }
    return m;
  }

  onPick?: (id: string) => void;

  constructor(private readonly host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = 'viewer-labels';
    host.appendChild(this.labels.domElement);

    this.scene.background = null;
    this.scene.add(new THREE.HemisphereLight(0xfff4e6, 0x8a6f58, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(0.6, 1, 0.4);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffe6cc, 0.5);
    fill.position.set(-0.7, 0.4, -0.8);
    this.scene.add(fill);
    this.scene.add(this.root, this.overlay);

    this.camera.position.set(40, 30, 50);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.bindPicking();
    this.renderer.setAnimationLoop(() => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.labels.render(this.scene, this.camera);
    });
  }

  private resize() {
    const w = this.host.clientWidth || 1;
    const h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private bindPicking() {
    const el = this.renderer.domElement;
    let down: { x: number; y: number } | null = null;
    let hovered: THREE.Mesh | null = null;
    const hit = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      this.raycaster.setFromCamera(ndc, this.camera);
      return this.raycaster.intersectObjects(this.pickables, false)[0]?.object as THREE.Mesh | undefined;
    };
    el.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    el.addEventListener('pointermove', (e) => {
      if (!this.onPick || !this.pickables.length) return;
      const m = hit(e) ?? null;
      if (hovered && hovered !== m && !hovered.userData.selected) hovered.material = this.ghostMat;
      hovered = m;
      if (m && !m.userData.selected) m.material = this.ghostHoverMat;
      el.style.cursor = m ? 'pointer' : '';
    });
    el.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      const m = hit(e);
      if (m && this.onPick) this.onPick(m.userData.id as string);
    });
  }

  /**
   * Show the model (and unselected neighbors as ghosts) at gingerbread scale.
   * @param cmPerM scale factor, centimeters of gingerbread per real meter
   */
  setScene(items: ViewerItem[], cmPerM: number, unit: LenUnit, fitKey: string, opts: { showDims?: boolean } = {}) {
    for (const c of [...this.root.children, ...this.overlay.children]) {
      c.removeFromParent();
      c.traverse((o) => {
        if ((o as THREE.Mesh).isMesh || (o as THREE.LineSegments).isLineSegments) {
          const geo = (o as THREE.Mesh).geometry;
          if (geo && !items.some((i) => i.geometry === geo)) geo.dispose();
        }
        if (o instanceof CSS2DObject) o.element.remove();
      });
    }
    this.pickables = [];
    this.root.scale.setScalar(cmPerM);

    const selectedBox = new THREE.Box3();
    for (const item of items) {
      const mat = item.color !== undefined ? this.colorMat(item.color, !!item.highlight) : item.selected ? this.solidMat : this.ghostMat;
      const mesh = new THREE.Mesh(item.geometry, mat);
      mesh.userData = { id: item.id, selected: item.selected };
      mesh.renderOrder = item.selected ? 0 : 1;
      if (item.offset) mesh.position.set(...item.offset);
      this.root.add(mesh);
      if (items.length > 1 || item.pickable) this.pickables.push(mesh);
      if (item.selected) {
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(item.geometry, 25), this.edgeMat);
        if (item.offset) edges.position.set(...item.offset);
        this.root.add(edges);
        item.geometry.computeBoundingBox();
        const bb = item.geometry.boundingBox!.clone();
        if (item.offset) bb.translate(new THREE.Vector3(...item.offset));
        selectedBox.union(bb);
      }
    }
    if (selectedBox.isEmpty()) return;
    const box = selectedBox.clone();
    box.min.multiplyScalar(cmPerM);
    box.max.multiplyScalar(cmPerM);
    this.updateGrid(box, unit);
    if (opts.showDims !== false) this.addDimensions(box, unit);
    if (fitKey !== this.lastFitKey) {
      this.lastFitKey = fitKey;
      this.fit(box);
    }
  }

  private updateGrid(box: THREE.Box3, unit: LenUnit) {
    if (this.grid) {
      this.grid.removeFromParent();
      this.grid.traverse((o) => (o as THREE.LineSegments).geometry?.dispose());
    }
    // Minor cells are 1 cm / 1 in; major lines every 10 cm / 6 in.
    const step = unit === 'in' ? 2.54 : 1;
    const majorEvery = unit === 'in' ? 6 : 10;
    const extent = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) * 1.6;
    const majors = Math.max(2, Math.ceil(extent / (step * majorEvery) / 2) * 2);
    const size = majors * majorEvery * step;
    const minorCells = majors * majorEvery;
    this.grid = new THREE.Group();
    if (minorCells <= 600) {
      const minor = new THREE.GridHelper(size, minorCells, 0xd8c6b0, 0xd8c6b0);
      Object.assign(minor.material, { transparent: true, opacity: 0.35, depthWrite: false });
      this.grid.add(minor);
    }
    const major = new THREE.GridHelper(size, majors, 0xa8865f, 0xa8865f);
    Object.assign(major.material, { transparent: true, opacity: 0.6, depthWrite: false });
    major.position.y = 0.001;
    this.grid.add(major);
    this.grid.position.y = -0.02;
    this.scene.add(this.grid);
  }

  private addDimensions(box: THREE.Box3, unit: LenUnit) {
    const { min, max } = box;
    const pad = Math.max(max.x - min.x, max.z - min.z) * 0.06;
    const line = (a: THREE.Vector3, b: THREE.Vector3, text: string) => {
      const g = new THREE.BufferGeometry().setFromPoints([a, b]);
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x5b3a1e, depthTest: false }));
      l.renderOrder = 10;
      this.overlay.add(l);
      const div = document.createElement('div');
      div.className = 'dim-label';
      div.textContent = text;
      const label = new CSS2DObject(div);
      label.position.copy(a).add(b).multiplyScalar(0.5);
      this.overlay.add(label);
    };
    const z = max.z + pad;
    line(new THREE.Vector3(min.x, 0, z), new THREE.Vector3(max.x, 0, z), formatLen(max.x - min.x, unit));
    const x = max.x + pad;
    line(new THREE.Vector3(x, 0, min.z), new THREE.Vector3(x, 0, max.z), formatLen(max.z - min.z, unit));
    line(new THREE.Vector3(x, min.y, z), new THREE.Vector3(x, max.y, z), formatLen(max.y - min.y, unit));
  }

  fit(box: THREE.Box3) {
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getSize(new THREE.Vector3()).length() / 2 || 10;
    const dist = radius / Math.sin((this.camera.fov * Math.PI) / 360) * 1.15;
    const dir = new THREE.Vector3(0.75, 0.55, 1).normalize();
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.near = dist / 100;
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
  }

  /**
   * Render a still of the given items, framed on `box` (scene cm), and return
   * it as a JPEG data URL. The camera is put back afterwards; the caller
   * should restore its own scene with setScene().
   */
  snapshot(items: ViewerItem[], cmPerM: number, unit: LenUnit, box: THREE.Box3, w = 480, h = 320): string {
    const pos = this.camera.position.clone();
    const target = this.controls.target.clone();
    const near = this.camera.near, far = this.camera.far;
    this.setScene(items, cmPerM, unit, this.lastFitKey, { showDims: false });
    this.fit(box);
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    if (!src.width || !src.height) return '';
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#f3ebe0';
    ctx.fillRect(0, 0, w, h);
    const s = Math.min(w / src.width, h / src.height);
    const dw = src.width * s, dh = src.height * s;
    ctx.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh);
    this.camera.position.copy(pos);
    this.camera.near = near;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(target);
    this.controls.update();
    return c.toDataURL('image/jpeg', 0.85);
  }

  clear() {
    this.setScene([], 1, 'cm', '');
    if (this.grid) this.grid.visible = false;
  }
}
