import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import CasinoOutlined from '@mui/icons-material/CasinoOutlined';
import ContentCopy from '@mui/icons-material/ContentCopy';
import ContentPaste from '@mui/icons-material/ContentPaste';
import PersonOutline from '@mui/icons-material/PersonOutline';
import { gameController } from '../../../../viewer/controllers/GameController';
import { hairTints } from '../../../../viewer/models/BabylonSpawn';
import { useZoneContext } from '../../../zone/zone-context';
import { useAlertContext } from '../../../../context/alerts';
import { makeThumbnails } from '../library/thumbnails';
import { imageKey } from '../library/placement';
import { previewId } from '../draft-actor';

const variants = [
  ['face', 'Face'], ['texture', 'Body'], ['helmtexture', 'Head'],
  ['luclin_hairstyle', 'Hair', 'luclin_haircolor'], ['luclin_beard', 'Beard', 'luclin_beardcolor'],
];
const features = ['race', 'gender', ...variants.flatMap(([key, , color]) => color ? [key, color] : [key])];
const looks = new WeakMap();
const spriteModels = new WeakMap();

// Read the same model and face indices the host already loaded. Standalone
// Sage also works with just the client and the NPCs in the current zone.
function inventory() {
  const result = [];
  for (const sheet of document.styleSheets) {
    if (!/\/(?:race-models|faces)\.css(?:\?|$)/.test(sheet.href ?? '')) continue;
    if (!spriteModels.has(sheet)) {
      const entries = [];
      try {
        for (const rule of sheet.cssRules) {
          const name = rule.selectorText;
          const model = /^\.race-models-ctn-(\d+)-(\d+)-(\d+)-(\d+)$/.exec(name);
          if (model) entries.push({ race: +model[1], gender: +model[2], texture: +model[3], helmtexture: +model[4] });
          const face = /^\.faces-race-(\d+)-gender-(\d+)-face-(\d+)$/.exec(name);
          if (face) entries.push({ race: +face[1], gender: +face[2], face: +face[3] });
        }
      } catch { continue; }
      if (entries.length) spriteModels.set(sheet, entries);
    }
    for (const row of spriteModels.get(sheet) || []) result.push(row);
  }
  return result;
}

export function RaceSprite({ race, gender }) {
  const node = useRef();
  useLayoutEffect(() => {
    const image = node.current;
    const valid = getComputedStyle(image).backgroundImage !== 'none';
    image.hidden = !valid;
    if (valid) image.style.transform = 'scale(' + 36 / Math.max(1, image.offsetWidth, image.offsetHeight) + ')';
  }, [race, gender]);
  return <span className="race-choice" aria-hidden="true">
    <span ref={node} className={'race-models-ctn-' + race + '-' + gender + '-0-0'} />
    <PersonOutline />
  </span>;
}

export function ModelThumb({ entry, thumbnails }) {
  const root = useRef();
  const [image, setImage] = useState();
  const key = imageKey(entry) + !!entry.portrait;
  useEffect(() => {
    let cancel;
    const observer = new IntersectionObserver(([record]) => {
      if (!record.isIntersecting || image?.key === key) return;
      cancel?.();
      cancel = thumbnails.request(entry, value => setImage({ key, value }));
    });
    observer.observe(root.current);
    return () => { observer.disconnect(); cancel?.(); };
  }, [key, thumbnails, image]);
  return <span ref={root} className="sage-portrait">
    {image?.key === key ? image.value ? <img alt="" src={image.value} /> : <PersonOutline /> : <i />}
  </span>;
}

