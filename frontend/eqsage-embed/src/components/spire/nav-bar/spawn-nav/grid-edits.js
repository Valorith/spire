import { mergeRecord, RecordConflict, requireUnchanged } from '../../record-edit.js';
import { spawnPayload } from './spawn-edits.js';

// Both tables use composite keys. The same grid number can exist in several
// zones, and renumbering a waypoint must match its *previous* number.
export function gridEditor(Spire, zoneid) {
  const api = new Spire.SpireApiTypes.GridApi(...Spire.SpireApi.cfg());
  const entries = new Spire.SpireApiTypes.GridEntryApi(...Spire.SpireApi.cfg());
  const spawnApi = new Spire.SpireApiTypes.Spawn2Api(...Spire.SpireApi.cfg());
  const gridKey = { query: { zoneid } };
  const pointKey = ({ gridid, number }) => ({
    query: new Spire.SpireQueryBuilder()
      .where('zoneid', '=', zoneid)
      .where('gridid', '=', gridid)
      .where('number', '=', number)
      .get(),
  });

  const link = async (spawn, pathgrid) => {
    const { data: current } = await spawnApi.getSpawn2({ id: spawn.id });
    if (!current || ['id', 'zone', 'version', 'spawngroup_id'].some((key) => current[key] !== spawn[key]) ||
        (current.pathgrid ?? 0) !== (spawn.pathgrid ?? 0)) {
      throw new RecordConflict(null);
    }
    return spawnApi.updateSpawn2({ id: spawn.id, spawn2: { ...spawnPayload(current), pathgrid } });
  };
  const write = (point, changes = {}) => entries.updateGridEntry({
    id: point.gridid, gridEntry: { ...point, ...changes },
  }, pointKey(point));
  const remove = (point) => entries.deleteGridEntry({ id: point.gridid }, pointKey(point));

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
  // Adding or renumbering a waypoint depends on the entire path being current.
  const checkPath = async (id, points) => {
    const latest = await readPoints(id);
    if (latest.length !== points.length) {
      throw new RecordConflict(null);
    }
    points.forEach((point, i) => requireUnchanged(point, latest[i]));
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
    async saveGrid(saved, changes) {
      const { data } = await api.getGrid({ id: saved.id }, gridKey);
      const grid = mergeRecord(saved, data, changes, ['id', 'zoneid']);
      return (await api.updateGrid({ id: saved.id, grid }, gridKey)).data;
    },
    async update(point, changes) {
      const { data } = await entries.getGridEntry({ id: point.gridid }, pointKey(point));
      const next = mergeRecord(point, data, changes, ['gridid', 'zoneid', 'number']);
      return (await write(next)).data;
    },
    link,
    async add(spawn, points, location) {
      let grid;
      if (spawn.pathgrid) {
        await checkPath(spawn.pathgrid, points);
      } else {
        // Read a single indexed row, including on servers with sparse IDs.
        const query = new Spire.SpireQueryBuilder().select(['id']).orderBy(['id'])
          .orderDirection('desc').limit(1);
        const { data } = await api.listGrids(query.get());
        const id = Number(data[0]?.id ?? 0) + 1;
        if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
          throw new Error('No free grid ID');
        }
        grid = (await api.createGrid({ grid: { id, zoneid, type: 0, type_2: 1 } })).data;
      }
      const last = points.at(-1);
      const point = {
        gridid     : grid?.id ?? spawn.pathgrid,
        zoneid,
        number     : (last?.number ?? 0) + 1,
        x          : location?.x ?? (last ? last.x + 15 : spawn.x),
        y          : location?.y ?? last?.y ?? spawn.y,
        z          : location?.z ?? last?.z ?? spawn.z,
        heading    : last?.heading ?? -1,
        pause      : last?.pause ?? 0,
        centerpoint: 0,
      };
      let created;
      try {
        created = (await entries.createGridEntry({ gridEntry: point })).data;
        if (grid) {
          await link(spawn, grid.id);
        }
        return { grid, point: created };
      } catch (error) {
        // Only undo records created by this operation. Never delete a shared grid.
        if (grid) {
          if (created) {
            await remove(point);
          }
          await api.deleteGrid({ id: grid.id }, gridKey);
        }
        throw error;
      }
    },
    async deletePoint(points, index) {
      const removed = points[index];
      await checkPath(removed.gridid, points);
      await remove(removed);
      const shifted = [];
      try {
        for (const point of points.slice(index + 1)) {
          const number = point.number - 1;
          await write(point, { number });
          shifted.push({ ...point, number });
        }
      } catch (error) {
        // Restore in descending order so the old key is free before each write.
        for (const point of shifted.reverse()) {
          await write(point, { number: point.number + 1 });
        }
        await entries.createGridEntry({ gridEntry: removed });
        throw error;
      }
      return [...points.slice(0, index), ...shifted];
    },
  };
}
