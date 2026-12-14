import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Autocomplete, Button, Checkbox, FormControlLabel, IconButton, MenuItem, Stack, TextField } from '@mui/material';
import AddCircleIcon from '@mui/icons-material/AddCircle';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import DeleteIcon from '@mui/icons-material/Delete';
import CenterFocusStrongIcon from '@mui/icons-material/CenterFocusStrong';
import { eqtoBabylonVector } from '../../../../viewer/util/vector';
import { useConfirm } from 'material-ui-confirm';
import { useAlertContext } from '../../../../context/alerts';
import { gameController } from '../../../../viewer/controllers/GameController';
import { useZoneContext } from '../../../zone/zone-context';
import { useMainContext } from '../../../main/context';
import { NumericField } from '../../numeric-field';
import { committedSpawn, PositionSaveFailed } from './spawn-edits';
import { gridEditor } from './grid-edits';
import { RecordConflict } from '../../record-edit';

const wanderTypes = [
  'Circular', 'Random 10', 'Random', 'Patrol', 'One way (repop)',
  'Random 5 in sight', 'One way (depop)', 'Center point',
  'Random center point', 'Random path',
];
const pauseTypes = ['Random half', 'Full', 'Random'];
const noPoints = [];
const pathError = (error, fallback) => {
  const data = error?.response?.data;
  return data?.code === 'path_revision_unavailable' && typeof data.error === 'string'
    ? data.error : fallback;
};

export function publishGrid(setSpawns, controller, id, snapshot, gridId = snapshot?.grid.id ?? 0) {
  const changes = { grid: snapshot?.points ?? [], pathgrid: gridId };
  const matches = s => s.id === id || (gridId && s.pathgrid === gridId);
  setSpawns(list => list.map(s => matches(s) ? { ...s, ...changes } : s));
  for (const visual of Object.values(controller.spawns)) {
    if (visual.spawnEntry && matches(visual.spawnEntry)) Object.assign(visual.spawnEntry, changes);
  }
}

