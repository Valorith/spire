import { itemModel, modelKey, objectPlacement, positionOf } from '../../drawers/location-data.js';
import { eqHeadingToDegrees } from '../../door-placement.js';

function groupByModel(kind, rows) {
  const groups = new Map();
  const items = kind === 'groundSpawn';
  for (const row of rows) {
    if (items && (row.min_x !== row.max_x || row.min_y !== row.max_y)) continue;
    const point = positionOf(kind, row);
    const model = items ? itemModel(row.name) : modelKey(row.objectname);
    if (!point || !model || /[\\/]/.test(model)) continue;
    if (!groups.has(model)) groups.set(model, []);
    const coords = items
      ? { ...point, rotateX: 0, rotateY: eqHeadingToDegrees(row.heading), rotateZ: 0, scale: 1 }
      : objectPlacement(row);
    groups.get(model).push({ ...coords, id: row.id });
  }
  return groups;
}

// A saved ID can also arrive in the initial zone list. Both paths must
// wait for the same render and check the result for that exact placement.
export function createLocationLayer(kind, zone, setRows, onReady) {
  const { scene } = zone;
  const records = new Map();
  const renders = new Map();
  const meshes = new Map();
  let cancelled = false;
  let rendering = 0;
  const stale = () => cancelled || scene.isDisposed || zone.scene !== scene;

  const render = async (name, poses) => {
    if (stale()) return;
    // Browsing a zone must never convert the equipment archive.
    const placed = await zone.instantiateObjects(name, poses, {
      scene, folder: kind === 'groundSpawn' ? 'items' : 'objects', preview: true, isCancelled: stale,
    });
    for (const mesh of placed) {
      const row = poses[mesh.metadata?.placementIndex];
      if (stale() || !row) {
        mesh.dispose();
        continue;
      }
      mesh.metadata = { sceneLocation: { id: row.id, kind } };
      mesh.isPickable = false;
      mesh.checkCollisions = false;
      meshes.set(row.id, mesh);
    }
  };

  const add = batch => {
    if (stale()) return;
    const fresh = [];
    for (const row of batch) {
      if (records.has(row.id)) continue;
      records.set(row.id, row);
      fresh.push(row);
    }
    if (fresh.length || !records.size) setRows([...records.values()]);
    rendering++;
    onReady?.(false);
    // Register every pending ID before yielding, even in later model
    // groups. A missing asset shouldn't stop the rest of the zone.
    let previous = Promise.resolve();
    for (const [name, poses] of groupByModel(kind, fresh)) {
      previous = previous.then(() => render(name, poses)).catch(() => {});
      for (const { id } of poses) renders.set(id, previous);
    }
    previous.then(() => {
      if (stale()) return;
      if (fresh.length && meshes.size) setRows([...records.values()]);
      if (--rendering === 0) onReady?.(true);
    });
  };

  return {
    add,
    async addSaved(saved) {
      add([saved]);
      await renders.get(saved.id);
      if (!stale() && !meshes.has(saved.id)) throw new Error('Could not display the new model');
    },
    failed() {
      if (!stale() && !records.size) setRows(false);
    },
    dispose() {
      cancelled = true;
      meshes.forEach(mesh => mesh.dispose());
    },
  };
}
