import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { Manifold } from 'manifold-3d';
import { manifoldPositions } from '../../core/stl';
import { viewMesh } from '../../core/viewMesh';
import { takeViewMesh } from '../mesh-client';
import { FEATURE_PAINT_COLORS, SUPPORT_PAINT_COLORS } from '../../core/paint';
import { SHAPE_DIMS, type ShapeKind } from '../scene';
import type { Vec3 } from '../../core/types';
import type { GizmoMode, PendingXform, SceneObject, SculptPointer, SelectMode, TransformUpdate } from '../store-types';
import { syncOverlays } from './overlays';
import { buildPreview, applyPreviewRange } from './preview';
import {
  aimRay,
  directPickAt,
  edgesInRect,
  facesInRect,
  layFlatPick,
  paintPick,
  pointerPoint,
  selectObjectsInRect,
  selectPick,
  type MeshLookup,
  type ScreenRect,
} from './picking';
import { disposeChildren } from './dispose';
import { fitCamera } from './focus';
import { applyDragSpeed, type DragStart } from './drag-speed';
import type { ViewportCallbacks, ViewportState } from './types';

const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

/** Arrow keys: x goes right (+) or left (-); y goes up (+) or down (-) on the screen. */
const ARROW_KEYS: Record<string, [x: number, y: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};

function geometryFromManifold(m: Manifold): THREE.BufferGeometry {
  const { positions, normals } = takeViewMesh(m) ?? viewMesh(manifoldPositions(m));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geometry;
}

function shapeGeometry(kind: ShapeKind): THREE.BufferGeometry {
  const d = SHAPE_DIMS[kind];
  switch (kind) {
    case 'box':
      return new THREE.BoxGeometry(d[0], d[1], d[2]);
    case 'cylinder':
      return new THREE.CylinderGeometry(d[0] / 2, d[0] / 2, d[2], 48).rotateX(Math.PI / 2);
    case 'sphere':
      return new THREE.SphereGeometry(d[0] / 2, 32, 20);
    case 'cone':
      return new THREE.CylinderGeometry(0.05, d[0] / 2, d[2], 48).rotateX(Math.PI / 2);
  }
}

/** The colors of the empty view and the print bed. */
const VIEW_COLORS = {
  dark: { background: '#101319', bed: '#1a2030', minor: '#2a3345', major: '#3c4c69', border: '#6b83ad' },
  light: { background: '#dfe5ee', bed: '#f4f6fa', minor: '#d3dae5', major: '#aab7ca', border: '#5f7596' },
};

const OP_COLORS: Record<string, string> = {
  add: '#4ade80',
  subtract: '#f87171',
  intersect: '#60a5fa',
  blocker: '#94a3b8',
};

const sameVec = (a: readonly number[], b: readonly number[], eps = 1e-6) =>
  Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps && Math.abs(a[2] - b[2]) < eps;

interface MeshEntry {
  mesh: THREE.Mesh;
  manifold: Manifold;
  material: THREE.MeshStandardMaterial;
  paint?: SceneObject['paint'];
  supportPaint?: SceneObject['supportPaint'];
  seamPaint?: Float32Array;
  fuzzyPaint?: Float32Array;
  paintMeshes: THREE.Mesh[];
}

export class Viewport3D {
  private container: HTMLElement;
  private callbacks: ViewportCallbacks;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private orbit: OrbitControls;
  private gizmo: TransformControls;
  private plateGroup = new THREE.Group();
  private objectsGroup = new THREE.Group();
  private previewGroup = new THREE.Group();
  private overlayGroup = new THREE.Group();
  private dirLight: THREE.DirectionalLight;
  private meshes = new Map<string, MeshEntry>();
  private selectionBox: THREE.Box3Helper;
  private groupDrag: {
    primaryId: string;
    primaryPos: THREE.Vector3;
    primaryQuat: THREE.Quaternion;
    mode: GizmoMode;
    items: Map<string, { pos: THREE.Vector3; quat: THREE.Quaternion }>;
  } | null = null;
  private groupDragIds = new Set<string>();
  /** Sculpt stroke in progress: ray hits and the drag plane for Grab. */
  private sculpting = false;
  private sculptStart: { point: THREE.Vector3; normal: THREE.Vector3; plane: THREE.Plane; last: THREE.Vector3 } | null = null;
  /** Ring on the model that shows the brush radius while sculpt is on. */
  private sculptRing: THREE.LineLoop;
  private operandMesh: THREE.Mesh | null = null;
  private operandShape: ShapeKind | null = null;
  private operandMat: THREE.MeshStandardMaterial | null = null;
  private cutGroup: THREE.Group | null = null;
  private attached: THREE.Object3D | null = null;
  private attachedKind: 'object' | 'operand' | 'cut' | null = null;
  private dragging = false;
  /** Transform of the attached object when the drag started, and the drag speed for that drag. */
  private dragStart: (DragStart & { speed: number }) | null = null;
  private painting = false;
  private paintStroke = 0;
  private lastPaintKey = '';
  private bedX = 0;
  private bedY = 0;
  private raycaster = new THREE.Raycaster();
  private pointerDown: { x: number; y: number } | null = null;
  /** Drag box of the Select tool, in client pixels. */
  private marquee: {
    startX: number;
    startY: number;
    x: number;
    y: number;
    additive: boolean;
    mode: SelectMode;
    startObjectId: string | null;
  } | null = null;
  private marqueeEl: HTMLDivElement;
  private resizeObs: ResizeObserver;
  private colors = VIEW_COLORS.dark;
  private animId = 0;
  private disposed = false;
  private needsDraw = true;
  private drawnAt = 0;
  private state: ViewportState | null = null;

