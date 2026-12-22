import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Close from '@mui/icons-material/Close';
import MoreHoriz from '@mui/icons-material/MoreHoriz';
import { gameController } from '../../../viewer/controllers/GameController';
import { sceneSubject, nextVisibleSpawn } from '../../../viewer/helpers/scenePicking';
import { spawnPreviewEntry } from '../../../viewer/helpers/spawnPlacement';
import { canUseSceneShortcut, hasScenePopup, isEditingText } from '../../../viewer/common/shortcuts';
import { useAlertContext } from '../../../context/alerts';
import { useZoneContext } from '../../zone/zone-context';
import { useOverlayContext } from '../provider';
import { SpawnGroupMenu } from '../nav-bar/spawn-nav/spawn-group-menu';
import { SpawnPropertiesDialog } from '../nav-bar/spawn-nav/spawn-properties-dialog';
import { AddEditSpawnDialog } from '../nav-bar/spawn-nav/add-edit-spawn-dialog';
import { SceneMenu, spawnName } from './scene-menu';
import { SpawnPlacement } from './spawn-placement';
import { Patrol } from './patrol';
import { NPCInventory } from './npc-inventory';
import { NpcAdjustments } from './npc-adjustments';
import { ZoneFinder } from './zone-finder';
import { SceneLibrary } from './library/scene-library';
import { useCopyGhost } from './copy-ghost';
import { useSceneLayers, useSceneLocations } from './library/scene-locations';
import { collectTargets, listenForSelection } from './workspace/selection';
import { LayoutEditor } from './workspace/layout-editor';
import { DoorBehavior } from './workspace/door-behavior';
import { ToolsMenu, SelectInScene } from './workspace/tools';
import { EditHistory } from './workspace/history';
import { Bookmarks, LayersPanel } from './workspace/views';
import { useView } from './workspace/visibility';
import { useSimulation } from './workspace/use-simulation';
import { SimulationPanel, SimulationStatus } from './workspace/simulation';
import { Templates } from './workspace/templates';
import { SceneChecks } from './workspace/scene-checks.jsx';
import { openWorkspace, TransformButton } from './workspace/launch';
import './scene.scss';

const activeNpc = row => spawnPreviewEntry(row?.spawnentries, gameController.SpawnController.spawns[row?.id]?.spawnEntry.npcTypeId);
const drawerFor = kind => kind === 'groundSpawn' ? 'items' : kind === 'door' ? 'doors' : 'locations';
const emptyEntries = [];

export function SceneTools(props) {
  const layers = useSceneLayers();
  return <ModeTools key={props.session ? 'play' : 'edit'} layers={layers} {...props} />;
}

