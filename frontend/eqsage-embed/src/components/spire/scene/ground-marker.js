import { useLayoutEffect, useRef } from 'react';
import BABYLON from '@bjs';
import { gameController } from '../../../viewer/controllers/GameController';

const { Color3, MeshBuilder, Vector3 } = BABYLON;
const radius = 1.65;

export function useGroundMarker(point, yaw) {
  const marker = useRef(null);
  const scene = gameController.currentScene;
  const placed = !!point;
  useLayoutEffect(() => () => {
    marker.current?.parent?.dispose(false, true);
    marker.current = null;
  }, [scene, placed]);
  useLayoutEffect(() => {
    if (!point || !scene || scene.isDisposed) {
      return;
    }
    const ring = gameController.SpawnController.getTargetRingPath(point, radius, point.y);
    const mesh = MeshBuilder.CreateLineSystem('placement-guide', {
      lines: [ring], updatable: true, instance: marker.current?.parent,
    }, scene);
    mesh.position.copyFrom(point);
    mesh.position.y += 0.12;
    if (marker.current) {
      return;
    }
    const arrow = [new Vector3(-radius, 0, -0.5), new Vector3(-radius - 0.8, 0, 0),
      new Vector3(-radius, 0, 0.5)];
    mesh.color = new Color3(1, 0.85, 0.38);
    mesh.isPickable = false;
    const pointer = MeshBuilder.CreateLines('placement-facing', { points: arrow }, scene);
    pointer.parent = mesh;
    pointer.color = mesh.color;
    pointer.isPickable = false;
    marker.current = pointer;
  }, [scene, point]);
  useLayoutEffect(() => {
    if (marker.current) {
      marker.current.rotation.y = yaw;
    }
  }, [point, yaw]);
}
