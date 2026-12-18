import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Add from '@mui/icons-material/Add';
import Remove from '@mui/icons-material/Remove';
import { zoneSpawnScale } from 'sage-core/util/character-geometry';
import { useMainContext } from '../../main/context';
import { useZoneContext } from '../../zone/zone-context';
import { useAlertContext } from '../../../context/alerts';
import { gameController } from '../../../viewer/controllers/GameController';
import { previewNameplateLevel } from '../../../viewer/helpers/spawnNameplate';
import { hasScenePopup } from '../../../viewer/common/shortcuts';
import { useDiscardGuard } from '../provider';
import { RecordConflict } from '../record-edit';
import { propertyApi, propertyChanges } from '../nav-bar/spawn-nav/spawn-properties';
import { committedSpawn, PositionSaveFailed } from '../nav-bar/spawn-nav/spawn-edits';
import { usePublishNpc } from '../nav-bar/spawn-nav/use-publish-npc';
import { groundFor, radii, useFootprints } from './footprints';
import { canScale } from './library/placement';
import './npc-adjustments.scss';

const fields = [
  { key: 'size', label: 'Size', min: 0.1, max: 20, step: 0.1 },
  { key: 'level', label: 'Level', min: 1, max: 255, step: 1 },
  ...radii.map(range => ({ ...range, min: 0, max: 200, step: 1 })),
];

// Scale around the same floor contact throughout a drag. Sampling animated
// feet on every move would let an idle pose gradually raise the model.
function useSizePreview(spawn, npc, size) {
  const actors = gameController.SpawnController;
  const actor = actors.spawns[spawn.id];
  const preview = useRef(null);
  const active = size != null;
  useLayoutEffect(() => {
    const root = actor?.rootNode;
    if (!active || !root || root.isDisposed() || actor.spawnEntry.npcTypeId !== npc.id) return;
    const scale = root.scaling.clone();
    const y = root.position.y;
    const floor = actors.getSpawnGroundY(actor) + (root.metadata?.groundClearanceY || 0);
    const ring = actors.targetRing?.metadata?.spawnId === spawn.id ? actors.targetRing : null;
    const apply = ratio => {
      if (root.isDisposed()) return;
      scale.scaleToRef(ratio, root.scaling);
      root.position.y = ratio === 1 ? y : floor + (y - floor) * ratio;
      root.computeWorldMatrix(true);
      actor.updateNameplatePosition();
      if (ring && !ring.isDisposed()) ring.scaling.setAll(ratio);
    };
    preview.current = value => apply(value / (6 * Math.abs(scale.y)));
    return () => {
      preview.current = null;
      apply(1);
    };
  }, [actor, actors, active, spawn.id, npc.id]);
  useLayoutEffect(() => {
    if (active) preview.current?.(size);
  }, [actor, active, size]);
}

function useLevelPreview(spawn, npc, level) {
  const actor = gameController.SpawnController.spawns[spawn.id];
  const plane = actor?.spawnEntry.npcTypeId === npc.id && level != null ? actor.nameplateMesh : null;
  const preview = useRef(null);
  useLayoutEffect(() => {
    preview.current = previewNameplateLevel(plane);
    return () => preview.current?.dispose();
  }, [plane]);
  useLayoutEffect(() => {
    preview.current?.update(level);
  }, [plane, level]);
}

function RangePreview({ spawn, aggro, assist }) {
  const center = useMemo(() => groundFor(spawn), [spawn]);
  const shapes = useMemo(() => radii.map((range, i) =>
    ({ ...range, radius: i ? assist : aggro })), [aggro, assist]);
  useFootprints(center, shapes);
  return null;
}

// Register a close guard only while editing. An idle target must never
// replace the guard of another drawer or pause movement in Play.
export function NpcEditing(props) {
  useDiscardGuard('NPC', true, props.busy);
  return <EditingLock {...props} />;
}

