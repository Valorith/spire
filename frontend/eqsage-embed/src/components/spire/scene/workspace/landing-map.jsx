import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Dialog, IconButton, LinearProgress, Slider } from '@mui/material';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import Public from '@mui/icons-material/Public';
import LayersOutlined from '@mui/icons-material/LayersOutlined';
import BABYLON from '@bjs';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Plane } from '@babylonjs/core/Maths/math.plane.js';
import { gameController } from '../../../../viewer/controllers/GameController';
import { frontFacing, isBoundaryMesh, isPassThroughMesh, isWaterMaterial } from '../../../../viewer/controllers/ZoneController';
import { spawnYaw } from '../../../../viewer/helpers/spawnPlacement';
import { guide } from './route-guide';

const { Vector3, Scene, Color3, SceneLoader, HemisphericLight } = BABYLON;
const position = row => new Vector3(row.y, row.z, row.x);
const floorCoords = p => [p.x, p.y, p.z].every(n => Number.isFinite(n) && Math.abs(n) < 900000);

export const safePoint = zone => ({
  x: zone.safe_x ?? 0, y: zone.safe_y ?? 0, z: zone.safe_z ?? 0, heading: zone.safe_heading ?? 0,
});

async function geometry(target, signal) {
  const cancelled = () => signal.aborted;
  const file = target.file_name?.trim().replace(/\.(s3d|eqg|glb)$/i, '');
  const asset = (file && /^[a-z0-9_-]+$/i.test(file) ? file : target.short_name).toLowerCase();
  if (!/^[a-z0-9_-]+$/i.test(asset)) throw new Error('Invalid zone asset');
  const gc = gameController;
  const cached = await gc.loadEQGltfFile('zones', asset + '.glb');
  if (cached || cancelled()) return cached;
  // Build a missing map through the existing client archive pipeline. Do not
  // replace the current zone, unload its NPCs or change the editor route.
  const { processZone } = await import('../../../zone/processZone');
  if (cancelled()) return;
  const data = await processZone(asset, { ...gc.settings, forceReload: false }, gc.rootFileSystemHandle,
    false, gc, null, signal, { deferGlobalCharacters: true });
  return data?.geometry || gc.loadEQGltfFile('zones', asset + '.glb');
}

// A temporary canvas keeps destination navigation independent of the player's
// camera. Only map geometry can be picked, even through editor overlays.
function mapView(canvas, buffer, start, pick) {
  const engine = new Engine(canvas, true, { preserveDrawingBuffer: false, stencil: false });
  const scene = new Scene(engine);
  scene.clearColor.set(0.043, 0.077, 0.12, 1);
  const camera = new ArcRotateCamera('landing-view', -Math.PI / 2, 0.44, 60, position(start), scene);
  camera.lowerRadiusLimit = 3;
  camera.upperRadiusLimit = 100000;
  camera.lowerBetaLimit = 0.015;
  camera.upperBetaLimit = 1.55;
  camera.minZ = 0.1;
  camera.maxZ = 150000;
  camera.wheelDeltaPercentage = 0.15;
  camera.inertia = 0.4;
  camera.panningInertia = 0.3;
  camera.attachControl(canvas, false);
  scene.activeCamera = camera;
  const light = new HemisphericLight('sun', Vector3.Up(), scene);
  light.intensity = 1.2;
  scene.ambientColor = new Color3(0.45, 0.45, 0.45);
  const observer = new ResizeObserver(() => engine.resize());
  observer.observe(canvas);
  const url = URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' }));
  let ground = [], top = Infinity, clear, selected, roof, frame, dead = false;
  const update = (point, cut) => {
    selected = point;
    roof = cut;
    clear?.();
    const c = position(point);
    top = cut ? c.y + 7 : Infinity;
    scene.clipPlane = cut ? new Plane(0, 1, 0, -top) : null;
    c.y += 0.23;
    const r = Math.max(1.2, camera.radius * 0.022);
    const local = (angle, scale = 1) => new Vector3(c.x - r * Math.cos(angle) * scale,
      c.y, c.z + r * Math.sin(angle) * scale);
    const h = spawnYaw(point.heading);
    const circle = Array.from({ length: 57 }, (_, i) => local(i * Math.PI / 28));
    clear = guide(scene, 'landing', [circle, [local(h - 0.55), local(h, 1.85), local(h + 0.55)],
      [c, local(h, 1.85)], [c, c.add(new Vector3(0, 5.8, 0))]]);
  };
  let startAt;
  canvas.onpointerdown = e => { startAt = e.isPrimary && !e.button ? e : null; };
  canvas.onpointerup = e => {
    if (!startAt || startAt.pointerId !== e.pointerId ||
      Math.hypot(e.clientX - startAt.clientX, e.clientY - startAt.clientY) > 4) return;
    startAt = null;
    const rect = canvas.getBoundingClientRect();
    const ray = scene.createPickingRay(e.clientX - rect.left, e.clientY - rect.top, null, camera);
    if (Number.isFinite(top) && ray.origin.y > top && ray.direction.y < 0) {
      ray.origin.addInPlace(ray.direction.scale((top - ray.origin.y) / ray.direction.y));
    }
    let best;
    for (const mesh of ground) {
      const hit = ray.intersectsMesh(mesh, false, mesh.material?.backFaceCulling ? frontFacing : undefined);
      if (hit.hit && hit.pickedPoint.y <= top && (!best || hit.distance < best.distance)) best = hit;
    }
    // The GLB handedness transform can invert the winding of visible floors.
    // Back faces were already rejected above, so only the slope matters.
    if (Math.abs(best?.getNormal(true, false)?.y) >= 0.5) pick(best.pickedPoint);
  };
  canvas.oncontextmenu = event => event.preventDefault();
  const ready = SceneLoader.ImportMeshAsync('', '', url, scene, undefined, '.glb').then(({ meshes }) => {
    if (dead) return;
    for (const mesh of meshes) {
      if (!mesh.getTotalVertices()) continue;
      if (isBoundaryMesh(mesh) || isPassThroughMesh(mesh) || isWaterMaterial(mesh)) {
        mesh.isVisible = false;
        continue;
      }
      mesh.computeWorldMatrix(true);
      ground.push(mesh);
    }
    if (!ground.length) throw new Error('No terrain found');
    const min = new Vector3(Infinity, Infinity, Infinity), max = min.scale(-1);
    for (const mesh of ground) {
      const box = mesh.getBoundingInfo().boundingBox;
      min.minimizeInPlace(box.minimumWorld);
      max.maximizeInPlace(box.maximumWorld);
    }
    frame = () => {
      camera.setTarget(Vector3.Center(min, max));
      camera.radius = Math.max(12, max.subtract(min).length() * 1.1);
      camera.beta = 0.15;
    };
    const startPoint = position(start);
    if (![ 'x', 'y', 'z' ].every(axis => startPoint[axis] >= min[axis] - 10 && startPoint[axis] <= max[axis] + 10)) frame();
    let radius = -1;
    engine.resize();
    engine.runRenderLoop(() => {
      if (dead) return;
      if (selected && Math.abs(camera.radius - radius) > radius * 0.08) {
        radius = camera.radius;
        update(selected, roof);
      }
      camera.panningSensibility = 510 / camera.radius;
      scene.render();
    });
  }).finally(() => URL.revokeObjectURL(url));
  return {
    ready, update, overview: () => frame?.(),
    focus: point => { camera.setTarget(position(point)); camera.radius = 42; camera.beta = 0.7; },
    dispose() {
      dead = true;
      observer.disconnect();
      canvas.onpointerdown = canvas.onpointerup = canvas.oncontextmenu = null;
      engine.stopRenderLoop();
      scene.dispose();
      engine.dispose();
    },
  };
}

