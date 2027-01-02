// The 3D view of the plate: the window renderer, the object meshes, tools and the preview.
// The camera, the gizmo, the pointer tools and the print bed live in their own modules.
import * as THREE from 'three';
import type { Vec3 } from '../../core/types';
import type { GizmoMode } from '../store-types';
import { syncOverlays } from './overlays';
import { buildPreview, applyPreviewRange } from './preview';
import { ViewCamera } from './camera';
import { buildPlate, VIEW_COLORS, type PlateColors } from './plate';
import { ObjectMeshes } from './objects';
import { ToolMeshes } from './tools';
import { Gizmo, type AttachedKind } from './gizmo';
import { CUT_EPSILON, LayerCaps } from './layerCaps';
import { ViewportPointer } from './pointer';
import { DEG2RAD, RAD2DEG, sameVec } from './math';
import type { ViewportCallbacks, ViewportState } from './types';

/** Arrow keys: x goes right (+) or left (-); y goes up (+) or down (-) on the screen. */
const ARROW_KEYS: Record<string, [x: number, y: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};

export class Viewport3D {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private plateGroup = new THREE.Group();
  private previewGroup = new THREE.Group();
  private overlayGroup = new THREE.Group();
  private objects = new ObjectMeshes();
  private caps = new LayerCaps();
  private view: ViewCamera;
  private tools: ToolMeshes;
  private gizmo: Gizmo;
  private pointer: ViewportPointer;
  private selectionBox: THREE.Box3Helper;
  private clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  private clipped = false;
  private resizeObs: ResizeObserver;
  private colors: PlateColors = VIEW_COLORS.dark;
  private bedX = 0;
  private bedY = 0;
  private animId = 0;
  private disposed = false;
  private needsDraw = true;
  private drawnAt = 0;
  private state: ViewportState | null = null;

  constructor(container: HTMLElement, callbacks: ViewportCallbacks) {
    this.container = container;
    // The view takes the keyboard when you click or tab to it: arrow keys turn it, Shift with an arrow moves it, + and - zoom.
    container.tabIndex = 0;

    this.scene.background = new THREE.Color(this.colors.background);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.localClippingEnabled = true;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    const dom = this.renderer.domElement;
    dom.style.display = 'block';
    dom.style.width = '100%';
    dom.style.height = '100%';
    container.appendChild(dom);

    this.view = new ViewCamera(this.scene, dom);

    this.scene.add(this.plateGroup);
    this.scene.add(this.objects.group);
    this.scene.add(this.caps.group);
    this.scene.add(this.previewGroup);
    this.previewGroup.visible = false;
    this.scene.add(this.overlayGroup);

    this.pointer = new ViewportPointer(this.scene, dom, container, {
      camera: this.view.camera,
      callbacks,
      meshOf: this.objects.meshOf,
      isDragging: () => this.gizmo.dragging,
    });

    this.selectionBox = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color(0xffd166));
    this.selectionBox.visible = false;
    this.scene.add(this.selectionBox);

    this.gizmo = new Gizmo(this.scene, {
      camera: this.view.camera,
      dom,
      getState: () => this.state,
      mesh: (id) => this.objects.mesh(id),
      callbacks,
      onDragging: (dragging) => {
        this.view.orbit.enabled = !dragging;
      },
      onChange: () => this.redraw(),
    });
    this.tools = new ToolMeshes(this.scene, (object) => this.gizmo.removeTarget(object));

    container.addEventListener('keydown', this.onKeyDown);
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();

