import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { gameController } from '../../../viewer/controllers/GameController';
import { makeSpawnEntry } from '../nav-bar/spawn-nav/spawn-entries';

// Outside the range of a spawn2 ID. Using the normal scene loader keeps
// race scaling, poses, texture variants and the shared asset caches intact.
export const previewId = Number.MAX_SAFE_INTEGER;
export const atPoint = (point, heading) => ({ x: point.z, y: point.x, z: point.y, heading });

export function frameDraft(spawn, preview = false) {
  const { SpawnController: actors, CameraController: camera } = gameController;
  const framing = actors.getSpawnFraming(preview ? { ...spawn, id: previewId } : spawn, true);
  if (!framing) {
    return;
  }
  camera.clearSelectionView();
  camera.fitSelection(framing);
}

// A save replaces the spawn row even when only its timer changed. Keep
// the current camera until the target changes, but use the latest position
// when an asynchronously loaded preview actually needs framing.
export function useDraftFrame(spawn) {
  const id = spawn?.id;
  const latest = useRef(spawn);
  useLayoutEffect(() => {
    latest.current = spawn;
  }, [spawn]);
  const frame = useCallback((preview = false) => {
    if (latest.current && latest.current.id === id) {
      frameDraft(latest.current, preview);
    }
  }, [id]);
  return spawn ? frame : null;
}

export function useDraftActor(npc, point, heading, replaceId, patrol = false) {
  const actors = gameController.SpawnController;
  const [status, setStatus] = useState('');
  const placement = useRef(null);
  placement.current = point && atPoint(point, heading);
  const model = point && npc;
  useEffect(() => {
    if (!model) {
      setStatus('');
      return;
    }
    let current = true;
    const source = actors.spawns[replaceId];
    const root = source?.rootNode;
    const visible = root?.isEnabled(false);
    const ring = actors.targetRing?.metadata?.spawnId === replaceId ? actors.targetRing : null;
    const ringVisible = ring?.isEnabled(false);
    const row = {
      ...placement.current, id          : previewId,
      spawnentries: [{ ...makeSpawnEntry(0, model), npc_type: model }],
    };
    setStatus('loading');
    // Normal spawns release all clips except the idle pose. A patrol
    // needs the walk cycle too, and owns playback until it closes.
    actors.updateSpawn(row, model.id, { patrol }).then(() => {
      if (!current) {
        return;
      }
      if (!actors.spawns[previewId]) {
        throw new Error('No model');
      }
      actors.spawns[previewId].isDraft = true;
      if (root && !root.isDisposed()) {
        source.showingDraft = true;
        root.setEnabled(false);
        actors.layoutSpawnNameplates();
      }
      if (ringVisible && !ring.isDisposed()) {
        ring.setEnabled(false);
      }
      actors.moveSpawn({ id: previewId, ...placement.current });
      setStatus('ready');
    }).catch(() => {
      if (current) {
        setStatus('missing');
      }
    });
    return () => {
      current = false;
      if (root && !root.isDisposed()) {
        source.showingDraft = false;
        if (visible) {
          root.setEnabled(true);
        }
      }
      if (ringVisible && !ring.isDisposed()) {
        ring.setEnabled(true);
      }
      actors.deleteSpawn({ id: previewId });
    };
  }, [actors, model, replaceId, patrol]);
  useLayoutEffect(() => {
    if (point && actors.spawns[previewId]) {
      actors.moveSpawn({ id: previewId, ...atPoint(point, heading) });
    }
  }, [actors, point, heading]);
  return status;
}
