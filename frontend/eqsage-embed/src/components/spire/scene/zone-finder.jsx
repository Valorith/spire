import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CircularProgress, IconButton, InputAdornment, LinearProgress, Stack, TextField } from '@mui/material';
import Search from '@mui/icons-material/Search';
import Person from '@mui/icons-material/Person';
import PersonOff from '@mui/icons-material/PersonOff';
import DoorFront from '@mui/icons-material/DoorFront';
import Storefront from '@mui/icons-material/Storefront';
import AddLocationAlt from '@mui/icons-material/AddLocationAlt';
import AutoAwesome from '@mui/icons-material/AutoAwesome';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import ViewInAr from '@mui/icons-material/ViewInAr';
import Layers from '@mui/icons-material/Layers';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { gameController } from '../../../viewer/controllers/GameController';
import { spawnPreviewEntry } from '../../../viewer/helpers/spawnPlacement';
import { useZoneContext } from '../../zone/zone-context';
import { useMainContext } from '../../main/context';
import { useItemTooltip } from '../item-tooltip';
import { locationApi, locations, positionOf } from '../drawers/location-data';
import { ScenePanel } from './scene-panel';
import { isMerchant, sceneName, spawnName } from './scene-menu';

const categories = {
  all        : ['All content', Layers],
  npc        : ['NPCs', Person],
  unassigned : ['Unassigned spawns', PersonOff],
  merchant   : ['Merchants', Storefront],
  door       : ['Doors', DoorFront],
  groundSpawn: ['Ground items', Inventory2Outlined],
  object     : ['Objects', ViewInAr],
  trap       : ['Traps', AutoAwesome],
  zonePoint  : ['Zone points', AddLocationAlt],
};

// Only while the finder is open. A small set of projected, keyboard-free
// duplicates of the nearest rows also exposes invisible triggers and exits.
export function Pins({ rows, active, select, highlight }) {
  const layer = useRef(null);
  useEffect(() => {
    const { currentScene: scene, canvas } = gameController;
    const entries = rows.map(({ point }, i) => ({
      element: layer.current.children[i], point: new Vector3(point.x, point.y + 1, point.z),
    }));
    const screen = new Vector3();
    const project = () => {
      const rect = canvas.getBoundingClientRect();
      const matrix = scene.getTransformMatrix();
      const used = [];
      for (const { element, point } of entries) {
        Vector3.TransformCoordinatesToRef(point, matrix, screen);
        const x = Math.round(rect.left + (screen.x + 1) * rect.width / 2);
        const y = Math.round(rect.top + (1 - screen.y) * rect.height / 2);
        const visible = screen.z > 0 && screen.z < 1 && Math.abs(screen.x) < 0.97 && Math.abs(screen.y) < 0.95 &&
          !used.some(p => Math.abs(p.x - x) < 32 && Math.abs(p.y - y) < 32);
        if (element.hidden === visible) {
          element.hidden = !visible;
        }
        if (!visible) {
          continue;
        }
        used.push({ x, y });
        element.style.transform = `translate(${x - 15}px,${y - 15}px)`;
      }
    };
    project();
    scene.registerBeforeRender(project);
    return () => scene.unregisterBeforeRender(project);
  }, [rows]);

  return <div ref={layer} className="scene-pins" aria-hidden="true">
    {rows.map(entry => {
      const Icon = categories[entry.kind][1];
      return <button key={entry.key} tabIndex={-1} type="button" title={entry.title}
        data-focused={active === entry.key} onClick={() => select(entry)}
        onPointerEnter={() => highlight(entry.key)} onPointerLeave={() => highlight(null)}><Icon /></button>;
    })}
  </div>;
}

function focus(entry) {
  const { SpawnController: actors, CameraController: camera, ZoneController: zone } = gameController;
  if (entry.actor || entry.kind === 'unassigned') {
    actors.focusSpawn(entry.record, true);
  } else {
    const mesh = entry.kind === 'door' && zone.doorNode?.getChildren().find(node =>
      node.dataReference?.id === entry.record.id);
    camera.focusPlacement(entry.point, { mesh, panelWidth: 380 });
  }
}