export function LandingMap({ target, initial, onSelect, close }) {
  const [point, setPoint] = useState(() => floorCoords(initial) ? initial : safePoint(target));
  const [cut, setCut] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const view = useRef();
  const [canvas, setCanvas] = useState(null);
  useEffect(() => {
    if (!canvas) return;
    let dead = false;
    const abort = new AbortController();
    const mount = async () => {
      const buffer = await geometry(target, abort.signal);
      if (dead) return;
      if (!buffer) throw new Error();
      view.current = mapView(canvas, buffer, point, p => setPoint(v => ({ ...v, x: p.z, y: p.x, z: p.y })));
      await view.current.ready;
      if (!dead) setReady(true);
    };
    mount().catch(() => { if (!dead) setError('Map unavailable in this client'); });
    return () => {
      dead = true;
      abort.abort();
      view.current?.dispose();
      view.current = null;
    };
  }, [canvas, target]);
  useLayoutEffect(() => {
    if (ready) view.current?.update(point, cut);
  }, [ready, point, cut]);
  return <Dialog open fullWidth maxWidth="md" onClose={close} sx={{ zIndex: 200170 }}
    aria-labelledby="landing-name" PaperProps={{ className: 'sage-landing' }}>
    <header><strong id="landing-name">{target.long_name || target.short_name}</strong>
      <IconButton disabled={!ready} title="Overview" aria-label="Map overview"
        onClick={() => { setCut(false); view.current.overview(); }}><Public /></IconButton>
      <IconButton disabled={!ready} title="Frame landing" aria-label="Frame landing"
        onClick={() => view.current.focus(point)}><CenterFocusStrong /></IconButton>
      <IconButton disabled={!ready} title="Cut away above landing" aria-label="Cut away above landing"
        aria-pressed={cut} onClick={() => setCut(v => !v)}><LayersOutlined /></IconButton>
    </header>
    {error ? <p role="alert">{error}</p> : <>{!ready && <LinearProgress />}
      <canvas ref={setCanvas} tabIndex={0} aria-label="Destination terrain" /></>}
    <div className="landing-controls">
      <output>{[point.x, point.y, point.z].map(v => v.toFixed(1)).join(', ')}</output>
      <Slider aria-label="Landing heading" disabled={!ready} min={0} max={511} value={point.heading || 0}
        onChange={(_, heading) => setPoint(p => ({ ...p, heading }))} />
      <span>{Math.round((point.heading || 0) * 360 / 512)}°</span>
      <Button onClick={close}>Cancel</Button>
      <Button disabled={!ready} variant="contained" onClick={() => onSelect(point)}>Use landing</Button>
    </div>
  </Dialog>;
}
