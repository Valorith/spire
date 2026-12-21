import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { combatColor } from './liveCombatRim.js';
import { liveNameplates } from './liveNameplates';
import { liveModels, putTransform } from './liveModels';
import { isLiveCorpse, liveGroundY, LiveKind, LivePositions } from './livePositions.js';
import { pickLiveActor } from './liveSelection';

export const liveKinds = ['Players', 'NPCs', 'Pets', 'Corpses'];
export const colors = ['#45e8ff', '#ffc653', '#d3a1ff', '#f29884'];

// Feet rings identify the groups. A directional marker stands in
// only while a client model is loading or if its archive is unavailable.
function batch(scene, name, color, { ring = false, feather = false, alpha = 1 } = {}) {
  const mesh = new Mesh(name, scene);
  if (ring) {
    const vertices = [], indices = [], tints = [];
    const radii = [1, feather ? .64 : .956];
    for (let i = 0; i < 48; i++) {
      const angle = i * Math.PI / 24;
      for (const r of radii) vertices.push(Math.cos(angle) * r, 0, Math.sin(angle) * r);
      if (feather) tints.push(1, 1, 1, 1, 1, 1, 1, 0);
      const n = i * 2, next = (n + 2) % 96;
      indices.push(n, n + 1, next, next, n + 1, next + 1);
    }
    if (feather) {
      mesh.setVerticesData('color', tints);
      mesh.hasVertexAlpha = true;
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
  material.emissiveColor = Color3.FromHexString(color);
  material.alpha = alpha;
  mesh.material = material;
  mesh.setEnabled(false);
  return { mesh, material, members: [], count: 0, buffer: null, first: Infinity, end: 0 };
}

// Compact slots keep their previous transform until the occupant moves or
// changes. A single patrol needs at most one contiguous upload per batch.
function writeMarker(group, index, actor, radius, height) {
  if (!group.buffer || index * 16 === group.buffer.length) {
    const next = new Float32Array(Math.max(32, index * 2) * 16);
    if (group.buffer) next.set(group.buffer);
    group.buffer = next;
    group.grew = true;
  }
  group.members[index] = actor;
  putTransform(group.buffer, index, actor, radius, height);
  group.first = Math.min(group.first, index);
  group.end = index + 1;
}

function upload(group) {
  const { mesh, members, count, buffer, first, end } = group;
  if (members.length !== count) members.length = count;
  if (mesh.isEnabled(false) !== !!count) mesh.setEnabled(!!count);
  if (group.grew) mesh.thinInstanceSetBuffer('matrix', buffer, 16, false);
  if (mesh.thinInstanceCount !== count) mesh.thinInstanceCount = count;
  if (!count) return;
  if (!group.grew && first < end) {
    if (first === 0 && end === count) mesh.thinInstanceBufferUpdated('matrix');
    else mesh.thinInstancePartialBufferUpdate('matrix', buffer.subarray(first * 16, end * 16), first * 16);
  }
  group.grew = false;
}

// Edit stays hidden for the entire Live session, even when discovery has
// no instance to draw. A late spawn load can replace or re-enable the root.
export function hideEditSpawns({ ZoneController: { scene }, SpawnController: spawns }) {
  let root, enabled;
  const cullEditSpawns = () => {
    const list = spawns.getSpawnList?.() ?? Object.values(spawns.spawns ?? {});
    for (let i = 0; i < list.length; i++) {
      list[i]?.setBodyCulled?.(true);
    }
  };
  const hide = () => {
    if (root !== spawns.zoneSpawnsNode) {
      root = spawns.zoneSpawnsNode;
      enabled = root?.isEnabled(false);
    }
    if (root?.isEnabled(false)) {
      root.setEnabled(false);
      cullEditSpawns();
    }
  };
  hide();
  scene.registerBeforeRender(hide);
  return () => {
    scene.unregisterBeforeRender(hide);
    if (root && !root.isDisposed()) {
      root.setEnabled(enabled);
      spawns.markRenderLayoutDirty?.();
    }
  };
}

export function liveMarkers(controller, onRoster, onSelect, onProgress, fromActor = false) {
  const { ZoneController: zone, SpawnController: spawns, CameraController: camera } = controller;
  const scene = zone.scene;
  const canvas = scene.getEngine().getRenderingCanvas();
  const groups = [
    ...liveKinds.map((kind, i) => batch(scene, `live-${kind}`, colors[i])),
    ...liveKinds.map((kind, i) => batch(scene, `live-ring-${kind}`, colors[i], { ring: true, alpha: .56 })),
  ];
  let combat;
  const positions = new LivePositions();
  const models = liveModels(controller, scene, positions, onProgress);
  const plates = liveNameplates(scene);
  let lastView, lastProjection;
  const resize = scene.getEngine().onResizeObservable.add(() => { lastProjection = null; });
  let roster = [];
  let prune = false;
  const visible = liveKinds.map(() => true);
  const previous = new Vector3(Infinity, 0, 0);
  const tracked = new Vector3();
  let following = null;
  let lastFollowing = null;
  let resumePlay = null;
  let selected = null;
  let summoning = false;
  let destination = null;
  let place = null;
  let pointer = null;
  let pointerMoved = false;
  let preview = null;
  let highlight;
  const ground = actor => liveGroundY(actor, actor.spawn ? spawns.spawns[actor.spawn]?.rootNode : null);
  // View in 3D places our feet at the actor's actual coordinates. Only
  // consider occupants of that landing in the first fresh snapshot.
  let arrival = fromActor ? camera.play?.avatar : null;
  let occupants = null;
  const overlaps = actor => {
    const feet = camera.play?.player.feet;
    return feet && actor.kind <= LiveKind.NPC && (feet.x - actor.y) ** 2 + (feet.z - actor.x) ** 2 < 2.25 &&
      Math.abs(feet.y - ground(actor)) < 2;
  };
  const releaseArrival = () => {
    arrival?.setCovered(false);
    arrival = null;
    occupants = null;
  };

  function select(actor, summon = false) {
    if (actor && positions.actors.get(actor.id) !== actor) return;
    if (actor === selected && summoning === summon) return;
    if (resumePlay && (!actor || summon)) {
      following = null;
      resumePlay();
      resumePlay = null;
    }
    selected = actor;
    summoning = summon;
    if (place) placement(null);
    positions.dirty = true;
    models.prioritize(actor);
    onSelect(actor, summon, following?.id);
  }

  function floorPoint(event) {
    const hit = zone.pickZoneSurface(event, { objects: true });
    // Reject walls and the underside of floors, even with smoothed vertices.
    return hit?.pickedPoint && hit.getNormal(true, false)?.y >= .5 ? hit.pickedPoint : null;
  }

  function aim({ clientX, clientY }) {
    if (destination) return;
    pointer = { clientX, clientY };
    pointerMoved = true;
  }

  function leaveCanvas() {
    pointer = preview = null;
    if (place && !destination) canvas.dataset.livePick = 'floor';
    positions.dirty = true;
  }

  function placement(callback) {
    place = callback;
    destination = null;
    leaveCanvas();
    if (callback) {
      canvas.addEventListener('pointermove', aim);
      canvas.addEventListener('pointerleave', leaveCanvas);
    } else {
      canvas.removeEventListener('pointermove', aim);
      canvas.removeEventListener('pointerleave', leaveCanvas);
      delete canvas.dataset.livePick;
    }
  }

  function click(event) {
    if (place && selected) {
      // Pick again on click. A preview is never the command destination.
      const p = floorPoint(event);
      if (!place(p ? { x: p.z, y: p.x, z: p.y } : null)) return;
      pointer = preview = null;
      destination = p;
      if (p) delete canvas.dataset.livePick;
      else canvas.dataset.livePick = 'invalid';
      positions.dirty = true;
      return;
    }
    const actor = pickLiveActor(zone, event, positions.actors, visible, plates);
    if (!actor && !selected && !camera.play?.paused) camera.play?.useDoor(event);
    select(actor ?? null);
  }

  function render() {
    const eye = scene.activeCamera.position;
    const now = performance.now();
    const stepped = positions.step(now);
    if (stepped && following) {
      eye.addInPlaceFromFloats(following.y - tracked.x, following.z - tracked.y, following.x - tracked.z);
      tracked.set(following.y, following.z, following.x);
    }
    const view = scene.activeCamera.getViewMatrix().updateFlag;
    const projection = scene.activeCamera.getProjectionMatrix().updateFlag;
    const translated = !previous.equals(eye);
    const viewChanged = translated || view !== lastView || projection !== lastProjection;
    lastView = view;
    lastProjection = projection;
    // One ray at most per render, only while choosing a floor. Move the
    // existing highlight directly so hovering does not rebuild the crowd.
    if (pointer && highlight && (pointerMoved || viewChanged)) {
      preview = floorPoint(pointer);
      pointerMoved = false;
      const cursor = preview ? 'floor' : 'invalid';
      if (canvas.dataset.livePick !== cursor) canvas.dataset.livePick = cursor;
      highlight.mesh.setEnabled(!!preview);
      if (preview) {
        highlight.mesh.scaling.setAll(1.6);
        highlight.mesh.position.set(preview.x, preview.y + .12, preview.z);
      }
    }
    if (!stepped && !translated) {
      if (viewChanged) plates.layout(scene.activeCamera, true);
      return models.animate(now);
    }
    if (occupants) {
      let covered = false;
      for (let i = occupants.length - 1; i >= 0; i--) {
        const a = occupants[i];
        if (positions.actors.get(a.id) !== a || !overlaps(a)) occupants.splice(i, 1);
        else if (visible[a.category] && a.model?.parts.length) covered = true;
      }
      if (!occupants.length || camera.play?.avatar !== arrival) releaseArrival();
      else arrival.setCovered(covered);
    }
    previous.copyFrom(eye);
    if (prune) {
      plates.prune(positions.actors, visible);
      prune = false;
    }
    for (const group of groups) {
      group.count = group.end = 0;
      group.first = Infinity;
    }
    for (const a of positions.actors.values()) {
      if (!visible[a.category]) continue;
      const ready = !!a.model?.parts.length;
      const group = groups[a.category + (ready ? liveKinds.length : 0)];
      const index = group.count++;
      if (a.combat && !combat) {
        combat = batch(scene, 'live-combat-ring', combatColor, { ring: true, feather: true, alpha: .78 });
        groups.push(combat);
      }
      const combatIndex = a.combat ? combat.count++ : -1;
      const moved = a.moved;
      const followChanged = (following === a) !== (lastFollowing === a);
      const slotChanged = group.members[index] !== a;
      const changed = moved || translated || slotChanged || followChanged;
      const combatSlotChanged = a.combat && combat.members[combatIndex] !== a;
      const combatChanged = a.combat && (changed || combatSlotChanged);
      if (!changed && !combatChanged && selected !== a && a.markerLevel === a.level) continue;
      if (moved) {
        a.groundY = ground(a);
        if (ready) a.model.dirty = true;
        a.moved = false;
      }
      const distance = Math.sqrt((eye.x - a.y) ** 2 + (eye.y - a.z) ** 2 + (eye.z - a.x) ** 2);
      if (ready && (a.combat || a.combatRim)) models.updateCombatRim(a, distance);
      if (changed || a.markerLevel !== a.level) {
        plates.place(a, distance);
        a.markerLevel = a.level;
      }
      const radius = ready ? Math.max(1, a.size * (isLiveCorpse(a.kind) ? .53 : .31), distance * .005) : Math.max(.8, distance * .006);
      const ring = radius * (following === a ? 1.12 : 1);
      const height = ready ? a.groundY + .12 : a.z;
      const markerChanged = moved || slotChanged || followChanged ||
        a.markerRing == null || Math.abs(ring - a.markerRing) > 1e-3 ||
        a.markerHeight == null || Math.abs(height - a.markerHeight) > 1e-3;
      if (markerChanged) {
        a.markerRing = ring;
        a.markerHeight = height;
        writeMarker(group, index, a, ring, height);
      }
      // Keep the category and selection rings visible outside the glow.
      // Unresolved actors get the same accent around their directional marker.
      if (a.combat && (markerChanged || combatSlotChanged)) {
        writeMarker(combat, combatIndex, a, ring * .92, height);
      }
      if (selected === a) {
        if (!highlight) {
          highlight = batch(scene, 'live-selection', '#fff4b0', { ring: true });
        }
        highlight.mesh.setEnabled(!place || canvas.dataset.livePick !== 'invalid');
        const landing = summoning ? camera.play?.player.feet : destination ?? preview;
        highlight.mesh.scaling.setAll(landing ? 1.6 : ring * 1.09);
        if (landing) highlight.mesh.position.set(landing.x, landing.y + .12, landing.z);
        else highlight.mesh.position.set(a.y, a.groundY + .14, a.x);
      }
    }
    lastFollowing = following;
    if (!selected && highlight) highlight.mesh.setEnabled(false);
    plates.layout(scene.activeCamera, viewChanged);
    models.draw(visible);
    models.animate(now);
    for (const group of groups) upload(group);
  }

  camera.liveClick = click;
  scene.registerBeforeRender(render);
  return {
    scene,
    select,
    placement,
    contains(actor) {
      return positions.actors.get(actor.id) === actor;
    },
    current(actor) {
      return selected === actor && positions.actors.get(actor.id) === actor && visible[actor.category];
    },
    suspend() {
      // A hidden tab drops every target and stops receiving frames. Keep
      // only the compiled appearances until the next definitive snapshot.
      select(null);
      // Recheck an overlapping landing from fresh data on return. Never
      // keep the hidden tab's actor identities or leave the avatar hidden.
      arrival?.setCovered(false);
      occupants = null;
      following = lastFollowing = null;
      positions.actors.clear();
      positions.haveSnapshot = false;
      positions.dirty = true;
      roster = [];
      highlight?.mesh.setEnabled(false);
      for (const group of groups) {
        group.count = 0;
        upload(group);
      }
      plates.prune(positions.actors, visible);
      models.reconcile(true);
    },
    apply(frame) {
      const first = !positions.haveSnapshot;
      if (positions.apply(frame, performance.now()) || first) {
        models.reconcile();
        if (following && positions.actors.get(following.id) !== following) following = null;
        if (selected && positions.actors.get(selected.id) !== selected) select(null);
        // Names and kinds are immutable within one actor's lifetime.
        // Level, action and appearance changes don't reorder the list.
        if (roster.length !== positions.actors.size || roster.some(a => positions.actors.get(a.id) !== a)) {
          roster = [...positions.actors.values()].sort((a, b) => a.kind - b.kind || a.name.localeCompare(b.name));
          prune = true;
        }
        if (arrival && first) occupants = roster.filter(overlaps);
        onRoster(roster, following?.id);
      }
    },
    filter(kind, enabled) {
      if (visible[kind] === enabled) return;
      visible[kind] = enabled;
      if (!enabled && selected?.category === kind) select(null);
      models.refilter(kind);
      prune = true;
      positions.dirty = true;
    },
    follow(id, choose = false, once = false) {
      following = positions.actors.get(id);
      if (choose || (!following && resumePlay)) select(following ?? null);
      if (following) {
        // Go to and Follow borrow the camera. Closing the inspector or
        // starting a summon restores the operator at their original feet.
        if (camera.play && !resumePlay) resumePlay = camera.play.pause();
        tracked.set(following.y, following.z, following.x);
        const height = Math.max(2, following.size || 6);
        const target = tracked.clone();
        const corpse = isLiveCorpse(following.kind);
        // Go to can unhide the player before the next render. Their
        // cached foot height may still refer to a different floor.
        target.y = ground(following) + height * (corpse ? .2 : .54);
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
          const y = ground(other);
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
      releaseArrival();
      resumePlay?.();
      if (camera.liveClick === click) camera.liveClick = null;
      if (place) placement(null);
      selected = null;
      scene.unregisterBeforeRender(render);
      scene.getEngine().onResizeObservable.remove(resize);
      highlight?.mesh.dispose();
      highlight?.material.dispose();
      plates.dispose();
      models.dispose();
      for (const {mesh, material} of groups) {
        mesh.dispose();
        material.dispose();
      }
    },
  };
}