export function ZoneFinder({ onClose, select, switching }) {
  const tooltip = useItemTooltip();
  const { Spire, selectedZone, zones } = useMainContext();
  const { spawns, doors } = useZoneContext();
  const [locationsByKind, setLocations] = useState(null);
  const [unavailable, setUnavailable] = useState([]);
  const [kind, setKind] = useState('all');
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(null);
  const [count, setCount] = useState(50);
  const list = useRef(null);
  const { SpawnController: actors, CameraController: camera } = gameController;
  const [origin] = useState(() => (camera.play?.player.feet ?? camera.camera.position).clone());
  useEffect(() => {
    let live = true;
    const load = async () => {
      const records = {};
      const failed = [];
      await Promise.all(Object.keys(locations).map(async key => {
        try {
          const rows = await locationApi(Spire, key, selectedZone).load();
          records[key] = rows;
          if (key !== 'groundSpawn' || !rows.length) {
            return;
          }
          const ids = [...new Set(rows.map(row => row.item))];
          const api = new Spire.SpireApiTypes.ItemApi(...Spire.SpireApi.cfg());
          const { data } = await api.getItemsBulk({ body: { ids } });
          const items = new Map(data.map(item => [item.id, item]));
          records[key] = rows.map(row => ({ ...row, groundItem: items.get(row.item) }));
        } catch {
          failed.push(categories[key][0]);
        }
      }));
      if (live) {
        setLocations(records);
        setUnavailable(failed);
      }
    };
    load();
    return () => {
      live = false;
    };
  }, [Spire, selectedZone]);
  const matches = useMemo(() => {
    const entries = [];
    const text = query.replace(/_/g, ' ').trim().toLowerCase();
    const add = (type, record, title, extra, npc) => {
      if (kind !== 'all' && kind !== type && !(kind === 'npc' && npc)) {
        return;
      }
      if (text && ![title, record.id, extra].join(' ').replace(/_/g, ' ').toLowerCase().includes(text)) {
        return;
      }
      const point = positionOf(type, record);
      if (!point) {
        return;
      }
      const distance = Math.round(Math.hypot(origin.x - point.x, origin.y - point.y, origin.z - point.z));
      entries.push({ key: `${type}-${record.id}`, kind: type, title, distance, record, actor: npc, point });
    };
    for (const row of spawns) {
      // These spawn points have no actor to click. Preserve the record even
      // when the API omits an empty collection or a deleted relationship.
      if (!spawnPreviewEntry(row.spawnentries)) {
        const ids = row.spawnentries?.map(e => e?.npc_id).join(' ') ?? '';
        add('unassigned', row, spawnName(row), `${row.spawngroup_id} ${ids}`);
        continue;
      }
      const current = actors.spawns[row.id]?.spawnEntry?.npcTypeId;
      const entries = row.spawnentries?.filter(e => e?.npc_type &&
        (kind !== 'merchant' || isMerchant(e.npc_type))) ?? [];
      const match = text && entries.find(e => (`${sceneName(e.npc_type)} ${e.npc_id}`).toLowerCase().includes(text));
      const npc = (match || spawnPreviewEntry(entries, current))?.npc_type;
      if (npc) {
        add(isMerchant(npc) ? 'merchant' : 'npc', row, sceneName(npc), npc.id, npc);
      }
    }
    for (const row of doors) {
      add('door', row, row.name || 'Door', row.doorid);
    }
    const zoneNames = new Map(zones.map(z => [z.zoneidnumber, z.long_name || z.short_name]));
    for (const row of locationsByKind?.zonePoint ?? []) {
      add('zonePoint', row,
        zoneNames.get(row.target_zone_id) || `Zone ${row.target_zone_id}`, row.number);
    }
    for (const row of locationsByKind?.object ?? []) {
      add('object', row, row.display_name || row.objectname || 'Object', row.objectname);
    }
    for (const row of locationsByKind?.trap ?? []) {
      add('trap', row, row.message || `Trap #${row.id}`, row.effect);
    }
    for (const row of locationsByKind?.groundSpawn ?? []) {
      add('groundSpawn', row,
        row.groundItem?.name || row.name || `Item #${row.item}`, row.item);
    }
    return entries.sort((a, b) => a.distance - b.distance || a.record.id - b.record.id);
  }, [query, kind, locationsByKind, spawns, doors, actors, origin, zones]);
  const pins = useMemo(() => {
    const first = matches.find(row => row.key === highlight);
    return first ? [first, ...matches.filter(r => r !== first).slice(0, 13)] : matches.slice(0, 14);
  }, [matches, highlight]);
  const change = (set, value) => {
    list.current.scrollTop = 0;
    setHighlight(null);
    setCount(50);
    set(value);
  };
  return <>
    <Pins rows={pins} active={highlight} select={select} highlight={setHighlight} />
    <ScenePanel title="Find in zone" icon={Search} detail={matches.length.toLocaleString()} onClose={onClose}
      error={unavailable.length > 0 && `Unavailable · ${unavailable.join(', ')}`}>
      <Stack spacing={1.2}>
        <TextField fullWidth autoFocus type="search" size="small" value={query}
          inputProps={{ 'aria-label': 'Name or ID' }} placeholder="Name or ID"
          InputProps={{ startAdornment: <InputAdornment position="start"><Search /></InputAdornment> }}
          onChange={e => change(setQuery, e.target.value)} onKeyDown={e => {
            if (e.key === 'Enter' && matches.length) {
              e.preventDefault();
              focus(matches[0]);
            }
          }} />
        <div className="scene-kinds" role="group" aria-label="Content type">
          {Object.entries(categories).map(([key, [name, Icon]]) => <IconButton key={key} size="small" title={name}
            aria-label={name} aria-pressed={kind === key} onClick={() => change(setKind, key)}><Icon /></IconButton>)}
        </div>
        {!locationsByKind && <LinearProgress />}
        <div className="scene-items scene-results" ref={list}>
          {matches.slice(0, count).map(entry => {
            const Icon = categories[entry.kind][1];
            const loading = switching?.spawnId === entry.record.id && switching?.npcId === entry.actor?.id;
            return <div key={entry.key} className="scene-found" data-focused={highlight === entry.key}
              onPointerEnter={() => setHighlight(entry.key)} onPointerLeave={() => setHighlight(null)}>
              <button type="button" aria-busy={loading} onClick={() => select(entry)}
                {...tooltip(entry.record.groundItem)}
                title={entry.record.groundItem ? undefined : `${categories[entry.kind][0]} #${entry.record.id}`}>
                {loading ? <CircularProgress size={19} aria-hidden="true" /> : <Icon />}
                <span>{entry.title}</span><small title="Distance">{entry.distance} u</small>
              </button>
              <IconButton size="small" title="Focus" aria-label={`Focus ${entry.title}`}
                onClick={() => focus(entry)}><CenterFocusStrong /></IconButton>
            </div>;
          })}
          {matches.length > count && <button className="scene-empty-stock" type="button" onClick={() => setCount(count + 50)}>Show more</button>}
          {locationsByKind && !matches.length && <span>No matches</span>}
        </div>
      </Stack>
    </ScenePanel>
  </>;
}
