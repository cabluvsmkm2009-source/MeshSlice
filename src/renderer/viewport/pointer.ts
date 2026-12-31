// Pointer input of the 3D view: selection, the drag box, paint and sculpt.
import * as THREE from 'three';
import type { Vec3 } from '../../core/types';
import type { SculptPointer, SelectMode } from '../store-types';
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
import type { ViewportCallbacks, ViewportState } from './types';

/** Drag box of the Select tool, in client pixels. */
interface Marquee {
  startX: number;
  startY: number;
  x: number;
  y: number;
  additive: boolean;
  mode: SelectMode;
  startObjectId: string | null;
}

/** Sculpt stroke in progress: ray hits and the drag plane for Grab. */
interface SculptStart {
  point: THREE.Vector3;
  normal: THREE.Vector3;
  plane: THREE.Plane;
  last: THREE.Vector3;
}

export interface PointerHooks {
  camera: THREE.PerspectiveCamera;
  callbacks: ViewportCallbacks;
  meshOf: MeshLookup;
  isDragging: () => boolean;
}

export class ViewportPointer {
  private scene: THREE.Scene;
  private dom: HTMLElement;
  private container: HTMLElement;
  private hooks: PointerHooks;
  private raycaster = new THREE.Raycaster();
  private pointerDown: { x: number; y: number } | null = null;
  private marquee: Marquee | null = null;
  private marqueeEl: HTMLDivElement;
  private painting = false;
  private paintStroke = 0;
  private lastPaintKey = '';
  private sculpting = false;
  private sculptStart: SculptStart | null = null;
  /** Ring on the model that shows the brush radius while sculpt is on. */
  private sculptRing: THREE.LineLoop;
  private state: ViewportState | null = null;

  constructor(scene: THREE.Scene, dom: HTMLElement, container: HTMLElement, hooks: PointerHooks) {
    this.scene = scene;
    this.dom = dom;
    this.container = container;
    this.hooks = hooks;

    this.marqueeEl = document.createElement('div');
    this.marqueeEl.className = 'marquee-box';
    this.marqueeEl.style.display = 'none';
    container.appendChild(this.marqueeEl);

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
    scene.add(this.sculptRing);

    dom.addEventListener('pointerdown', this.onPointerDown);
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('pointercancel', this.onPointerCancel);
    dom.addEventListener('pointerleave', this.onPointerLeave);
    dom.addEventListener('contextmenu', this.onContextMenu);
  }

  /** Read the latest store state; clear the drag box and the brush ring when their tool turns off. */
  sync(state: ViewportState): void {
    this.state = state;
    if (state.tool?.kind !== 'select' && this.marquee) {
      this.marquee = null;
      this.updateMarquee();
    }
    if (state.tool?.kind !== 'sculpt') this.sculptRing.visible = false;
  }

  dispose(): void {
    const dom = this.dom;
    dom.removeEventListener('pointerdown', this.onPointerDown);
    dom.removeEventListener('pointermove', this.onPointerMove);
    dom.removeEventListener('pointerup', this.onPointerUp);
    dom.removeEventListener('pointercancel', this.onPointerCancel);
    dom.removeEventListener('pointerleave', this.onPointerLeave);
    dom.removeEventListener('contextmenu', this.onContextMenu);
    this.sculptRing.geometry.dispose();
    (this.sculptRing.material as THREE.Material).dispose();
    this.scene.remove(this.sculptRing);
    this.marqueeEl.remove();
  }

