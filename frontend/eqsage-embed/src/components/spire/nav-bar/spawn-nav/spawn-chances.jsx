import React, { useRef, useState } from 'react';
import { IconButton } from '@mui/material';
import Groups from '@mui/icons-material/Groups';
import Tune from '@mui/icons-material/Tune';
import { useZoneContext } from '../../../zone/zone-context';
import { sceneName } from '../../scene/scene-menu';
import { ScenePanelFrame } from '../../scene/scene-panel';
import { sharedRules, splitChances, validEntry } from './spawn-entries';

const colors = ['#ffd67f', '#76dcda', '#acb6ff', '#ee9879', '#bbdf87'];

export function SpawnChances({ spawn, addition, draft, setDraft, total, saving, disabled, finish, EntryRules }) {
  const { spawns } = useZoneContext();
  const [expanded, setExpanded] = useState(null);
  const [weights, setWeights] = useState(false);
  const baseline = useRef();
  const shared = spawns.filter(s => s.spawngroup_id === spawn.spawngroup_id).length;
  const percent = total === 100 && sharedRules(draft) && draft.every(e => Number.isInteger(e.chance));
  const sliders = percent && !weights && draft.length > 1;
  const ordered = addition ? [...draft.filter(e => e.npc_id === addition.id), ...draft.filter(e => e.npc_id !== addition.id)] : draft;
  return <ScenePanelFrame title="Spawn chances" icon={Groups} detail={'Group #' + spawn.spawngroup_id}
    dirty busy={saving} disabled={disabled} onSave={() => finish(true)} onClose={() => finish(false)}
    saveText={shared > 1 ? 'Save for ' + shared + ' spawns' : 'Save group'}>
    {percent && draft.length > 1 && <div className="scene-switch" role="group" aria-label="Chance format">
      <button type="button" aria-pressed={sliders} disabled={saving} onClick={() => setWeights(false)}>Percentages</button>
      <button type="button" aria-pressed={weights} disabled={saving} onClick={() => setWeights(true)}>Weights</button>
    </div>}
    {percent && <div className="spawn-distribution" aria-hidden="true">
      {ordered.map((entry, i) => <span key={entry.npc_id}
        style={{ width: entry.chance + '%', background: colors[i % colors.length] }} />)}
    </div>}
    {!sliders && <div className="scene-roll">Total weight <strong>{total}</strong></div>}
    {ordered.map((entry, i) => {
      const id = entry.npc_id;
      const name = entry.npc_type ? sceneName(entry.npc_type) : 'NPC #' + id;
      const setField = (key, value) => setDraft(rows => rows.map(e => e.npc_id === id ? { ...e, [key]: value } : e));
      return <div key={id} className="spawn-chance" style={{ '--chance': colors[i % colors.length] }}>
        <div>
          <span title={name + ' #' + id}>{name}</span>
          {sliders ? <output>{entry.chance}%</output> :
            <input type="number" aria-label={name + ' weight'} min="0" max="32767" step="1" disabled={saving}
              value={entry.chance} onChange={e => setField('chance', e.target.value === '' ? '' : e.target.valueAsNumber)} />}
          <IconButton size="small" aria-label={'Rules for ' + name} aria-expanded={expanded === id}
            color={validEntry(entry) ? 'default' : 'error'} disabled={saving}
            onClick={() => setExpanded(expanded === id ? null : id)}><Tune fontSize="small" /></IconButton>
        </div>
        {sliders && <input aria-label={name + ' chance'} type="range" min="0" max="100" step="1"
          value={entry.chance} disabled={saving} aria-valuetext={entry.chance + '%'}
          onFocus={() => { baseline.current = draft; }} onPointerDown={() => { baseline.current = draft; }}
          onChange={e => setDraft(splitChances(baseline.current ?? draft, id, e.target.valueAsNumber))} />}
        {expanded === id && <EntryRules {...{ entry, setField, saving }} />}
      </div>;
    })}
  </ScenePanelFrame>;
}
