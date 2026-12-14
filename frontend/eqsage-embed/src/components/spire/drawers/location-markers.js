import { useEffect, useRef, useState } from 'react';
import BABYLON from '@bjs';
import { gameController } from '../../../viewer/controllers/GameController';
import { prepareGroundItem } from '../../zone/processZone';
import { eqHeadingToDegrees, toDoorPlacement } from '../door-placement';
import { objectPlacement, positionOf } from './location-data';

const { Color3, MeshBuilder, StandardMaterial, Vector3 } = BABYLON;
const colors = {
  door       : new Color3(0.8, 0.6, 1),
  zonePoint  : new Color3(0.4, 0.7, 1), object     : new Color3(1, 0.72, 0.16),
  trap       : new Color3(1, 0.32, 0.26), groundSpawn: new Color3(1, 0.72, 0.16),
};
const active = new Color3(0.2, 1, 0.85);
const meshName = (kind) => kind === 'groundSpawn' ? 'ground-item' : `location-${ kind}`;

function makeMarker(scene, kind, selected) {
  const name = meshName(kind);
  const marker = MeshBuilder.CreatePolyhedron(name, { type: 1, size: 0.85 }, scene);
  const material = new StandardMaterial(name, scene);
  // Changing lighting checks every mesh. Bind this one first so Babylon
  // doesn't allocate a fallback material for the half-built marker.
  marker.material = material;
  material.disableLighting = true;
  material.emissiveColor = selected ? active : colors[kind];
  return marker;
}

// EQEmu tests a square footprint from Z - 10 to Z + height for virtual
// zone points. Traps use horizontal radius and an absolute Z difference.
function boundsLines(kind, row) {
  if (kind === 'groundSpawn') {
    const { min_x, min_y, max_x, max_y } = row;
    if (max_x === min_x && max_y === min_y) {
      return [];
    }
    const x = (max_y - min_y) / 2;
    const z = (max_x - min_x) / 2;
    return [[[-x, -z], [x, -z], [x, z], [-x, z], [-x, -z]].map(([a, b]) => new Vector3(a, 0.25, b))];
  }
  const lines = [];
  if (kind === 'zonePoint' && row.is_virtual) {
    const r = row.width / 2;
    const square = (y) => [[-r, -r], [r, -r], [r, r], [-r, r], [-r, -r]].map(([x, z]) => new Vector3(x, y, z));
    lines.push(square(-10), square(row.height));
    for (let i = 0; i < 4; i++) {
      lines.push([lines[0][i], lines[1][i]]);
    }
  } else if (kind === 'trap') {
    const ring = (y) => Array.from({ length: 33 }, (_, i) => {
      const t = Math.PI * i / 16;
      return new Vector3(row.radius * Math.cos(t), y, row.radius * Math.sin(t));
    });
    lines.push(ring(-row.maxzdiff), ring(row.maxzdiff), ring(0));
    for (let i = 0; i < 32; i += 8) {
      lines.push([lines[0][i], lines[1][i]]);
    }
  }
  return lines;
}

