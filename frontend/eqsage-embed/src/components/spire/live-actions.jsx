import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Block from '@mui/icons-material/Block';
import CardGiftcard from '@mui/icons-material/CardGiftcard';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import Checkroom from '@mui/icons-material/Checkroom';
import Close from '@mui/icons-material/Close';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import FavoriteBorder from '@mui/icons-material/FavoriteBorder';
import HighlightOff from '@mui/icons-material/HighlightOff';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import Logout from '@mui/icons-material/Logout';
import MyLocationOutlined from '@mui/icons-material/MyLocationOutlined';
import NearMeOutlined from '@mui/icons-material/NearMeOutlined';
import PersonPinCircleOutlined from '@mui/icons-material/PersonPinCircleOutlined';
import Restore from '@mui/icons-material/Restore';
import VisibilityOffOutlined from '@mui/icons-material/VisibilityOffOutlined';
import { cleanNameplateName } from '../../viewer/helpers/spawnNameplate';
import { anchorLivePanel } from '../../viewer/helpers/liveSelection';
import { isLiveCorpse, LiveKind } from '../../viewer/helpers/livePositions';
import { LiveGiveItem } from './live-give-item';
import { giveItemError } from './live-give-item-helpers';
import { LIVE_ACTION_EDIT_INVENTORY } from './live-inventory-helpers';

