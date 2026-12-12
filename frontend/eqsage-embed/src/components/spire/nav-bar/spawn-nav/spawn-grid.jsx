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
import { gridEditor } from './grid-edits';
import { RecordConflict } from '../../record-edit';

const wanderTypes = [
  'Circular', 'Random 10', 'Random', 'Patrol', 'One way (repop)',
  'Random 5 in sight', 'One way (depop)', 'Center point',
  'Random center point', 'Random path',
];
const pauseTypes = ['Random half', 'Full', 'Random'];
const noPoints = [];

export function SpawnGrid({ spawn, index, setIndex, busy, setBusy, pickLocation }) {
  const { selectedZone, Spire } = useMainContext();
  const { spawns, setSpawns, trackEdit, flushSpawn } = useZoneContext();
  const { openAlert } = useAlertContext();
  const confirm = useConfirm();
  const [grid, setGrid] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [available, setAvailable] = useState(null);
  const [reload, setReload] = useState(0);
  const editor = useMemo(() => gridEditor(Spire, Number(selectedZone.zoneidnumber)),
    [Spire, selectedZone.zoneidnumber]);
  const { id, pathgrid } = spawn;
  const points = spawn.grid ?? noPoints;
  const point = points[index];
  const locked = busy || Boolean(pathgrid && grid?.id !== pathgrid);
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
  const publish = useCallback((gridId, rows) => {
    const changes = { grid: rows, pathgrid: gridId };
    const matches = (s) => s.id === id || (gridId && s.pathgrid === gridId);
    setSpawns((list) => list.map((s) => matches(s) ? { ...s, ...changes } : s));
    for (const visual of Object.values(controller.spawns)) {
      if (visual.spawnEntry && matches(visual.spawnEntry)) {
        Object.assign(visual.spawnEntry, changes);
      }
    }
  }, [id, controller, setSpawns]);

  useEffect(() => {
    let current = true;
    setLoadError(false);
    if (!pathgrid) {
      setGrid(null);
      return;
    }
    editor.read(pathgrid).then(({ grid, points }) => {
      if (!current) {
        return;
      }
      publish(pathgrid, points);
      setGrid(grid);
      setIndex((old) => Math.max(0, Math.min(old, points.length - 1)));
    }).catch(() => {
      if (!current) {
        return;
      }
      setGrid(null);
      setLoadError(true);
      openAlert(`Cannot load grid #${pathgrid}`, 'warning');
    });
    return () => {
      current = false;
    };
  }, [editor, pathgrid, publish, setIndex, openAlert, reload]);

  const run = (action, operation) => {
    if (busy) {
      return;
    }
    setBusy(true);
    trackEdit((async () => {
      try {
        await operation();
      } catch (error) {
        openAlert(error instanceof RecordConflict
          ? 'Path changed on the server. Check the latest values before retrying.'
          : `Could not ${action}`, 'warning');
        // A delete followed by renumbering can fail part way through.
        // Re-read the actual rows before allowing another edit.
        setGrid(null);
        setReload((count) => count + 1);
      } finally {
        setBusy(false);
      }
    })());
  };

  const savePoint = (entry, changes) => {
    if (locked || !entry) {
      return false;
    }
    run('save waypoint', async () => {
      const saved = await editor.update(entry, changes);
      publish(pathgrid, points.map((p) => p === entry ? saved : p));
    });
    return true;
  };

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
      setGrid(await editor.saveGrid(grid, { [key]: value }));
    });
  };

  const add = (location) => run('add waypoint', async () => {
    await flushSpawn(id);
    const current = controller.spawns[id]?.spawnEntry ?? spawn;
    const result = await editor.add(current, points, location);
    publish(result.point.gridid, [...points, result.point]);
    setIndex(points.length);
  });

  const attach = (row) => run('attach grid', async () => {
    const { grid, points } = await editor.read(row.id);
    await flushSpawn(id);
    await editor.link(spawn, grid.id);
    publish(grid.id, points);
    setGrid(grid);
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
      const remaining = await editor.deletePoint(points, index);
      publish(pathgrid, remaining);
      setIndex(Math.min(index, remaining.length - 1));
    });
  };

  const focus = () => {
    gameController.CameraController.goTo(
      eqtoBabylonVector(point.x + 8, point.y + 8, point.z + 6),
      eqtoBabylonVector(point.x, point.y, point.z + 1), 340
    );
  };

  const unlink = async () => {
    try {
      await confirm({ title: 'Detach grid', description: `Remove grid #${pathgrid} from spawn #${id}? Other spawns keep this path.` });
    } catch {
      return;
    }
    run('detach grid', async () => {
      await flushSpawn(id);
      await editor.link(controller.spawns[id]?.spawnEntry ?? spawn, 0);
      publish(0, []);
      setIndex(0);
    });
  };

  return (
    <Stack spacing={1.25}>
      <Stack direction="row" alignItems="center">
        {!pathgrid ? (
          <Autocomplete
            fullWidth size="small" disabled={busy} value={null} options={available ?? []}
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
              select fullWidth size="small" label={`${shared ? 'Shared grid' : 'Grid'} #${pathgrid}`}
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
      {loadError && <Button disabled={busy} onClick={() => setReload((n) => n + 1)}>Retry grid</Button>}
      <Stack direction="row" spacing={0.75}>
        <Button fullWidth size="small" variant="outlined" disabled={locked} onClick={() => pickLocation(add)}>
          Place waypoint
        </Button>
        {point && grid && <>
          <Button fullWidth size="small" variant="outlined" disabled={locked}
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
      {Boolean(pathgrid) && <Button disabled={busy} onClick={unlink}>Detach grid</Button>}
    </Stack>
  );
}
