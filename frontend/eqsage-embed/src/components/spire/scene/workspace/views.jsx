import React, { useState } from 'react';
import { Button, IconButton, Slider, Stack, TextField } from '@mui/material';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import Layers from '@mui/icons-material/Layers';
import BookmarkBorder from '@mui/icons-material/BookmarkBorder';
import Add from '@mui/icons-material/Add';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import DirectionsRun from '@mui/icons-material/DirectionsRun';
import PhotoCameraOutlined from '@mui/icons-material/PhotoCameraOutlined';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';
import { useMainContext } from '../../../main/context';
import { gameController } from '../../../../viewer/controllers/GameController';
import { defaultView, filtered, sceneView } from '../../../../viewer/helpers/sceneVisibility';
import { ScenePanelFrame } from '../scene-panel';
import { readSetting, writeSetting } from './preferences';
import { useView } from './visibility';

const names = { npc: 'NPCs', door: 'Doors', object: 'Objects', groundSpawn: 'Ground items',
  trap: 'Traps', zonePoint: 'Zone points' };

export function LayersPanel({ locations, session, close }) {
  const { ZoneController: zone, CameraController: controller } = gameController;
  const { set } = sceneView(zone.scene);
  const view = useView();
  const { layers, floor, isolated, depth } = view;
  const currentFloor = () => {
    if (session) return session.player.feet.y;
    const { camera } = controller;
    const hit = zone.pickVisibleSurface(camera.getForwardRay(100000));
    return (hit || zone.pickVisibleSurface(new Ray(camera.position, Vector3.Down())))?.pickedPoint.y ?? camera.position.y;
  };
  return <ScenePanelFrame title="Scene layers" icon={Layers} onClose={close}
    actions={<Button disabled={!filtered(view)} onClick={() => set(defaultView)}>Reset</Button>}>
    <Stack spacing={1}>
      {isolated && <Button variant="outlined" onClick={() => set({ isolated: null })}>
        End isolation · {isolated.size}</Button>}
      <div className="scene-layers">
        {Object.entries(names).map(([key, name]) => {
          const enabled = layers[key];
          const Icon = enabled ? Visibility : VisibilityOff;
          const failed = locations.failed[key];
          return <button key={key} type="button" aria-pressed={enabled} disabled={!!isolated}
            onClick={() => set({ layers: { ...layers, [key]: !enabled } })}>
            <Icon />{name}{failed && <span role="alert">Unavailable</span>}
          </button>;
        })}
      </div>
      <Button disabled={!layers.groundSpawn || !!isolated} aria-pressed={view.areas}
        variant={view.areas ? 'outlined' : 'text'} onClick={() => set({ areas: !view.areas })}>Item areas</Button>
      <div className="scene-switch">
        <button type="button" disabled={!!isolated} aria-pressed={floor === null}
          onClick={() => set({ floor: null })}>All floors</button>
        <button type="button" disabled={!!isolated} aria-pressed={floor !== null}
          onClick={() => set({ floor: Math.round(currentFloor()) })}>Current floor</button>
      </div>
      {floor !== null && !isolated && <>
        <div className="door-motion">
          <span>Height</span>
          <input type="number" aria-label="Floor height" value={floor} onChange={e => {
            if (Number.isFinite(e.target.valueAsNumber)) set({ floor: e.target.valueAsNumber });
          }} />
        </div>
        <div className="door-motion"><span>Range</span>
          <Slider min={2} max={100} value={depth} aria-label="Floor range" onChange={(_, depth) => set({ depth })} />
          <span>±{depth}</span>
        </div>
      </>}
    </Stack>
  </ScenePanelFrame>;
}

const coordinates = v => Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n) && Math.abs(n) < 1000000);
function validViews(key) {
  const saved = readSetting(key, []);
  if (!Array.isArray(saved)) return [];
  return saved.filter(v => typeof v?.name === 'string' && coordinates(v.position) && coordinates(v.rotation) &&
    (!v.feet || coordinates(v.feet)) && Number.isFinite(v.distance)).slice(0, 40);
}

export function Bookmarks({ session, close }) {
  const { selectedZone } = useMainContext();
  const { CameraController: controller } = gameController;
  const key = 'bookmarks.' + selectedZone.short_name + '.' + (selectedZone.version ?? 0);
  const [views, setViews] = useState(() => validViews(key));
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const update = list => {
    if (!writeSetting(key, list)) return setError('Browser storage unavailable.');
    setError('');
    setViews(list);
    setName('');
  };
  const taken = views.some(v => v.name.toLowerCase() === name.trim().toLowerCase());
  const add = () => {
    const { camera } = controller;
    if (!name.trim() || taken || views.length >= 40) return;
    update([{ name: name.trim(), position: camera.position.asArray(), rotation: camera.rotation.asArray(),
      feet: session?.player.feet.asArray(), distance: session?.distance ?? 0 }, ...views]);
  };
  const visit = v => {
    const rotation = Vector3.FromArray(v.rotation);
    if (session) {
      if (!session.visit(Vector3.FromArray(v.feet ?? v.position), rotation, v.distance)) {
        return setError('No safe landing at this bookmark.');
      }
    } else {
      const { camera } = controller;
      // The panel restores its own temporary camera when it undocks.
      requestAnimationFrame(() => {
        if (controller.camera !== camera || camera.isDisposed() || controller.play) return;
        controller.rememberView();
        controller.restoreNearPlane();
        camera.position.copyFromFloats(...v.position);
        camera.rotation.copyFrom(rotation);
      });
    }
    close();
  };
  return <ScenePanelFrame title="Bookmarks" icon={BookmarkBorder} onClose={close} error={error}>
    <Stack spacing={1}>
      <Stack direction="row">
        <TextField fullWidth size="small" label="Bookmark name" value={name} inputProps={{ maxLength: 48 }}
          error={taken} onChange={e => setName(e.target.value)} onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) add();
          }} />
        <IconButton aria-label="Save viewpoint" disabled={taken || !name.trim() || views.length >= 40} onClick={add}>
          <Add />
        </IconButton>
      </Stack>
      {views.map(v => <div key={v.name} className="scene-view">
        <Button startIcon={v.feet ? <DirectionsRun /> : <PhotoCameraOutlined />}
          onClick={() => visit(v)}>{v.name}</Button>
        <IconButton aria-label={'Remove ' + v.name} onClick={() => update(views.filter(x => x !== v))}>
          <DeleteOutline />
        </IconButton>
      </div>)}
    </Stack>
  </ScenePanelFrame>;
}
