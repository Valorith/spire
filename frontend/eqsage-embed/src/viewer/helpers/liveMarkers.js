import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { liveNameplates } from './liveNameplates';
import { liveModels, putTransform } from './liveModels';
import { liveGroundY, LivePositions } from './livePositions.js';
import { pickLiveActor } from './liveSelection';

export const liveKinds = ['Players', 'NPCs', 'Pets', 'Corpses'];
export const colors = ['#45e8ff', '#ffc653', '#d3a1ff', '#f29884'];

// Feet rings identify the groups. A directional marker stands in
// only while a client model is loading or if its archive is unavailable.
function batch(scene, kind, ring = false, name) {
  const mesh = new Mesh(name ?? (ring ? 'live-ring-' : 'live-') + liveKinds[kind], scene);
  if (ring) {
    const vertices = [], indices = [];
    for (let i = 0; i < 48; i++) {
      const angle = i * Math.PI / 24;
      for (const r of [1, .956]) vertices.push(Math.cos(angle) * r, 0, Math.sin(angle) * r);
      const n = i * 2, next = (n + 2) % 96;
      indices.push(n, n + 1, next, next, n + 1, next + 1);
    }
    mesh.setVerticesData('position', vertices);
    mesh.setIndices(indices);
  } else {
    mesh.setVerticesData('position', [-1.65,0,0, .85,0,-.88, .85,0,.88, .3,.88,0, .3,-.88,0]);
    mesh.setIndices([0,1,3, 1,2,3, 2,0,3, 0,4,1, 1,4,2, 2,4,0]);
  }
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.doNotSyncBoundingInfo = true;
  const material = new StandardMaterial(mesh.name, scene);
  material.disableLighting = true;
  material.backFaceCulling = false;
  material.emissiveColor = Color3.FromHexString(colors[kind]);
  mesh.material = material;
  mesh.setEnabled(false);
  return { mesh, material, count: 0, buffer: null };
}

