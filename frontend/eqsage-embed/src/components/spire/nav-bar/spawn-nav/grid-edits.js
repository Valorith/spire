import { patchRecord, postEdit, RecordConflict } from '../../record-edit.js';
import { readSpawn } from './spawn-edits.js';

// Keep composite keys scoped to the selected zone and let the server lock
// the complete path for operations that append, link or renumber rows.
export function gridEditor(Spire, zoneid) {
  const api = new Spire.SpireApiTypes.GridApi(...Spire.SpireApi.cfg());
  // A revision identifies this exact sequence of waypoints, including
  // paths that regain the same values after a delete and an append.
  const snapshot = (id, { grid, points, revision }) => {
    if (!id || grid?.id !== id || grid.zoneid !== zoneid || typeof revision !== 'string' || !revision ||
      !Array.isArray(points) || !points.every((p, i) => p?.zoneid === zoneid && p.gridid === id &&
        Number.isInteger(p.number) && (i === 0 || points[i - 1].number < p.number))) {
      throw new Error('Unexpected grid response');
    }
    return { grid, points, revision };
  };
  return {
    async list() {
      const query = new Spire.SpireQueryBuilder().where('zoneid', '=', zoneid)
        .orderBy(['id']).limit(100000);
      const { data } = await api.listGrids(query.get());
      return data.filter((row) => row.zoneid === zoneid && row.id > 0);
    },
    async read(id) {
      const { data } = await Spire.SpireApi.v1().get(`sage-edit/grid_entry/${id}`, { params: { zoneid } });
      return snapshot(id, data);
    },
    saveGrid(saved, changes) {
      return patchRecord(Spire, 'grid', saved.id, saved, changes, ['zoneid']);
    },
    update(point, changes, path) {
      return patchRecord(Spire, 'grid_entry', point.gridid, point, changes, ['zoneid', 'number'], path);
    },
    link(spawn, pathgrid) {
      return patchRecord(Spire, 'spawn_2', spawn.id, spawn, { pathgrid }, ['zone', 'version', 'spawngroup_id']);
    },
    async currentPath(spawn) {
      const latest = await readSpawn(Spire, spawn.id);
      if (['zone', 'version', 'spawngroup_id'].some((key) => latest[key] !== spawn[key])) {
        throw new RecordConflict(null);
      }
      return latest.pathgrid;
    },
    async draw(spawn, path, points) {
      const result = await postEdit(Spire, 'grid_entry', {
        action: 'draw', zoneid, gridid: spawn.pathgrid ?? 0, spawn_id: spawn.id,
        expected: path?.points ?? [], revision: path?.revision,
        drawing: points.map(({ source, x, y, z, heading, pause, centerpoint }) =>
          ({ source, point: { x, y, z, heading, pause, centerpoint } })),
      });
      return snapshot(spawn.pathgrid || result.grid?.id, result);
    },
    async add(spawn, path, location) {
      const points = path?.points ?? [];
      const last = points.at(-1);
      const result = await postEdit(Spire, 'grid_entry', {
        action  : 'add',
        zoneid,
        gridid  : spawn.pathgrid ?? 0,
        spawn_id: spawn.id,
        expected: points,
        ...(path && { revision: path.revision }),
        point   : {
          x          : location?.x ?? (last ? last.x + 15 : spawn.x),
          y          : location?.y ?? last?.y ?? spawn.y,
          z          : location?.z ?? last?.z ?? spawn.z,
          heading    : last?.heading ?? -1,
          pause      : last?.pause ?? 0,
          centerpoint: 0,
        },
      });
      const grid = path?.grid ?? result.grid;
      return snapshot(spawn.pathgrid || result.point?.gridid, { ...result, grid });
    },
    async deletePoint({ grid, points, revision }, index) {
      const { gridid, number } = points[index];
      const result = await postEdit(Spire, 'grid_entry', {
        action: 'delete', zoneid, gridid, number, expected: points, revision,
      });
      return snapshot(gridid, { ...result, grid });
    },
  };
}
