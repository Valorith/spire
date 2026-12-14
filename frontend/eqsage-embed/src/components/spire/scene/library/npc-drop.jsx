import React, { useLayoutEffect, useRef } from 'react';
import Groups from '@mui/icons-material/Groups';
import Close from '@mui/icons-material/Close';
import AddLocationAlt from '@mui/icons-material/AddLocationAlt';
import SellOutlined from '@mui/icons-material/SellOutlined';
import { gameController } from '../../../../viewer/controllers/GameController';
import { pickSceneSpawn } from '../../../../viewer/helpers/spawnPicking';
import { ringBand } from '../../../../viewer/helpers/sceneRings';
import { sceneName } from '../scene-menu';
import { groundFor } from '../footprints';

// The catalogue ghost has no spawn metadata. Resolve the actual displayed
// variant, including a non-default member selected from the nameplate.
export function npcAt(entry, event, spawns) {
  if (entry.kind !== 'npc' && entry.kind !== 'groundSpawn') return null;
  const { canvas, ZoneController: zone, SpawnController: actors } = gameController;
  const { clientX: x, clientY: y } = event;
  if (document.elementFromPoint(x, y) !== canvas) return null;
  const hit = pickSceneSpawn(zone, canvas, event);
  if (!hit) return null;
  const id = hit.__spireSpawnId ?? hit.id;
  const actor = actors.spawns[id];
  const spawn = actor && spawns.find(row => row.id === id);
  if (!spawn?.spawngroup_id) return null;
  const npc = spawn.spawnentries?.find(e => e?.npc_id === actor.spawnEntry.npcTypeId)?.npc_type;
  return npc ? { spawn, npc, x, y, entry } : null;
}

export function NpcDrop({ target, accept, separate, cancel }) {
  const { spawn, npc, x, y, entry, released } = target;
  const loot = entry.kind === 'groundSpawn';
  const duplicate = !loot && spawn.spawnentries.some(e => e?.npc_id === entry.row.id);
  const Icon = loot ? SellOutlined : Groups;
  const action = loot ? 'Add as loot' : duplicate ? 'Edit spawn chances' : 'Add to spawn group';
  const button = useRef();
  useLayoutEffect(() => {
    if (released) button.current?.focus({ preventScroll: true });
    const actors = gameController.SpawnController;
    const actor = actors.spawns[spawn.id];
    if (!actor) return;
    const center = groundFor(spawn);
    const radius = actors.getSpawnSelectionRadius(actor);
    const path = actors.getTargetRingPath(center, radius, center.y + 0.1);
    const ring = ringBand('npc-drop-target', path, radius, actors.getTargetRingMaterial());
    ring.position.copyFrom(center);
    ring.position.y += 0.1;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame;
    const start = performance.now();
    const animate = now => {
      const t = Math.min(1, (now - start) / (released ? 380 : 260));
      ring.scaling.setAll(released ? 1 + Math.sin(t * Math.PI * 2) * (1 - t) * 0.19 : 1 + 0.45 * (1 - t) ** 3);
      if (t < 1 && !ring.isDisposed()) frame = requestAnimationFrame(animate);
    };
    if (!reduce) animate(start);
    return () => {
      cancelAnimationFrame(frame);
      ring.dispose();
    };
  }, [spawn, released]);
  const style = { '--drop-x': x + 'px', '--drop-y': y + 'px' };
  if (!released) return <div className="npc-drop-hint" style={style} role="status">
    <Icon /><span>{sceneName(npc)}</span>
  </div>;
  return <div className="npc-drop-choice" role="group" aria-label="Drop on NPC" style={style}
    data-left={x > window.innerWidth / 2}>
    <header><Icon /><span>{sceneName(npc)}</span>
      <button type="button" aria-label="Cancel drop" onClick={cancel}><Close /></button>
    </header>
    <div>{loot ? entry.row.name : sceneName(entry.row)}{duplicate && ' · Already in group'}</div>
    <button type="button" ref={button} onClick={accept}><Icon />{action}</button>
    <button type="button" onClick={separate}><AddLocationAlt />{loot ? 'Place on ground' : 'Place separately'}</button>
  </div>;
}