export function Wardrobe({ queued, original, change, busy, draft, invalid, spawn, status, Variant }) {
  const { currentScene: scene, SpawnController: controller } = gameController;
  const { spawns } = useZoneContext();
  const { openAlert } = useAlertContext();
  const [tab, setTab] = useState(0);
  const [clipboard, copy] = useState(() => looks.get(scene));
  const [key, label, tint] = variants[tab];
  const thumbnails = useMemo(() => makeThumbnails(scene), [scene]);
  const strip = useRef();
  useEffect(() => () => thumbnails.dispose(), [thumbnails]);
  const catalog = useMemo(() => [...inventory(), ...spawns.flatMap(row =>
    (row.spawnentries ?? []).map(e => e.npc_type).filter(Boolean))], [spawns]);
  const choices = useMemo(() => {
    const rows = catalog.filter(r => r.race === queued.race && r.gender === queued.gender);
    const actor = controller.spawns[status === 'ready' ? previewId : spawn.id];
    const sets = { known: {} };
    for (const [field, , color] of variants) {
      const ids = new Set(color ? actor?.appearanceStyles?.[field] : []);
      rows.forEach(row => {
        const id = row[field];
        if (Number.isInteger(id) && id >= 0 && id <= 255) ids.add(id);
      });
      if (field === 'face' && ids.size < 2 && (queued.race <= 12 || [128, 130, 330, 522].includes(queued.race))) {
        for (let i = 0; i < 8; i++) ids.add(i);
      }
      sets.known[field] = [...ids];
      if (!color && ids.size < 2) [0, 1, 2, 3].forEach(v => ids.add(v));
      if (field === 'luclin_beard') ids.add(255);
      if (color) ids.add(0);
      sets[field] = [...ids].sort((a, b) => a - b);
    }
    return sets;
  }, [catalog, queued.race, queued.gender, controller, spawn.id, status]);
  const value = queued[key] ?? (key === 'luclin_beard' ? 255 : 0);
  const values = [...new Set([...choices[key], value])].filter(n => Number.isInteger(n) && n >= 0 && n <= 255);
  useLayoutEffect(() => {
    const active = strip.current.querySelector('[aria-pressed=true]');
    if (active) strip.current.scrollLeft = active.offsetLeft - (strip.current.clientWidth - active.offsetWidth) / 2;
  }, [tab, value]);
  const shuffle = () => {
    const next = {};
    for (const [field, , color] of variants) {
      const ids = choices.known[field];
      if (ids.length < 2 || (color && !controller.spawns[previewId]?.appearanceStyles?.[field] &&
          !controller.spawns[spawn.id]?.appearanceStyles?.[field])) continue;
      next[field] = ids[Math.floor(Math.random() * ids.length)];
      if (color) next[color] = Math.floor(Math.random() * hairTints.length);
    }
    if (Object.keys(next).length) change(next);
    else openAlert('No alternate styles found for this model');
  };
  return <div className="sage-wardrobe">
    <div className="scene-switch" role="group" aria-label="Model details">
      {variants.map(([, name], i) => <button key={name} type="button" aria-pressed={i === tab}
        disabled={busy} onClick={() => setTab(i)}>{name}</button>)}
    </div>
    <div className="look-options" ref={strip}>
      {values.map(id => <button key={id} type="button" aria-label={label + ' ' + id} disabled={busy}
        title={label + ' ' + id} aria-pressed={id === value} onClick={() => change({ [key]: id })}>
        <ModelThumb entry={{ kind: 'npc', row: { ...queued, [key]: id }, portrait: key !== 'texture' }}
          thumbnails={thumbnails} />
        <small>{id === 255 && key === 'luclin_beard' ? 'None' : id}</small>
      </button>)}
    </div>
    {tint && <div className="look-colors">
      {hairTints.map((color, i) => <button key={i} type="button" disabled={busy}
        aria-label={label + ' color ' + i} aria-pressed={queued[tint] === i} title={label + ' color ' + i}
        style={{ '--swatch': color }} onClick={() => change({ [tint]: i })} />)}
    </div>}
    <div className="look-actions">
      <Variant label={label} disabled={busy} error={invalid.has(key)} value={draft[key] ?? original[key] ?? value}
        update={v => change({ [key]: v })} />
      <button type="button" title="Shuffle appearance" aria-label="Shuffle appearance" disabled={busy} onClick={shuffle}>
        <CasinoOutlined />
      </button>
      <button type="button" title="Copy look" aria-label="Copy look" disabled={busy || !!invalid.size} onClick={() => {
        const next = Object.fromEntries(features.filter(k => Number.isInteger(queued[k])).map(k => [k, queued[k]]));
        looks.set(scene, next);
        copy(next);
        openAlert('Appearance copied');
      }}><ContentCopy /></button>
      <button type="button" title="Paste look" aria-label="Paste look" disabled={!clipboard || busy}
        onClick={() => change(clipboard)}><ContentPaste /></button>
    </div>
  </div>;
}
