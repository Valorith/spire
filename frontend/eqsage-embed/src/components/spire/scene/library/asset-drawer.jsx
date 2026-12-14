import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Close from '@mui/icons-material/Close';
import History from '@mui/icons-material/History';
import Star from '@mui/icons-material/Star';
import StarBorder from '@mui/icons-material/StarBorder';
import Colorize from '@mui/icons-material/Colorize';
import Person from '@mui/icons-material/Person';
import DoorFront from '@mui/icons-material/DoorFront';
import ViewInAr from '@mui/icons-material/ViewInAr';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import Search from '@mui/icons-material/Search';
import AddBoxOutlined from '@mui/icons-material/AddBoxOutlined';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutline';
import EditOutlined from '@mui/icons-material/EditOutlined';
import { gameController } from '../../../../viewer/controllers/GameController';
import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { isEditingText, hasScenePopup } from '../../../../viewer/common/shortcuts';
import { useAlertContext } from '../../../../context/alerts';
import { assetsById, favorites, writeSetting } from '../workspace/preferences';
import { loadDoorModelCatalog } from '../../door-loader';
import { itemModel } from '../../drawers/location-data';
import { queryEntities } from '../../entity-query';
import { useItemTooltip } from '../../item-tooltip';
import { sceneName } from '../scene-menu';
import { modelChoices, unique, matches } from './placement';
import { makeThumbnails } from './thumbnails';

export const categories = {
  npc: ['NPCs', Person], door: ['Doors', DoorFront], object: ['Objects', ViewInAr], groundSpawn: ['Items', Inventory2Outlined],
};
const batch = 36;
const empty = [];
export const labelFor = ({ kind, row }) => kind === 'npc' ? sceneName(row) : row.name;