  private onContextMenu = (e: Event): void => {
    e.preventDefault();
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.pointerDown = { x: e.clientX, y: e.clientY };
    if (this.state?.mode === 'model' && this.state.tool?.kind === 'select') {
      const rect = this.dom.getBoundingClientRect();
      aimRay(this.raycaster, this.hooks.camera, rect, e.clientX, e.clientY);
      this.marquee = {
        startX: e.clientX,
        startY: e.clientY,
        x: e.clientX,
        y: e.clientY,
        additive: e.shiftKey || e.metaKey || e.ctrlKey,
        mode: this.state.tool.mode,
        startObjectId: selectPick(this.raycaster, this.state.objects, this.hooks.meshOf),
      };
      try {
        this.dom.setPointerCapture(e.pointerId);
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
        this.dom.setPointerCapture(e.pointerId);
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
        this.dom.setPointerCapture(e.pointerId);
      } catch {
        // Capture is optional; sculpting still works inside the canvas.
      }
      const dir = new THREE.Vector3();
      this.hooks.camera.getWorldDirection(dir);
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
        this.hooks.callbacks.onSculptPointer({ phase: 'start', point: hit.point, normal: hit.normal, delta: null });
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
    const rect = this.dom.getBoundingClientRect();
    aimRay(this.raycaster, this.hooks.camera, rect, e.clientX, e.clientY);
    const targets: THREE.Mesh[] = [];
    for (const obj of st.objects) {
      if (st.selectedId && obj.id !== st.selectedId) continue;
      const mesh = this.hooks.meshOf(obj.id);
      if (mesh?.visible) targets.push(mesh);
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
      const rect = this.dom.getBoundingClientRect();
      aimRay(this.raycaster, this.hooks.camera, rect, e.clientX, e.clientY);
      const point = new THREE.Vector3();
      if (!this.raycaster.ray.intersectPlane(start.plane, point)) return;
      const delta = point.clone().sub(start.last);
      if (delta.length() < 1e-4) return;
      start.last.copy(point);
      this.hooks.callbacks.onSculptPointer({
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
    this.hooks.callbacks.onSculptPointer(p);
  }

  private endSculpt(): void {
    if (this.sculpting) this.hooks.callbacks.onSculptPointer({ phase: 'end', point: null, normal: null, delta: null });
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
    const rect = this.dom.getBoundingClientRect();
    aimRay(this.raycaster, this.hooks.camera, rect, e.clientX, e.clientY);
    const support = st.paintSupport;
    const feature = st.paintFeature;
    const erase = st.tool.erase;
    const target = erase ? 'erase' : support ? `support:${support}` : feature ? `feature:${feature}` : st.paintColor;
    const hit = paintPick(this.raycaster, st.objects, this.hooks.meshOf, target, erase, st.paintRadius);
    if (!hit || hit.key === this.lastPaintKey) return;
    this.lastPaintKey = hit.key;
    if (erase) this.hooks.callbacks.onErasePaint(hit.id, hit.tris, this.paintStroke);
    else if (support) this.hooks.callbacks.onSupportPaint(hit.id, hit.tris, support, false, this.paintStroke);
    else if (feature) this.hooks.callbacks.onFeaturePaint(hit.id, hit.tris, feature, false, this.paintStroke);
    else this.hooks.callbacks.onPaint(hit.id, hit.tris, st.paintColor, false, this.paintStroke);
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
  private finishMarquee(m: Marquee, endX: number, endY: number): void {
    const st = this.state;
    if (st?.mode !== 'model') return;
    const box: ScreenRect = {
      left: Math.min(m.startX, endX),
      top: Math.min(m.startY, endY),
      right: Math.max(m.startX, endX),
      bottom: Math.max(m.startY, endY),
    };
    const viewRect = this.dom.getBoundingClientRect();
    if (m.mode === 'objects') {
      const ids = selectObjectsInRect(st.objects, this.hooks.meshOf, this.hooks.camera, viewRect, box);
      this.hooks.callbacks.onSelectMany(ids, m.additive);
      return;
    }
    if (st.tool?.kind !== 'select') return;
    if (m.mode === 'faces') {
      const results = facesInRect(st.objects, this.hooks.meshOf, this.hooks.camera, viewRect, box);
      const chosen =
        results.find((r) => r.objectId === m.startObjectId) ??
        results.reduce<(typeof results)[number] | null>(
          (best, r) => (!best || r.faceIndices.length > best.faceIndices.length ? r : best),
          null,
        );
      this.hooks.callbacks.onSelectFaces(chosen?.objectId ?? null, chosen?.faceIndices ?? [], m.additive);
      return;
    }
    const results = edgesInRect(st.objects, this.hooks.meshOf, this.hooks.camera, viewRect, box, st.directAngle);
    const chosen =
      results.find((r) => r.objectId === m.startObjectId) ??
      results.reduce<(typeof results)[number] | null>((best, r) => (!best || r.edges.length > best.edges.length ? r : best), null);
    this.hooks.callbacks.onSelectEdges(chosen?.objectId ?? null, chosen?.edges ?? [], m.additive);
  }

  private onPointerUp = (e: PointerEvent): void => {
    const callbacks = this.hooks.callbacks;
    if (this.painting) {
      this.endPaint();
      try {
        this.dom.releasePointerCapture(e.pointerId);
      } catch {
        // Capture may already be gone.
      }
      return;
    }
    if (this.sculpting) {
      this.endSculpt();
      try {
        this.dom.releasePointerCapture(e.pointerId);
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
        this.dom.releasePointerCapture(e.pointerId);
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
    if (!down || e.button !== 0 || this.hooks.isDragging() || !this.state) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
    if (this.state.mode !== 'model') return;
    const rect = this.dom.getBoundingClientRect();
    aimRay(this.raycaster, this.hooks.camera, rect, e.clientX, e.clientY);
    const st = this.state;
    const toolKind = st.tool?.kind ?? null;
    if (toolKind === 'paint' || toolKind === 'sculpt') return;

    if (toolKind === 'direct') {
      const pick = directPickAt(
        this.raycaster,
        st.objects,
        this.hooks.meshOf,
        this.hooks.camera,
        rect,
        e.clientX,
        e.clientY,
        st.directAngle,
      );
      if (pick) {
        const additive = e.shiftKey || e.metaKey || e.ctrlKey;
        callbacks.onDirectPick(pick.objectId, pick.faceIndex, pick.point, pick.nearEdge, additive);
      }
      return;
    }

    if (st.tool?.kind === 'select' && (st.tool.mode === 'faces' || st.tool.mode === 'edges')) {
      const pick = directPickAt(
        this.raycaster,
        st.objects,
        this.hooks.meshOf,
        this.hooks.camera,
        rect,
        e.clientX,
        e.clientY,
        st.directAngle,
      );
      if (pick) {
        const additive = e.shiftKey || e.metaKey || e.ctrlKey;
        const edgeMode = st.tool.mode === 'edges';
        if (edgeMode && !pick.nearEdge) return;
        callbacks.onDirectPick(pick.objectId, pick.faceIndex, pick.point, edgeMode, additive);
      }
      return;
    }

    if (toolKind === 'layflat') {
      const pick = layFlatPick(this.raycaster, st.objects, this.hooks.meshOf);
      if (pick) callbacks.onLayFlat(pick.id, pick.normal);
      return;
    }

    if (toolKind === 'measure' || toolKind === 'sketch') {
      const point = pointerPoint(this.raycaster, st.objects, this.hooks.meshOf, st.bedX, st.bedY, toolKind === 'measure');
      if (!point) return;
      if (toolKind === 'measure') callbacks.onMeasurePoint(point);
      else callbacks.onSketchPoint([point[0], point[1]]);
      return;
    }

    // While a second model is the combine operand, clicks do not change the selection.
    if (st.tool?.kind === 'boolean' && st.tool.operandId) return;
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const id = selectPick(this.raycaster, st.objects, this.hooks.meshOf);
    if (id) callbacks.onSelect(id, additive);
    else if (!additive) callbacks.onSelect(null, false);
  };
}
