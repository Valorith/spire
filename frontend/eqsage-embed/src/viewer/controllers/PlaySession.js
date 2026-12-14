import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { PlayWorld } from '../helpers/playWorld';
import { PlayMovement } from '../helpers/playMovement';
import { makePlayAvatar } from '../helpers/playAvatar';

export class PlaySession {
  distance = 0;
  avatar = null;

  static start(controller, safe, onExit, drop = null, preview = null) {
    const zone = controller.ZoneController;
    const camera = controller.camera;
    if (!zone.zoneLoaded || !camera || controller.play || zone.pickingRaycast ||
        controller.SpawnController.planeDragTarget) return null;
    const world = new PlayWorld(zone);
    const overview = zone.overviewPose;
    const fromOverview = overview && camera.position.equalsWithEpsilon(overview.position);
    const candidates = fromOverview ? [safe, camera.position] : [camera.position, safe];
    const start = PlayMovement.findStart(world, drop ? [drop] : candidates);
    if (!start || (drop && Math.abs(start.y - drop.y) > 0.2)) {
      controller.gc.openAlert?.('No walkable floor here. Move the camera and try again.', 'warning');
      return null;
    }
    const session = new PlaySession(controller, new PlayMovement(world, start), onExit);
    if (fromOverview && !drop) {
      // Look down the most open passage at a dungeon entrance.
      const eye = start.add(new Vector3(0, 5, 0));
      let best = -1;
      for (let i = 0; i < 8; i++) {
        const yaw = i * Math.PI / 4;
        const direction = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
        const distance = world.cast(eye, direction, 36)?.distance ?? 36;
        if (distance > best) {
          best = distance;
          session.heading = yaw;
        }
      }
    }
    controller.play = session;
    session.zoom(16, preview);
    session.reset();
    return session;
  }

  constructor(controller, player, onExit) {
    this.controller = controller;
    this.player = player;
    this.onExit = onExit;
    const camera = controller.camera;
    this.heading = camera.rotation.y;
    this.saved = {
      position: camera.position.clone(), rotation: camera.rotation.clone(), minZ: camera.minZ,
    };
    camera.minZ = 0.15;
  }

  reset() {
    const { controller } = this;
    controller.releaseInput();
    this.player.reset();
    controller.camera.rotation.set(0.14, this.heading, 0);
    controller.canvas.focus({ preventScroll: true });
    this.update(0);
  }

  zoom(delta, preview = null) {
    this.distance = Math.max(0, Math.min(20, this.distance + delta));
    if (this.distance > 0 && !this.avatar) {
      const avatar = preview ?? makePlayAvatar(this.controller.currentScene);
      this.avatar = avatar;
      avatar.loaded.then(ready => {
        if (ready || this.controller.play !== this || this.avatar !== avatar) return;
        this.distance = 0;
        this.avatar.dispose();
        this.avatar = null;
        this.controller.gc.openAlert?.('Human model unavailable. Staying in first person.', 'warning');
      });
    }
  }

  update(seconds) {
    const { controller, player, avatar } = this;
    const { camera, movementKeys } = controller;
    const { x: pitch, y: yaw } = camera.rotation;
    player.advance(seconds, movementKeys, yaw);
    camera.position.copyFrom(player.feet);
    camera.position.y += 5.1;
    if (!avatar?.ready) return;

    // Pull the camera in before a wall or low ceiling. Hide the body when
    // the camera would be inside it, preserving the requested zoom outdoors.
    const back = new Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    const obstacle = this.distance && player.world.cast(camera.position, back, this.distance + 0.4);
    const range = obstacle ? obstacle.distance - 0.4 : this.distance;
    avatar.root.setEnabled(range >= 3);
    if (range >= 3) {
      camera.position.addInPlace(back.scale(range));
      avatar.update(player, yaw);
    }
  }

  exit() {
    const { controller, saved } = this;
    if (controller.play !== this) return;
    controller.play = null;
    controller.releaseInput();
    this.avatar?.dispose();
    controller.camera.position.copyFrom(saved.position);
    controller.camera.rotation.copyFrom(saved.rotation);
    controller.camera.minZ = saved.minZ;
    this.onExit();
  }
}
