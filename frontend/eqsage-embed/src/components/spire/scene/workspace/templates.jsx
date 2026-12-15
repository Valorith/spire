import React, { useEffect, useRef, useState } from 'react';
import { Button, IconButton, Stack } from '@mui/material';
import WidgetsOutlined from '@mui/icons-material/WidgetsOutlined';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import FileCopyOutlined from '@mui/icons-material/FileCopyOutlined';
import Check from '@mui/icons-material/Check';
import Close from '@mui/icons-material/Close';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { gameController } from '../../../../viewer/controllers/GameController';
import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { useAlertContext } from '../../../../context/alerts';
import { ScenePanelFrame } from '../scene-panel';
import { useGroundMarker } from '../ground-marker';
import { captureGesture, surfaceAt } from '../library/gesture';
import { readSetting, writeSetting } from './preferences';
import { collectTargets } from './selection';
import { initialLayout, recordKey } from './layout';

const storageKey = zone => 'templates.' + zone.short_name + '.' + (zone.version ?? 0);
const signatures = {
  npc: ['spawngroup_id'], door: ['name', 'doorid'], object: ['objectname', 'type'],
  groundSpawn: ['item'], trap: ['effect', 'effectvalue'], zonePoint: ['number', 'target_zone_id'],
};
const signature = ({ kind, row }) => JSON.stringify(signatures[kind].map(key => row[key]));
const validEntry = entry => Object.hasOwn(signatures, entry?.kind) && Number.isInteger(entry.id) &&
  typeof entry.signature === 'string' && Number.isFinite(entry.heading) && Array.isArray(entry.offset) &&
  entry.offset.length === 3 && entry.offset.every(n => Number.isFinite(n) && Math.abs(n) < 900000);

function list(key) {
  const rows = readSetting(key, []);
  return Array.isArray(rows) ? rows.filter(r => typeof r?.name === 'string' && Array.isArray(r.entries) &&
    r.entries.length > 0 && r.entries.length <= 64 && r.entries.every(validEntry)).slice(0, 60) : [];
}

export function templateSelection(items, template) {
  if (!template) return items;
  const index = new Map(items.map(item => [recordKey(item), item]));
  const selected = [];
  for (const saved of template.entries) {
    const item = index.get(saved.kind + '/' + saved.id);
    if (!item || signature(item) !== saved.signature) return [];
    selected.push({ ...item, point: Vector3.FromArray(saved.offset), initialHeading: saved.heading });
  }
  return selected;
}

export function Reuse({ items, duplicate, disabled }) {
  const { selectedZone } = useMainContext();
  const { openAlert } = useAlertContext();
  const [name, setName] = useState(null);
  const key = storageKey(selectedZone);
  const save = () => {
    const rows = list(key);
    if (disabled || !name.trim()) return;
    if (rows.length >= 60) return openAlert('Remove a template first.', 'warning');
    if (rows.some(t => t.name.toLowerCase() === name.trim().toLowerCase())) return openAlert('Name in use.', 'warning');
    const displayed = items.map(item => {
      const point = item.point.clone();
      if (item.actor) point.y = gameController.SpawnController.getSpawnGroundY(item.actor);
      return { ...item, point };
    });
    const center = initialLayout(displayed).point;
    const entries = displayed.map(item => ({ kind: item.kind, id: item.row.id, signature: signature(item),
      offset: item.point.subtract(center).asArray(), heading: item.row.heading ?? 0 }));
    if (!writeSetting(key, [{ name: name.trim(), entries }, ...rows])) return openAlert('Browser storage unavailable.', 'warning');
    openAlert('Saved template · ' + name.trim());
    setName(null);
  };
  if (name === null) return <>
    <button type="button" aria-label="Duplicate selection" title="Duplicate selection (Ctrl+D)"
      disabled={disabled} onClick={duplicate}><FileCopyOutlined /></button>
    <button type="button" aria-label="Save as template" title="Save as template"
      disabled={disabled} onClick={() => setName('')}><WidgetsOutlined /></button>
  </>;
  return <>
    <input aria-label="Template name" className="template-name" autoFocus value={name} placeholder="Template name"
      maxLength={48} onChange={e => setName(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) save();
      }} />
    <button type="button" aria-label="Save template" disabled={disabled || !name.trim()} onClick={save}><Check /></button>
    <button type="button" aria-label="Close template name" onClick={() => setName(null)}><Close /></button>
  </>;
}

export function Templates({ locations, place, close }) {
  const { selectedZone } = useMainContext();
  const { spawns, doors } = useZoneContext();
  const key = storageKey(selectedZone);
  const [rows, setRows] = useState(() => list(key));
  const [error, setError] = useState('');
  const drag = useRef();
  const [ghost, setGhost] = useState(null);
  useGroundMarker(ghost, 0);
  useEffect(() => () => drag.current?.(), []);
  const remove = t => {
    const remaining = rows.filter(row => row !== t);
    if (writeSetting(key, remaining)) setRows(remaining);
    else setError('Browser storage unavailable.');
  };
  const choose = (template, point) => {
    const targets = collectTargets(spawns, doors, locations);
    if (!templateSelection(targets, template).length) {
      return setError('One or more source placements changed or are unavailable.');
    }
    place(template, point);
  };
  const press = (template, e) => {
    if (!e.isPrimary || e.button || drag.current || e.pointerType === 'touch') return;
    e.preventDefault();
    const moved = p => Math.hypot(p.clientX - e.clientX, p.clientY - e.clientY) > 5;
    const end = () => { drag.current = null; setGhost(null); };
    drag.current = captureGesture(e, p => { if (moved(p)) setGhost(surfaceAt(p)); }, p => {
      end();
      if (!moved(p)) return choose(template);
      const point = surfaceAt(p);
      if (point) choose(template, point);
    }, end);
  };
  return <ScenePanelFrame title="Templates" icon={WidgetsOutlined} onClose={close} error={error}>
    <Stack spacing={1}>
      {!rows.length && <span>No saved templates</span>}
      {rows.map(t => <div key={t.name} className="scene-view">
        <Button onPointerDown={e => press(t, e)} onClick={e => {
          if (!e.detail || e.nativeEvent.pointerType === 'touch') choose(t);
        }} startIcon={<WidgetsOutlined />}>{t.name} · {t.entries.length}</Button>
        <IconButton aria-label={'Remove ' + t.name} onClick={() => remove(t)}><DeleteOutline /></IconButton>
      </div>)}
    </Stack>
  </ScenePanelFrame>;
}