export function SpawnGrid({ spawn, index, setIndex, busy, setBusy, pickLocation, preview }) {
  const { selectedZone, Spire } = useMainContext();
  const { spawns, setSpawns, trackEdit, flushSpawn } = useZoneContext();
  const { openAlert } = useAlertContext();
  const confirm = useConfirm();
  const [path, setPath] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [choosing, setChoosing] = useState(false);
  const [available, setAvailable] = useState(null);
  const editor = useMemo(() => gridEditor(Spire, Number(selectedZone.zoneidnumber)),
    [Spire, selectedZone.zoneidnumber]);
  const { id, pathgrid } = spawn;
  const { grid, points = noPoints } = path ?? {};
  const point = points[index];
  const missing = loadError === 'missing';
  const locked = busy || Boolean(loadError || (pathgrid && grid?.id !== pathgrid));
  const controller = gameController.SpawnController;
  const shared = pathgrid && spawns.filter((row) => row.pathgrid === pathgrid).length > 1;

  useEffect(() => {
    if (!choosing || pathgrid) {
      return;
    }
    let current = true;
    setAvailable(null);
    editor.list().then((rows) => {
      if (current) {
        setAvailable(rows);
      }
    }).catch(() => {
      if (current) {
        setAvailable([]);
        openAlert('Could not load grids', 'warning');
      }
    });
    return () => {
      current = false;
    };
  }, [choosing, editor, openAlert, pathgrid]);

  // Grids may be shared. Keep the list and each pickable model in sync.
  const publish = useCallback((snapshot, gridId = snapshot?.grid.id ?? 0) => {
    setPath(snapshot);
    setLoadError(null);
    publishGrid(setSpawns, controller, id, snapshot, gridId);
  }, [id, controller, setSpawns]);

  useEffect(() => {
    let current = true;
    if (!pathgrid) {
      setPath(null);
      return;
    }
    if (grid?.id === pathgrid || loadError) {
      return;
    }
    editor.read(pathgrid).then((snapshot) => {
      if (!current) {
        return;
      }
      publish(snapshot);
      setIndex((old) => Math.max(0, Math.min(old, snapshot.points.length - 1)));
    }).catch((error) => {
      if (!current) {
        return;
      }
      setPath(null);
      // A missing route or a temporary read failure must not unlock Detach.
      const absent = error?.response?.status === 404 && error.response.data?.code === 'grid_not_found';
      setLoadError(absent ? 'missing' : 'read');
      openAlert(absent ? `Grid #${pathgrid} no longer exists` : pathError(error, `Cannot load grid #${pathgrid}`), 'warning');
    });
    return () => {
      current = false;
    };
  }, [editor, pathgrid, publish, setIndex, openAlert, grid?.id, loadError]);

  // The first waypoint can commit a new link even if its response is lost.
  // Retry the link lookup as well as the grid read before allowing more edits.
  const refreshPath = async () => {
    try {
      const latest = await editor.currentPath(spawn);
      setLoadError(null);
      if (latest !== pathgrid) {
        publish(null, latest);
        setIndex(0);
      } else {
        setPath(null);
      }
    } catch {
      setPath(null);
      setLoadError('read');
      openAlert('Could not confirm the path. Retry before editing it.', 'warning');
    }
  };
  const retryGrid = async () => {
    setBusy(true);
    try {
      await refreshPath();
    } finally {
      setBusy(false);
    }
  };

  const savingPoint = useRef(false);
  const moveAfterSave = useRef(false);
  const run = (action, operation) => {
    if (busy) {
      return;
    }
    setBusy(true);
    trackEdit(operation()).catch(async (error) => {
      moveAfterSave.current = false;
      if (error instanceof PositionSaveFailed) {
        openAlert(error.message, 'warning');
        return;
      }
      openAlert(error instanceof RecordConflict
        ? 'Path changed on the server. Check the latest values before retrying.'
        : pathError(error, `Could not ${action}`), 'warning');
      await refreshPath();
    }).finally(() => {
      savingPoint.current = false;
      setBusy(false);
    });
  };

  const savePoint = (entry, changes) => {
    if (locked || !entry) {
      return false;
    }
    savingPoint.current = true;
    run('save waypoint', async () => {
      const saved = await editor.update(entry, changes, path);
      publish({ ...path, points: points.map((p) => p === entry ? saved : p) });
    });
    return true;
  };

  // Pointer-down precedes blur. When blur commits a numeric edit the button
  // becomes disabled before click. Resume the pick with the saved point.
  useEffect(() => {
    if (moveAfterSave.current && !locked && point && grid) {
      moveAfterSave.current = false;
      pickLocation((position) => savePoint(point, position));
    }
  });

  const drag = useRef(null);
  drag.current = (entry, position) => {
    return savePoint(entry, { x: position.z, y: position.x, z: position.y });
  };

  useEffect(() => {
    if (!pathgrid || !points.length || !grid) {
      return;
    }
    controller.showSpawnPath(points, index, (entry, position) => drag.current(entry, position));
    return () => controller.showSpawnPath([]);
  }, [controller, points, index, pathgrid, grid]);

  const saveType = (key, value) => {
    run('update grid', async () => {
      setPath({ ...path, grid: await editor.saveGrid(grid, { [key]: value }) });
    });
  };

  const add = (location) => run('add waypoint', async () => {
    const current = await committedSpawn(spawn, flushSpawn);
    const result = await editor.add(current, path, location);
    publish(result);
    setIndex(points.length);
  });

  const attach = (row) => run('attach grid', async () => {
    const snapshot = await editor.read(row.id);
    const current = await committedSpawn(spawn, flushSpawn);
    await editor.link(current, snapshot.grid.id);
    publish(snapshot);
    setIndex(0);
  });

  const remove = async () => {
    if (shared) {
      try {
        await confirm({ title      : 'Delete shared waypoint',
          description: `Delete waypoint ${point.number} for every spawn on grid #${pathgrid}?` });
      } catch {
        return;
      }
    }
    run('delete waypoint', async () => {
      const remaining = await editor.deletePoint(path, index);
      publish(remaining);
      setIndex(Math.max(0, Math.min(index, remaining.points.length - 1)));
    });
  };

  const focus = () => {
    gameController.CameraController.focusPlacement(
      eqtoBabylonVector(point.x, point.y, point.z), { panelWidth: 340 }
    );
  };

  const unlink = async () => {
    try {
      await confirm({ title: 'Detach grid', description: `Remove grid #${pathgrid} from spawn #${id}? Other spawns keep this path.` });
    } catch {
      return;
    }
    run('detach grid', async () => {
      const current = await committedSpawn(spawn, flushSpawn);
      await editor.link(current, 0);
      publish(null);
      setIndex(0);
    });
  };

  return (
    <Stack spacing={1.25}>
      <Stack direction="row" alignItems="center">
        {!pathgrid ? (
          <Autocomplete
            fullWidth size="small" disabled={locked} value={null} options={available ?? []}
            loading={choosing && !available} noOptionsText="No zone grids"
            onOpen={() => setChoosing(true)} onClose={() => setChoosing(false)}
            getOptionLabel={(row) => `Grid #${row.id}`}
            onChange={(_, row) => {
              if (row) {
                attach(row);
              }
            }}
            renderInput={(params) => <TextField {...params} label="Attach grid" />}
          />
        ) : (
          <>
            <IconButton aria-label="Previous waypoint" disabled={locked || index === 0} onClick={() => setIndex(index - 1)}>
              <ArrowBackIcon />
            </IconButton>
            <TextField
              select fullWidth size="small" label={`${missing ? 'Missing grid' : shared ? 'Shared grid' : 'Grid'} #${pathgrid}`}
              value={point ? index : ''} disabled={locked || !points.length}
              onChange={(e) => setIndex(e.target.value)}
            >
              {points.map((entry, i) => (
                <MenuItem key={entry.number} value={i}>Waypoint {entry.number}</MenuItem>
              ))}
            </TextField>
            <IconButton aria-label="Next waypoint" disabled={locked || index >= points.length - 1} onClick={() => setIndex(index + 1)}>
              <ArrowForwardIcon />
            </IconButton>
          </>
        )}
        <IconButton aria-label="Add grid waypoint" title="Add grid waypoint" disabled={locked} onClick={() => add()}>
          <AddCircleIcon />
        </IconButton>
        {Boolean(pathgrid) && (
          <IconButton aria-label="Delete grid waypoint" title="Delete grid waypoint"
            disabled={locked || !point || points.length <= 1} onClick={remove}>
            <DeleteIcon />
          </IconButton>
        )}
      </Stack>
      {loadError && <Button disabled={busy} onClick={retryGrid}>Retry grid</Button>}
      {preview?.(path, locked)}
      <Stack direction="row" spacing={0.75}>
        <Button fullWidth size="small" variant="outlined" disabled={locked} onClick={() => pickLocation(add)}>
          Place waypoint
        </Button>
        {point && grid && <>
          <Button fullWidth size="small" variant="outlined" disabled={locked}
            onMouseDown={(event) => {
              if (event.button === 0 && document.activeElement?.type === 'number') {
                document.activeElement.blur();
                moveAfterSave.current = savingPoint.current;
              }
            }}
            onClick={() => pickLocation((position) => savePoint(point, position))}>
            Move waypoint
          </Button>
          <IconButton aria-label="Focus waypoint" title="Focus waypoint" disabled={locked} onClick={focus}>
            <CenterFocusStrongIcon />
          </IconButton>
        </>}
      </Stack>
      {point && grid && (
        <Stack key={point.number} spacing={1.25}>
          <Stack direction="row" spacing={0.75}>
            {['x', 'y', 'z'].map((key) => (
              <NumericField
                key={key} label={key.toUpperCase()} ariaLabel={`Waypoint ${key.toUpperCase()}`}
                value={point[key]} disabled={locked}
                onCommit={(value) => savePoint(point, { [key]: value })}
              />
            ))}
          </Stack>
          <Stack direction="row" spacing={0.75}>
            <NumericField label="Heading" value={point.heading} min={-1} max={512}
              disabled={locked} onCommit={(heading) => savePoint(point, { heading })} />
            <NumericField label="Pause (Seconds)" value={point.pause} min={0} step={1}
              disabled={locked} onCommit={(pause) => savePoint(point, { pause })} />
          </Stack>
          <FormControlLabel
            control={<Checkbox size="small" checked={Boolean(point.centerpoint)} disabled={locked}
              onChange={(_, checked) => savePoint(point, { centerpoint: Number(checked) })} />}
            label="Center point"
          />
        </Stack>
      )}
      {grid && [
        ['type', 'Wander Type', wanderTypes],
        ['type_2', 'Pause Type', pauseTypes],
      ].map(([key, label, options]) => (
        <TextField
          select key={key} size="small" label={label}
          value={grid[key] ?? 0} disabled={locked}
          onChange={(e) => saveType(key, e.target.value)}
        >
          {options.map((name, value) => <MenuItem key={value} value={value}>{name}</MenuItem>)}
        </TextField>
      ))}
      {Boolean(pathgrid) && <Button disabled={busy || (locked && !missing)} onClick={unlink}>Detach grid</Button>}
    </Stack>
  );
}