// Saved rows share geometry and material. Only the active draft changes as
// the user types or moves it, so it has a separate marker and bounds.
export function useLocationMarkers(kind, rows, draft, select, preview = null) {
  const zone = gameController.ZoneController;
  const scene = zone.scene;
  const id = draft?.id;
  useEffect(() => {
    if (!scene || scene.isDisposed) {
      return;
    }
    let source;
    for (const row of rows) {
      const point = positionOf(kind, row);
      if (row.id === id || !point) {
        continue;
      }
      const marker = source ? source.createInstance(meshName(kind)) : (source = makeMarker(scene, kind, false));
      marker.metadata = { locationId: row.id };
      marker.position.set(point.x, point.y + 1, point.z);
    }
    return () => source?.dispose(false, true);
  }, [rows, id, scene, kind]);

  useEffect(() => {
    const click = (mesh) => {
      const rowId = mesh?.metadata?.locationId;
      if (rowId) {
        select(rows.find((row) => row.id === rowId));
      }
    };
    zone.addClickCallback(click);
    return () => zone.removeClickCallback(click);
  }, [zone, rows, select]);

  const { x, y, z } = positionOf(kind, draft) ?? {};
  const { min_x, min_y, max_x, max_y, is_virtual, width, height, maxzdiff, radius } = draft ?? {};
  useEffect(() => {
    if (!scene || scene.isDisposed || x === undefined || preview) {
      return;
    }
    const marker = makeMarker(scene, kind, true);
    marker.isPickable = false;
    marker.position.set(x, y + 1, z);
    const lines = boundsLines(kind, { min_x, min_y, max_x, max_y, is_virtual, width, height, maxzdiff, radius });
    let bounds;
    if (lines.length) {
      const name = kind === 'groundSpawn' ? 'ground-bounds' : 'location-bounds';
      bounds = MeshBuilder.CreateLineSystem(name, { lines }, scene);
      bounds.position.set(x, y, z);
      bounds.color = active;
      bounds.isPickable = false;
    }
    return () => {
      bounds?.dispose(false, true);
      marker.dispose(false, true);
    };
  }, [scene, kind, preview, x, y, z,
    min_x, min_y, max_x, max_y, is_virtual, width, height, maxzdiff, radius]);
}

// Load a detailed model only for the selected placement. Keep it separate from
// static zone geometry and live door meshes so it can't be exported or saved as either.
export function useObjectPreview(model, row, folder = 'objects', kind = 'object') {
  const zone = gameController.ZoneController;
  const scene = zone.scene;
  const [mesh, setMesh] = useState(null);
  const item = folder === 'items';
  const point = positionOf(item ? 'groundSpawn' : kind, row);
  const placed = !!point;
  const latestPlacement = useRef(null);
  latestPlacement.current = !placed ? null : item
    ? { ...point, rotateX: 0, rotateY: eqHeadingToDegrees(row.heading), rotateZ: 0, scale: 1 }
    : kind === 'door' ? toDoorPlacement(row) : objectPlacement(row);
  useEffect(() => {
    setMesh(null);
    if (!model || !placed || !scene || scene.isDisposed) {
      return;
    }
    let cancelled = false;
    let current;
    const isCancelled = () => cancelled || zone.scene !== scene || scene.isDisposed;
    const load = async () => {
      if (item && !await prepareGroundItem(model, gameController.rootFileSystemHandle, isCancelled)) return;
      if (isCancelled() || !latestPlacement.current) return;
      const [result] = await zone.instantiateObjects(model, [latestPlacement.current], {
        folder, scene, editable: true, isCancelled,
      });
      if (!result) return;
      if (isCancelled()) return result.dispose();
      current = result;
      current.isPickable = false;
      current.checkCollisions = false;
      current.name = item ? 'ground-item-preview' : kind === 'door' ? 'door-preview' : 'location-object-preview';
      setMesh(current);
    };
    const preview = () => load().catch(() => { /* Keep the marker for unreadable or missing local models. */ });
    // Let the user finish typing a model number before opening an archive.
    const timer = item ? setTimeout(preview, 200) : null;
    if (!item) preview();
    return () => {
      clearTimeout(timer);
      cancelled = true;
      current?.dispose();
    };
  }, [zone, scene, model, placed, folder, item, kind]);
  useEffect(() => {
    if (!mesh || mesh.isDisposed() || !placed) {
      return;
    }
    const { x, y, z, rotateX, rotateY, rotateZ, scale } = latestPlacement.current;
    mesh.position.set(x, y, z);
    mesh.rotation.set(...[rotateX, rotateY, rotateZ].map((v) => v * Math.PI / 180));
    mesh.scaling.setAll(scale);
    mesh.computeWorldMatrix(true);
  }, [mesh, placed, row]);
  return mesh && !mesh.isDisposed() ? mesh : null;
}