  constructor(container: HTMLElement, callbacks: ViewportCallbacks) {
    this.container = container;
    // The view takes the keyboard when you click or tab to it: arrow keys turn it, Shift with an arrow moves it, + and - zoom.
    container.tabIndex = 0;
    this.callbacks = callbacks;

    this.scene.background = new THREE.Color(this.colors.background);
    this.camera = new THREE.PerspectiveCamera(42, 1, 1, 10000);
    this.camera.up.set(0, 0, 1);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);
    this.marqueeEl = document.createElement('div');
    this.marqueeEl.className = 'marquee-box';
    this.marqueeEl.style.display = 'none';
    container.appendChild(this.marqueeEl);

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.screenSpacePanning = true;
    this.orbit.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };

    const hemi = new THREE.HemisphereLight(0xdbe7ff, 0x1c2130, 1.15);
    this.scene.add(hemi);
    this.dirLight = new THREE.DirectionalLight(0xffffff, 2.4);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(2048, 2048);
    this.dirLight.shadow.bias = -0.0004;
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);
    const fill = new THREE.DirectionalLight(0x8fb4ff, 0.55);
    fill.position.set(-200, 300, 150);
    this.scene.add(fill);

    this.scene.add(this.plateGroup);
    this.scene.add(this.objectsGroup);
    this.scene.add(this.previewGroup);
    this.previewGroup.visible = false;
    this.scene.add(this.overlayGroup);

    // Brush ring: a thin circle that lies flat on the model at the cursor.
    const ringPts: THREE.Vector3[] = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      ringPts.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0));
    }
    this.sculptRing = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(ringPts),
      new THREE.LineBasicMaterial({ color: '#7dd3fc', depthTest: false, transparent: true, opacity: 0.95 }),
    );
    this.sculptRing.renderOrder = 10;
    this.sculptRing.visible = false;
    this.scene.add(this.sculptRing);

    this.selectionBox = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color(0xffd166));
    this.selectionBox.visible = false;
    this.scene.add(this.selectionBox);

    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.setSize(0.85);
    const helper = this.gizmo.getHelper();
    this.scene.add(helper);

    this.gizmo.addEventListener('dragging-changed', (e) => {
      const value = Boolean((e as unknown as { value: boolean }).value);
      this.dragging = value;
      this.orbit.enabled = !value;
      if (value) {
        const a = this.attached;
        const speed = this.state?.gizmoSpeed ?? 1;
        this.dragStart = a
          ? {
              position: a.position.clone(),
              quaternion: a.quaternion.clone(),
              scale: a.scale.clone(),
              speed: Number.isFinite(speed) && speed > 0 ? speed : 1,
            }
          : null;
        this.startGroupDrag();
      } else {
        if (!this.groupDrag) this.emitFromAttached();
        this.finishGroupDrag();
        this.dragStart = null;
      }
    });
    this.gizmo.addEventListener('objectChange', () => {
      // Slow or fast drag: scale the motion since the drag started before it goes to the store.
      if (this.dragging && this.attached && this.dragStart) {
        applyDragSpeed(this.attached, this.dragStart, this.dragStart.speed);
      }
      this.emitFromAttached();
    });

    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.onPointerDown);
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('pointercancel', this.onPointerCancel);
    dom.addEventListener('pointerleave', this.onPointerLeave);
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    container.addEventListener('keydown', this.onKeyDown);

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();

    document.addEventListener('visibilitychange', this.onVisibility);
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'wheel'] as const)
      dom.addEventListener(type, this.redraw, { passive: true });
    this.gizmo.addEventListener('change', this.redraw);
    this.orbit.addEventListener('change', this.redraw);
    this.tick();
  }

  private redraw = (): void => {
    this.needsDraw = true;
  };

  /** Draw a frame and ask for the next one. A hidden window asks for no frames. */
  private tick = (): void => {
    this.animId = 0;
    if (this.disposed || document.hidden) return;
    this.animId = requestAnimationFrame(this.tick);
    const now = performance.now();
    // Drawing costs a lot without a fast graphics card, so a still picture is drawn once a second only.
    if (!this.orbit.update() && !this.needsDraw && now - this.drawnAt < 1000) return;
    this.needsDraw = false;
    this.drawnAt = now;
    this.renderer.render(this.scene, this.camera);
  };

  /** A hidden window rests. A window that shows again draws and starts the loop. */
  private onVisibility = (): void => {
    cancelAnimationFrame(this.animId);
    this.animId = 0;
    if (this.disposed || document.hidden) return;
    this.needsDraw = true;
    this.tick();
  };

  private meshOf: MeshLookup = (id) => this.meshes.get(id)?.mesh;

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.pointerDown = { x: e.clientX, y: e.clientY };
    if (this.state?.mode === 'model' && this.state.tool?.kind === 'select') {
      const rect = this.renderer.domElement.getBoundingClientRect();
      aimRay(this.raycaster, this.camera, rect, e.clientX, e.clientY);
      this.marquee = {
        startX: e.clientX,
        startY: e.clientY,
        x: e.clientX,
        y: e.clientY,
        additive: e.shiftKey || e.metaKey || e.ctrlKey,
        mode: this.state.tool.mode,
        startObjectId: selectPick(this.raycaster, this.state.objects, this.meshOf),
      };
      try {
        this.renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        // Capture is optional; the box still works inside the canvas.
      }
      this.updateMarquee();
      return;
    }
    if (this.state?.mode === 'model' && this.state.tool?.kind === 'paint') {
      this.painting = true;
      this.paintStroke++;
      this.lastPaintKey = '';
      try {
        this.renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        // Capture is optional; painting still works inside the canvas.
      }
      this.paintAt(e);
      return;
    }
    if (this.state?.mode === 'model' && this.state.tool?.kind === 'sculpt') {
      const hit = this.sculptPickAt(e);
      if (!hit) return;
      this.sculpting = true;
      try {
        this.renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        // Capture is optional; sculpting still works inside the canvas.
      }
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      const point = new THREE.Vector3(hit.point[0], hit.point[1], hit.point[2]);
      const normal = new THREE.Vector3(hit.normal[0], hit.normal[1], hit.normal[2]);
      this.sculptStart = {
        point,
        normal,
        plane: new THREE.Plane().setFromNormalAndCoplanarPoint(dir, point),
        last: point.clone(),
      };
      // Grab waits for the drag. The other brushes put one dab under the pointer at once.
      if (this.state.sculptBrush !== 'grab') {
        this.callbacks.onSculptPointer({ phase: 'start', point: hit.point, normal: hit.normal, delta: null });
      }
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.marquee) {
      this.marquee.x = e.clientX;
      this.marquee.y = e.clientY;
      this.updateMarquee();
      return;
    }
    if (this.painting) this.paintAt(e);
    else if (this.sculpting) this.sculptMove(e);
    else if (this.state?.mode === 'model' && this.state.tool?.kind === 'sculpt') this.updateSculptRing(e);
  };

  /** Put the brush ring on the model under the cursor, flat on the surface. */
  private updateSculptRing(e: PointerEvent): void {
    const st = this.state;
    if (st?.tool?.kind !== 'sculpt') {
      this.sculptRing.visible = false;
      return;
    }
    const hit = this.sculptPickAt(e);
    if (!hit) {
      this.sculptRing.visible = false;
      return;
    }
    const n = new THREE.Vector3(hit.normal[0], hit.normal[1], hit.normal[2]);
    this.sculptRing.position.set(hit.point[0] + n.x * 0.15, hit.point[1] + n.y * 0.15, hit.point[2] + n.z * 0.15);
    this.sculptRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    this.sculptRing.scale.setScalar(Math.max(0.1, st.sculptRadius));
    this.sculptRing.visible = true;
  }

  /** Raycast under the cursor on the sculpted model. Returns the hit point and the outward normal. */
  private sculptPickAt(e: PointerEvent): { point: Vec3; normal: Vec3 } | null {
    const st = this.state;
    if (!st) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    aimRay(this.raycaster, this.camera, rect, e.clientX, e.clientY);
    const targets: THREE.Mesh[] = [];
    for (const [id, entry] of this.meshes) {
      if (st.selectedId && id !== st.selectedId) continue;
      if (entry.mesh.visible) targets.push(entry.mesh);
    }
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    if (!hit?.face) return null;
    const n = hit.face.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize();
    return {
      point: [hit.point.x, hit.point.y, hit.point.z],
      normal: [n.x, n.y, n.z],
    };
  }

  /** Send one dab (or a Grab drag step) to the sculpt tool. */
  private sculptMove(e: PointerEvent): void {
    const st = this.state;
    const start = this.sculptStart;
    if (!st || !start) return;
    if (st.sculptBrush === 'grab') {
      const rect = this.renderer.domElement.getBoundingClientRect();
      aimRay(this.raycaster, this.camera, rect, e.clientX, e.clientY);
      const point = new THREE.Vector3();
      if (!this.raycaster.ray.intersectPlane(start.plane, point)) return;
      const delta = point.clone().sub(start.last);
      if (delta.length() < 1e-4) return;
      start.last.copy(point);
      this.callbacks.onSculptPointer({
        phase: 'move',
        point: [start.point.x, start.point.y, start.point.z],
        normal: [start.normal.x, start.normal.y, start.normal.z],
        delta: [delta.x, delta.y, delta.z],
      });
      return;
    }
    const hit = this.sculptPickAt(e);
    if (!hit) return;
    const p: SculptPointer = { phase: 'move', point: hit.point, normal: hit.normal, delta: null };
    this.callbacks.onSculptPointer(p);
  }

  private endSculpt(): void {
    if (this.sculpting) this.callbacks.onSculptPointer({ phase: 'end', point: null, normal: null, delta: null });
    this.sculpting = false;
    this.sculptStart = null;
    this.pointerDown = null;
  }

  /** Hide the brush ring when the pointer leaves the canvas. */
  private onPointerLeave = (): void => {
    if (!this.sculpting) this.sculptRing.visible = false;
  };

  /** Raycast under the cursor and send the flat face around the hit triangle to the paint tool. */
  private paintAt(e: PointerEvent): void {
    const st = this.state;
    if (st?.tool?.kind !== 'paint') return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    aimRay(this.raycaster, this.camera, rect, e.clientX, e.clientY);
    const support = st.paintSupport;
    const feature = st.paintFeature;
    const erase = st.tool.erase;
    const target = erase ? 'erase' : support ? `support:${support}` : feature ? `feature:${feature}` : st.paintColor;
    const hit = paintPick(this.raycaster, st.objects, this.meshOf, target, erase, st.paintRadius);
    if (!hit || hit.key === this.lastPaintKey) return;
    this.lastPaintKey = hit.key;
    if (erase) this.callbacks.onErasePaint(hit.id, hit.tris, this.paintStroke);
    else if (support) this.callbacks.onSupportPaint(hit.id, hit.tris, support, false, this.paintStroke);
    else if (feature) this.callbacks.onFeaturePaint(hit.id, hit.tris, feature, false, this.paintStroke);
    else this.callbacks.onPaint(hit.id, hit.tris, st.paintColor, false, this.paintStroke);
  }

  private endPaint(): void {
    this.painting = false;
    this.lastPaintKey = '';
    this.pointerDown = null;
  }

  private onPointerCancel = (): void => {
    if (this.marquee) {
      this.marquee = null;
      this.updateMarquee();
    }
    if (this.painting) this.endPaint();
    if (this.sculpting) this.endSculpt();
  };

  /** Draw or hide the drag box of the Select tool over the view. */
  private updateMarquee(): void {
    const m = this.marquee;
    if (!m) {
      this.marqueeEl.style.display = 'none';
      return;
    }
    const rect = this.container.getBoundingClientRect();
    const left = Math.min(m.startX, m.x) - rect.left;
    const top = Math.min(m.startY, m.y) - rect.top;
    this.marqueeEl.style.display = 'block';
    this.marqueeEl.style.left = `${left}px`;
    this.marqueeEl.style.top = `${top}px`;
    this.marqueeEl.style.width = `${Math.abs(m.x - m.startX)}px`;
    this.marqueeEl.style.height = `${Math.abs(m.y - m.startY)}px`;
  }

  /** Select objects, faces or edges inside the finished drag box. */
  private finishMarquee(m: NonNullable<Viewport3D['marquee']>, endX: number, endY: number): void {
    const st = this.state;
    if (st?.mode !== 'model') return;
    const box: ScreenRect = {
      left: Math.min(m.startX, endX),
      top: Math.min(m.startY, endY),
      right: Math.max(m.startX, endX),
      bottom: Math.max(m.startY, endY),
    };
    const viewRect = this.renderer.domElement.getBoundingClientRect();
    if (m.mode === 'objects') {
      const ids = selectObjectsInRect(st.objects, this.meshOf, this.camera, viewRect, box);
      this.callbacks.onSelectMany(ids, m.additive);
      return;
    }
    if (st.tool?.kind !== 'select') return;
    if (m.mode === 'faces') {
      const results = facesInRect(st.objects, this.meshOf, this.camera, viewRect, box);
      const chosen =
        results.find((r) => r.objectId === m.startObjectId) ??
        results.reduce<(typeof results)[number] | null>(
          (best, r) => (!best || r.faceIndices.length > best.faceIndices.length ? r : best),
          null,
        );
      this.callbacks.onSelectFaces(chosen?.objectId ?? null, chosen?.faceIndices ?? [], m.additive);
      return;
    }
    const results = edgesInRect(st.objects, this.meshOf, this.camera, viewRect, box, st.directAngle);
    const chosen =
      results.find((r) => r.objectId === m.startObjectId) ??
      results.reduce<(typeof results)[number] | null>((best, r) => (!best || r.edges.length > best.edges.length ? r : best), null);
    this.callbacks.onSelectEdges(chosen?.objectId ?? null, chosen?.edges ?? [], m.additive);
  }

  private onPointerUp = (e: PointerEvent): void => {
    if (this.painting) {
      this.endPaint();
      try {
        this.renderer.domElement.releasePointerCapture(e.pointerId);
      } catch {
        // Capture may already be gone.
      }
      return;
    }
    if (this.sculpting) {
      this.endSculpt();
      try {
        this.renderer.domElement.releasePointerCapture(e.pointerId);
      } catch {
        // Capture may already be gone.
      }
      return;
    }
    if (this.marquee) {
      const m = this.marquee;
      this.marquee = null;
      this.updateMarquee();
      try {
        this.renderer.domElement.releasePointerCapture(e.pointerId);
      } catch {
        // Capture may already be gone.
      }
      if (Math.hypot(e.clientX - m.startX, e.clientY - m.startY) > 5) {
        this.pointerDown = null;
        this.finishMarquee(m, e.clientX, e.clientY);
        return;
      }
    }
    const down = this.pointerDown;
    this.pointerDown = null;
    if (!down || e.button !== 0 || this.dragging || !this.state) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
    if (this.state.mode !== 'model') return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    aimRay(this.raycaster, this.camera, rect, e.clientX, e.clientY);
    const st = this.state;
    const toolKind = st.tool?.kind ?? null;
    if (toolKind === 'paint' || toolKind === 'sculpt') return;

    if (toolKind === 'direct') {
      const pick = directPickAt(this.raycaster, st.objects, this.meshOf, this.camera, rect, e.clientX, e.clientY, st.directAngle);
      if (pick) {
        const additive = e.shiftKey || e.metaKey || e.ctrlKey;
        this.callbacks.onDirectPick(pick.objectId, pick.faceIndex, pick.point, pick.nearEdge, additive);
      }
      return;
    }

    if (st.tool?.kind === 'select' && (st.tool.mode === 'faces' || st.tool.mode === 'edges')) {
      const pick = directPickAt(this.raycaster, st.objects, this.meshOf, this.camera, rect, e.clientX, e.clientY, st.directAngle);
      if (pick) {
        const additive = e.shiftKey || e.metaKey || e.ctrlKey;
        const edgeMode = st.tool.mode === 'edges';
        if (edgeMode && !pick.nearEdge) return;
        this.callbacks.onDirectPick(pick.objectId, pick.faceIndex, pick.point, edgeMode, additive);
      }
      return;
    }

    if (toolKind === 'layflat') {
      const pick = layFlatPick(this.raycaster, st.objects, this.meshOf);
      if (pick) this.callbacks.onLayFlat(pick.id, pick.normal);
      return;
    }

    if (toolKind === 'measure' || toolKind === 'sketch') {
      const point = pointerPoint(this.raycaster, st.objects, this.meshOf, this.bedX, this.bedY, toolKind === 'measure');
      if (!point) return;
      if (toolKind === 'measure') this.callbacks.onMeasurePoint(point);
      else this.callbacks.onSketchPoint([point[0], point[1]]);
      return;
    }

    // While a second model is the combine operand, clicks do not change the selection.
    if (st.tool?.kind === 'boolean' && st.tool.operandId) return;
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const id = selectPick(this.raycaster, st.objects, this.meshOf);
    if (id) this.callbacks.onSelect(id, additive);
    else if (!additive) this.callbacks.onSelect(null, false);
  };

  /** Capture the transforms of all selected objects when a group drag starts. */
  private startGroupDrag(): void {
    this.groupDrag = null;
    this.groupDragIds.clear();
    if (this.attachedKind !== 'object' || !this.state || !this.attached) return;
    if (this.state.selectedIds.length < 2) return;
    const items = new Map<string, { pos: THREE.Vector3; quat: THREE.Quaternion }>();
    for (const id of this.state.selectedIds) {
      const mesh = this.meshes.get(id)?.mesh;
      if (!mesh) continue;
      items.set(id, { pos: mesh.position.clone(), quat: mesh.quaternion.clone() });
    }
    const primaryId = this.attached.userData.objectId as string;
    const primaryMesh = this.meshes.get(primaryId)?.mesh;
    if (!primaryMesh || items.size < 2) return;
    this.groupDrag = {
      primaryId,
      primaryPos: primaryMesh.position.clone(),
      primaryQuat: primaryMesh.quaternion.clone(),
      mode: this.state.gizmoMode,
      items,
    };
    this.groupDragIds = new Set(items.keys());
  }

  /** Move or turn the other selected objects together with the primary object (live preview). */
  private applyGroupDrag(): void {
    const g = this.groupDrag;
    const a = this.attached;
    if (!g || !a) return;
    if (g.mode === 'scale') return; // size changes apply to the primary object only
    const dPos = a.position.clone().sub(g.primaryPos);
    const dQuat = a.quaternion.clone().multiply(g.primaryQuat.clone().invert());
    for (const [id, item] of g.items) {
      if (id === g.primaryId) continue;
      const mesh = this.meshes.get(id)?.mesh;
      if (!mesh) continue;
      if (g.mode === 'translate') {
        mesh.position.copy(item.pos).add(dPos);
      } else {
        mesh.position.copy(item.pos).sub(g.primaryPos).applyQuaternion(dQuat).add(g.primaryPos);
        mesh.quaternion.copy(dQuat.clone().multiply(item.quat));
      }
    }
  }

  /** Send the final transforms of all selected objects to the store as one undo step. */
  private finishGroupDrag(): void {
    const g = this.groupDrag;
    if (!g) return;
    const updates: TransformUpdate[] = [];
    for (const id of g.items.keys()) {
      const mesh = this.meshes.get(id)?.mesh;
      if (!mesh) continue;
      const e = new THREE.Euler().setFromQuaternion(mesh.quaternion, 'XYZ');
      updates.push({
        id,
        position: [mesh.position.x, mesh.position.y, mesh.position.z],
        rotation: [e.x * RAD2DEG, e.y * RAD2DEG, e.z * RAD2DEG],
        scale: [mesh.scale.x, mesh.scale.y, mesh.scale.z],
      });
    }
    this.groupDrag = null;
    this.groupDragIds.clear();
    if (updates.length) this.callbacks.onTransformsChange(updates);
  }

  private emitFromAttached(): void {
    const a = this.attached;
    if (!a || !this.attachedKind) return;
    if (this.groupDrag && this.attachedKind === 'object') {
      this.applyGroupDrag();
      return;
    }
    const xf: PendingXform = {
      position: [a.position.x, a.position.y, a.position.z],
      rotation: [a.rotation.x * RAD2DEG, a.rotation.y * RAD2DEG, a.rotation.z * RAD2DEG],
      scale: [a.scale.x, a.scale.y, a.scale.z],
    };
    if (this.attachedKind === 'object') {
      const id = a.userData.objectId as string;
      if (id) this.callbacks.onObjectChange(id, xf);
    } else {
      this.callbacks.onPendingChange(xf);
    }
  }

  private resize(): void {
    this.needsDraw = true;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private frame(): void {
    const cx = this.bedX / 2;
    const cy = this.bedY / 2;
    const r = Math.hypot(this.bedX, this.bedY) / 2;
    const target = new THREE.Vector3(cx, cy, Math.min(24, this.bedY * 0.1));
    const dir = new THREE.Vector3(0.42, -1.0, 0.8).normalize();
    this.camera.position.copy(target).addScaledVector(dir, r * 2.95);
    this.camera.near = Math.max(0.1, r * 0.02);
    this.camera.far = r * 30;
    this.camera.updateProjectionMatrix();
    this.orbit.target.copy(target);
    this.orbit.maxDistance = r * 8;
    this.orbit.minDistance = 5;
    this.orbit.update();
    this.dirLight.position.set(cx + r * 0.45, cy - r * 0.75, r * 1.5);
    this.dirLight.target.position.set(cx, cy, 0);
    const cam = this.dirLight.shadow.camera;
    cam.left = -r * 1.25;
    cam.right = r * 1.25;
    cam.top = r * 1.25;
    cam.bottom = -r * 1.25;
    cam.near = 1;
    cam.far = r * 6;
    cam.updateProjectionMatrix();
  }

  /** Use the light or dark colors for the empty view and the print bed. */
  setTheme(theme: 'dark' | 'light'): void {
    this.colors = VIEW_COLORS[theme];
    this.scene.background = new THREE.Color(this.colors.background);
    this.buildPlate(this.bedX, this.bedY);
    this.needsDraw = true;
  }

  private buildPlate(bedX: number, bedY: number): void {
    this.bedX = bedX;
    this.bedY = bedY;
    disposeChildren(this.plateGroup);

    const bedMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(bedX, bedY),
      new THREE.MeshStandardMaterial({ color: this.colors.bed, roughness: 0.95, metalness: 0.05 }),
    );
    bedMesh.position.set(bedX / 2, bedY / 2, -0.25);
    bedMesh.receiveShadow = true;
    this.plateGroup.add(bedMesh);

    const minor: number[] = [];
    const major: number[] = [];
    const pushLine = (arr: number[], x1: number, y1: number, x2: number, y2: number) => arr.push(x1, y1, 0.02, x2, y2, 0.02);
    for (let x = 0; x <= bedX + 1e-6; x += 10) {
      pushLine(Math.round(x) % 50 === 0 ? major : minor, x, 0, x, bedY);
    }
    for (let y = 0; y <= bedY + 1e-6; y += 10) {
      pushLine(Math.round(y) % 50 === 0 ? major : minor, 0, y, bedX, y);
    }
    const mk = (arr: number[], color: string, opacity: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity }));
    };
    this.plateGroup.add(mk(minor, this.colors.minor, 1));
    this.plateGroup.add(mk(major, this.colors.major, 1));

    const border = [0, 0, 0.03, bedX, 0, 0.03, bedX, 0, 0.03, bedX, bedY, 0.03, bedX, bedY, 0.03, 0, bedY, 0.03, 0, bedY, 0.03, 0, 0, 0.03];
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.Float32BufferAttribute(border, 3));
    this.plateGroup.add(new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: this.colors.border })));
  }

  // -------------------------------------------------------------------------
  // Sync from store state
  // -------------------------------------------------------------------------

  sync(state: ViewportState): void {
    this.needsDraw = true;
    this.state = state;
    if (state.bedX !== this.bedX || state.bedY !== this.bedY) {
      this.buildPlate(state.bedX, state.bedY);
      this.frame();
    }

    const isModel = state.mode === 'model';
    this.objectsGroup.visible = isModel;
    this.previewGroup.visible = !isModel;
    // With the paint tool, left-drag paints instead of turning the view. Right-drag pans and scroll zooms.
    // With sculpt, left-drag sculpts, right-drag turns the view, middle-drag pans and scroll zooms.
    const paintTool = state.tool?.kind === 'paint';
    const sculptTool = state.tool?.kind === 'sculpt';
    const selectTool = state.tool?.kind === 'select';
    if (!selectTool && this.marquee) {
      this.marquee = null;
      this.updateMarquee();
    }
    this.orbit.mouseButtons.LEFT = (paintTool || sculptTool || selectTool ? -1 : THREE.MOUSE.ROTATE) as unknown as THREE.MOUSE;
    this.orbit.mouseButtons.RIGHT = (sculptTool || selectTool ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN) as unknown as THREE.MOUSE;
    this.orbit.mouseButtons.MIDDLE = (sculptTool ? THREE.MOUSE.PAN : THREE.MOUSE.PAN) as unknown as THREE.MOUSE;
    if (!sculptTool) this.sculptRing.visible = false;

    // Objects
    const seen = new Set<string>();
    for (const obj of state.objects) {
      seen.add(obj.id);
      let entry = this.meshes.get(obj.id);
      if (!entry || entry.manifold !== obj.manifold) {
        const geometry = geometryFromManifold(obj.manifold);
        if (entry) {
          entry.mesh.geometry.dispose();
          entry.mesh.geometry = geometry;
          entry.manifold = obj.manifold;
        } else {
          const material = new THREE.MeshStandardMaterial({
            color: obj.color,
            roughness: 0.58,
            metalness: 0.08,
            emissive: new THREE.Color(obj.color),
            emissiveIntensity: 0,
          });
          const mesh = new THREE.Mesh(geometry, material);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.userData.objectId = obj.id;
          this.objectsGroup.add(mesh);
          entry = { mesh, manifold: obj.manifold, material, paintMeshes: [] };
          this.meshes.set(obj.id, entry);
        }
      }
      entry.mesh.visible = obj.visible;
      entry.material.color.set(obj.color);
      // Support blockers show as a see-through box.
      const isBlocker = obj.blocker === true;
      entry.material.transparent = isBlocker;
      entry.material.opacity = isBlocker ? 0.35 : 1;
      entry.material.depthWrite = !isBlocker;
      const selected = state.selectedIds.includes(obj.id) || obj.id === state.selectedId;
      entry.material.emissive.set(obj.color);
      entry.material.emissiveIntensity = selected ? 0.22 : 0;
      this.syncPaint(entry, obj, selected);
      const isDragged = this.dragging && (this.attached === entry.mesh || this.groupDragIds.has(obj.id));
      if (!isDragged) {
        if (!sameVec([entry.mesh.position.x, entry.mesh.position.y, entry.mesh.position.z], obj.position)) {
          entry.mesh.position.set(obj.position[0], obj.position[1], obj.position[2]);
        }
        const rot: Vec3 = [entry.mesh.rotation.x * RAD2DEG, entry.mesh.rotation.y * RAD2DEG, entry.mesh.rotation.z * RAD2DEG];
        if (!sameVec(rot, obj.rotation, 1e-4)) {
          entry.mesh.rotation.set(obj.rotation[0] * DEG2RAD, obj.rotation[1] * DEG2RAD, obj.rotation[2] * DEG2RAD, 'XYZ');
        }
        const sc: Vec3 = [entry.mesh.scale.x, entry.mesh.scale.y, entry.mesh.scale.z];
        if (!sameVec(sc, obj.scale)) entry.mesh.scale.set(obj.scale[0], obj.scale[1], obj.scale[2]);
      }
    }
    for (const [id, entry] of [...this.meshes]) {
      if (!seen.has(id)) {
        this.objectsGroup.remove(entry.mesh);
        for (const child of entry.paintMeshes) {
          child.geometry.dispose();
          (child.material as THREE.Material).dispose();
        }
        entry.mesh.geometry.dispose();
        entry.material.dispose();
        this.meshes.delete(id);
      }
    }

    // Selection box: one box around all selected objects.
    const selEntry = state.selectedId ? this.meshes.get(state.selectedId) : undefined;
    const union = new THREE.Box3();
    for (const id of state.selectedIds) {
      const e = this.meshes.get(id);
      if (e?.mesh.visible) union.expandByObject(e.mesh);
    }
    if (isModel && !union.isEmpty()) {
      this.selectionBox.box.copy(union);
      this.selectionBox.visible = true;
    } else {
      this.selectionBox.visible = false;
    }

    // Tools (boolean operand / cut plane)
    let target: THREE.Object3D | null = null;
    let kind: 'object' | 'operand' | 'cut' | 'objectOperand' | null = null;
    if (state.tool && state.tool.kind === 'boolean' && state.tool.operandId) {
      // A second model is the operand: move and turn that model with the gizmo.
      this.ensureOperand(null, null);
      this.ensureCut(false);
      const opEntry = this.meshes.get(state.tool.operandId);
      if (opEntry?.mesh.visible) {
        target = opEntry.mesh;
        kind = 'objectOperand';
      }
    } else if (state.tool && state.tool.kind === 'boolean') {
      const mesh = this.ensureOperand(state.tool.shape, state.tool.op);
      this.ensureCut(false);
      target = mesh;
      kind = 'operand';
    } else if (state.tool && state.tool.kind === 'blocker') {
      const mesh = this.ensureOperand('box', 'blocker');
      this.ensureCut(false);
      target = mesh;
      kind = 'operand';
    } else if (state.tool && state.tool.kind === 'cut') {
      const group = this.ensureCut(true);
      target = group;
      kind = 'cut';
    } else {
      this.ensureOperand(null, null);
      this.ensureCut(false);
    }
    if (target && kind) {
      const pending = state.pending;
      const isDragged = this.dragging && this.attached === target;
      // The second model of a combine keeps its own transform; the gizmo moves it as an object.
      if (!isDragged && kind !== 'objectOperand') {
        if (!sameVec([target.position.x, target.position.y, target.position.z], pending.position)) {
          target.position.set(pending.position[0], pending.position[1], pending.position[2]);
        }
        const rot: Vec3 = [target.rotation.x * RAD2DEG, target.rotation.y * RAD2DEG, target.rotation.z * RAD2DEG];
        if (!sameVec(rot, pending.rotation, 1e-4)) {
          target.rotation.set(pending.rotation[0] * DEG2RAD, pending.rotation[1] * DEG2RAD, pending.rotation[2] * DEG2RAD, 'XYZ');
        }
        if (kind === 'operand') {
          const sc: Vec3 = [target.scale.x, target.scale.y, target.scale.z];
          if (!sameVec(sc, pending.scale)) target.scale.set(pending.scale[0], pending.scale[1], pending.scale[2]);
        }
      }
      if (this.attached !== target) {
        this.gizmo.attach(target);
        this.attached = target;
        this.attachedKind = kind === 'objectOperand' ? 'object' : kind;
      }
    } else {
      const nextTarget = isModel && !state.tool && state.selectedId && selEntry?.mesh.visible ? selEntry.mesh : null;
      if (this.attached !== nextTarget) {
        if (nextTarget) this.gizmo.attach(nextTarget);
        else this.gizmo.detach();
        this.attached = nextTarget;
        this.attachedKind = nextTarget ? 'object' : null;
      }
    }

    // Gizmo mode
    const wantMode: GizmoMode = state.tool?.kind === 'cut' && state.gizmoMode === 'scale' ? 'rotate' : state.gizmoMode;
    const currentMode = (this.gizmo as unknown as { mode: string }).mode;
    if (currentMode !== wantMode) this.gizmo.setMode(wantMode);
    const helper = this.gizmo.getHelper();
    helper.visible = this.attached !== null && isModel;

    // Preview (with the print simulation by time when it is active)
    buildPreview(this.previewGroup, state.preview);
    if (state.preview && isModel === false) {
      applyPreviewRange(
        this.previewGroup,
        state.previewLayer,
        state.hiddenFeatures,
        state.showGhost,
        state.simulating ? { time: state.simTime, totalSec: state.simTotal } : null,
        state.showSeams,
      );
    }

    // Measurement line and sketch polygon overlays (model mode only)
    this.overlayGroup.visible = isModel;
    syncOverlays(this.overlayGroup, state);
  }

  /** Paint and support paint areas are child meshes of the object, drawn a little in front of its surface. */
  private syncPaint(entry: MeshEntry, obj: SceneObject, selected: boolean): void {
    if (
      entry.paint !== obj.paint ||
      entry.supportPaint !== obj.supportPaint ||
      entry.seamPaint !== obj.seamPaint ||
      entry.fuzzyPaint !== obj.fuzzyPaint
    ) {
      for (const child of entry.paintMeshes) {
        entry.mesh.remove(child);
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
      entry.paintMeshes = [];
      entry.paint = obj.paint;
      entry.supportPaint = obj.supportPaint;
      entry.seamPaint = obj.seamPaint;
      entry.fuzzyPaint = obj.fuzzyPaint;
      const overlays: { color: string; positions: Float32Array; layer: number }[] = [];
      for (const group of obj.paint ?? []) overlays.push({ color: group.color, positions: group.positions, layer: 2 });
      for (const group of obj.supportPaint ?? []) {
        overlays.push({
          color: SUPPORT_PAINT_COLORS[group.mode] ?? SUPPORT_PAINT_COLORS.enforce,
          positions: group.positions,
          layer: 3,
        });
      }
      if (obj.seamPaint?.length) overlays.push({ color: FEATURE_PAINT_COLORS.seam, positions: obj.seamPaint, layer: 4 });
      if (obj.fuzzyPaint?.length) overlays.push({ color: FEATURE_PAINT_COLORS.fuzzy, positions: obj.fuzzyPaint, layer: 5 });
      for (const group of overlays) {
        if (group.positions.length < 9) continue;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(group.positions, 3));
        geometry.computeVertexNormals();
        const material = new THREE.MeshStandardMaterial({
          color: group.color,
          roughness: 0.58,
          metalness: 0.08,
          // Paint triangles keep their file winding, which a mesh repair may have flipped.
          side: THREE.DoubleSide,
          emissive: new THREE.Color(group.color),
          emissiveIntensity: 0,
          polygonOffset: true,
          polygonOffsetFactor: -group.layer,
          polygonOffsetUnits: -group.layer,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.renderOrder = group.layer === 3 ? 2 : 1;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.raycast = () => {};
        entry.mesh.add(mesh);
        entry.paintMeshes.push(mesh);
      }
    }
    for (const child of entry.paintMeshes) {
      (child.material as THREE.MeshStandardMaterial).emissiveIntensity = selected ? 0.22 : 0;
      child.visible = obj.visible;
    }
  }

  private ensureOperand(shape: ShapeKind | null, op: string | null): THREE.Mesh | null {
    if (!shape || !op) {
      if (this.operandMesh) {
        this.scene.remove(this.operandMesh);
        this.operandMesh.geometry.dispose();
        this.operandMat?.dispose();
        if (this.attached === this.operandMesh) {
          this.gizmo.detach();
          this.attached = null;
          this.attachedKind = null;
        }
        this.operandMesh = null;
        this.operandMat = null;
        this.operandShape = null;
      }
      return null;
    }
    if (!this.operandMesh) {
      const mat = new THREE.MeshStandardMaterial({
        color: OP_COLORS[op] ?? '#4ade80',
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        roughness: 0.4,
        emissive: new THREE.Color(OP_COLORS[op] ?? '#4ade80'),
        emissiveIntensity: 0.35,
      });
      const mesh = new THREE.Mesh(shapeGeometry(shape), mat);
      mesh.renderOrder = 5;
      this.scene.add(mesh);
      this.operandMesh = mesh;
      this.operandMat = mat;
      this.operandShape = shape;
    } else if (this.operandShape !== shape) {
      this.operandMesh.geometry.dispose();
      this.operandMesh.geometry = shapeGeometry(shape);
      this.operandShape = shape;
    }
    if (this.operandMat) {
      const c = OP_COLORS[op] ?? '#4ade80';
      this.operandMat.color.set(c);
      this.operandMat.emissive.set(c);
    }
    return this.operandMesh;
  }

  private ensureCut(show: boolean): THREE.Group | null {
    if (!show) {
      if (this.cutGroup) {
        this.scene.remove(this.cutGroup);
        disposeChildren(this.cutGroup);
        if (this.attached === this.cutGroup) {
          this.gizmo.detach();
          this.attached = null;
          this.attachedKind = null;
        }
        this.cutGroup = null;
      }
      return null;
    }
    if (!this.cutGroup) {
      const group = new THREE.Group();
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(60, 60),
        new THREE.MeshStandardMaterial({
          color: '#38bdf8',
          transparent: true,
          opacity: 0.22,
          side: THREE.DoubleSide,
          depthWrite: false,
          emissive: new THREE.Color('#38bdf8'),
          emissiveIntensity: 0.3,
        }),
      );
      plane.renderOrder = 4;
      group.add(plane);
      const edgeGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(60, 60));
      group.add(new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: '#7dd3fc' })));
      // Normal indicator (local +Z is the cut normal).
      const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0), 22, 0x7dd3fc, 5, 3);
      group.add(arrow);
      this.scene.add(group);
      this.cutGroup = group;
    }
    return this.cutGroup;
  }

  /** Arrow keys turn the view, Shift with an arrow moves it, and + and - zoom. */
  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.dragging || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
    const arrow = ARROW_KEYS[e.key];
    if (arrow) {
      if (e.shiftKey) this.panBy(arrow[0], arrow[1]);
      else this.turnBy(arrow[0], arrow[1]);
    } else if (e.key === '+' || e.key === '=') {
      this.zoomBy(0.9);
    } else if (e.key === '-' || e.key === '_') {
      this.zoomBy(1.1);
    } else {
      return;
    }
    e.preventDefault();
  };

  /** Turn around the target: right (+) or left (-), then up (+) or down (-). Same directions as the mouse drag. */
  private turnBy(side: number, lift: number): void {
    const step = Math.PI / 12;
    const offset = this.camera.position.clone().sub(this.orbit.target);
    const up = this.camera.up.clone().normalize();
    if (side !== 0) offset.applyAxisAngle(up, side * step);
    if (lift !== 0) {
      this.camera.updateMatrixWorld();
      const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
      offset.applyAxisAngle(right, -lift * step);
    }
    // Keep the camera away from the poles, where up flips.
    if (Math.abs(offset.clone().normalize().dot(up)) > 0.999) return;
    this.camera.position.copy(this.orbit.target).add(offset);
    this.orbit.update();
    this.needsDraw = true;
  }

  /** Move the camera and the point it looks at: right (+) or left (-), up (+) or down (-) on the screen. */
  private panBy(x: number, y: number): void {
    this.camera.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    const step = this.camera.position.distanceTo(this.orbit.target) * 0.06;
    const move = right.multiplyScalar(x * step).addScaledVector(up, y * step);
    this.camera.position.add(move);
    this.orbit.target.add(move);
    this.orbit.update();
    this.needsDraw = true;
  }

  /** Move the camera closer (factor < 1) or farther (factor > 1), within the limits of the view. */
  private zoomBy(factor: number): void {
    const offset = this.camera.position.clone().sub(this.orbit.target);
    const distance = offset.length();
    if (distance < 1e-6) return;
    const next = THREE.MathUtils.clamp(distance * factor, this.orbit.minDistance, this.orbit.maxDistance);
    offset.setLength(next);
    this.camera.position.copy(this.orbit.target).add(offset);
    this.orbit.update();
    this.needsDraw = true;
  }

  /** True while the view asks for frames. The loop rests while the window is hidden. */
  loopRunning(): boolean {
    return this.animId !== 0;
  }

  /** The camera pose as plain numbers. The end-to-end check uses it to see the keyboard moves. */
  viewPose(): { position: [number, number, number]; target: [number, number, number]; distance: number } {
    const p = this.camera.position;
    const t = this.orbit.target;
    return { position: [p.x, p.y, p.z], target: [t.x, t.y, t.z], distance: p.distanceTo(t) };
  }

  resetView(): void {
    this.frame();
  }

  /** Put the selected objects in full view. With no selection, frame the whole plate. */
  focusSelection(): void {
    const state = this.state;
    if (!state) return;
    const ids = state.selectedIds.length > 0 ? state.selectedIds : state.selectedId ? [state.selectedId] : [];
    const box = new THREE.Box3();
    let found = false;
    for (const id of ids) {
      const entry = this.meshes.get(id);
      if (!entry?.mesh.visible) continue;
      entry.mesh.updateWorldMatrix(true, false);
      box.expandByObject(entry.mesh);
      found = true;
    }
    if (!found) {
      this.frame();
      return;
    }
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const fit = fitCamera(sphere.radius, this.camera.fov, this.camera.aspect, Math.hypot(this.bedX, this.bedY) / 2);
    // Keep the current view direction, so the camera does not turn around.
    const dir = this.camera.position.clone().sub(this.orbit.target);
    if (dir.lengthSq() < 1e-8) dir.set(0.42, -1.0, 0.8);
    dir.normalize();
    const target = sphere.center.clone();
    this.camera.position.copy(target).addScaledVector(dir, fit.distance);
    this.camera.near = fit.near;
    this.camera.far = fit.far;
    this.camera.updateProjectionMatrix();
    this.orbit.target.copy(target);
    this.orbit.minDistance = fit.minDistance;
    this.orbit.maxDistance = fit.maxDistance;
    this.orbit.update();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.animId);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.resizeObs.disconnect();
    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.onPointerDown);
    dom.removeEventListener('pointermove', this.onPointerMove);
    dom.removeEventListener('pointerup', this.onPointerUp);
    dom.removeEventListener('pointercancel', this.onPointerCancel);
    dom.removeEventListener('pointerleave', this.onPointerLeave);
    this.container.removeEventListener('keydown', this.onKeyDown);
    this.sculptRing.geometry.dispose();
    (this.sculptRing.material as THREE.Material).dispose();
    this.gizmo.detach();
    this.gizmo.dispose();
    this.orbit.dispose();
    for (const entry of this.meshes.values()) {
      for (const child of entry.paintMeshes) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
      entry.mesh.geometry.dispose();
      entry.material.dispose();
    }
    this.meshes.clear();
    this.marqueeEl.remove();
    this.renderer.dispose();
    dom.remove();
  }
}
