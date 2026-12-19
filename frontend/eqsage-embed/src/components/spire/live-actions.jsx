import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Block from '@mui/icons-material/Block';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import Close from '@mui/icons-material/Close';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import FavoriteBorder from '@mui/icons-material/FavoriteBorder';
import HighlightOff from '@mui/icons-material/HighlightOff';
import Logout from '@mui/icons-material/Logout';
import NearMeOutlined from '@mui/icons-material/NearMeOutlined';
import PersonPinCircleOutlined from '@mui/icons-material/PersonPinCircleOutlined';
import Restore from '@mui/icons-material/Restore';
import VisibilityOffOutlined from '@mui/icons-material/VisibilityOffOutlined';
import { cleanNameplateName } from '../../viewer/helpers/spawnNameplate';
import { anchorLivePanel } from '../../viewer/helpers/liveSelection';
import { isLiveCorpse } from '../../viewer/helpers/livePositions';

const types = ['Player', 'NPC', 'Pet', 'NPC corpse', 'Player corpse'];
const summonPlayer = { key: 'summon', bit: 64, label: 'Summon', done: 'Summoned' };
export const canSummonPlayer = actor => actor.kind === 0 && !!actor.token && !!(actor.actions & summonPlayer.bit);
// Capability bits are supplied by the zone for this incarnation of the actor.
// An older server, read-only user or disabled ruleset gets only Follow.
const actions = [
  { key: 'move', bit: 1, icon: NearMeOutlined, label: 'Teleport', done: 'Moved' },
  { key: 'heal', bit: 2, icon: FavoriteBorder, label: 'Heal', done: 'Healed' },
  { key: 'summon', bit: 64, kind: 4, icon: PersonPinCircleOutlined, label: 'Return to owner', done: 'Returned corpse to',
    confirm: 'Move the corpse to its owner in this instance?' },
  { key: 'restore', bit: 128, icon: Restore, label: 'Restore XP', done: 'Restored XP to',
    confirm: 'Restore the lost XP and mark this corpse as resurrected?' },
  { key: 'kick', bit: 16, icon: Logout, label: 'Kick', done: 'Kicked', danger: true, confirm: 'Disconnect this player now?' },
  { key: 'depop', bit: 8, icon: VisibilityOffOutlined, label: 'Depop', done: 'Depopped', danger: true,
    confirm: 'Remove this NPC and start its respawn timer?' },
  { key: 'kill', bit: 4, icon: HighlightOff, label: 'Kill', done: 'Killed', danger: true,
    confirm: 'Kill this target under the zone’s normal death rules?' },
  { key: 'ban', bit: 32, icon: Block, label: 'Ban account', done: 'Banned the account of', danger: true,
    confirm: 'Disconnect this player and permanently ban every character on their account?' },
  { key: 'remove', bit: 256, icon: DeleteOutline, label: 'Remove corpse', done: 'Removed the corpse of', danger: true,
    confirm: 'Remove this NPC corpse and all remaining loot?' },
];

const messages = {
  stale: 'Target changed. Select it again.',
  disabled: 'Live GM actions are disabled.',
  offline: 'The owner must be online, visible and alive in this instance.',
  protected: 'This target is protected or no longer eligible.',
  busy: 'Target is busy. Try again when looting or resurrection finishes.',
  prevented: 'The zone prevented this death.',
  already: 'This corpse was already resurrected.',
  no_exp: 'There is no XP to restore.',
  unconfirmed: 'XP awarded in memory. The character save is unconfirmed.',
  failed: 'The zone could not complete this action.',
  invalid: 'The zone rejected this action.',
  unknown: 'No confirmation received. Check the target before trying again.',
};

export const liveActorName = actor => cleanNameplateName(actor.name) || actor.name;

