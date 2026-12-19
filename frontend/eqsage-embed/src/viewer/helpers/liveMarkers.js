import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { LivePositions } from './livePositions.js';

export const liveKinds = ['Players', 'NPCs', 'Pets'];
export const colors = ['#45e8ff', '#ffc653', '#d3a1ff'];

// A faceted arrow with its nose on local -X, like the editor's heading guide.
// At most three draws regardless of population. Never a pick or collision target.
function batch(scene, kind) {
  const mesh = new Mesh('live-' + liveKinds[kind], scene);
  mesh.setVerticesData('position', [-1.65,0,0, .85,0,-.88, .85,0,.88, .3,.88,0, .3,-.88,0]);
  mesh.setIndices([0,1,3, 1,2,3, 2,0,3, 0,4,1, 1,4,2, 2,4,0]);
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
  const groups = liveKinds.map((_, kind) => batch(scene, kind));
  const positions = new LivePositions();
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
    if (!positions.step(performance.now()) && previous.equals(eye)) return;
    if (following) {
      eye.addInPlaceFromFloats(following.y - tracked.x, following.z - tracked.y, following.x - tracked.z);
      tracked.set(following.y, following.z, following.x);
    }
    previous.copyFrom(eye);
    for (const group of groups) group.count = 0;
    for (const a of positions.actors.values()) {
      if (!visible[a.kind]) continue;
      const group = groups[a.kind];
      const offset = group.count++ * 16;
      if (!group.buffer || offset === group.buffer.length) {
        const next = new Float32Array(Math.max(16 * 32, offset * 2));
        if (group.buffer) next.set(group.buffer);
        group.buffer = next;
        group.mesh.thinInstanceSetBuffer('matrix', next, 16, false);
      }
      const m = group.buffer;
      const distance = Math.hypot(eye.x - a.y, eye.y - a.z, eye.z - a.x);
      const scale = Math.max(.8, distance * .006) * (following === a ? 1.5 : 1);
      const cos = scale * Math.cos(a.yaw), sin = scale * Math.sin(a.yaw);
      m[offset] = cos;
      m[offset + 2] = -sin;
      m[offset + 5] = scale;
      m[offset + 8] = sin;
      m[offset + 10] = cos;
      m[offset + 12] = a.y;
      m[offset + 13] = a.z;
      m[offset + 14] = a.x;
      m[offset + 15] = 1;
    }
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
        if (following && positions.actors.get(following.id) !== following) following = null;
        onRoster([...positions.actors.values()], following?.id);
      }
    },
    filter(kind, enabled) {
      visible[kind] = enabled;
      positions.dirty = true;
    },
    follow(id) {
      following = positions.actors.get(id);
      if (following) {
        tracked.set(following.y, following.z, following.x);
        camera.goTo(tracked.add(new Vector3(-14, 12, 0)), tracked);
      }
      positions.dirty = true;
    },
    dispose() {
      scene.unregisterBeforeRender(render);
      for (const {mesh, material} of groups) {
        mesh.dispose();
        material.dispose();
      }
      if (hidden && !hidden.isDisposed()) hidden.setEnabled(restore);
    },
  };
}