export function EditingLock({ session, onEditing, busy, cancel }) {
  useLayoutEffect(() => {
    onEditing(true);
    const zone = gameController.ZoneController;
    const resume = session?.pause();
    zone.pickingRaycast = true;
    return () => {
      zone.pickingRaycast = false;
      resume?.();
      onEditing(false);
    };
  }, [session, onEditing]);
  useEffect(() => {
    const key = e => {
      if (e.key !== 'Escape' || hasScenePopup()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!busy) cancel();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [busy, cancel]);
  return null;
}

export function NpcAdjustments({ spawn, npc, disabled, session, onEditing, encounter }) {
  const { Spire } = useMainContext();
  const { spawns, trackEdit, flushSpawn } = useZoneContext();
  const { openAlert } = useAlertContext();
  const publish = usePublishNpc();
  const scalable = canScale({ kind: 'npc', row: npc });
  const [field, setField] = useState(scalable ? fields[0] : fields[1]);
  const [ranges, setRanges] = useState(false);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [nativeSize, setNativeSize] = useState(6);
  useEffect(() => {
    let current = true;
    zoneSpawnScale(gameController.rootFileSystemHandle, { race: npc.race, gender: npc.gender, size: 0 })
      .then(scale => { if (current) setNativeSize(scale * 6); });
    return () => { current = false; };
  }, [npc.race, npc.gender]);
  const { key, label, min, step, color } = field;
  const { values, invalid } = propertyChanges('npc', npc, draft);
  const dirty = Object.keys(values).length > 0 || invalid.size > 0;
  const size = key === 'size';
  const automatic = size && !(draft.size ?? npc.size);
  const current = automatic ? nativeSize : Number(draft[key] ?? npc[key] ?? min);
  const max = size ? Math.max(field.max, Math.ceil(Math.max(nativeSize, npc.size || 0) * 2)) :
    Math.max(field.max, Number(npc[key]) || 0);
  const locked = disabled || busy || conflict;
  const change = value => setDraft(prev => ({ ...prev, [key]: value }));
  const nudge = sign => change(Math.max(min, Math.min(max, Number((current + sign * step).toFixed(1)))));
  const cancel = () => {
    setDraft({});
    setConflict(false);
    setField(scalable ? fields[0] : fields[1]);
  };
  const previewValue = name => {
    if (invalid.has(name)) return undefined;
    return busy && draft[name] != null ? Number(draft[name]) : values[name];
  };
  const previewSize = previewValue('size');
  useSizePreview(spawn, npc, previewSize === 0 ? nativeSize : previewSize);
  useLevelPreview(spawn, npc, previewValue('level'));
  const shared = useMemo(() => spawns.filter(s => s.spawnentries?.some(e => e?.npc_id === npc.id)).length,
    [npc.id, spawns]);

  const save = async () => {
    if (busy || disabled || !dirty || invalid.size) return;
    const api = propertyApi(Spire, 'npc', npc.id);
    setBusy(true);
    try {
      await trackEdit((async () => {
        await committedSpawn(spawn, flushSpawn);
        const saved = conflict ? await api.load() : await api.save(npc, values);
        try {
          await publish(saved);
        } catch {
          openAlert('Reload the zone to refresh the model.', 'warning');
        }
        cancel();
      })());
    } catch (err) {
      if (err instanceof PositionSaveFailed) openAlert('Could not save the spawn position. Try again.', 'warning');
      else if (err instanceof RecordConflict) setConflict(true);
      else openAlert(conflict ? 'Could not reload NPC' : 'Could not save NPC #' + npc.id, 'warning');
    } finally {
      setBusy(false);
    }
  };

  return <section aria-label="Quick NPC edits" className="npc-adjust" style={{ '--adjust-color': color || '#efd18a' }}>
    {(dirty || busy) && <NpcEditing session={session} onEditing={onEditing} busy={busy} cancel={cancel} />}
    {(color || ranges) && !disabled && <RangePreview spawn={spawn} aggro={Number(draft.aggroradius ?? npc.aggroradius ?? 0)}
      assist={Number(draft.assistradius ?? npc.assistradius ?? 0)} />}
    {encounter ? <>
      {[fields[1], fields[0]].map(({ key: name, label: title, min: low, max: high, step: increment }) => {
        const fixed = name === 'size' && !scalable;
        const raw = draft[name] ?? npc[name];
        const value = name === 'size' && !raw ? nativeSize : Number(raw ?? low);
        const limit = Math.max(high, npc[name] || 0, name === 'size' ? Math.ceil(nativeSize * 2) : 0);
        return <div className="encounter-stat" key={name}>
          <span>{title}</span>
          <input type="range" aria-label={'NPC ' + title} min={low} max={limit} step={increment}
            disabled={locked || fixed} value={value}
            style={{ '--fill': (value - low) / (limit - low) * 100 + '%' }}
            onChange={e => setDraft({ ...draft, [name]: e.target.valueAsNumber })} />
          <input type="number" aria-label={title + ' value'} min={name === 'size' ? 0 : low}
            max={name === 'size' ? undefined : limit} step={increment} disabled={locked || fixed}
            aria-invalid={invalid.has(name)} value={raw === '' ? '' : name === 'size' && !raw ? Number(value.toFixed(1)) : raw ?? low}
            onChange={e => setDraft({ ...draft, [name]: e.target.value })} />
        </div>;
      })}
      <details onToggle={e => setRanges(e.currentTarget.open)}>
        <summary>Awareness</summary>
        {radii.map(({ key, label, color }) => <div key={key} className="encounter-stat">
          <span style={{ color }}>{label}</span>
          <input type="range" aria-label={label + ' range'} min="0" max={Math.max(200, npc[key] || 0)}
            style={{ '--track': color, '--fill': Number(draft[key] ?? npc[key] ?? 0) / Math.max(200, npc[key] || 0) * 100 + '%' }}
            disabled={locked} value={draft[key] ?? npc[key] ?? 0}
            onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
          <input type="number" aria-label={label + ' radius'} min="0" disabled={locked}
            aria-invalid={invalid.has(key)} value={draft[key] ?? npc[key] ?? 0}
            onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
        </div>)}
      </details>
      <details>
        <summary>Difficulty</summary>
        {Object.entries({ hp: 'HP', mindmg: 'Min damage', maxdmg: 'Max damage' }).map(([name, title]) =>
          <label key={name}>{title}<input type="number" min="0" disabled={locked}
            aria-invalid={invalid.has(name)} value={draft[name] ?? npc[name] ?? 0}
            onChange={e => setDraft({ ...draft, [name]: e.target.value })} /></label>)}
      </details>
    </> : <>
    <div className="npc-fields">
      {fields.map(item => {
        const fixed = item.key === 'size' && !scalable;
        return <button type="button" key={item.key} disabled={locked || fixed}
          title={fixed ? 'Fixed size for this race' : item.label}
          aria-pressed={key === item.key} data-changed={item.key in values}
          onClick={() => setField(item)}>{item.label}</button>;
      })}
    </div>
    <div className="npc-range">
      <button type="button" disabled={locked || current <= min} aria-label={'Decrease ' + label}
        onClick={() => nudge(-1)}><Remove /></button>
      <input aria-label={'NPC ' + label} type="range" min={min} max={max} step={step}
        disabled={locked} value={current} onChange={e => change(e.target.valueAsNumber)}
        style={{ '--filled': (current - min) / (max - min) * 100 + '%' }} />
      <button type="button" disabled={locked || current >= max} aria-label={'Increase ' + label}
        onClick={() => nudge(1)}><Add /></button>
      <output>{size ? Number(current.toFixed(1)) : current}</output>
      {size && <button type="button" className="npc-auto" disabled={locked} title="Use race default"
        aria-pressed={automatic} onClick={() => change(automatic ? Number(current.toFixed(1)) : 0)}>Auto</button>}
    </div>
    </>}
    {(dirty || busy) && <div className="npc-commit">
      {conflict ? <small role="alert">NPC changed</small> :
        <small title={'NPC #' + npc.id}>{shared > 1 ? shared + ' in zone' : 'NPC #' + npc.id}</small>}
      <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
      <button type="button" disabled={busy || disabled || !!invalid.size} onClick={save}>
        {conflict ? 'Reload' : busy ? 'Saving…' : 'Save NPC'}
      </button>
    </div>}
  </section>;
}
