// Shared by the editor, spawn distance culling and Play collision. Keep the
// authored state out of mesh metadata (which can be exported with the zone).
export const editorHidden = new WeakSet();

const views = new WeakMap();
export const defaultView = {
  layers: { npc: true, door: true, object: true, groundSpawn: true, trap: false, zonePoint: false },
  isolated: null, floor: null, depth: 12, areas: false,
};

export function sceneView(scene) {
  if (!scene) return empty;
  if (!views.has(scene)) views.set(scene, create());
  return views.get(scene);
}

function create() {
  let view = defaultView;
  const listeners = new Set();
  return {
    snapshot: () => view,
    subscribe(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    set(next) {
      view = next === defaultView ? next : { ...view, ...next };
      listeners.forEach(notify => notify());
    },
  };
}
const empty = create();

export function filtered(view) {
  return !!view.isolated || view.floor !== null || view.areas ||
    Object.entries(defaultView.layers).some(([kind, visible]) => view.layers[kind] !== visible);
}

export function visibleInView(view, kind, id, y) {
  if (view.isolated) return view.isolated.has(kind + '/' + id);
  return view.layers[kind] && (view.floor === null || Math.abs(y - view.floor) <= view.depth);
}
