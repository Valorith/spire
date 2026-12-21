import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const cameraControllerPath = path.resolve(testDir, '../src/viewer/controllers/CameraController.js');

const bjsStubUrl = 'data:text/javascript,' + encodeURIComponent(`
  import { Vector3 } from ${JSON.stringify(pathToFileURL(path.resolve(testDir, '../node_modules/@babylonjs/core/Maths/math.vector.js')).href)};
  export default {
    ArcRotateCamera: class {},
    UniversalCamera: class {},
    Tools: { ToRadians: (d) => d * Math.PI / 180 },
    Vector3,
    Color3: class {},
    DynamicTexture: class {},
    Mesh: class {},
    MeshBuilder: {},
    StandardMaterial: class {},
  };
`);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@bjs') {
      return { url: bjsStubUrl, shortCircuit: true };
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !path.extname(specifier) && context.parentURL?.startsWith('file:')) {
      const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.js`);
      if (fs.existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

globalThis.document = {
  pointerLockElement: null,
  exitPointerLock() {
    this.exitCalls = (this.exitCalls ?? 0) + 1;
  },
  querySelector: () => null,
  querySelectorAll: () => [],
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
  }
};

const { cameraController } = await import(pathToFileURL(cameraControllerPath).href);

function setupController({ mouseSensitivity = 1 } = {}) {
  const captured = new Set();
  const dispatched = [];
  let pointerLockRequested = 0;

  const canvas = {
    clientHeight: 720,
    focus() {},
    setPointerCapture(id) {
      captured.add(id);
    },
    hasPointerCapture(id) {
      return captured.has(id);
    },
    releasePointerCapture(id) {
      captured.delete(id);
    },
    requestPointerLock() {
      pointerLockRequested++;
      throw new Error('requestPointerLock must not be called');
    },
    dispatchEvent(evt) {
      dispatched.push(evt);
    },
  };

  const camera = {
    position: new Vector3(0, 10, 0),
    rotation: new Vector3(0, 0, 0),
    speed: 1,
    fov: Math.PI / 4,
    getDirectionToRef(local, ref) {
      ref.copyFrom(local);
    },
    getForwardRay() {
      return { direction: new Vector3(0, 0, 1) };
    },
  };

  const gc = {
    canvas,
    settings: { mouseSensitivity },
    SpawnController: {
      planeDragTarget: null,
      pickSpawnAt() {},
    },
    ZoneController: {
      pickingRaycast: false,
      pickZonePoint() {
        return null;
      },
    },
  };

  cameraController.setGameController(gc);
  cameraController.camera = camera;
  cameraController.play = null;
  cameraController.drag = null;
  cameraController.isLocked = false;

  return {
    canvas,
    camera,
    captured,
    dispatched,
    getPointerLockRequests: () => pointerLockRequested,
  };
}

function pointerEvent(overrides = {}) {
  let prevented = false;
  return {
    button: 2,
    buttons: 2,
    pointerId: 7,
    isPrimary: true,
    clientX: 500,
    clientY: 360,
    target: null,
    preventDefault() {
      prevented = true;
    },
    get defaultPrevented() {
      return prevented;
    },
    ...overrides,
  };
}

test('right-click drag rotates camera via pointer capture without requesting pointer lock', () => {
  const { canvas, camera, captured, dispatched, getPointerLockRequests } = setupController();

  cameraController.pointerDownHandler(pointerEvent({ target: canvas, clientX: 500, clientY: 360 }));
  assert.equal(getPointerLockRequests(), 0);
  assert.equal(cameraController.mouseLookActive, true);
  assert.equal(cameraController.isLocked, false);
  assert.equal(captured.has(7), true);

  // Small jitter within CLICK_SLOP should not turn yet.
  cameraController.pointerMoveHandler(pointerEvent({ clientX: 503, clientY: 360 }));
  assert.equal(camera.rotation.y, 0);
  assert.equal(cameraController.drag.moved, false);

  // Drag past CLICK_SLOP (and far past viewport width) rotates smoothly from client deltas.
  cameraController.pointerMoveHandler(pointerEvent({ clientX: 900, clientY: 380 }));
  assert.equal(cameraController.drag.moved, true);
  assert.ok(Math.abs(camera.rotation.y - 400 * 0.0025) < 1e-9);
  assert.ok(Math.abs(camera.rotation.x - 20 * 0.0025) < 1e-9);

  cameraController.pointerMoveHandler(pointerEvent({ clientX: 3300, clientY: 380 }));
  assert.ok(Math.abs(camera.rotation.y - 2800 * 0.0025) < 1e-9);

  cameraController.pointerUpHandler(pointerEvent({ clientX: 3300, clientY: 380, buttons: 0 }));
  assert.equal(cameraController.mouseLookActive, false);
  assert.equal(captured.has(7), false);
  assert.equal(dispatched.length, 0);
  assert.equal(getPointerLockRequests(), 0);
});

test('right-click within CLICK_SLOP dispatches sage-scene-click and respects sensitivity when dragged', () => {
  const { canvas, camera, dispatched } = setupController({ mouseSensitivity: 0.25 });

  // Non-drag right click dispatches click event.
  cameraController.pointerDownHandler(pointerEvent({ target: canvas, clientX: 200, clientY: 200 }));
  cameraController.pointerMoveHandler(pointerEvent({ clientX: 202, clientY: 201 }));
  cameraController.pointerUpHandler(pointerEvent({ clientX: 202, clientY: 201, buttons: 0 }));
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].type, 'sage-scene-click');

  // Drag scales with mouseSensitivity and cancels cleanly on Escape.
  cameraController.pointerDownHandler(pointerEvent({ target: canvas, clientX: 500, clientY: 360 }));
  cameraController.pointerMoveHandler(pointerEvent({ clientX: 580, clientY: 360 }));
  assert.ok(Math.abs(camera.rotation.y - 80 * 0.0025 * 0.25) < 1e-9);

  cameraController.keyDownHandler({
    key: 'Escape',
    code: 'Escape',
    preventDefault() {},
  });
  assert.equal(cameraController.mouseLookActive, false);
  cameraController.pointerMoveHandler(pointerEvent({ clientX: 640, clientY: 360 }));
  assert.ok(Math.abs(camera.rotation.y - 80 * 0.0025 * 0.25) < 1e-9);
});

test('middle-click pan moves camera without turning and blur releases capture', () => {
  const { canvas, camera, captured } = setupController();
  const startPos = camera.position.clone();

  cameraController.pointerDownHandler(pointerEvent({ target: canvas, button: 1, buttons: 4, clientX: 500, clientY: 360 }));
  assert.equal(cameraController.mouseLookActive, false);
  assert.equal(captured.has(7), true);

  cameraController.pointerMoveHandler(pointerEvent({ button: 1, buttons: 4, clientX: 580, clientY: 400 }));
  assert.equal(camera.rotation.y, 0);
  assert.equal(camera.rotation.x, 0);
  assert.notEqual(camera.position.x, startPos.x);
  assert.notEqual(camera.position.y, startPos.y);

  cameraController.releaseInput();
  assert.equal(cameraController.drag, null);
  assert.equal(captured.has(7), false);
});

test('CameraController never calls requestPointerLock in source', () => {
  const source = fs.readFileSync(cameraControllerPath, 'utf8');
  assert.equal(/requestPointerLock/.test(source), false);
});
