import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { Bone } from '@babylonjs/core/Bones/bone.js';
import { Skeleton } from '@babylonjs/core/Bones/skeleton.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import { Scene } from '@babylonjs/core/scene.js';
import { LiveKind } from '../src/viewer/helpers/livePositions.js';
import { LABEL_DISTANCE } from '../src/viewer/helpers/spawnNameplateLayout.js';

// Replace the client archive loader and canvas labels, keeping the real
// Live feed, marker loop, model queue, and Babylon draw buffers.
const spawn = 'data:text/javascript,export class BabylonSpawn { initializeCharacter() {} dispose() {} }';
const plates = 'data:text/javascript,export const liveNameplates = () => ({ place() {}, layout() {}, prune() {}, dispose() {} })';
const { BabylonSpawn } = await import(spawn);
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id === '../models/BabylonSpawn') return { url: spawn, shortCircuit: true };
    if (id === './liveNameplates') return { url: plates, shortCircuit: true };
    if (id.startsWith('.') && !id.endsWith('.js')) id += '.js';
    return next(id, context);
  },
});
const { liveMarkers } = await import('../src/viewer/helpers/liveMarkers.js');
hooks.deregister();

const row = (id, combat, kind = LiveKind.NPC, race = 1, token = id) =>
  [id, kind, id * 5, 0, 2, 0, 'Guard', 0, 0, race, 0, 0, 6, 2, 5, token, 0, ...(combat ? [1] : [])];

