import { useEffect, useRef } from 'react';
import { useStore, type AppState } from '../store';
import { Viewport3D } from '../viewport/Viewport3D';
import type { ViewportState } from '../viewport/types';
import { setViewport } from '../viewport/instance';

function snapshot(st: AppState): ViewportState {
  return {
    objects: st.objects,
    selectedId: st.selectedId,
    selectedIds: st.selectedIds,
    mode: st.mode,
    tool: st.tool,
    pending: st.pending,
    gizmoMode: st.gizmoMode,
    gizmoSpeed: st.gizmoSpeed,
    bedX: st.settings.bedX,
    bedY: st.settings.bedY,
    preview: st.preview,
    previewLayer: st.previewLayer,
    hiddenFeatures: st.hiddenFeatures,
    showGhost: st.showGhost,
    showSeams: st.showSeams,
    simulating: st.simulating,
    simTime: st.simTime,
    simTotal: st.simTotal,
    measurePoints: st.measurePoints,
    preflightMarkers: st.preflightMarkers,
    preflightMap: st.preflightMapData,
    sketchPoints: st.sketchPoints,
    paintColor: st.paintColor,
    paintSupport: st.paintSupport,
    paintFeature: st.paintFeature,
    paintRadius: st.paintRadius,
    directSelection: st.directSelection,
    directAngle: st.directAngle,
    sculptBrush: st.sculptBrush,
    sculptRadius: st.sculptRadius,
  };
}

export function Viewport() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const vp = new Viewport3D(el, {
      onSelect: (id, additive) => useStore.getState().select(id, additive),
      onSelectMany: (ids, additive) => useStore.getState().selectMany(ids, additive),
      onSelectFaces: (objectId, faceIndices, additive) => useStore.getState().selectFaces(objectId, faceIndices, additive),
      onSelectEdges: (objectId, edges, additive) => useStore.getState().selectEdges(objectId, edges, additive),
      onObjectChange: (id, xf) => useStore.getState().updateTransform(id, xf),
      onTransformsChange: (updates) => useStore.getState().updateTransforms(updates),
      onPendingChange: (xf) => useStore.getState().setPending(xf),
      onLayFlat: (id, normal) => useStore.getState().layFlat(id, normal),
      onMeasurePoint: (point) => useStore.getState().addMeasurePoint(point),
      onSketchPoint: (point) => useStore.getState().addSketchPoint(point),
      onPaint: (id, tris, color, erase, stroke) => useStore.getState().paintTriangles(id, tris, color, erase, stroke),
      onSupportPaint: (id, tris, mode, erase, stroke) =>
        useStore.getState().paintSupportTriangles(id, tris, mode, erase, stroke),
      onFeaturePaint: (id, tris, feature, erase, stroke) =>
        useStore.getState().paintFeatureTriangles(id, tris, feature, erase, stroke),
      onErasePaint: (id, tris, stroke) => useStore.getState().erasePaintTriangles(id, tris, stroke),
      onDirectPick: (id, faceIndex, point, preferEdge, additive) =>
        useStore.getState().pickDirect(id, faceIndex, point, preferEdge, additive),
      onSculptPointer: (p) => useStore.getState().sculptPointer(p),
    });
    setViewport(vp);
    vp.sync(snapshot(useStore.getState()));
    // After an import or an add, the new object is selected: bring the view to it so it sits in the middle of the screen.
    let knownIds = new Set(useStore.getState().objects.map((o) => o.id));
    const unsub = useStore.subscribe((st) => {
      vp.sync(snapshot(st));
      const fresh = st.objects.filter((o) => !knownIds.has(o.id));
      knownIds = new Set(st.objects.map((o) => o.id));
      if (fresh.length > 0 && st.mode === 'model' && fresh.some((o) => st.selectedIds.includes(o.id))) {
        vp.focusSelection();
      }
    });
    return () => {
      unsub();
      setViewport(null);
      vp.dispose();
    };
  }, []);

  return <div className="viewport" ref={ref} />;
}