function useLibraryRows(kind, filter, query, recent, locations, pins) {
  const { Spire, selectedZone } = useMainContext();
  const { spawns, doors } = useZoneContext();
  const [retry, setRetry] = useState(0);
  const [catalog, setCatalog] = useState(null);
  const [items, setItems] = useState(null);
  const [resolved, setResolved] = useState(null);
  const [remote, setRemote] = useState({ rows: empty });
  const [limit, setLimit] = useState(batch);
  const [page, setPage] = useState(1);
  const fromDB = kind === 'npc' || kind === 'groundSpawn';
  const search = query.trim().replace(/^#(?=\d+$)/, '');
  const db = fromDB && filter === 'all';
  const pinned = filter === 'favorites';
  const pinnedRows = resolved?.pins === pins ? resolved.rows : null;
  useEffect(() => {
    if (!pinned || !fromDB) return;
    const request = new AbortController();
    const finish = rows => { if (!request.signal.aborted) setResolved({ pins, rows }); };
    assetsById(Spire, kind, pins, request.signal).then(finish, () => finish(false));
    return () => request.abort();
  }, [pinned, pins, Spire, fromDB, kind, retry]);
  const key = [kind, filter, search].join(':');
  useLayoutEffect(() => {
    setPage(1);
    setLimit(batch);
    setRemote({ rows: empty });
  }, [key]);
  useEffect(() => {
    if (fromDB || filter === 'recent') return;
    let live = true;
    loadDoorModelCatalog().then(value => {
      if (live) setCatalog(value);
    }).catch(() => live && setCatalog(false));
    return () => { live = false; };
  }, [fromDB, retry, filter]);

  const ground = locations.groundSpawn;
  useEffect(() => {
    if (kind !== 'groundSpawn' || filter !== 'zone' || !ground) return;
    let live = true;
    const ids = [...new Set(ground.map(row => row.item))];
    if (!ids.length) return setItems(empty);
    const api = new Spire.SpireApiTypes.ItemApi(...Spire.SpireApi.cfg());
    setItems(null);
    api.getItemsBulk({ body: { ids } }).then(({ data }) => {
      if (live) setItems(data);
    }).catch(() => live && setItems(false));
    return () => { live = false; };
  }, [Spire, ground, kind, filter, retry]);

  useEffect(() => {
    if (!db) return;
    const request = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const rows = await queryEntities(Spire, kind === 'npc' ? 'NPC' : 'Item', search, batch, page, request.signal);
        if (!request.signal.aborted) setRemote(prev => ({
          rows: page === 1 ? rows : unique([...prev.rows, ...rows]), page, more: rows.length === batch,
        }));
      } catch {
        if (!request.signal.aborted) setRemote(prev => ({ ...prev, failed: true }));
      }
    }, page === 1 && search ? 220 : 0);
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [Spire, key, kind, search, page, retry, db]);

  const source = useMemo(() => {
    if (filter === 'recent') return recent.filter(entry => entry.kind === kind).map(entry => entry.row);
    if (pinned && fromDB) return pinnedRows || empty;
    if (kind === 'npc') {
      if (db && search) return empty;
      return unique(spawns.flatMap(s => (s.spawnentries ?? []).map(e => e?.npc_type)));
    }
    if (kind === 'groundSpawn') return db ? empty : items || empty;
    if (!catalog) return empty;
    const models = modelChoices(kind, catalog, selectedZone, doors, locations.object || empty);
    if (pinned) {
      const index = new Map(models.map(row => [row.id, row]));
      return pins.map(id => index.get(id)).filter(Boolean);
    }
    return filter === 'zone' ? models.filter(row => row.here) : models;
  }, [kind, filter, db, search, recent, spawns, items, catalog, selectedZone, doors, locations.object, pinned, pins, pinnedRows, fromDB]);
  const combined = useMemo(() => db ? unique([...source, ...remote.rows]) : source.filter(row => matches(row, search)),
    [source, remote.rows, search, db]);
  const failed = pinned && fromDB ? pinnedRows === false : db ? remote.failed : filter !== 'recent' && (fromDB
    ? kind === 'groundSpawn' && (items === false || ground === false) : catalog === false);
  const pending = pinned && fromDB ? pinnedRows === null : db ? remote.page !== page : filter !== 'recent' &&
    (fromDB ? kind === 'groundSpawn' && !items : !catalog);
  const more = limit < combined.length || (db && remote.more);
  return {
    key, rows: combined.slice(0, limit), failed, pending, more,
    retry: () => {
      if (kind === 'groundSpawn' && filter === 'zone' && ground === false) {
        setItems(null);
        locations.retryGround();
        return;
      }
      setRemote(prev => ({ ...prev, failed: false }));
      setRetry(n => n + 1);
    },
    next: () => {
      if (limit < combined.length) setLimit(n => n + batch);
      else if (db && remote.more && !pending) setPage(n => n + 1);
    },
  };
}