    document.addEventListener('visibilitychange', this.onVisibility);
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'wheel'] as const)
      dom.addEventListener(type, this.redraw, { passive: true });
    this.view.orbit.addEventListener('change', this.redraw);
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
    if (!this.view.orbit.update() && !this.needsDraw && now - this.drawnAt < 1000) return;
    this.needsDraw = false;
    this.drawnAt = now;
    this.renderer.render(this.scene, this.view.camera);
  };

  /** A hidden window rests. A window that shows again draws and starts the loop. */
  private onVisibility = (): void => {
    cancelAnimationFrame(this.animId);
    this.animId = 0;
    if (this.disposed || document.hidden) return;
    this.needsDraw = true;
    this.tick();
  };

  private resize(): void {
    this.needsDraw = true;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.view.resize(w, h);
  }

  /** Use the light or dark colors for the empty view and the print bed. */
  setTheme(theme: 'dark' | 'light'): void {
    this.colors = VIEW_COLORS[theme];
    this.scene.background = new THREE.Color(this.colors.background);
    buildPlate(this.plateGroup, this.bedX, this.bedY, this.colors);
    this.needsDraw = true;
  }

  // -------------------------------------------------------------------------
  // Sync from store state
  // -------------------------------------------------------------------------

  sync(state: ViewportState): void {
    this.needsDraw = true;
    this.state = state;
    if (state.bedX !== this.bedX || state.bedY !== this.bedY) {
      this.bedX = state.bedX;
      this.bedY = state.bedY;
      buildPlate(this.plateGroup, this.bedX, this.bedY, this.colors);
      this.view.frame(this.bedX, this.bedY);
    }

    const isModel = state.mode === 'model';
    this.objects.group.visible = isModel;
    this.previewGroup.visible = !isModel;
    // Layer view in the Checks panel: cut the models at the chosen layer height.
    // The cut sits 0.001 mm above the layer, so a face exactly on it keeps all its pixels.
    // Only the models and their paint take the plane, so the gizmo stays whole and shadows are cut too.
    const clipZ = isModel && state.checkLayerZ !== null ? state.checkLayerZ + CUT_EPSILON : null;
    if (clipZ !== null) {
      this.clipPlane.constant = clipZ;
      if (!this.clipped) {
        this.objects.setClipping([this.clipPlane]);
        this.clipped = true;
      }
    } else if (this.clipped) {
      this.objects.setClipping(null);
      this.clipped = false;
    }
    // With the paint tool, left-drag paints instead of turning the view. Right-drag pans and scroll zooms.
    // With sculpt, left-drag sculpts, right-drag turns the view, middle-drag pans and scroll zooms.
    const paintTool = state.tool?.kind === 'paint';
    const sculptTool = state.tool?.kind === 'sculpt';
    const selectTool = state.tool?.kind === 'select';
    this.view.orbit.mouseButtons.LEFT = (paintTool || sculptTool || selectTool ? -1 : THREE.MOUSE.ROTATE) as unknown as THREE.MOUSE;
    this.view.orbit.mouseButtons.RIGHT = (sculptTool || selectTool ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN) as unknown as THREE.MOUSE;
    this.view.orbit.mouseButtons.MIDDLE = (sculptTool ? THREE.MOUSE.PAN : THREE.MOUSE.PAN) as unknown as THREE.MOUSE;
    this.pointer.sync(state);

    this.objects.sync(state, {
      dragging: this.gizmo.dragging,
      attached: this.gizmo.target,
      groupDragIds: this.gizmo.heldIds,
    });
    // Layer view: fill the cross-section at the cut height, so a cut model looks solid.
    this.caps.sync(state.objects, clipZ, state.selectedIds);

    // Selection box: one box around all selected objects.
    const selectedMesh = state.selectedId ? this.objects.mesh(state.selectedId) : undefined;
    const union = new THREE.Box3();
    for (const id of state.selectedIds) {
      const mesh = this.objects.mesh(id);
      if (mesh?.visible) union.expandByObject(mesh);
    }
    if (isModel && !union.isEmpty()) {
      // In layer view the box stops at the cut height, like the model does.
      if (clipZ !== null) union.max.z = Math.min(union.max.z, clipZ);
      if (!union.isEmpty()) {
        this.selectionBox.box.copy(union);
        this.selectionBox.visible = true;
      } else {
        this.selectionBox.visible = false;
      }
    } else {
      this.selectionBox.visible = false;
    }

    // Tools (boolean operand / cut plane)
    let target: THREE.Object3D | null = null;
    let kind: 'object' | 'operand' | 'cut' | 'objectOperand' | null = null;
    if (state.tool && state.tool.kind === 'boolean' && state.tool.operandId) {
      // A second model is the operand: move and turn that model with the gizmo.
      this.tools.ensureOperand(null, null);
      this.tools.ensureCut(false);
      const opMesh = this.objects.mesh(state.tool.operandId);
      if (opMesh?.visible) {
        target = opMesh;
        kind = 'objectOperand';
      }
    } else if (state.tool && state.tool.kind === 'boolean') {
      const mesh = this.tools.ensureOperand(state.tool.shape, state.tool.op);
      this.tools.ensureCut(false);
      target = mesh;
      kind = 'operand';
    } else if (state.tool && state.tool.kind === 'blocker') {
      const mesh = this.tools.ensureOperand('box', 'blocker');
      this.tools.ensureCut(false);
      target = mesh;
      kind = 'operand';
    } else if (state.tool && state.tool.kind === 'cut') {
      const group = this.tools.ensureCut(true);
      target = group;
      kind = 'cut';
    } else {
      this.tools.ensureOperand(null, null);
      this.tools.ensureCut(false);
    }
    if (target && kind) {
      const pending = state.pending;
      const isDragged = this.gizmo.dragging && this.gizmo.target === target;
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
      if (this.gizmo.target !== target) {
        this.gizmo.attach(target, kind === 'objectOperand' ? 'object' : (kind as AttachedKind));
      }
    } else {
      const nextTarget = isModel && !state.tool && state.selectedId && selectedMesh?.visible ? selectedMesh : null;
      if (this.gizmo.target !== nextTarget) {
        this.gizmo.attach(nextTarget, nextTarget ? 'object' : null);
      }
    }

    // Gizmo mode
    const wantMode: GizmoMode = state.tool?.kind === 'cut' && state.gizmoMode === 'scale' ? 'rotate' : state.gizmoMode;
    this.gizmo.setMode(wantMode);
    this.gizmo.showHelper(this.gizmo.target !== null && isModel);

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

  /** Arrow keys turn the view, Shift with an arrow moves it, and + and - zoom. */
  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.gizmo.dragging || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
    const arrow = ARROW_KEYS[e.key];
    if (arrow) {
      if (e.shiftKey) this.view.panBy(arrow[0], arrow[1]);
      else this.view.turnBy(arrow[0], arrow[1]);
    } else if (e.key === '+' || e.key === '=') {
      this.view.zoomBy(0.9);
    } else if (e.key === '-' || e.key === '_') {
      this.view.zoomBy(1.1);
    } else {
      return;
    }
    e.preventDefault();
    this.redraw();
  };

  /** True while the view asks for frames. The loop rests while the window is hidden. */
  loopRunning(): boolean {
    return this.animId !== 0;
  }

  /** The camera pose as plain numbers. The end-to-end check uses it to see the keyboard moves. */
  viewPose(): { position: [number, number, number]; target: [number, number, number]; distance: number } {
    return this.view.pose();
  }

  resetView(): void {
    this.view.frame(this.bedX, this.bedY);
  }

  /** Put the selected objects in full view. With no selection, frame the whole plate. */
  focusSelection(): void {
    const state = this.state;
    if (!state) return;
    const ids = state.selectedIds.length > 0 ? state.selectedIds : state.selectedId ? [state.selectedId] : [];
    const box = new THREE.Box3();
    let found = false;
    for (const id of ids) {
      const mesh = this.objects.mesh(id);
      if (!mesh?.visible) continue;
      mesh.updateWorldMatrix(true, false);
      box.expandByObject(mesh);
      found = true;
    }
    if (!found) {
      this.view.frame(this.bedX, this.bedY);
      return;
    }
    this.view.fitSphere(box.getBoundingSphere(new THREE.Sphere()));
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.animId);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.resizeObs.disconnect();
    this.container.removeEventListener('keydown', this.onKeyDown);
    const dom = this.renderer.domElement;
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'wheel'] as const) dom.removeEventListener(type, this.redraw);
    this.pointer.dispose();
    this.gizmo.dispose();
    this.tools.dispose();
    this.view.dispose();
    this.objects.dispose();
    this.caps.dispose();
    this.renderer.dispose();
    dom.remove();
  }
}
