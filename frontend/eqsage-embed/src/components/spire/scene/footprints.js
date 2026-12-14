import { useEffect, useMemo } from 'react';
import BABYLON from '@bjs';
import { PlayWorld } from '../../../viewer/helpers/playWorld';
import { ringBand, ringMaterial } from '../../../viewer/helpers/sceneRings';
import { gameController } from '../../../viewer/controllers/GameController';

const { Color3, Mesh, MeshBuilder, StandardMaterial, Vector3 } = BABYLON;

export const radii = [
  { key: 'aggroradius', label: 'Aggro', color: '#ff8d66' },
  { key: 'assistradius', label: 'Assist', color: '#55dcff' },
];
export const roamColor = '#f7cc70';

export function groundFor(spawn) {
  const actors = gameController.SpawnController;
  const actor = actors.spawns[spawn.id];
  return new Vector3(spawn.y, actor ? actors.getSpawnGroundY(actor) : spawn.z, spawn.x);
}

function outline(center, shape) {
  const { radius, min_x, min_y, max_x, max_y } = shape;
  if (radius > 0) {
    return Array.from({ length: 97 }, (_, i) => {
      const angle = i * Math.PI / 48;
      return new Vector3(center.x + Math.sin(angle) * radius, center.y, center.z + Math.cos(angle) * radius);
    });
  }
  if (!(min_x < max_x && min_y < max_y)) {
    return [];
  }
  const corners = [[min_y, min_x], [min_y, max_x], [max_y, max_x], [max_y, min_x]];
  const points = corners.flatMap(([x, z], i) => {
    const [x2, z2] = corners[(i + 1) % 4];
    return Array.from({ length: 24 }, (_, j) => new Vector3(x + (x2 - x) * j / 24, center.y, z + (z2 - z) * j / 24));
  });
  return [...points, points[0].clone()];
}

export function footprintExtent(center, shapes) {
  return Math.max(0, ...shapes.map(({ radius, min_x, max_x, min_y, max_y }) => {
    if (radius !== undefined) {
      return radius;
    }
    if (!(min_x < max_x && min_y < max_y)) {
      return 0;
    }
    return Math.max(Math.abs(min_x - center.z), Math.abs(max_x - center.z),
      Math.abs(min_y - center.x), Math.abs(max_y - center.x));
  }));
}

// Grow in steps while dragging a radius. Keep this query local to the
// outline and independent of the player's own collision cache.
export function useFootprints(center, shapes) {
  const { currentScene: scene, ZoneController: zone } = gameController;
  const reach = Math.ceil(footprintExtent(center, shapes) / 64) * 64;
  // The radius changes every frame during a drag. Keep the strip textures
  // until the editor closes, including the interleaved version for ties.
  const bands = useMemo(() => new Map(), [scene]);
  useEffect(() => () => {
    bands.forEach(material => material.dispose(false, true));
    bands.clear();
  }, [bands]);
  const terrain = useMemo(() => {
    const world = new PlayWorld(zone);
    world.center = center;
    if (reach) {
      world.collect(zone.terrainMeshes, world.triangles, reach);
    }
    return world;
  }, [zone, center, reach]);
  useEffect(() => {
    const down = Vector3.Down();
    const meshes = [];
    for (const shape of shapes) {
      const path = outline(center, shape);
      if (!path.length) {
        continue;
      }
      for (const point of path) {
        point.y += 4;
        const floor = terrain.cast(point, down, 10);
        point.y = center.y + 0.14 + (floor && Math.abs(floor.normal.y) > 0.45 ? 4 - floor.distance : 0);
      }
      if (shape.radius > 0) {
        const same = shapes.length > 1 && shapes[0].radius === shapes[1].radius;
        const key = shape.key + (same ? '-alternate' : '');
        if (!bands.has(key)) bands.set(key, ringMaterial(scene, shape.key, shape.color, same));
        meshes.push(ringBand('spawn-footprint', path, shape.radius, bands.get(key), center));
        continue;
      }
      const mesh = MeshBuilder.CreateTube('spawn-footprint', {
        path, radius         : 0.085, tessellation   : 6, sideOrientation: Mesh.DOUBLESIDE,
      }, scene);
      const material = new StandardMaterial('footprint', scene);
      material.emissiveColor = Color3.FromHexString(shape.color);
      material.disableLighting = true;
      mesh.material = material;
      mesh.onDisposeObservable.addOnce(() => material.dispose());
      mesh.isPickable = false;
      meshes.push(mesh);
    }
    return () => meshes.forEach(mesh => mesh.dispose());
  }, [scene, center, terrain, shapes, bands]);
}