function ModelCard({ kind, row, thumbnails, begin, disabled }) {
  const { Spire } = useMainContext();
  const entry = useMemo(() => ({ kind, row }), [kind, row]);
  const name = labelFor(entry);
  const Icon = categories[kind][1];
  const npc = kind === 'npc';
  const item = kind === 'groundSpawn';
  const tooltip = useItemTooltip();
  const itemEvents = tooltip(item && !disabled ? row : null);
  const button = useRef();
  const picture = useRef();
  const sprite = useRef();
  const [image, setImage] = useState();
  const race = npc && Spire.Npcs?.getRaceImage?.({
    race: row.race, gender: row.gender ?? 0, texture: row.texture ?? 0, helmtexture: row.helmtexture ?? 0,
  });
  const itemId = item && itemModel(row.idfile)?.slice(2);
  const spriteClass = race ? 'race-models-ctn-' + race : itemId ? 'object-ctn-' + itemId : null;
  const title = (npc || item) ? name + ' #' + row.id : [name, row.source].filter(Boolean).join(' · ');
  useEffect(() => {
    if (disabled || image !== undefined) return;
    let cancel;
    const observer = new IntersectionObserver(([record]) => {
      cancel?.();
      if (!record.isIntersecting) return;
      // Reuse Spire's cropped model sheets immediately when this exact
      // variant exists. A missing class has no background or dimensions.
      if (sprite.current && getComputedStyle(sprite.current).backgroundImage !== 'none') {
        setImage('sprite');
      } else {
        cancel = thumbnails.request(entry, setImage);
      }
    }, { root: button.current.closest('.asset-grid'), rootMargin: '80px' });
    observer.observe(button.current);
    return () => {
      cancel?.();
      observer.disconnect();
    };
  }, [disabled, entry, thumbnails, image]);

  return <button ref={button} type="button" className="asset-card" aria-label={title}
    title={item ? undefined : title} data-model={row.id} draggable={false}
    {...itemEvents}
    onPointerMove={event => {
      if (disabled || event.buttons || event.pointerType === 'touch') return;
      itemEvents.onPointerMove?.(event);
      thumbnails.inspect(entry, picture.current, event.clientX);
    }}
    onPointerLeave={event => {
      thumbnails.stop();
      itemEvents.onPointerLeave?.(event);
    }}
    onPointerDown={event => {
      thumbnails.stop();
      begin(entry, event);
    }}
    onClick={event => { if (!event.detail) begin(entry); }}>
    <span className="asset-image" ref={picture}>
      {spriteClass && <span className={spriteClass} ref={sprite} aria-hidden="true" hidden={image !== 'sprite'} />}
      {image && image !== 'sprite' && <img draggable="false" alt="" src={image} />}
      {!image && <Icon className={image === undefined ? 'asset-loading' : 'asset-missing'} />}
    </span>
    {npc && row.level != null && <span className="asset-level">Lv. {row.level}</span>}
    {item && !!row.icon && <span className="asset-icon" aria-hidden="true">
      <span className={'item-' + row.icon} />
    </span>}
    <span className="asset-label">{name}</span>
  </button>;
}