export function liveMarkers(controller, onRoster, onSelect) {
  const { ZoneController: zone, SpawnController: spawns, CameraController: camera } = controller;
  const scene = zone.scene;
  const groups = [false, true].flatMap(ring => liveKinds.map((_, kind) => batch(scene, kind, ring)));
  const positions = new LivePositions();
  const models = liveModels(controller, scene, positions);
  const plates = liveNameplates(scene, spawns);
  let lastView, lastProjection;
  const visible = liveKinds.map(() => true);
  const previous = new Vector3(Infinity, 0, 0);
  const tracked = new Vector3();
  let following = null;
  let selected = null;
  let summoning = false;
  let destination = null;
  let place = null;
  let highlight;
  let hidden = null;
  let restore = false;

  function select(actor, summon = false) {
    if (actor && positions.actors.get(actor.id) !== actor) return;
    if (actor === selected && summoning === summon) return;
    selected = actor;
    summoning = summon;
    destination = place = null;
    positions.dirty = true;
    models.prioritize(actor);
    onSelect(actor, summon);
  }

  function occupied(p) {
    for (const actor of positions.actors.values()) {
      if (Math.abs(actor.z - (actor.offset ?? 0) - p.y) > 3) continue;
      const clearance = Math.max(2, (actor.size || 6) * (actor.category === 3 ? .6 : .4));
      if ((actor.y - p.x) ** 2 + (actor.x - p.z) ** 2 < clearance ** 2) return true;
    }
    return false;
  }

  function click(event, preview = false) {
    if (place && selected) {
      const hit = zone.pickZoneSurface(event, { objects: true });
      const p = hit?.pickedPoint;
      // Babylon orients the face normal towards the click ray. Reject
      // walls and the underside of floors, even with smoothed vertices.
      if (!p || (hit.getNormal(true, false)?.y ?? 0) < .5 || (preview && occupied(p))) {
        if (preview || !place(null)) return;
        destination = null;
        positions.dirty = true;
        return;
      }
      if (!place({ x: p.z, y: p.x, z: p.y + (selected.offset || 0) })) return;
      destination = p;
      positions.dirty = true;
      return;
    }
    select(pickLiveActor(zone, event, positions.actors, visible, plates) ?? null);
  }

  function render() {
    const eye = scene.activeCamera.position;
    if (spawns.zoneSpawnsNode !== hidden) {
      hidden = spawns.zoneSpawnsNode;
      restore = hidden?.isEnabled(false);
    }
    if (hidden?.isEnabled(false)) hidden.setEnabled(false);
    const view = scene.activeCamera.getViewMatrix().updateFlag;
    const projection = scene.activeCamera.getProjectionMatrix().updateFlag;
    if (!positions.step(performance.now()) && previous.equals(eye) &&
        view === lastView && projection === lastProjection) return;
    lastView = view;
    lastProjection = projection;
    if (following) {
      eye.addInPlaceFromFloats(following.y - tracked.x, following.z - tracked.y, following.x - tracked.z);
      tracked.set(following.y, following.z, following.x);
    }
    previous.copyFrom(eye);
    for (const group of groups) group.count = 0;
    for (const a of positions.actors.values()) {
      if (!visible[a.category]) continue;
      const ready = !!a.model?.parts.length;
      if (a.moved) {
        a.groundY = liveGroundY(a, a.spawn ? spawns.spawns[a.spawn]?.rootNode : null);
        if (ready) a.model.dirty = true;
      }
      a.moved = false;
      const group = groups[a.category + (ready ? liveKinds.length : 0)];
      const offset = group.count++ * 16;
      if (!group.buffer || offset === group.buffer.length) {
        const next = new Float32Array(Math.max(16 * 32, offset * 2));
        if (group.buffer) next.set(group.buffer);
        group.buffer = next;
        group.mesh.thinInstanceSetBuffer('matrix', next, 16, false);
      }
      const distance = Math.hypot(eye.x - a.y, eye.y - a.z, eye.z - a.x);
      plates.place(a, distance);
      const radius = ready ? Math.max(1, a.size * (a.category === 3 ? .53 : .31), distance * .005) : Math.max(.8, distance * .006);
      const ring = radius * (following === a ? 1.12 : 1);
      putTransform(group.buffer, group.count - 1, a, ring,
        ready ? a.groundY + .12 : a.z);
      if (selected === a) {
        if (!highlight) {
          highlight = batch(scene, 1, true, 'live-selection');
          highlight.material.emissiveColor = Color3.FromHexString('#fff4b0');
        }
        highlight.mesh.setEnabled(true);
        highlight.mesh.scaling.setAll(destination ? 1.6 : ring * 1.09);
        if (destination) highlight.mesh.position.set(destination.x, destination.y + .12, destination.z);
        else highlight.mesh.position.set(a.y, a.groundY + .14, a.x);
      }
    }
    if (!selected && highlight) highlight.mesh.setEnabled(false);
    plates.layout(scene.activeCamera);
    models.draw(visible);
    for (const { mesh, count } of groups) {
      if (mesh.isEnabled(false) !== !!count) mesh.setEnabled(!!count);
      if (!count) continue;
      mesh.thinInstanceCount = count;
      mesh.thinInstanceBufferUpdated('matrix');
    }
  }

  camera.liveClick = click;
  scene.registerBeforeRender(render);
  return {
    scene,
    select,
    placement(callback, summon = false) {
      place = callback;
      destination = null;
      positions.dirty = true;
      if (summon) {
        // Preview the ground in front of the editor camera. Looking out
        // over a void leaves the user in manual placement mode.
        const rect = scene.getEngine().getRenderingCanvas().getBoundingClientRect();
        for (const [x, y] of [[.5, .8], [.3, .73], [.7, .73], [.5, .6]]) {
          click({ clientX: rect.left + rect.width * x, clientY: rect.top + rect.height * y }, true);
          if (destination) break;
        }
      }
    },
    contains(actor) {
      return positions.actors.get(actor.id) === actor;
    },
    current(actor) {
      return selected === actor && positions.actors.get(actor.id) === actor && visible[actor.category];
    },
    apply(frame) {
      if (positions.apply(frame, performance.now())) {
        models.reconcile();
        if (following && positions.actors.get(following.id) !== following) following = null;
        if (selected && positions.actors.get(selected.id) !== selected) select(null);
        onRoster([...positions.actors.values()], following?.id);
      }
    },
    filter(kind, enabled) {
      visible[kind] = enabled;
      if (!enabled && selected?.category === kind) select(null);
      models.refilter();
      positions.dirty = true;
    },
    follow(id, choose = false, once = false) {
      following = positions.actors.get(id);
      if (choose) select(following ?? null);
      if (following) {
        tracked.set(following.y, following.z, following.x);
        const height = Math.max(2, following.size || 6);
        const target = tracked.clone();
        const corpse = following.category === 3;
        target.y = (following.groundY ?? following.z) + height * (corpse ? .2 : .54);
        // Use the editor's wall and ceiling clearance checks once on
        // selection. Subsequent movement only translates the camera.
        const distance = Math.max(8, height * (scene.getEngine().getRenderingCanvas().clientWidth <= 540 ? 3 : 2.3));
        // Edit's spawn roots are hidden. Supply the visible live bodies to
        // the same camera test so it doesn't frame a bystander instead.
        const nearby = [];
        for (const other of positions.actors.values()) {
          if (other === following || !visible[other.category]) continue;
          const range = Math.hypot(other.y - target.x, other.x - target.z);
          if (range < .5 || range > distance + 1) continue;
          const y = other.groundY ?? other.z;
          const width = other.model?.radius * other.scale * 2 || other.size * .6;
          const top = other.model?.top * other.scale || other.size;
          nearby.push({
            rootNode: { position: { x: other.y, z: other.x } },
            getVisualBounds: () => ({ minimum: { y }, maximum: { y: y + top }, width, depth: width }),
          });
        }
        const eye = camera.findSelectionView(
          { target, height, heading: following.yaw - Math.PI / 2, span: height * .6, nearby },
          { distance, rise: Math.max(2, height * (corpse ? 1.2 : .58)), minReach: .64 },
        );
        camera.goTo(eye ?? target.add(new Vector3(-distance, height, 0)), target);
        if (once) following = null;
      }
      positions.dirty = true;
    },
    dispose() {
      if (camera.liveClick === click) camera.liveClick = null;
      selected = destination = place = null;
      scene.unregisterBeforeRender(render);
      highlight?.mesh.dispose();
      highlight?.material.dispose();
      plates.dispose();
      models.dispose();
      for (const {mesh, material} of groups) {
        mesh.dispose();
        material.dispose();
      }
      if (hidden && !hidden.isDisposed()) hidden.setEnabled(restore);
    },
  };
}