export function LiveActions({ actor, layer, header, api, zone, manage, following, follow, notify, summon }) {
  const panel = useRef(null);
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [choice, choose] = useState(summon ? summonPlayer : null);
  const [point, setPoint] = useState(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const mask = manage && actor.token ? actor.actions : 0;
  const name = liveActorName(actor);
  const moving = choice?.key === 'move' || summon;
  const picking = moving && !point;
  const banning = choice?.key === 'ban';
  const bytes = banning ? new TextEncoder().encode(reason.trim()).length : 0;

  function cancel() {
    if (summon) return layer.select(null);
    choose(null);
    setPoint(null);
    setReason('');
    setError('');
  }

  useEffect(() => {
    const escape = e => {
      if (e.key !== 'Escape' || e.isComposing || e.target?.type === 'search') return;
      e.preventDefault();
      if (choice && !sending.current) cancel();
      else layer.select(null);
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [choice, layer]);

  useLayoutEffect(() => {
    if (choice && !(mask & choice.bit)) cancel();
  }, [choice, mask]);

  useLayoutEffect(() => {
    if (picking) return;
    return anchorLivePanel(layer.scene, actor, panel.current, header.current, point);
  }, [actor, layer, header, picking, point]);

  useLayoutEffect(() => {
    if (!moving) return;
    layer.placement(p => {
      if (sending.current) return;
      setPoint(p);
      setError(p ? '' : 'Select a floor or walkable surface.');
    }, summon);
    return () => layer.placement(null);
  }, [layer, moving, summon]);

  async function run(action) {
    if (sending.current || !layer.current(actor) || !(actor.actions & action.bit) || !manage) return;
    const body = { id: actor.id, token: actor.token, kind: actor.kind, name: actor.name, action: action.key };
    if (action.key === 'ban') body.reason = reason.trim();
    if (moving) body.position = point;
    sending.current = true;
    setPending(true);
    setError('');
    let status;
    try {
      const { data } = await api.v1().post('eqemuserver/live-action', body, { params: zone, timeout: 10000 });
      status = data.status;
    } catch (err) {
      const code = err.response?.status;
      status = code === 401 || code === 403 ? 'denied' : code === 409 ? 'stale' : 'unknown';
    }
    sending.current = false;
    const success = status === 'ok' || status === 'restored';
    const message = success ? `${action.done} ${name}` : status === 'denied'
      ? 'You don’t have permission to use Live GM actions.' : messages[status] || messages.unknown;
    if (success || summon || !layer.current(actor)) notify(layer, message, !success);
    if (!layer.current(actor)) return;
    setPending(false);
    cancel();
    if (!success) setError(message);
  }

  const label = action => action.key === 'move' && isLiveCorpse(actor.kind) ? 'Move corpse' : action.label;
  return <aside ref={panel} aria-label="Live target" className={`sage-leather sage-live-target${picking ? ' picking' : ''}`}>
    <div className="live-identity">
      <div>
        <strong>{name}</strong>
        <span>{types[actor.kind]}{actor.level > 0 && ` · Lv. ${actor.level}`} · #{actor.id}</span>
      </div>
      <button type="button" aria-label="Close target" onClick={() => layer.select(null)}><Close /></button>
    </div>
    {!choice ? <div className="live-options">
      <button type="button" disabled={pending} onClick={() => follow(following ? 0 : actor.id)}>
        <CenterFocusStrong />{following ? 'Stop following' : 'Follow'}
      </button>
      {actions.filter(action => (mask & action.bit) && (action.kind == null || actor.kind === action.kind)).map(action =>
        <button type="button" key={action.key} className={action.danger ? 'danger' : ''} disabled={pending}
          onClick={() => {
            setError('');
            if (action.key === 'heal') run(action);
            else choose(action);
          }}><action.icon />{label(action)}</button>)}
    </div> : <form className="live-confirm" onSubmit={e => { e.preventDefault(); if (!picking) run(choice); }}>
      {moving ? picking ? <strong>Pick a destination</strong> : <div className="live-coords">
        {['x', 'y', 'z'].map(axis => <span key={axis}>{axis.toUpperCase()} <b>{point[axis].toFixed(1)}</b></span>)}
      </div> : <span>{choice.confirm}</span>}
      {banning && <input aria-label="Ban reason" placeholder="Ban reason" required autoFocus
        value={reason} onChange={e => setReason(e.target.value)} maxLength={200} disabled={pending} />}
      {banning && bytes > 200 && <span role="alert">Reason exceeds 200 bytes.</span>}
      <div className="live-commit">
        <button type="button" onClick={cancel} disabled={pending}>Cancel</button>
        {!picking && <button type="submit" className={choice.danger ? 'destructive' : 'primary'}
          disabled={pending || (banning && (!bytes || bytes > 200))}>{pending ? 'Sending…' : label(choice)}</button>}
      </div>
    </form>}
    {error && <div role="alert">{error}</div>}
  </aside>;
}
