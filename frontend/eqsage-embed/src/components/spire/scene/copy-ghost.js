import { useEffect, useRef } from 'react';
import BABYLON from '@bjs';
import { gameController } from '../../../viewer/controllers/GameController';
import { hasScenePopup, isEditingText } from '../../../viewer/common/shortcuts';
import { previewModel } from './library/preview-model';
import { surfaceAt } from './library/gesture';
import { wheelPose, wheelSteps } from './library/placement';
import { groundFor } from './footprints';

const { Color3, MeshBuilder, StandardMaterial, Vector3 } = BABYLON;

// The preview never enters the spawn registry. Keep its rim light and
// transparency local, as the original may share the same client materials.
function copyGuide(spawn, npc) {
  const { scene, glowLayer } = gameController.ZoneController;
  const source = groundFor(spawn);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const meshes = [];
  let model, point, disposed = false;
  const material = (name, color, alpha) => {
    const m = new StandardMaterial(name, scene);
    m.disableLighting = true;
    m.emissiveColor = Color3.FromHexString(color);
    m.alpha = alpha;
    return m;
  };
  const gold = material('copy-thread', '#ffda78', 0.96);
  const light = material('copy-light', '#f2dbff', 1);
  const haze = material('copy-aura', '#b471ff', 0.23);
  const guide = (mesh, mat) => {
    mesh.material = mat;
    mesh.metadata = { zoneOverlay: true };
    mesh.isPickable = false;
    mesh.setEnabled(false);
    meshes.push(mesh);
    if (mat !== haze) glowLayer?.addIncludedOnlyMesh(mesh);
    return mesh;
  };
  const ring = guide(MeshBuilder.CreateTorus('copy-ring', {
    diameter: 3.4, thickness: 0.065, tessellation: 64,
  }, scene), light);
  const halo = guide(MeshBuilder.CreateTorus('copy-halo', {
    diameter: 3.4, thickness: 0.24, tessellation: 64,
  }, scene), haze);
  const sparks = [0.21, 0.13, 0.075].map(diameter =>
    guide(MeshBuilder.CreateSphere('copy-spark', { diameter, segments: 6 }, scene), light));
  const path = Array.from({ length: 33 }, () => Vector3.Zero());
  let thread, aura;
  const tube = (name, radius, mat, instance) => {
    const mesh = MeshBuilder.CreateTube(name, { path, radius, tessellation: 6, updatable: true, instance }, scene);
    return instance ?? guide(mesh, mat);
  };
  const height = Math.max(1, Math.min(12, (npc.size || 6) * 0.48));
  const along = (t, out) => {
    Vector3.LerpToRef(source, point, t, out);
    out.y += height + 4 * t * (1 - t) * Math.min(9, Vector3.Distance(source, point) * 0.17);
  };
  const step = wheelSteps();
  let pose = { entry: { kind: 'npc' }, heading: spawn.heading ?? 0, scale: 100, incline: 0 };
  const place = () => model?.place({ ...pose, point });
  previewModel({ kind: 'npc', row: npc, ghost: true }, scene, () => disposed).then(result => {
    if (!result) return;
    if (disposed) return result.dispose();
    model = result;
    model.root.name = 'copy-ghost';
    place();
  }).catch(error => {
    if (!disposed) console.warn('Could not preview NPC copy', error);
  });

  return {
    get heading() { return pose.heading; },
    rotate(event) {
      const direction = step(event, 'heading');
      if (!direction) return;
      pose = wheelPose(pose, 'heading', direction, false, false);
      place();
    },
    move(next) {
      if (point === next || (next && point?.equalsWithEpsilon(next, 0.001))) return;
      point = next;
      place();
      if (!point) {
        meshes.forEach(mesh => mesh.setEnabled(false));
        return;
      }
      // Use the same coordinate order as groundFor. Warn without blocking intentional stacks.
      const near = Object.values(gameController.SpawnController.spawns).some(actor => {
        const p = actor.rootNode?.position;
        return p && Math.abs(p.y - point.y) < 5 && (p.x - point.x) ** 2 + (p.z - point.z) ** 2 < 9;
      });
      light.emissiveColor = Color3.FromHexString(near ? '#ff773e' : '#f2dbff');
      ring.position.copyFrom(point);
      ring.position.y += 0.1;
      halo.position.copyFrom(ring.position);
      ring.setEnabled(true);
      halo.setEnabled(true);
      const linked = Vector3.DistanceSquared(source, point) > 0.04;
      if (linked) {
        path.forEach((v, i) => along(i / (path.length - 1), v));
        thread = tube('copy-link', 0.036, gold, thread);
        aura = tube('copy-link-glow', 0.115, haze, aura);
      }
      thread?.setEnabled(linked);
      aura?.setEnabled(linked);
      sparks.forEach(mesh => mesh.setEnabled(linked));
    },
    animate() {
      if (!point || !thread?.isEnabled()) return;
      const t = reduced ? 0.64 : performance.now() / 1450 % 1;
      sparks.forEach((mesh, i) => along((t + 1 - i * 0.034) % 1, mesh.position));
    },
    dispose() {
      disposed = true;
      model?.dispose();
      for (const mesh of meshes) {
        if (mesh.material !== haze) glowLayer?.removeIncludedOnlyMesh(mesh);
        mesh.dispose();
      }
      for (const mat of [gold, light, haze]) mat.dispose();
    },
  };
}