function layer(t, { resolve = ({ race }) => `race${race}`, animated = false } = {}) {
  const engine = new NullEngine();
  Object.assign(engine.getCaps(), { instancedArrays: true, textureFloat: true });
  const scene = new Scene(engine);
  const camera = new FreeCamera('eye', new Vector3(0, 2, 0), scene);
  const source = new Mesh('source', scene);
  source.setVerticesData('position', [-1, 0, 0, 1, 0, 0, 0, 2, 0]);
  source.setVerticesData('normal', [0, 0, -1, 0, 0, -1, 0, 0, -1]);
  source.setIndices([0, 1, 2]);
  source.material = new StandardMaterial('shared', scene);
  if (animated) {
    source.setVerticesData('matricesIndices', new Float32Array(12));
    source.setVerticesData('matricesWeights', [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    source.skeleton = new Skeleton('rig', 'rig', scene);
    new Bone('root', source.skeleton, null, Matrix.Identity());
  }
  t.mock.method(BabylonSpawn.prototype, 'initializeCharacter', function () {
    Object.assign(this, {
      rootNode: source, liveSkeleton: source.skeleton,
      animationGroups: animated ? [{ name: 'l01', from: 0, to: 6, targetedAnimations: [{
        animation: { framePerSecond: 30, getKeys: () => [{ value: 0 }, { value: 1 }] },
      }] }] : [],
      getVisibleModelMeshes: () => [source], getPreferredVisualAnimationGroup: () => null,
      hideInvisibleBoundaryMeshes() {}, normalizeToSpawnGround() {}, synchronizeSkeletonPose() {},
      captureAnimationTargetValues() {}, restoreAnimationTargetValues() {}, applyAnimationGroupFrame() {},
    });
    return true;
  });
  globalThis.requestAnimationFrame = callback => setImmediate(callback);
  let roster;
  const ready = Promise.withResolvers();
  const markers = liveMarkers({
    ZoneController: { scene }, CameraController: {},
    SpawnController: { resolveAvailableSpawnModel: resolve },
  }, list => { roster = list; }, () => {}, (done, total) => {
    if (total && done === total) ready.resolve();
  });
  t.after(() => {
    markers.dispose();
    engine.dispose();
    delete globalThis.requestAnimationFrame;
  });
  const render = () => scene.onBeforeRenderObservable.notifyObservers(scene);
  const apply = (...changes) => {
    markers.apply({ full: !roster, changes, removed: [] });
    render();
  };
  const actor = id => roster.find(a => a.id === id);
  const ring = () => scene.getMeshByName('live-combat-ring');
  return { scene, camera, source, markers, apply, render, actor, ring, ready: ready.promise };
}

test('stationary combat targets just the engaged instances and leaves selection and shared skins alone', async t => {
  const { scene, source, markers, apply, render, actor, ring, ready } = layer(t);
  apply(row(1, false, LiveKind.Player), row(2, false), row(3, false, LiveKind.Pet));
  await ready;
  render();
  const group = actor(1).model;
  const [part] = group.parts;
  assert.equal(ring(), null);
  assert.equal(scene.getMaterialByName('live-combat-rim'), null);
  markers.select(actor(2));
  apply(row(2, true));
  const selection = scene.getMeshByName('live-selection');
  const [rim] = group.rims;
  assert.equal(rim.geometry, part.geometry);
  assert.equal(rim.isPickable, false);
  assert.equal(rim.material.depthFunction, Constants.EQUAL);
  assert.ok(rim.material.opacityFresnelParameters.isEnabled);
  assert.equal(rim.material.disableDepthWrite, true);
  assert.equal(part.material, source.material);
  assert.equal(source.material.opacityFresnelParameters, undefined);
  assert.equal(part.thinInstanceCount, 3);
  assert.equal(rim.forcedInstanceCount, 1);
  assert.equal(group.buffer[14], actor(2).x);
  assert.equal(ring().thinInstanceCount, 1);
  assert.ok(selection.isEnabled() && markers.current(actor(2)));
  assert.ok(selection.scaling.x > ring().thinInstanceGetWorldMatrices()[0].m[5]);
  assert.equal(selection.material.emissiveColor.toHexString(), '#FFF4B0');
  assert.equal(ring().material.emissiveColor.toHexString(), '#FF2343');
  assert.equal(rim.material.emissiveColor.toHexString(), '#FF2343');

  // Exercise Babylon's actual instanced draw path with a headless engine.
  const draws = [];
  t.mock.method(scene.getEngine(), 'drawElementsType', function (_mode, _start, _size, instances) {
    if (this.getDepthFunction() === Constants.EQUAL) draws.push(instances);
  });
  await scene.whenReadyAsync();
  scene.render();
  assert.deepEqual(draws, [1]);
  assert.match(rim.subMeshes[0].effect.defines, /#define OPACITYFRESNEL/);
  assert.match(rim.subMeshes[0].effect.defines, /#define THIN_INSTANCES/);
  assert.match(ring().subMeshes[0].effect.defines, /#define VERTEXALPHA/);

  const upload = t.mock.method(part, 'thinInstanceBufferUpdated');
  apply(row(2, true));
  assert.equal(upload.mock.callCount(), 0);
  apply(row(1, true, LiveKind.Player), row(3, true, LiveKind.Pet));
  assert.equal(group.rims[0], rim);
  assert.equal(rim.forcedInstanceCount, 3);
  assert.equal(ring().thinInstanceCount, 3);
  markers.filter(LiveKind.NPC, false);
  render();
  assert.equal(rim.forcedInstanceCount, 2);
  assert.equal(ring().thinInstanceCount, 2);
  assert.equal(selection.isEnabled(), false);
  apply(row(1, false, LiveKind.Player), row(3, false, LiveKind.Pet));
  assert.equal(rim.isEnabled(), false);
  assert.equal(ring().isEnabled(), false);
  markers.filter(LiveKind.NPC, true);
  render();
  assert.equal(rim.forcedInstanceCount, 1);
  assert.equal(actor(2).drawIndex, 0);
  apply(row(2, false));
  assert.equal(rim.isEnabled(), false);
  assert.equal(ring().isEnabled(), false);
  scene.render();
  assert.deepEqual(draws, [1]);
});

function alphaTexture(scene) {
  const texture = RawTexture.CreateRGBATexture(new Uint8Array([255, 0, 0, 0, 0, 0, 255, 128]), 2, 1, scene);
  texture.getInternalTexture().isReady = true; // NullEngine does not upload the pixels.
  texture.hasAlpha = true;
  return texture;
}

test('translucent glTF skins keep their alpha and only engaged instances draw a depth-tested rim', async t => {
  const { scene, source, markers, apply, render, actor, ready } = layer(t, { animated: true });
  const skin = new PBRMaterial('spirit', scene);
  const texture = alphaTexture(scene);
  skin.albedoTexture = texture;
  skin.useAlphaFromAlbedoTexture = true;
  skin.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  source.material = skin;
  source.setVerticesData('uv', [0, 0, 1, 0, 0, 1]);
  apply(row(1, false), row(2, false));
  await ready;
  render();
  assert.ok(!scene.materials.some(m => m.name.startsWith('live-combat-rim')));
  apply(row(2, true));
  const { parts: [part], rims: [rim] } = actor(2).model;
  const glow = rim.material;
  assert.equal(glow.depthFunction, Constants.LEQUAL);
  assert.equal(glow.disableDepthWrite, true);
  assert.equal(glow.alpha, skin.alpha);
  assert.equal(glow.diffuseTexture, texture);
  assert.equal(glow.backFaceCulling, skin.backFaceCulling);
  assert.equal(glow.emissiveFresnelParameters.power, .32);
  assert.equal(glow.emissiveFresnelParameters.leftColor.r, .82);
  assert.equal(part.material, skin);
  assert.equal(part.thinInstanceCount, 2);
  assert.equal(rim.geometry, part.geometry);
  const draws = [];
  t.mock.method(scene.getEngine(), 'drawElementsType', function (_mode, _start, _size, instances) {
    if (scene.getCachedMaterial() === glow) {
      draws.push([instances, this.getDepthFunction(), this.getDepthWrite(), this.getAlphaMode()]);
    }
  });
  await scene.whenReadyAsync();
  scene.render();
  assert.deepEqual(draws, [[1, Constants.LEQUAL, false, Constants.ALPHA_ADD]]);
  const { defines } = rim.subMeshes[0].effect;
  for (const flag of [
    'ALPHAFROMDIFFUSE', 'EMISSIVEFRESNEL', 'EMISSIVEASILLUMINATION', 'THIN_INSTANCES', 'BAKED_VERTEX_ANIMATION_TEXTURE',
  ]) {
    assert.ok(defines.includes(`#define ${flag}`), flag);
  }
  assert.doesNotMatch(defines, /#define OPACITYFRESNEL/);
  apply(row(2, false));
  scene.render();
  assert.equal(draws.length, 1);
  markers.apply({ full: true, changes: [], removed: [] });
  assert.ok(rim.isDisposed() && !scene.materials.includes(glow));
  assert.ok(scene.materials.includes(skin) && texture.isReady());
  assert.equal(skin.albedoTexture, texture);
  assert.equal(skin.alpha, 1);
  assert.equal(skin.alphaMode, Constants.ALPHA_COMBINE);
  assert.equal(skin.forceDepthWrite, false);
});

test('merged models separate blended surfaces from cutouts and hidden slots', async t => {
  const { scene, source, apply, render, actor, ready, markers } = layer(t);
  const cutout = new PBRMaterial('leaves', scene);
  cutout.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
  cutout.albedoTexture = alphaTexture(scene);
  cutout.alphaCutOff = .4;
  const silk = source.material;
  silk.alpha = .4;
  silk.opacityTexture = cutout.albedoTexture;
  const hidden = new StandardMaterial('hidden', scene);
  hidden.alpha = 0;
  hidden.disableColorWrite = true;
  const body = new MultiMaterial('clothing', scene);
  body.subMaterials = [cutout, silk, hidden];
  source.material = body;
  source.setVerticesData('uv', [0, 0, 1, 0, 0, 1]);
  source.setIndices([0, 1, 2, 0, 2, 1, 1, 2, 0]);
  source.releaseSubMeshes();
  for (let i = 0; i < 3; i++) SubMesh.CreateFromIndices(i, i * 3, 3, source);
  apply(row(1, true));
  await ready;
  render();
  const { parts: [part], rims: [rim] } = actor(1).model;
  assert.equal(part.material, body);
  assert.equal(part.subMeshes.length, 3);
  assert.deepEqual(rim.subMeshes.map(s => [s.indexStart, s.indexCount, s.getMaterial().depthFunction]),
    [[0, 3, Constants.EQUAL], [3, 3, Constants.LEQUAL]]);
  const blended = rim.subMeshes[1].getMaterial();
  assert.equal(blended.alpha, .4);
  assert.equal(blended.opacityTexture, silk.opacityTexture);
  assert.equal(silk.opacityFresnelParameters, undefined);
  assert.equal(silk.emissiveFresnelParameters, undefined);
  await scene.whenReadyAsync();
  scene.render();
  assert.match(part.subMeshes[0].effect.defines, /#define ALPHATEST\b/);
  assert.match(rim.subMeshes[0].effect.defines, /#define OPACITYFRESNEL/);
  assert.match(rim.subMeshes[1].effect.defines, /#define EMISSIVEFRESNEL/);
  assert.match(rim.subMeshes[1].effect.defines, /#define OPACITY\b/);
  markers.dispose();
  assert.deepEqual(scene.multiMaterials, [body]);
  assert.ok(!scene.materials.includes(blended) && scene.materials.includes(silk));
  assert.ok(silk.opacityTexture.isReady());
});

test('additive effects keep their marker without a solid rim over the effect quad', async t => {
  const { scene, source, apply, render, actor, ready, ring } = layer(t);
  source.material.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;
  source.material.alphaMode = Constants.ALPHA_ADD;
  apply(row(1, true));
  await ready;
  render();
  const group = actor(1).model;
  assert.ok(group.parts[0].isEnabled() && ring().isEnabled());
  assert.deepEqual(group.rims, []);
  assert.ok(!scene.meshes.some(mesh => mesh.name.startsWith('live-combat-rim-')));
  apply(row(1, false));
  assert.ok(group.parts[0].isEnabled() && !ring().isEnabled());
});

test('the marker accent survives missing archives, handoff and distance, then clears on replacement and death', async t => {
  const body = Promise.withResolvers();
  const { scene, camera, markers, apply, render, actor, ring, ready } = layer(t, {
    resolve: ({ race }) => race === 1 ? body.promise : null,
  });
  apply(row(1, true, LiveKind.Player, 2), row(2, true));
  const accent = ring();
  const matrices = accent.getVertexBuffer('world3').getData();
  assert.equal(accent.thinInstanceCount, 2);
  assert.equal(accent.hasVertexAlpha, true);
  assert.equal(accent.isPickable, false);
  assert.ok(scene.getMeshByName('live-NPCs').isEnabled());
  apply(row(1, false, LiveKind.Player, 2));
  assert.equal(accent.thinInstanceCount, 1);
  assert.equal(matrices[14], actor(2).x);
  assert.equal(matrices[13], actor(2).z);
  body.resolve('hum');
  await ready;
  render();
  const [rim] = actor(2).model.rims;
  assert.ok(rim.isEnabled());
  assert.equal(scene.getMeshByName('live-NPCs').isEnabled(), false);
  assert.ok(Math.abs(matrices[13] - .12) < 1e-5);
  camera.position.z = -LABEL_DISTANCE;
  render();
  assert.equal(rim.isEnabled(), false);
  assert.ok(accent.isEnabled());
  camera.position.z = 0;
  render();
  assert.ok(rim.isEnabled());
  apply(row(2, true, LiveKind.NPC, 2));
  assert.ok(rim.isDisposed());
  assert.ok(accent.isEnabled());
  apply(row(2, false, LiveKind.NPC, 2, 42));
  assert.equal(accent.isEnabled(), false);
  apply(row(2, true, LiveKind.NPC, 2, 42));
  assert.ok(accent.isEnabled());
  apply(row(2, true, LiveKind.NPCCorpse), row(1, true, LiveKind.PlayerCorpse));
  assert.equal(accent.isEnabled(), false);
  await nextTick();
  render();
  assert.equal(scene.meshes.some(m => m.name.startsWith('live-combat-rim-')), false);
  markers.dispose();
  assert.ok(accent.isDisposed());
  assert.equal(scene.materials.some(m => m.name.startsWith('live-combat-')), false);
});

test('an illusion moves the rim between loaded appearances and a same-ID repop drops it', async t => {
  const { scene, markers, apply, render, actor, ring, ready } = layer(t);
  apply(row(1, true), row(2, false), row(3, false, LiveKind.NPC, 2));
  await ready;
  render();
  const original = actor(1), [first] = original.model.rims;
  markers.select(original);
  apply(row(1, true, LiveKind.NPC, 2));
  const [second] = actor(3).model.rims;
  assert.ok(markers.current(original));
  assert.equal(first.isEnabled(), false);
  assert.ok(second.isEnabled());
  assert.equal(second.material, first.material);
  assert.equal(second.forcedInstanceCount, 1);
  assert.equal(original.drawIndex, 0);
  assert.equal(actor(3).drawIndex, 1);
  apply(row(1, false, LiveKind.NPC, 2, 100));
  assert.notEqual(actor(1), original);
  assert.equal(markers.current(original), false);
  assert.equal(second.isEnabled(), false);
  assert.equal(ring().isEnabled(), false);
  assert.equal(scene.getMeshByName('live-selection').isEnabled(), false);
});

test('a crowd shares one accent batch and updates only a moving marker slot', async t => {
  const { scene, apply, render, actor, ring, ready } = layer(t);
  apply(...Array.from({ length: 48 }, (_, i) => row(i + 1, true)));
  await ready;
  render();
  assert.equal(scene.meshes.filter(m => m.name.startsWith('live-combat-rim-')).length, 1);
  assert.equal(actor(1).model.rims[0].forcedInstanceCount, Math.floor(LABEL_DISTANCE / 5));
  assert.equal(ring().thinInstanceCount, 48);
  const partial = t.mock.method(ring(), 'thinInstancePartialBufferUpdate');
  const full = t.mock.method(ring(), 'thinInstanceBufferUpdated');
  apply([7, 400, 0, 2, 0]);
  assert.equal(full.mock.callCount(), 0);
  assert.equal(partial.mock.callCount(), 1);
  const [kind, data, offset] = partial.mock.calls[0].arguments;
  assert.equal(kind, 'matrix');
  assert.equal(offset, 6 * 16);
  assert.equal(data.length, 16);
  assert.equal(data[14], 400);
});

test('combat follows baked walk slots through growth, movement, suspension and warm resume', async t => {
  const { markers, scene, apply, render, actor, ring, ready } = layer(t, { animated: true });
  apply(row(1, false), row(2, true));
  await ready;
  render();
  const group = actor(2).model;
  const [part] = group.parts, [rim] = group.rims;
  assert.ok(group.walk);
  assert.equal(rim.skeleton, part.skeleton);
  assert.equal(rim.bakedVertexAnimationManager, group.walk.manager);
  await scene.whenReadyAsync();
  scene.render();
  assert.match(rim.subMeshes[0].effect.defines, /#define BAKED_VERTEX_ANIMATION_TEXTURE/);
  assert.match(rim.subMeshes[0].effect.defines, /#define NUM_BONE_INFLUENCERS 1/);
  const before = rim.getVertexBuffer('world0');
  apply([2, 11, 0, 2, 0], row(3, true));
  assert.notEqual(rim.getVertexBuffer('world0'), before);
  for (const kind of ['world0', 'world3', 'bakedVertexAnimationSettingsInstanced']) {
    assert.ok(rim.getVertexBuffer(kind));
    assert.equal(rim.getVertexBuffer(kind), part.getVertexBuffer(kind));
  }
  assert.equal(actor(2).drawIndex, 0);
  assert.equal(group.walk.settings[0], 1);
  assert.equal(rim.forcedInstanceCount, 2);
  apply(row(2, false));
  assert.equal(actor(3).drawIndex, 0);
  assert.equal(group.walk.settings[0], 0);
  assert.equal(rim.forcedInstanceCount, 1);
  markers.suspend();
  assert.equal(rim.isEnabled(), false);
  assert.equal(rim.forcedInstanceCount, 0);
  assert.equal(ring().isEnabled(), false);
  assert.equal(ring().thinInstanceCount, 0);
  markers.apply({ full: true, changes: [row(4, false)], removed: [] });
  render();
  assert.ok(part.isEnabled());
  assert.equal(rim.isEnabled(), false);
  apply(row(4, true));
  assert.ok(rim.isEnabled());
  markers.dispose();
  assert.ok(rim.isDisposed() && part.isDisposed());
});
