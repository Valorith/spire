import { patchRecord, postEdit, RecordConflict } from '../../record-edit.js';
import { readSpawn } from './spawn-edits.js';

// Keep composite keys scoped to the selected zone and let the server lock
// the complete path for operations that append, link or renumber rows.
export function gridEditor(Spire, zoneid) {
  const api = new Spire.SpireApiTypes.GridApi(...Spire.SpireApi.cfg());
  const entries = new Spire.SpireApiTypes.GridEntryApi(...Spire.SpireApi.cfg());
  const gridKey = { query: { zoneid } };
  const readPoints = async (id) => {
    const query = new Spire.SpireQueryBuilder()
      .where('zoneid', '=', zoneid)
      .where('gridid', '=', id)
      .orderBy(['number'])
      .limit(100000);
    const { data } = await entries.listGridEntries(query.get());
    return data.filter((p) => p.zoneid === zoneid && p.gridid === id)
      .sort((a, b) => a.number - b.number);
  };
  return {
    async list() {
      const query = new Spire.SpireQueryBuilder().where('zoneid', '=', zoneid)
        .orderBy(['id']).limit(100000);
      const { data } = await api.listGrids(query.get());
      return data.filter((row) => row.zoneid === zoneid && row.id > 0);
    },
    async read(id) {
      const [{ data: grid }, points] = await Promise.all([api.getGrid({ id }, gridKey), readPoints(id)]);
      if (grid?.id !== id || grid.zoneid !== zoneid) {
        throw new Error('Grid does not belong to this zone');
      }
      return { grid, points };
    },
    saveGrid(saved, changes) {
      return patchRecord(Spire, 'grid', saved.id, saved, changes, ['zoneid']);
    },
    update(point, changes, points) {
      return patchRecord(Spire, 'grid_entry', point.gridid, point, changes, ['zoneid', 'number'], points);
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
    add(spawn, points, location) {
      const last = points.at(-1);
      return postEdit(Spire, 'grid_entry', {
        action  : 'add',
        zoneid,
        gridid  : spawn.pathgrid ?? 0,
        spawn_id: spawn.id,
        expected: points,
        point   : {
          x          : location?.x ?? (last ? last.x + 15 : spawn.x),
          y          : location?.y ?? last?.y ?? spawn.y,
          z          : location?.z ?? last?.z ?? spawn.z,
          heading    : last?.heading ?? -1,
          pause      : last?.pause ?? 0,
          centerpoint: 0,
        },
      });
    },
    async deletePoint(points, index) {
      const { gridid, number } = points[index];
      const result = await postEdit(Spire, 'grid_entry', {
        action: 'delete', zoneid, gridid, number, expected: points,
      });
      return result.points;
    },
  };
}
