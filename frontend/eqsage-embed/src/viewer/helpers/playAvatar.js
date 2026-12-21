import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { BabylonSpawn } from '../models/BabylonSpawn';

// Use the client's standard human male, including its separate head. The
// player never enters the spawn table, NPC picker, or nameplate collection.
export function makePlayAvatar(scene) {
  const root = new TransformNode('play-player', scene);
  const model = new BabylonSpawn({
    name: 'Player', race: 1, gender: 0, size: 6, texture: 0, helmtexture: 0,
    x: 0, y: 0, z: 0, heading: 0,
  }, 'hum', null);
  let active, clips, covered = false;
  const animate = (name, speed = 1) => {
    const next = clips?.get(name) ?? clips?.get('p01');
    if (!next) return;
    if (next === active) {
      if (active.speedRatio !== speed) active.speedRatio = speed;
      return;
    }
    active?.stop();
    active = next;
    next.start(name !== 'l03' && name !== 'l04', speed);
  };
  const load = async () => {
    if (!await model.initializeCharacter(false, true) || root.isDisposed() || scene.isDisposed ||
        model.rootNode.getScene() !== scene) return false;
    const body = model.rootNode;
    // Ground bounds omit disabled meshes. Measure the dressed idle at the
    // origin before parenting it to the moving player.
    body.setEnabled(true);
    for (const mesh of [body, ...body.getChildMeshes()]) {
      mesh.isPickable = false;
      mesh.checkCollisions = false;
      mesh.metadata = null;
    }
    clips = new Map(model.animationGroups.map(group => [model.getAnimationBaseName(group), group]));
    const idle = clips.get('p01') ?? model.getPreferredVisualAnimationGroup();
    if (idle) {
      clips.set('p01', idle);
      model.applyAnimationGroupFrame(idle, idle.from);
      model.synchronizeSkeletonPose();
    }
    model.normalizeToSpawnGround(0, { snapToZone: false });
    body.parent = root;
    body.setEnabled(!covered);
    animate('p01');
    return true;
  };
  // A quick drop or Escape can finish before the archive has loaded. Let
  // the loader finish owning the rig, then discard it if its owner is gone.
  let ready = false;
  const loaded = load().catch(error => {
    console.warn('Play Mode could not load the human model', error);
    return false;
  }).then(ok => {
    ready = ok && !root.isDisposed();
    if (!ready) model.dispose();
    return ready;
  });
  return {
    root, loaded,
    get ready() { return ready; },
    // The camera owns the root (first person and wall clearance). Live
    // can hide just the body without changing zoom, movement or collision.
    setCovered(value) {
      if (value === covered) return;
      covered = value;
      if (ready && !root.isDisposed()) model.rootNode.setEnabled(!covered);
    },
    update(player, yaw) {
      root.position.copyFrom(player.feet);
      // The classic human faces local -X. Babylon cameras face +Z.
      root.rotation.y = yaw + Math.PI / 2 + (player.moving ? player.steer : 0);
      if (!ready) return;
      if (player.swimming) {
        animate(player.moving ? 'p06' : 'l09');
      } else if (!player.grounded) {
        animate(player.moving ? 'l03' : 'l04');
      } else if (player.moving) {
        animate(player.running ? 'l02' : 'l01', player.runSpeed);
      } else {
        animate('p01');
      }
    },
    dispose() {
      if (ready) model.dispose();
      root.dispose();
    },
  };
}
