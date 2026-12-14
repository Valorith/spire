import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, FormControlLabel, IconButton, LinearProgress, Slider, Stack } from '@mui/material';
import Route from '@mui/icons-material/Route';
import PlayArrow from '@mui/icons-material/PlayArrow';
import Pause from '@mui/icons-material/Pause';
import Replay from '@mui/icons-material/Replay';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { SpawnGrid } from '../nav-bar/spawn-nav/spawn-grid';
import { ScenePanel } from './scene-panel';
import { RouteSketch } from './workspace/route-sketch';
import { previewId, useDraftActor, atPoint } from './draft-actor';
import { gameController } from '../../../viewer/controllers/GameController';
import { patrolRoute, patrolSample } from '../../../viewer/helpers/patrol';
import { spawnYaw } from '../../../viewer/helpers/spawnPlacement';

function PatrolPlayer({ path, spawn, npc }) {
  const [running, setRunning] = useState(true);
  const [pauses, setPauses] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [time, setTime] = useState(0);
  const clock = useRef(0);
  const route = useMemo(() => patrolRoute(path.points, path.grid.type,
    Math.max(1, (Number(npc.walkspeed) || 0.7) * 9), pauses), [path, pauses, npc.walkspeed]);
  const initial = useMemo(() => {
    const { x, y, z } = path.points[0];
    return new Vector3(y, z, x);
  }, [path]);
  const status = useDraftActor(npc, initial, spawn.heading, spawn.id, true);
  const seek = value => {
    clock.current = value;
    setTime(value);
  };
  useEffect(() => {
    if (status !== 'ready' || !route.duration) {
      return;
    }
    const { SpawnController: actors, currentScene: scene } = gameController;
    const actor = actors.spawns[previewId];
    if (!actor) {
      return;
    }
    const root = actor.rootNode;
    const offset = root.position.y - actors.getSpawnGroundY(actor);
    const groups = actor.animationGroups;
    const walk = groups.find(g => /^(l01$|walk|.*[_-]walk[_-])/i.test(actor.getAnimationBaseName(g)));
    const idle = actor.getPreferredVisualAnimationGroup();
    let active;
    for (const group of groups) {
      if (group.isPlaying) {
        group.stop();
      }
    }
    let last = -1;
    const tick = () => {
      if (!root || root.isDisposed()) {
        return;
      }
      if (running) {
        clock.current = Math.min(route.duration,
          clock.current + Math.min(0.15, scene.getEngine().getDeltaTime() / 1000) * speed);
      }
      if (clock.current === last) {
        return;
      }
      last = clock.current;
      const sample = patrolSample(route, last);
      root.position.set(sample.y, sample.z + offset, sample.x);
      actor.instance?.position.copyFrom(root.position);
      root.rotation.y = spawnYaw(sample.heading);
      root.metadata.spawnGroundY = sample.z;
      const next = running && sample.moving && walk ? walk : idle;
      if (next !== active) {
        active?.stop();
        next?.start(true, speed);
        active = next;
      }
      setTime(last);
      if (last >= route.duration) {
        setRunning(false);
      }
    };
    scene.registerBeforeRender(tick);
    return () => {
      scene.unregisterBeforeRender(tick);
      if (!root.isDisposed()) {
        active?.stop();
      }
    };
  }, [route, status, speed, running]);
  const sample = patrolSample(route, time);
  if (status === 'missing') {
    return <span>Model unavailable in this client</span>;
  }
  if (!sample) {
    return <span>Place two different waypoints to preview the route.</span>;
  }
  return <Stack spacing={1}>
    {status !== 'ready' && <LinearProgress />}
    <div className="scene-route">
      <IconButton aria-label={running ? 'Pause route' : 'Play route'} onClick={() => {
        if (time >= route.duration) {
          seek(0);
        }
        setRunning(v => !v);
      }}>{running ? <Pause /> : <PlayArrow />}</IconButton>
      <span>Waypoint {sample.number}</span>
      <small>{time.toFixed(1)} / {route.duration.toFixed(1)}s</small>
      <IconButton aria-label="Restart route" onClick={() => {
        seek(0);
        setRunning(true);
      }}><Replay /></IconButton>
    </div>
    <Slider value={time} aria-label="Route position" max={route.duration} step={0.01}
      onChange={(_, value) => {
        setRunning(false);
        seek(value);
      }} />
    <div className="scene-switch">
      {[0.5, 1, 2, 4].map(rate => <button key={rate} type="button" aria-pressed={speed === rate}
        onClick={() => setSpeed(rate)}>{rate}×</button>)}
    </div>
    <FormControlLabel label="Include waypoint pauses" control={<Checkbox size="small" checked={pauses}
      onChange={(_, value) => {
        setPauses(value);
        seek(0);
      }} />} />
  </Stack>;
}

export function Patrol({ spawn, npc, onClose }) {
  const [busy, setBusy] = useState(false);
  const [index, setIndex] = useState(0);
  const [pick, setPick] = useState(null);
  const [preview, setPreview] = useState(null);
  const [drawing, setDrawing] = useState(null);
  const close = () => {
    if (pick) {
      setPick(null);
    } else if (preview) {
      setPreview(null);
    } else {
      onClose();
    }
  };
  if (drawing) return <RouteSketch path={drawing.path} spawn={spawn} npc={npc} Player={PatrolPlayer}
    close={() => setDrawing(null)} saved={onClose} />;
  return <ScenePanel title={preview ? 'Walk waypoints' : 'Patrol'} icon={Route}
    closeText={pick ? 'Cancel' : preview ? 'Back' : 'Close'}
    detail={spawn.pathgrid ? `Grid #${spawn.pathgrid}` : ''} onClose={close} busy={busy}
    onPoint={pick && (point => {
      setPick(null);
      const { x, y, z } = atPoint(point, 0);
      pick({ x, y, z });
    })}>
    {preview && <PatrolPlayer path={preview} spawn={spawn} npc={npc} />}
    {pick && <span>Pick a point on the ground</span>}
    <div className="scene-grid" hidden={!!(preview || pick)}>
      <SpawnGrid {...{ spawn, index, setIndex, busy, setBusy }} pickLocation={commit => setPick(() => commit)}
        preview={(path, locked) => <Stack direction="row" spacing={1}>
          <Button disabled={locked || path?.points.length > 512} startIcon={<Route />} variant="contained"
            onClick={() => setDrawing({ path })}>Draw route</Button>
          {path?.points.length > 1 && <Button disabled={busy} startIcon={<PlayArrow />} variant="outlined"
            onClick={() => setPreview(path)}>Walk waypoints</Button>}
        </Stack>} />
    </div>
  </ScenePanel>;
}