function ModeTools({ layers, session, onPlay, inspecting, canCopy }) {
  const { openAlert } = useAlertContext();
  const { spawns, doors, journal, hasPendingMoves } = useZoneContext();
  const { toggleDialog, dialogState, closeDialogs } = useOverlayContext();
  const [target, setTarget] = useState(null);
  const [adjusting, setAdjusting] = useState(false);
  const [placed, setPlaced] = useState(null);
  const [tool, setTool] = useState(null);
  const [switching, setSwitching] = useState(null);
  const pendingPreview = useRef(null);
  const recent = useRef([]);
  const view = useView();
  const [settings, setSettings] = useState(null);
  const locations = useSceneLocations(layers, view, ['templates', 'checks'].includes(tool?.kind) || !!tool?.template,
    !!session && (tool?.kind === 'simulation' || settings?.traps));
  const simulation = useSimulation(session, view, locations, settings);
  const { canvas, ZoneController: zone, SpawnController: actors } = gameController;
  const row = tool?.id && spawns.find(s => s.id === tool.id);
  const entry = activeNpc(row);
  const npc = entry?.npc_type;
  const selected = target && spawns.find(s => s.id === target);
  useEffect(() => {
    if (session && inspecting != null) setTarget(null);
  }, [session, inspecting]);
  const selectedNpc = activeNpc(selected)?.npc_type;
  const cancelPreview = () => {
    pendingPreview.current?.controller.abort();
    pendingPreview.current = null;
    setSwitching(null);
  };
  const close = () => {
    cancelPreview();
    setTool(null);
  };
  useLayoutEffect(() => () => {
    pendingPreview.current?.controller.abort();
  }, []);
  // The previous editor's busy guard is released by its unmount effect.
  // Select the saved row only once that has happened.
  useEffect(() => {
    if (!placed || tool) {
      return;
    }
    setPlaced(null);
    if (session && !placed.inspect) {
      actors.selectSpawn(placed.spawn, { showPath: false });
      setTarget(placed.spawn.id);
    } else {
      actors.editSpawn(spawns.find(s => s.id === placed.spawn.id) ?? placed.spawn);
    }
  }, [actors, placed, session, tool, spawns]);
  const select = useCallback(id => {
    const spawn = spawns.find(s => s.id === id);
    if (spawn) {
      actors.selectSpawn(spawn, { showPath: false });
    } else {
      actors.clearSpawnSelection();
    }
    setTarget(spawn?.id ?? null);
  }, [actors, spawns]);

  const active = !!(tool || switching);
  const copySource = canCopy && !active && !adjusting &&
    spawns.find(spawn => spawn.id === (inspecting ?? target));
  useCopyGhost(copySource, copySource && activeNpc(copySource)?.npc_type, (spawn, point, heading, uniqueNpc) => {
    if (inspecting != null) canvas.dispatchEvent(new CustomEvent('sage-close-spawn'));
    setTool({ kind: 'layout', refs: [{ kind: 'npc', id: spawn.id }], copy: { point, heading, uniqueNpc } });
  });
  const transform = refs => {
    if (refs.length > 64) {
      openAlert('Select up to 64 entities.', 'warning');
      return;
    }
    if (!session || inspecting != null) canvas.dispatchEvent(new CustomEvent('sage-close-spawn'));
    setTool({ kind: 'layout', refs });
  };
  useEffect(() => {
    if (active || !canvas || adjusting || Object.values(dialogState).some(Boolean)) return;
    return listenForSelection(() => collectTargets(spawns, doors, locations), (refs, tap) => {
      if (zone.pickingRaycast || session?.paused) return;
      const current = session ? inspecting ?? target : actors.selectedSpawnId;
      if (tap && current && !(refs[0].kind === 'npc' && refs[0].id === current)) {
        refs.unshift({ kind: 'npc', id: current });
      }
      transform(refs);
    }, true, () => zone.pickingRaycast || session?.paused || actors.planeDragTarget);
  }, [active, adjusting, dialogState, spawns, doors, locations, target, inspecting, session, canvas, zone, actors]);
  // Placement owns clicks and shortcuts, but keeps the player's camera,
  // collision and movement. Inspectors can still frame a distant record.
  const placing = ['library', 'sample', 'pick', 'create', 'move', 'duplicate', 'layout', 'select'].includes(tool?.kind);
  useLayoutEffect(() => {
    if (!active) return;
    const camera = gameController.CameraController;
    if (session && !placing) return session.pauseForEditor();
    camera.releaseInput();
    if (!session) return;
    session.placing = true;
    canvas.focus({ preventScroll: true });
    return () => {
      session.placing = false;
      camera.releaseInput();
    };
  }, [session, active, placing, canvas]);

  useEffect(() => {
    if (!canvas || tool || switching) {
      return;
    }
    const show = ({ detail }) => {
      const { id, left, top } = detail;
      setTool({ kind: 'menu', id, left, top });
    };
    const click = ({ detail: event }) => {
      if (zone.pickingRaycast || !zone.scene || session?.paused) {
        return;
      }
      const subject = sceneSubject(gameController, event);
      if (session && event.button === 0 && subject?.id != null) {
        const spawn = spawns.find(row => row.id === subject.id);
        if (spawn) actors.editSpawn(spawn);
        return;
      }
      if (subject?.location && event.button === 2) {
        toggleDialog(drawerFor(subject.location.kind), subject.location);
        return;
      }
      if (session && inspecting != null) canvas.dispatchEvent(new CustomEvent('sage-close-spawn'));
      if (session && event.button === 0) {
        if (subject?.door) {
          session.useDoor(event);
        } else {
          select(null);
        }
        return;
      }
      if (subject?.door) {
        canvas.dispatchEvent(new CustomEvent('sage-door-key', { detail: subject.door }));
      } else if (subject) {
        if (session && subject.id) {
          select(subject.id);
        }
        setTool({ kind: 'menu', left: event.clientX, top: event.clientY, ...subject });
      }
    };
    const playHere = event => {
      if (!onPlay || session || event.button !== 0 || event.shiftKey || !canUseSceneShortcut(event) ||
          zone.pickingRaycast || actors.planeDragTarget || gameController.CameraController.drag ||
          Object.values(dialogState).some(Boolean)) return;
      const point = sceneSubject(gameController, event)?.point;
      if (!point) return;
      event.preventDefault();
      canvas.dispatchEvent(new CustomEvent('sage-close-spawn'));
      onPlay(point);
    };
    const quick = async ({ detail }) => {
      const layout = detail.action === 'layout' || detail.action === 'doorBehavior';
      if (zone.pickingRaycast || (!layout && (session?.paused || hasScenePopup()))) {
        return;
      }
      if (Object.values(dialogState).some(Boolean) && !await closeDialogs()) {
        return;
      }
      if (!session || inspecting != null) {
        canvas.dispatchEvent(new CustomEvent('sage-close-spawn'));
      }
      setTool({ ...detail, kind: detail.action === 'create' ? 'menu' : detail.action });
    };
    const key = event => {
      if (zone.pickingRaycast || session?.paused || event.defaultPrevented) {
        return;
      }
      if (event.key === 'Insert' && canUseSceneShortcut(event) &&
          !gameController.CameraController.drag && !document.pointerLockElement) {
        event.preventDefault();
        event.stopPropagation();
        quick({ detail: { action: 'library', filter: event.shiftKey ? 'favorites' : 'all' } });
        return;
      }
      if (event.key === 'F8' && session && canUseSceneShortcut(event)) {
        event.preventDefault();
        if (inspecting != null) canvas.dispatchEvent(new CustomEvent('sage-close-spawn'));
        select(nextVisibleSpawn(gameController, inspecting ?? target));
      }
      const selectedId = session ? inspecting ?? target : actors.selectedSpawnId;
      if (selectedId && event.key.toLowerCase() === 't' && canUseSceneShortcut(event) && !event.shiftKey) {
        event.preventDefault();
        quick({ detail: { action: 'layout', refs: [{ kind: 'npc', id: selectedId }] } });
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !isEditingText(event) && !hasScenePopup() &&
          !Object.values(dialogState).some(Boolean) && ['z', 'y'].includes(event.key.toLowerCase())) {
        const redo = event.shiftKey || event.key.toLowerCase() === 'y';
        // A move made a moment ago may not have reached the history yet.
        if (!journal.snapshot()[redo ? 'future' : 'past'].length && (redo || !hasPendingMoves())) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) quick({ detail: { action: 'history', direction: redo ? 'redo' : 'undo' } });
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.repeat ||
          isEditingText(event) || hasScenePopup()) {
        return;
      }
      const id = session ? inspecting ?? target : actors.selectedSpawnId;
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault();
        event.stopPropagation();
        quick({ detail: { action: 'find' } });
      } else if (id && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        event.stopPropagation();
        if (!activeNpc(spawns.find(s => s.id === id))) {
          return;
        }
        if (!session || inspecting != null) {
          canvas.dispatchEvent(new CustomEvent('sage-close-spawn'));
        }
        setTool({ kind: 'duplicate', id });
      }
    };
    canvas.addEventListener('sage-scene-click', click);
    canvas.addEventListener('dblclick', playHere);
    canvas.addEventListener('sage-spawn-tools', show);
    canvas.addEventListener('sage-quick-tool', quick);
    // Handle the two editor chords before the host's document shortcuts.
    window.addEventListener('keydown', key, true);
    return () => {
      canvas.removeEventListener('sage-scene-click', click);
      canvas.removeEventListener('dblclick', playHere);
      canvas.removeEventListener('sage-spawn-tools', show);
      canvas.removeEventListener('sage-quick-tool', quick);
      window.removeEventListener('keydown', key, true);
    };
  }, [session, inspecting, onPlay, canvas, zone, actors, tool, switching, target, select, spawns, dialogState, closeDialogs, toggleDialog, journal, hasPendingMoves]);

  useEffect(() => {
    if (tool?.kind !== 'pick' || !zone.scene) {
      return;
    }
    let current = true;
    const { placement } = tool;
    zone.pickRaycastForLoc(point => {
      if (!current) {
        return;
      }
      if (point && tool.template) {
        setTool({ kind: 'layout', template: tool.template, copy: { point }, refs: tool.template.entries });
      } else if (point && placement === 'create') {
        setTool({ kind: placement, point });
      } else {
        setTool(null);
        if (point) {
          toggleDialog(drawerFor(placement), { kind: placement, point });
        }
      }
    });
    const cancel = zone.activeRaycastCleanup;
    return () => {
      current = false;
      cancel?.(null);
    };
  }, [tool, zone, toggleDialog]);

  const choose = async kind => {
    const { point } = tool;
    if (kind === 'copy') {
      close();
      const coords = [point.z, point.x, point.y].map(v => v.toFixed(2)).join(', ');
      try {
        await navigator.clipboard.writeText(coords);
        openAlert(`Copied ${coords}`);
      } catch {
        openAlert(coords);
      }
      return;
    }
    if (kind === 'inspect') {
      close();
      actors.editSpawn(row);
      return;
    }
    if (kind === 'groupPreview' && !session) {
      close();
      canvas.dispatchEvent(new CustomEvent('sage-spawn-group', { detail: tool }));
      return;
    }
    if (tool.action !== 'create' && ['groundSpawn', 'object', 'trap', 'zonePoint', 'door'].includes(kind)) {
      // Let the drawer own the discard decision. Leaving this menu mounted
      // would put its backdrop in front of the confirmation.
      close();
      return toggleDialog(drawerFor(kind), { kind, point });
    }
    if (Object.values(dialogState).some(Boolean)) {
      close();
      if (!await closeDialogs()) {
        return;
      }
    }
    if (tool.action === 'create' && kind !== 'library') {
      setTool({ kind: 'pick', placement: kind });
      return;
    }
    if (!session) {
      canvas.dispatchEvent(new CustomEvent('sage-close-spawn'));
    }
    if (kind === 'play') {
      close();
      onPlay?.(point);
      return;
    }
    setTool({ ...tool, kind });
  };
  const preview = async (spawn, id, onReady) => {
    pendingPreview.current?.controller.abort();
    const request = { spawnId: spawn.id, npcId: id, controller: new AbortController() };
    const { signal } = request.controller;
    const current = () => !signal.aborted && pendingPreview.current === request;
    pendingPreview.current = request;
    setSwitching(request);
    try {
      await actors.updateSpawn(spawn, id, { signal });
      if (!current()) {
        return;
      }
      if (actors.spawns[spawn.id]?.spawnEntry.npcTypeId === id) {
        onReady?.();
      } else {
        openAlert('Could not preview this NPC', 'warning');
      }
    } catch {
      if (current()) {
        openAlert('Could not preview this NPC', 'warning');
      }
    } finally {
      if (current()) {
        pendingPreview.current = null;
        setSwitching(null);
      }
    }
  };

  if (tool?.kind === 'pick') {
    return null;
  }
  if (tool?.kind === 'tools') return <ToolsMenu session={session} anchor={tool} open={kind => setTool({ kind })} close={close} />;
  if (tool?.kind === 'simulation') return <SimulationPanel {...{ session, settings, locations, close }}
    run={simulation.run} apply={value => { setSettings(value); close(); }} />;
  if (tool?.kind === 'select') return <SelectInScene locations={locations} select={transform} close={close} />;
  if (tool?.kind === 'history') return <EditHistory locations={locations} direction={tool.direction} close={close} />;
  if (tool?.kind === 'layers') return <LayersPanel locations={locations} session={session} close={close} />;
  if (tool?.kind === 'bookmarks') return <Bookmarks session={session} close={close} />;
  if (tool?.kind === 'checks') return <SceneChecks locations={locations} close={close}
    edit={async ({ kind, record, action }) => {
      const id = record.id;
      if (action === 'layout') return transform([{ kind, id, row: record }]);
      if (action === 'record' && kind !== 'npc') {
        if (await toggleDialog(drawerFor(kind), { kind, id })) close();
        return;
      }
      if (kind === 'npc' && session) select(id);
      const menu = action === 'menu' || (kind === 'npc' && !activeNpc(record)?.npc_type);
      setTool(menu ? { kind: 'menu', id, left: window.innerWidth - 12, top: window.innerHeight / 3 } :
        { kind: action === 'record' ? 'spawn' : action, id });
    }} />;
  if (tool?.kind === 'templates') return <Templates locations={locations} close={close}
    place={(template, point) => setTool(point ? { kind: 'layout', template, copy: { point }, refs: template.entries } :
      { kind: 'pick', template })} />;
  if (tool?.kind === 'doorBehavior') return <DoorBehavior id={tool.id} locations={locations} session={session} close={close} />;
  if (tool?.kind === 'layout') return <LayoutEditor locations={locations} session={session} close={close}
    initialMode={tool.mode} template={tool.template} copy={tool.copy} duplicate={refs => setTool({ kind: 'layout', refs, copy: {} })}
    refs={tool.refs ?? [{ kind: 'npc', id: tool.id }]} select={transform} />;
  if (tool?.kind === 'library' || tool?.kind === 'sample') {
    return <SceneLibrary initialFilter={tool.filter} session={session} initialPoint={tool.point} sampling={tool.kind === 'sample'} recent={recent} locations={locations}
      onNpcDrop={({ spawn, entry }, kind, fields) => setTool({ kind, fields, id: spawn.id, addition: entry.row })}
      onClose={close} onEdit={async (kind, id) => {
        if (kind === 'npc') {
          select(id);
          setTool({ kind: 'menu', id, left: window.innerWidth - 12, top: window.innerHeight / 3 });
        } else if (await toggleDialog(drawerFor(kind), { kind, id })) {
          close();
        }
      }} />;
  }
  if (tool?.kind === 'find') {
    return <ZoneFinder onClose={close} switching={switching} select={async ({ record, kind, actor }) => {
      const openMenu = () => {
        if (session) {
          select(record.id);
        }
        setTool({ kind: 'menu', id: record.id, left: window.innerWidth - 12, top: window.innerHeight / 3 });
      };
      if (actor && actor.id !== activeNpc(record)?.npc_id) {
        return preview(record, actor.id, openMenu);
      }
      cancelPreview();
      if (!actor && kind !== 'unassigned') {
        if (await toggleDialog(drawerFor(kind), { id: record.id, kind })) {
          close();
        }
        return;
      }
      openMenu();
    }} />;
  }
  if (tool?.kind === 'menu') {
    return <SceneMenu anchor={tool} row={row} npc={npc} canPlay={!!onPlay} choose={choose} close={close} />;
  }
  if (tool?.kind === 'groupPreview' && row) {
    return <SpawnGroupMenu anchor={tool} row={row} currentId={entry?.npc_id} onChoose={preview} onClose={close} />;
  }
  if (['merchant', 'loot'].includes(tool?.kind) && npc) {
    return <NPCInventory kind={tool.kind} npc={npc} onClose={() => {
      if (tool.returnToSpawn) setPlaced({ spawn: row, inspect: true });
      close();
    }} spawn={row} droppedItem={tool.addition}
      defaults={tool.fields} addItem={tool.addItem} initialLoot={tool.initialLoot} />;
  }
  if (tool?.kind === 'patrol' && row) {
    return <Patrol spawn={row} npc={npc} onClose={close} />;
  }
  if (['entries', 'assign', 'chances'].includes(tool?.kind) && row) {
    return <AddEditSpawnDialog spawn={row} entries={row.spawnentries ?? emptyEntries}
      assign={tool.kind === 'assign'} chances={tool.kind === 'chances'} addition={tool.addition} onClose={() => {
        if (tool.returnToSpawn) setPlaced({ spawn: row, inspect: true });
        close();
      }} />;
  }
  if (['appearance', 'ranges', 'roam'].includes(tool?.kind) && row) {
    return <SpawnPropertiesDialog spawn={row} npc={entry} kind={tool.kind === 'roam' ? 'group' : 'npc'}
      view={tool.kind} defaults={tool.fields} onClose={close} />;
  }
  if (['npc', 'spawn', 'group'].includes(tool?.kind) && row) {
    return <SpawnPropertiesDialog spawn={row} npc={entry} kind={tool.kind} onClose={close} />;
  }
  if (['create', 'move', 'duplicate'].includes(tool?.kind)) {
    return <SpawnPlacement tool={tool} spawn={row} npc={npc} onClose={close}
      onPlaced={spawn => {
        setPlaced({ spawn });
        close();
      }} />;
  }
  if (switching || Object.values(dialogState).some(Boolean)) return null;
  const tests = settings && !adjusting && <SimulationStatus {...{ simulation, session }}
    open={() => openWorkspace('simulation')} stop={() => setSettings(null)} />;
  if (!selected || !session) return tests;
  return <>{tests}<div className="sage-target sage-leather" role="group" aria-label="Target">
    <div className="sage-target-row">
      <button type="button" aria-label="Target actions" disabled={adjusting} onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        setTool({ kind: 'menu', id: target, left: rect.left, top: rect.bottom + 16 });
      }}>
        <span>{spawnName(selected, selectedNpc)}</span>
        {Number.isFinite(selectedNpc?.level) && <small>Lv. {selectedNpc.level}</small>}
        <MoreHoriz />
      </button>
      <TransformButton kind="npc" row={selected} disabled={adjusting} />
      <button type="button" aria-label="Clear target" disabled={adjusting} onClick={() => select(null)}><Close /></button>
    </div>
    {selectedNpc && <NpcAdjustments key={target + '/' + selectedNpc.id} spawn={selected} npc={selectedNpc}
      onEditing={setAdjusting} session={session} />}
  </div></>;
}
