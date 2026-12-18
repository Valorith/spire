import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Scene } from '@babylonjs/core/scene.js';
import { PlayWorld } from '../helpers/playWorld';
import { PlayMovement } from '../helpers/playMovement';
import { makePlayAvatar } from '../helpers/playAvatar';
import { showGroupIcons } from '../helpers/spawnNameplate';

export class PlaySession {
  distance = 0;
  avatar = null;
  placing = false;
  pauses = new Set();
  pauseListeners = new Set();
  _pausedCamPos = null;
  _followBack = new Vector3();

  subscribePause = listener => {
    this.pauseListeners.add(listener);
    return () => this.pauseListeners.delete(listener);
  };

  get paused() {
    return this.pauses.size > 0;
  }

  // A remote inspector can borrow the view until the player starts walking.
  // Never release another owner's pause (e.g. a confirmation dialog).
  pauseForEditor() {
    const resume = this.pause();
    const finish = () => {
      if (this.resumeWalking === finish) this.resumeWalking = null;
      resume();
    };
    this.resumeWalking = finish;
    return finish;
  }

  lookAt(target) {
    const delta = target.subtract(this.player.feet);
    const { rotation } = this.controller.camera;
    rotation.y = Math.atan2(delta.x, delta.z);
    rotation.x = Math.atan2(this.eyeHeight - delta.y, Math.hypot(delta.x, delta.z));
  }

  eyeHeight = 5.1;

  pause() {
    const token = Symbol();
    if (!this.paused) {
      this.editView = this.controller.captureReloadView();
      this.simulation?.pause();
    }
    this.pauses.add(token);
    if (this.pauses.size === 1) {
      this.pauseListeners.forEach(listener => listener());
    }
    this.controller.releaseInput();
    return () => {
      if (!this.pauses.delete(token) || this.paused || this.controller.play !== this) {
        return;
      }
      // Editors may frame a remote door, item or NPC. Resume from the
      // player's original viewpoint and preserve the free camera history.
      this.controller.releaseInput();
      this.controller.clearSelectionView();
      this.controller.restoreReloadView(this.editView, { exact: true });
      this.editView = null;
      this.pauseListeners.forEach(listener => listener());
    };
  }

  editDoors() {
    // An open leaf is temporarily rotated away from its stored heading.
    // Edit from the authored pose, then rebuild after additions, reloads,
    // moves or deletes so the player collides with the new geometry.
    this.player.world.doors.reset();
    return () => {
      if (this.controller.play !== this || !this.controller.ZoneController.zoneLoaded) {
        return;
      }
      this.player.world = new PlayWorld(this.controller.ZoneController);
      this.player.world.prepare(this.player.feet);
    };
  }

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
    const onWater = start && drop && Math.abs((world.waterLevel(start) ?? Infinity) - drop.y) < 0.2;
    if (!start || (drop && !onWater && Math.abs(start.y - drop.y) > 0.2)) {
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
    showGroupIcons(controller.currentScene, false);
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
    this.simulation?.restart();
    controller.releaseInput();
    this.player.world.doors.reset();
    this.player.world.refreshDoors();
    this.player.reset();
    controller.camera.rotation.set(0.14, this.heading, 0);
    controller.canvas.focus({ preventScroll: true });
    this.update(0);
  }

  visit(position, rotation, distance = 0) {
    const { world } = this.player;
    const floor = PlayMovement.findStart(world, [position]);
    if (!floor) {
      world.prepare(this.player.feet);
      return false;
    }
    // Leave Reset and Exit pointing to the player's original starting place.
    this.controller.releaseInput();
    this.player.reset(floor);
    this.controller.camera.rotation.copyFrom(rotation);
    this.editView?.current.rotation.copyFrom(rotation);
    this.zoom(distance - this.distance);
    return true;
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

  useDoor(event) {
    const { controller, player } = this;
    const rect = controller.canvas.getBoundingClientRect();
    const ray = event && controller.currentScene.createPickingRay(
      event.clientX - rect.left, event.clientY - rect.top, null, controller.camera
    );
    player.world.doors.use(player.world, player.feet, controller.camera.rotation.y, ray, this.simulation?.doorTest);
  }

  update(seconds) {
    const { controller, player, avatar } = this;
    const { camera, movementKeys } = controller;
    if (this.paused) {
      // A finder or inspector can frame content far from the paused player.
      // Skip redundant prepare/waterLevel raycasts while the camera is stationary.
      if (this._pausedCamPos?.equalsWithEpsilon(camera.position, 1e-4)) {
        return;
      }
      if (!this._pausedCamPos) this._pausedCamPos = camera.position.clone();
      else this._pausedCamPos.copyFrom(camera.position);
      player.world.prepare(camera.position);
      this.setUnderwater(Number.isFinite(player.world.waterLevel(camera.position)));
      return;
    }
    this._pausedCamPos = null;
    const { x: pitch, y: yaw } = camera.rotation;
    if (player.world.doors.update(Math.min(seconds, 0.15), player.feet)) {
      player.world.refreshDoors();
    }
    player.advance(seconds, movementKeys, yaw, pitch);
    this.simulation?.update(Math.min(seconds, 0.15), player.feet);
    camera.position.copyFrom(player.feet);
    camera.position.y += this.eyeHeight;
    // The chase camera and avatar root have no dependency on the human
    // archive. Place both now, even if a tool pauses the first frame.
    if (avatar) {
      this.follow(pitch, yaw);
    }
    this.setUnderwater(Number.isFinite(player.world.waterLevel(camera.position)));
  }

  setUnderwater(underwater) {
    if (!!this.fog === underwater) {
      return;
    }
    const scene = this.controller.currentScene;
    if (!scene || scene.isDisposed) {
      return;
    }
    if (underwater) {
      const { fogMode, fogDensity, fogColor } = scene;
      this.fog = { fogMode, fogDensity, fogColor };
      scene.fogColor = new Color3(0.035, 0.24, 0.32);
      scene.fogDensity = 0.019;
      scene.fogMode = Scene.FOGMODE_EXP;
    } else {
      Object.assign(scene, this.fog);
      this.fog = null;
    }
  }

  follow(pitch, yaw) {
    const { controller: { camera }, player, avatar } = this;

    // Pull the camera in before a wall or low ceiling. Hide the body when
    // the camera would be inside it, preserving the requested zoom outdoors.
    const cosPitch = Math.cos(pitch);
    const back = this._followBack.set(-Math.sin(yaw) * cosPitch, Math.sin(pitch), -Math.cos(yaw) * cosPitch);
    const obstacle = this.distance && player.world.cast(camera.position, back, this.distance + 0.4);
    const range = obstacle ? obstacle.distance - 0.4 : this.distance;
    avatar.root.setEnabled(range >= 3);
    if (range >= 3) {
      camera.position.x += back.x * range;
      camera.position.y += back.y * range;
      camera.position.z += back.z * range;
      avatar.update(player, yaw);
    }
  }

  exit() {
    const { controller, saved } = this;
    if (controller.play !== this) return;
    this.simulation?.pause();
    controller.play = null;
    controller.SpawnController.clearSpawnSelection();
    showGroupIcons(controller.currentScene, true);
    this.player.world.doors.reset();
    this.setUnderwater(false);
    controller.releaseInput();
    this.avatar?.dispose();
    controller.camera.position.copyFrom(saved.position);
    controller.camera.rotation.copyFrom(saved.rotation);
    controller.camera.minZ = saved.minZ;
    this.onExit();
  }
}