export function useCopyGhost(spawn, npc, drop) {
  const { canvas, ZoneController: zone, CameraController: camera } = gameController;
  const pointer = useRef(null);
  const onDrop = useRef(drop);
  onDrop.current = drop;
  useEffect(() => {
    if (!canvas) return;
    const track = e => { pointer.current = e.target === canvas ? { clientX: e.clientX, clientY: e.clientY } : null; };
    window.addEventListener('pointermove', track, true);
    window.addEventListener('pointerdown', track, true);
    return () => {
      window.removeEventListener('pointermove', track, true);
      window.removeEventListener('pointerdown', track, true);
    };
  }, [canvas]);

  useEffect(() => {
    if (!canvas || !spawn || !npc || !zone.scene) return;
    const scene = zone.scene;
    let guide, observer, lastPointer, view, snap, unique, badge;
    const origin = groundFor(spawn);
    const updateModifiers = e => {
      snap = e.altKey;
      unique = e.shiftKey;
      view = null;
    };
    const wheel = e => {
      if (e.target !== canvas) return;
      // Ctrl belongs to the copy gesture here, not browser zoom or scaling.
      e.preventDefault();
      e.stopImmediatePropagation();
      guide.rotate(e);
    };
    const stop = () => {
      if (!guide) return;
      window.removeEventListener('wheel', wheel, true);
      scene.onBeforeRenderObservable.remove(observer);
      canvas.classList.remove('sage-copying');
      badge.remove();
      guide.dispose();
      guide = null;
      view = null;
    };
    const render = () => {
      const matrix = scene.activeCamera?.getViewMatrix();
      if (!matrix || !guide) return;
      if (lastPointer !== pointer.current || !view?.equals(matrix)) {
        lastPointer = pointer.current;
        view = matrix.clone();
        const point = lastPointer && surfaceAt(lastPointer, snap);
        guide.move(point);
        badge.hidden = !point;
        if (point) {
          badge.textContent = (unique ? 'Unique · ' : '') + Vector3.Distance(origin, point).toFixed(1) + ' u';
          badge.style.left = Math.max(4, Math.min(innerWidth - 145, lastPointer.clientX + 16)) + 'px';
          badge.style.top = Math.max(4, lastPointer.clientY - 38) + 'px';
        }
      }
      guide.animate();
    };
    const down = e => {
      if (guide && e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        stop();
        return;
      }
      if (['Shift', 'Alt'].includes(e.key) && e.ctrlKey) return updateModifiers(e);
      if (e.key !== 'Control') return stop();
      if (guide || e.repeat || e.defaultPrevented || e.metaKey ||
          isEditingText(e) || hasScenePopup() || zone.pickingRaycast || camera.drag ||
          camera.play?.paused || document.pointerLockElement) return;
      updateModifiers(e);
      badge = document.createElement('div');
      badge.className = 'sage-copy-distance';
      badge.hidden = true;
      document.body.appendChild(badge);
      guide = copyGuide(spawn, npc);
      window.addEventListener('wheel', wheel, { capture: true, passive: false });
      canvas.classList.add('sage-copying');
      observer = scene.onBeforeRenderObservable.add(render);
    };
    const up = e => {
      if (e.key === 'Control' && !e.ctrlKey) stop();
      else if (guide) updateModifiers(e);
    };
    const press = e => {
      if (!guide) return;
      if (e.target !== canvas || e.button !== 0 || !e.ctrlKey || !e.isPrimary) return stop();
      e.preventDefault();
      e.stopImmediatePropagation();
      const point = surfaceAt({ clientX: e.clientX, clientY: e.clientY }, e.altKey);
      if (!point) return;
      const { heading } = guide;
      stop();
      onDrop.current(spawn, point, heading, e.shiftKey ? npc : null);
    };
    const listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true };
    window.addEventListener('keydown', down, options);
    window.addEventListener('keyup', up, options);
    window.addEventListener('pointerdown', press, options);
    window.addEventListener('pointercancel', stop, options);
    window.addEventListener('blur', stop, { signal: listeners.signal });
    document.addEventListener('visibilitychange', stop, options);
    return () => {
      listeners.abort();
      stop();
    };
  }, [canvas, zone, camera, spawn, npc]);
}
