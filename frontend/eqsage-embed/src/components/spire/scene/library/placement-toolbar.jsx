import React from 'react';
import { TextField } from '@mui/material';
import OpenWith from '@mui/icons-material/OpenWith';
import RotateRight from '@mui/icons-material/RotateRight';
import OpenInFull from '@mui/icons-material/OpenInFull';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import Grid4x4 from '@mui/icons-material/Grid4x4';
import Undo from '@mui/icons-material/Undo';
import Redo from '@mui/icons-material/Redo';
import Tune from '@mui/icons-material/Tune';
import Repeat from '@mui/icons-material/Repeat';
import Check from '@mui/icons-material/Check';
import Close from '@mui/icons-material/Close';
import { NumericField } from '../../numeric-field';
import { canScale, copyName } from './placement';
import { labelFor } from './asset-drawer';

const modes = [
  ['move', OpenWith, 'Move (1)'],
  ['rotate', RotateRight, 'Rotate (2 · Wheel · Alt for 1°)'],
  ['scale', OpenInFull, 'Scale (3 · Ctrl + wheel · Alt for 1%)'],
];

function Tool({ icon: Icon, title, pressed, disabled, action, children }) {
  return <button type="button" aria-label={title.split(' (')[0]} title={title}
    disabled={disabled} aria-pressed={pressed} onClick={action}><Icon />{children}</button>;
}

function WheelMetric({ scale, value }) {
  return <>
    <output key={value} aria-label={scale ? 'Scale' : 'Heading'}>{value}</output>
    <span className="placement-shortcut" aria-hidden="true">
      {scale && <kbd>Ctrl</kbd>}
      <svg width="14" height="20" viewBox="0 0 14 20" fill="none">
        <rect x="1" y="1" width="12" height="18" rx="6" stroke="currentColor" strokeWidth="1.4" />
        <rect x="5.5" y="3.5" width="3" height="6" rx="1.5" fill="currentColor" />
      </svg>
    </span>
  </>;
}

export function PlacementToolbar({ pose, mode, setMode, busy, history, snap, toggleSnap, focus, repeat,
  toggleRepeat, details, toggleDetails, cancel, save, error, disabled, loading, reportInvalid,
  inspector, name, saveText, children }) {
  const { entry, point, scale, heading } = pose;
  const copy = !inspector && copyName(pose) !== undefined;
  const npc = entry.kind === 'npc';
  const prop = entry.kind === 'door' || entry.kind === 'object';
  const change = (field, value) => history.set(current => ({ ...current, [field]: value }), field);
  const number = (field, label, min, max, step = 1) => <NumericField label={label}
    min={min} max={max} step={step} value={pose[field]} disabled={busy} reportInvalid={reportInvalid}
    onValue={v => change(field, v)} />;
  const coordinates = ['z', 'x', 'y'].map((axis, i) => 'XYZ'[i] + ' ' + point[axis].toFixed(1)).join('   ');

  return <>
    {details && <div className="placement-fields" role="group" aria-label="Placement properties">
      {['z', 'x', 'y'].map((axis, i) => <NumericField key={axis} label={'XYZ'[i]} value={point[axis]}
        disabled={busy} reportInvalid={reportInvalid} onValue={value => {
          const next = point.clone();
          next[axis] = value;
          change('point', next);
        }} />)}
      {entry.rotatable !== false && number('heading', 'Heading', 0, 512, 'any')}
      {canScale(entry) && number('scale', 'Size (%)', 1, 65535)}
      {prop && (!inspector || entry.kind === 'door' || entry.row.type === 0) && number('incline', 'Incline', -32768, 32767)}
      {!inspector && entry.kind === 'door' && <>
        {number('closeTimer', 'Close (ms)', 0, 65535)}
        <label><input type="checkbox" checked={pose.stayOpen} disabled={busy}
          onChange={e => change('stayOpen', e.target.checked)} />Stay open</label>
      </>}
      {!inspector && !prop && number('timer', 'Respawn (s)', 0, 4294967295)}
      {!inspector && npc && <label><input type="checkbox" disabled={busy || scale !== 100} checked={copy}
        onChange={e => change('copy', e.target.checked)} />New NPC copy</label>}
      {!inspector && entry.kind === 'object' && <TextField size="small" label="Display name" value={pose.displayName}
        inputProps={{ maxLength: 64 }} disabled={busy} onChange={e => change('displayName', e.target.value)} />}
    </div>}
    <div className="placement-controls">
      {error && <div className="placement-alert" role="alert">{error}</div>}
      <div className="placement-strip">
        {children}
        <div className="placement-readout">
          {copy ? <input aria-label="NPC copy name" value={pose.name} maxLength={64} disabled={busy}
            onChange={e => change('name', e.target.value)} /> : <strong>{name ?? labelFor(entry)}</strong>}
          <output>{loading ? 'Loading…' : coordinates}</output>
        </div>
        <div className="placement-actions" role="group" aria-label="Placement tools"
          onMouseDown={e => {
            e.preventDefault();
            if (document.activeElement?.closest('.placement-fields, .placement-readout')) document.activeElement.blur();
          }}>
          <div>
            {modes.map(([key, icon, title]) => (key !== 'scale' || canScale(entry)) && (key !== 'rotate' || entry.rotatable !== false) &&
              <Tool key={key} icon={icon} title={title} pressed={mode === key}
                disabled={busy} action={() => setMode(key)}>
                {key === 'rotate' && <WheelMetric value={(heading * 360 / 512).toFixed(1) + '°'} />}
                {key === 'scale' && <WheelMetric scale value={scale + '%'} />}
              </Tool>)}
          </div>
          <div>
            <Tool icon={Grid4x4} title="Snap (Shift · 1 unit, 15°, 10%)" pressed={snap} disabled={busy} action={toggleSnap} />
            <Tool icon={CenterFocusStrong} title="Frame selection (F)" disabled={busy} action={focus} />
            <Tool icon={Tune} title="Properties" pressed={details} disabled={busy} action={toggleDetails} />
            {toggleRepeat && <Tool icon={Repeat} title="Repeat placement" pressed={repeat} disabled={busy} action={toggleRepeat} />}
          </div>
          <div>
            <Tool icon={Undo} title="Undo (Ctrl+Z)" disabled={busy || !history.undo} action={history.undo} />
            <Tool icon={Redo} title="Redo (Ctrl+Shift+Z)" disabled={busy || !history.redo} action={history.redo} />
          </div>
          <div>
            <Tool icon={Close} title="Cancel placement (Esc)" action={cancel} disabled={busy} />
            <button type="button" className="placement-save" disabled={disabled || busy} onClick={save}
              title="Save placement (Enter)"><Check />{busy ? 'Saving…' : saveText ?? (copy ? 'Save NPC copy' : 'Save')}</button>
          </div>
        </div>
      </div>
    </div>
  </>;
}