const types = ['Player', 'NPC', 'Pet', 'NPC corpse', 'Player corpse'];
const restoreXP = 128;
const summonPlayer = { key: 'summon', bit: 64, label: 'Summon', done: 'Summoned', confirm: 'Summon to your character?' };
const giveItem = { key: 'give', bit: LIVE_ACTION_EDIT_INVENTORY, kind: LiveKind.Player, icon: CardGiftcard, label: 'Give Item' };
const canSummonPlayer = actor => actor.kind === LiveKind.Player && !!actor.token && !!(actor.actions & summonPlayer.bit);
// Capability bits are supplied by the zone for this incarnation of the actor.
// Camera controls remain available without a grant.
const actions = [
  giveItem,
  { key: 'move', bit: 1, icon: NearMeOutlined, label: 'Teleport', done: 'Moved' },
  { key: 'heal', bit: 2, icon: FavoriteBorder, label: 'Heal', done: 'Healed' },
  { key: 'summon', bit: 64, kind: LiveKind.PlayerCorpse, icon: PersonPinCircleOutlined, label: 'Return to owner', done: 'Returned corpse to',
    confirm: 'Move the corpse to its owner in this instance?' },
  { key: 'restore', bit: restoreXP, icon: Restore, label: 'Restore XP', done: 'Restored XP to',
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
  denied: 'You don’t have permission to use Live GM actions.',
  rejected: 'Spire rejected this request before sending it.',
  audit: 'Action log unavailable. Command was not sent.',
  stale: 'Target changed. Select it again.',
  disabled: 'Live GM actions are disabled.',
  offline: 'The owner must be online, visible and alive in this instance.',
  protected: 'This target is protected or no longer eligible.',
  busy: 'Target is busy. Try again when looting or resurrection finishes.',
  queue_busy: 'Zone busy. Command was not sent.',
  rate_limited: 'Too many requests. Command was not sent.',
  prevented: 'The zone prevented this death.',
  already: 'This corpse was already resurrected.',
  no_exp: 'There is no XP to restore.',
  unconfirmed: 'XP awarded. The character save is unconfirmed. Verify the saved XP.',
  failed: 'The zone could not complete this action.',
  invalid: 'The zone rejected this action.',
  unknown: 'No confirmation received. Check the target before trying again.',
};

export const liveActorName = actor => cleanNameplateName(actor.name) || actor.name;

// The header can wrap or grow a model progress row. Both the roster and its
// target panel belong just below the whole header, aligned with the trigger.
export function anchorPlayerPanel(panel, header, button) {
  const measure = () => {
    panel.style.setProperty('--players-top', `${header.getBoundingClientRect().bottom + 8}px`);
    panel.style.setProperty('--players-right', `${button.getBoundingClientRect().right}px`);
  };
  const observer = new ResizeObserver(measure);
  observer.observe(header);
  observer.observe(button);
  const mutations = typeof MutationObserver === 'function' ? new MutationObserver(measure) : null;
  mutations?.observe(header, { childList: true, subtree: true });
  window.addEventListener('resize', measure);
  measure();
  return () => {
    observer.disconnect();
    mutations?.disconnect();
    window.removeEventListener('resize', measure);
  };
}

function rejection(response) {
  const code = response?.status;
  if (code === 401 || code === 403) return 'denied';
  if (code === 409) return 'stale';
  if (code === 429) return 'rate_limited';
  if (code === 503 && response.data?.error === 'Action audit unavailable') return 'audit';
  if ([400, 413, 415, 422].includes(code)) return 'rejected';
  return 'unknown';
}

export function LiveActions({ actor, layer, header, playerButton, api, zone, manage, renewing, revoke, following, follow, feedback, summon, session, onInspect }) {
  const panel = useRef(null);
  const sending = useRef(false);
  const { pending, setPending, notify } = feedback;
  const [choice, choose] = useState(summon ? summonPlayer : null);
  const [point, setPoint] = useState(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const allowed = () => manage && actor.token ? actor.actions & ~(actor.xpClaimed ? restoreXP : 0) : 0;
  const mask = allowed();
  const name = liveActorName(actor);
  const identity = { id: actor.id, token: actor.token, kind: actor.kind, name: actor.name };
  const label = action => action.key === 'move' && isLiveCorpse(actor.kind) ? 'Move corpse' : action.label;
  const moving = choice?.key === 'move';
  const picking = moving && !point;
  const pinned = playerButton && !moving && !summon;
  const player = actor.kind === LiveKind.Player;
  // Keep the floor fixed if an illusion changes the target's height.
  // Read its latest streamed offset for both the preview and the command.
  const destination = () => ({ ...point, z: point.z + (actor.offset || 0) });
  const banning = choice?.key === 'ban';
  const bytes = banning ? new TextEncoder().encode(reason.trim()).length : 0;

  function cancel() {
    if (summon) return layer.select(null);
    choose(null);
    setPoint(null);
    setReason('');
    setError(null);
  }

  useEffect(() => {
    const escape = e => {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('.sage-zone-confirm') || e.target?.type === 'search' ||
          e.target?.matches?.('[role="combobox"][aria-expanded=true]')) return;
      e.preventDefault();
      if (sending.current) return;
      if (choice) cancel();
      else layer.select(null);
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [choice, layer]);

  useLayoutEffect(() => {
    if (choice && !(mask & choice.bit)) cancel();
  }, [choice, mask]);

  useLayoutEffect(() => {
    if (!pinned) return;
    const node = panel.current;
    const trigger = playerButton.current;
    return () => {
      if (node.contains(document.activeElement)) trigger?.focus({ preventScroll: true });
    };
  }, [pinned, playerButton]);

  useLayoutEffect(() => {
    if (picking || summon) return;
    if (pinned && playerButton.current) return anchorPlayerPanel(panel.current, header.current, playerButton.current);
    return anchorLivePanel(layer.scene, actor, panel.current, header.current, point, !!choice);
  }, [actor, layer, header, picking, point, summon, choice, pinned, playerButton]);

  useLayoutEffect(() => {
    if (!moving) return;
    layer.placement(p => {
      if (sending.current) return false;
      setPoint(p);
      setError(p ? null : 'Select a floor or walkable surface.');
      return true;
    });
    return () => layer.placement(null);
  }, [layer, moving]);

  async function inspectInventory(signal) {
    if (!layer.current(actor) || !(allowed() & giveItem.bit)) return { status: 'stale' };
    if (api.isCurrent?.() === false) return { status: 'denied' };
    let result;
    try {
      const { data } = await api.v1().get('eqemuserver/live-inspect',
        { params: { ...zone, ...identity }, timeout: 10000, signal });
      result = data;
    } catch (err) {
      result = { status: rejection(err.response) };
    }
    if (signal.aborted || !layer.current(actor)) return;
    if (result?.status === 'disabled' || result?.status === 'denied') {
      revoke();
      notify({ error: true, text: giveItemError(result.status) });
    }
    return result || { status: 'unknown' };
  }

  async function run(action, item) {
    if (pending || renewing || sending.current || !layer.current(actor) || !(allowed() & action.bit)) return;
    const giving = action === giveItem;
    if (giving && (!player || !item || document.hidden)) return;
    // The storage event from a second tab may still be queued.
    if (api.isCurrent?.() === false) {
      if (!choice) return setError(messages.denied);
      cancel();
      return notify({ error: true, text: messages.denied });
    }
    const body = giving ? { ...identity, ...item } : { ...identity, action: action.key };
    if (action.key === 'ban') body.reason = reason.trim();
    if (moving) body.position = destination();
    if (summon) {
      // Read the simulation at confirmation, including in first person
      // where the avatar mesh is hidden and its last transform can be stale.
      const camera = window.gameController?.CameraController;
      const feet = session?.player.feet;
      if (!canSummonPlayer(actor) || document.hidden || !session || camera?.play !== session ||
          session.paused || camera.currentScene !== layer.scene || layer.scene.isDisposed ||
          !feet || ![feet.x, feet.y, feet.z].every(v => Number.isFinite(v) && Math.abs(v) <= 100000)) {
        return setError('Play position unavailable.');
      }
      body.play_feet = { x: feet.z, y: feet.x, z: feet.y };
    }
    sending.current = true;
    setPending(`${label(action)} · ${name}`);
    notify(null);
    setError(null);
    let status;
    try {
      const endpoint = giving ? 'eqemuserver/live-inventory' : 'eqemuserver/live-action';
      const { data } = await api.v1().post(endpoint, body, { params: zone, timeout: 10000 });
      status = data.status;
    } catch (err) {
      status = rejection(err.response);
    }
    sending.current = false;
    if (status === 'denied' || status === 'disabled') revoke();
    const success = status === 'ok' || (status === 'restored' && action.key === 'restore');
    if (!giving && !success && (!Object.hasOwn(messages, status) || (status === 'unconfirmed' && action.key !== 'restore'))) {
      status = 'unknown';
    }
    // A failed character save still consumed the corpse's XP. Keep the
    // claim on this incarnation across reselection and delayed frames.
    if (action.key === 'restore' && (success || status === 'unconfirmed' || status === 'already')) {
      actor.xpClaimed = true;
    }
    setPending(null);
    const current = panel.current && layer.current(actor);
    const message = giving ? (success ? `Gave item #${item.item_id} to ${name}` : giveItemError(status))
      : success ? `${action.done} ${name}` : messages[status];
    const outcome = success ? message : `${label(action)} · ${name} — ${message}`;
    // The next frame may remove the target. Keep command outcomes in the
    // editor and reserve the panel for validation while filling out a form.
    if (current) cancel();
    const source = zone.instance ? `Instance ${zone.instance}` : 'Base zone';
    notify({ text: current && success ? outcome : `${outcome} · ${source}`, error: !success });
  }

  return <aside ref={panel} aria-label="Live target" className={`sage-leather sage-live-target${picking ? ' picking' : summon ? ' summoning' : pinned ? ' player-popup' : ''}`}>
    <div className="live-identity">
      <div>
        <strong>{name}</strong>
        <span>{types[actor.kind]}{actor.level > 0 && ` · Lv. ${actor.level}`} · #{actor.id}</span>
      </div>
      <button type="button" aria-label="Close target" onClick={() => layer.select(null)}><Close /></button>
    </div>
    {!choice ? <div className="live-options">
      {session && player && <button type="button" autoFocus={!!pinned} onClick={() => {
        if (layer.current(actor)) follow(actor.id, true, true);
      }}><MyLocationOutlined />Go To</button>}
      <button type="button" disabled={pending} onClick={() => follow(following ? 0 : actor.id)}>
        <CenterFocusStrong />{following ? 'Stop following' : 'Follow'}
      </button>
      {session && manage && canSummonPlayer(actor) && <button type="button" disabled={pending || renewing}
        onClick={() => {
          if (!layer.current(actor) || session.controller.play !== session || !canSummonPlayer(actor)) return;
          layer.select(actor, true);
          session.controller.canvas.focus({ preventScroll: true });
        }}><PersonPinCircleOutlined />Summon</button>}
      {actor.token && player && onInspect && (
        <button type="button" disabled={pending} onClick={onInspect}>
          <Checkroom />Equipment &amp; bags
        </button>
      )}
      {actor.token && (actor.kind === LiveKind.NPC || actor.kind === LiveKind.NPCCorpse || actor.kind === LiveKind.Pet) && onInspect && (
        <button type="button" disabled={pending} onClick={onInspect}>
          <Inventory2Outlined />Actual loot
        </button>
      )}
      {actions.filter(action => (mask & action.bit) && (action.kind == null || actor.kind === action.kind)).map(action =>
        <button type="button" key={action.key} className={action.danger ? 'danger' : ''} disabled={pending || renewing}
          onClick={() => {
            setError(null);
            if (action.key === 'heal') run(action);
            else choose(action);
          }}><action.icon />{label(action)}</button>)}
    </div> : choice === giveItem ? <LiveGiveItem name={name} inspect={inspectInventory}
      pending={pending} renewing={renewing} cancel={cancel} give={item => run(giveItem, item)} />
      : <form className="live-confirm" onSubmit={e => { e.preventDefault(); if (!picking) run(choice); }}>
      {moving ? picking ? <strong>Pick a destination</strong> : <div className="live-coords">
        {Object.entries(destination()).map(([axis, value]) => <span key={axis}>{axis.toUpperCase()} <b>{value.toFixed(1)}</b></span>)}
      </div> : <span>{choice.confirm}</span>}
      {banning && <input aria-label="Ban reason" placeholder="Ban reason" required autoFocus
        value={reason} onChange={e => setReason(e.target.value)} maxLength={200} disabled={pending} />}
      {banning && bytes > 200 && <span role="alert">Reason exceeds 200 bytes.</span>}
      <div className="live-commit">
        <button type="button" onClick={cancel} disabled={pending}>Cancel</button>
        {!picking && <button type="submit" className={choice.danger ? 'destructive' : 'primary'}
          disabled={pending || renewing || (banning && (!bytes || bytes > 200))}>{pending ? 'Sending…' : label(choice)}</button>}
      </div>
    </form>}
    {error && <div role="alert">{error}</div>}
  </aside>;
}
