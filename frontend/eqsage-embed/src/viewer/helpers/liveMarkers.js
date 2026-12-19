import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { liveNameplates } from './liveNameplates';
import { liveModels, putTransform } from './liveModels';
import { liveGroundY, LivePositions } from './livePositions.js';

export const liveKinds = ['Players', 'NPCs', 'Pets'];
export const colors = ['#45e8ff', '#ffc653', '#d3a1ff'];

// Feet rings identify the three groups. A directional marker stands in
// only while a client model is loading or if its archive is unavailable.
function batch(scene, kind, ring = false) {
  const mesh = new Mesh((ring ? 'live-ring-' : 'live-') + liveKinds[kind], scene);
  if (ring) {
    const vertices = [], indices = [];
    for (let i = 0; i < 24; i++) {
      const angle = i * Math.PI / 12;
      for (const r of [1, .91]) vertices.push(Math.cos(angle) * r, 0, Math.sin(angle) * r);
      const n = i * 2, next = (n + 2) % 48;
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

export function liveMarkers(controller, onRoster) {
  const { ZoneController: zone, SpawnController: spawns, CameraController: camera } = controller;
  const scene = zone.scene;
  const groups = [false, true].flatMap(ring => liveKinds.map((_, kind) => batch(scene, kind, ring)));
  const positions = new LivePositions();
  const models = liveModels(controller, scene, positions);
  const plates = liveNameplates(scene, spawns);
  let lastView, lastProjection;
  const visible = [true, true, true];
  const previous = new Vector3(Infinity, 0, 0);
  const tracked = new Vector3();
  let following = null;
  let hidden = null;
  let restore = false;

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
      if (!visible[a.kind]) continue;
      const ready = !!a.model?.parts.length;
      if (a.moved) {
        a.groundY = liveGroundY(a, a.spawn ? spawns.spawns[a.spawn]?.rootNode : null);
        if (ready) a.model.dirty = true;
      }
      a.moved = false;
      const group = groups[a.kind + (ready ? 3 : 0)];
      const offset = group.count++ * 16;
      if (!group.buffer || offset === group.buffer.length) {
        const next = new Float32Array(Math.max(16 * 32, offset * 2));
        if (group.buffer) next.set(group.buffer);
        group.buffer = next;
        group.mesh.thinInstanceSetBuffer('matrix', next, 16, false);
      }
      const distance = Math.hypot(eye.x - a.y, eye.y - a.z, eye.z - a.x);
      plates.place(a, distance);
      const radius = ready ? Math.max(1, a.size * .31, distance * .005) : Math.max(.8, distance * .006);
      putTransform(group.buffer, group.count - 1, a, radius * (following === a ? 1.4 : 1),
        ready ? a.groundY + .12 : a.z);
    }
    plates.layout(scene.activeCamera);
    models.draw(visible);
    for (const { mesh, count } of groups) {
      if (mesh.isEnabled(false) !== !!count) mesh.setEnabled(!!count);
      if (!count) continue;
      mesh.thinInstanceCount = count;
      mesh.thinInstanceBufferUpdated('matrix');
    }
  }

  scene.registerBeforeRender(render);
  return {
    apply(frame) {
      if (positions.apply(frame, performance.now())) {
        models.reconcile();
        if (following && positions.actors.get(following.id) !== following) following = null;
        onRoster([...positions.actors.values()], following?.id);
      }
    },
    filter(kind, enabled) {
      visible[kind] = enabled;
      models.refilter();
      positions.dirty = true;
    },
    follow(id) {
      following = positions.actors.get(id);
      if (following) {
        tracked.set(following.y, following.z, following.x);
        const height = Math.max(2, following.size || 6);
        const target = tracked.clone();
        target.y = (following.groundY ?? following.z) + height * .54;
        // Use the editor's wall and ceiling clearance checks once on
        // selection. Subsequent movement only translates the camera.
        const distance = Math.max(8, height * 2.3);
        const eye = camera.findSelectionView(
          { target, height, heading: following.yaw - Math.PI / 2, span: height * .6 },
          { distance, rise: Math.max(2, height * .58), minReach: .64 },
        );
        camera.goTo(eye ?? target.add(new Vector3(-distance, height, 0)), target);
      }
      positions.dirty = true;
    },
    dispose() {
      scene.unregisterBeforeRender(render);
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