export const AssetDrawer = React.memo(function AssetDrawer({
  begin, close, recent, locations, hidden, dragging, initialKind, lastPlaced, onEdit, sample,
}) {
  const [kind, setKind] = useState(initialKind);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const list = useRef();
  const input = useRef();
  const end = useRef();
  const { Spire } = useMainContext();
  const [pins, setPins] = useState(favorites);
  const { openAlert } = useAlertContext();
  const results = useLibraryRows(kind, filter, query, recent, locations, pins[kind]);
  const toggle = id => {
    const current = pins[kind];
    const selected = current.includes(id);
    if (!selected && current.length >= 64) return openAlert('64 favorites per category', 'warning');
    const next = { ...pins, [kind]: selected ? current.filter(key => key !== id) : [id, ...current] };
    setPins(next);
    if (!writeSetting('favorites', next)) openAlert('Browser storage unavailable', 'warning');
  };
  const shortcuts = !hidden && !dragging && ['favorites', 'recent'].includes(filter);
  useEffect(() => {
    if (!shortcuts) return;
    const choose = e => {
      if (!/^[1-9]$/.test(e.key) || e.defaultPrevented || e.repeat || e.isComposing || e.altKey ||
        e.ctrlKey || e.metaKey || isEditingText(e) || hasScenePopup()) return;
      const row = results.rows[Number(e.key) - 1];
      if (!row) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      begin({ kind, row });
    };
    window.addEventListener('keydown', choose, true);
    return () => window.removeEventListener('keydown', choose, true);
  }, [kind, shortcuts, results.rows, begin]);
  const { scene } = gameController.ZoneController;
  const thumbnails = useMemo(() => makeThumbnails(scene), [scene]);
  useEffect(() => () => thumbnails.dispose(), [thumbnails]);
  useLayoutEffect(() => thumbnails.stop(), [thumbnails, results.key, hidden, dragging]);
  useLayoutEffect(() => { list.current.scrollTo(0, 0); }, [results.key]);
  useEffect(() => {
    if (hidden || !end.current || results.failed || results.pending || !results.more) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) results.next();
    }, { root: list.current, rootMargin: '160px' });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [results, hidden]);

  return <aside className={'asset-drawer' + (hidden ? ' stowed' : '')} aria-label="Add to scene"
    inert={hidden ? '' : undefined} onDragStart={e => e.preventDefault()}>
    <header><AddBoxOutlined /><span>Add to scene</span>
      <button type="button" aria-label="Sample from scene" title="Sample from scene" onClick={sample}><Colorize /></button>
      <button type="button" aria-label="Close library" title="Close (Esc)" onClick={close}><Close /></button>
    </header>
    <div className="asset-tabs" role="group" aria-label="Entity type">
      {Object.entries(categories).map(([key, [label, Icon]]) =>
        <button type="button" key={key} aria-pressed={key === kind} onClick={() => {
          if (kind === key) return;
          setKind(key);
          setQuery('');
          if (filter !== 'favorites') setFilter('all');
        }}><Icon />{label}</button>)}
    </div>
    <div className="asset-query"><Search />
      <input type="search" ref={input} value={query} autoComplete="off" placeholder={
        ['door', 'object'].includes(kind) ? 'Model or zone' : 'Name or ID'
      } aria-label={'Search ' + categories[kind][0]} onChange={e => setQuery(e.target.value)} />
      {!!query && <button type="button" aria-label="Clear search" onClick={() => {
        setQuery('');
        input.current.focus();
      }}><Close /></button>}
    </div>
    <div className="asset-scope" role="group" aria-label="Filter models">
      {Object.entries({ all: 'All', zone: 'This zone', recent: 'Recent' }).map(([key, label]) =>
        <button type="button" key={key} aria-pressed={key === filter} onClick={() => setFilter(key)}>
          {key === 'recent' && <History />}{label}
        </button>)}
      <button type="button" aria-label="Favorites" title="Favorites" aria-pressed={filter === 'favorites'}
        onClick={() => setFilter('favorites')}><Star /></button>
    </div>
    <div className="asset-grid" ref={list} onScroll={() => {
      thumbnails.stop();
      Spire.dismissItemPreview?.();
    }}>
      {results.rows.map((row, i) => {
        const pinned = pins[kind].includes(row.id);
        const action = (pinned ? 'Unpin ' : 'Pin ') + labelFor({ kind, row });
        return <div className="asset-cell" key={kind + '/' + row.id}>
          <ModelCard row={row} kind={kind} disabled={hidden || dragging} begin={begin} thumbnails={thumbnails} />
          <button type="button" className="asset-pin" aria-pressed={pinned} aria-label={action} title={action}
            disabled={hidden || dragging} onClick={() => toggle(row.id)}>
            {pinned ? <Star /> : <StarBorder />}
          </button>
          {shortcuts && i < 9 && <kbd>{i + 1}</kbd>}
        </div>;
      })}
      {results.failed ? <button className="asset-empty" type="button" onClick={results.retry}>Load failed · Retry</button>
        : results.pending ? <div className="asset-empty" role="status">Loading…</div>
          : results.more ? <button className="asset-empty" ref={end} type="button" onClick={results.next}>More</button>
            : !results.rows.length && <div className="asset-empty" role="status">
              {filter === 'recent' && !query ? 'No recent placements' :
                filter === 'favorites' && !query ? 'No favorites' : 'No matching models'}
            </div>}
    </div>
    {lastPlaced && <button type="button" className="asset-placed" onClick={() => onEdit(lastPlaced.kind, lastPlaced.id)}
      aria-label={'Edit ' + lastPlaced.name} title={'Edit ' + lastPlaced.name}>
      <CheckCircleOutline /><span aria-live="polite">{lastPlaced.name}</span><EditOutlined />Edit
    </button>}
  </aside>;
});
