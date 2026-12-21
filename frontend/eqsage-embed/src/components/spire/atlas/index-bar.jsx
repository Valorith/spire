import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Search from '@mui/icons-material/Search';
import Tune from '@mui/icons-material/Tune';
import Close from '@mui/icons-material/Close';
import ExpandMore from '@mui/icons-material/ExpandMore';
import History from '@mui/icons-material/History';
import { useConfirm } from 'material-ui-confirm';
import { expansions } from 'sage-core/model/constants';
import { zoneKey, zoneName } from './world.js';
import { EditorName, SpireHome } from '../editor-brand';

const normalize = value => value.trim().toLowerCase();
const collator = new Intl.Collator(undefined, { numeric: true });
const optionLabel = z => `${z.long_name || z.short_name} - ${z.short_name}${Number(z.version) > 0 ? ` [v${z.version}]` : ''}`;
const matchesId = (z, query) => z.zoneidnumber != null && String(z.zoneidnumber) === query;
const matchesKey = (z, query) => z.short_name.toLowerCase() === query || matchesId(z, query);

export function IndexBar({ Spire, zones, loading, unavailable, recent, removeRecent, root, directory, modelReview,
  about, panel, setPanel, choose, openZone, filter, setFilter, busy }) {
  const search = useRef(null);
  const confirm = useConfirm();
  const [text, setText] = useState('');
  const [requested, setRequested] = useState(null);
  const [index, setIndex] = useState(-1);
  const query = normalize(text);
  const expanded = panel === 'search';
  const releases = useMemo(() => [...new Set(zones.map(z => Number(z.expansion)).filter(Number.isInteger))]
    .sort((a, b) => a - b), [zones]);
  const saved = useMemo(() => new Map(recent.map((z, i) => [zoneKey(z), i])), [recent]);
  const catalog = useMemo(() => new Map(zones.map(z => [zoneKey(z), z])), [zones]);
  const ambiguous = useMemo(() => {
    const seen = new Set(), repeated = new Set();
    for (const zone of zones) {
      const name = zoneName(zone);
      if (seen.has(name)) repeated.add(name);
      seen.add(name);
    }
    return repeated;
  }, [zones]);
  const results = useMemo(() => {
    if (!expanded || loading || unavailable) {
      return [];
    }
    const missing = recent.filter(z => !catalog.has(zoneKey(z)));
    const rows = [...missing, ...zones].filter(z => (!filter.length || filter.includes(Number(z.expansion))) &&
      (!query || optionLabel(z).toLowerCase().includes(query) || matchesId(z, query)));
    const rank = z => !query ? (saved.get(zoneKey(z)) ?? recent.length) :
      matchesKey(z, query) ? (Number(z.version) ? 1 : 0) :
        zoneName(z).toLowerCase().startsWith(query) ? 2 : 3;
    return rows.sort((a, b) => rank(a) - rank(b) || collator.compare(zoneName(a), zoneName(b)));
  }, [expanded, loading, unavailable, zones, catalog, recent, saved, filter, query]);
  const finish = useCallback(() => {
    setRequested(null);
    setText('');
    setIndex(-1);
    setPanel('');
    search.current?.blur();
  }, [setPanel]);
  const select = useCallback(async (z, direct = false) => {
    const key = zoneKey(z);
    const current = catalog.get(key);
    if (current) {
      finish();
      if (direct) openZone(current);
      else choose(current);
      return;
    }
    // A stale recent can be removed, but must never supply a zone ID for editing.
    if (direct) return;
    finish();
    try {
      await confirm({ confirmationText: 'Remove', title: `Remove unavailable zone ${z.short_name} from recents?` });
      removeRecent(key);
    } catch {
      // Keep the saved version if the user cancels.
    }
  }, [finish, catalog, choose, openZone, confirm, removeRecent]);
  const canOpenFile = !loading && !results.length && !filter.length && /^[a-z0-9_-]{1,64}$/i.test(query);
  const openFile = useCallback(() => {
    if (!canOpenFile) return;
    finish();
    openZone({ short_name: query, long_name: query, id: -1 });
  }, [canOpenFile, finish, openZone, query]);
  useEffect(() => {
    if (!requested || loading || !expanded) {
      return;
    }
    setRequested(null);
    // After a failed catalog request only an explicit file choice is safe.
    if (unavailable) return;
    const { name, direct } = requested;
    // A fast Enter must wait for the catalog. Otherwise a real zone can be
    // opened as an orphaned custom file without a zone ID or editing context.
    const exact = zones.find(z => !Number(z.version) && matchesKey(z, name));
    if (exact) {
      // A hidden exact match must not turn into a different zone (tutorial → tutoriala).
      if (results.includes(exact)) select(exact, direct || exact.short_name.toLowerCase() === name);
    } else if (direct && results.length > 1) {
      // Let the user confirm which partial match to open.
      setIndex(0);
    } else if (results.length) {
      select(results[0], direct);
    } else {
      openFile();
    }
  }, [requested, expanded, loading, unavailable, zones, results, openFile, select]);
  useEffect(() => {
    if (!expanded) {
      setRequested(null);
      setIndex(-1);
    }
  }, [expanded]);
  const activeIndex = index >= results.length ? results.length - 1 : index;
  useEffect(() => {
    if (activeIndex >= 0) {
      document.getElementById(`atlas-option-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex]);
  const toggle = value => setPanel(panel === value ? '' : value);
  const handleKeys = event => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      finish();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (results[activeIndex]) {
        select(results[activeIndex], event.shiftKey);
      } else if (query) {
        setRequested({ name: query, direct: event.shiftKey });
      }
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      setPanel('search');
      setIndex(n => {
        if (!results.length) {
          return -1;
        }
        const current = n >= results.length ? results.length - 1 : n;
        return event.key === 'ArrowDown' ? Math.min(current + 1, results.length - 1) : Math.max(0, current - 1);
      });
    }
  };
  return <div data-atlas-popover className="atlas-index">
    <div className="atlas-chrome atlas-bar">
      <SpireHome goHome={Spire?.goHome} />
      <button type="button" className="atlas-brand" aria-label="Game Editor menu"
        aria-expanded={panel === 'menu'} onClick={() => toggle('menu')}>
        <EditorName /><ExpandMore />
      </button>
      <label className="atlas-search">
        <Search />
        <input type="search" role="combobox" aria-label="Zone" placeholder={unavailable ? 'Zone short name' : 'Find a zone'} spellCheck={false} disabled={busy}
          autoComplete="off" ref={search} value={text} aria-controls="atlas-zones" aria-busy={loading}
          aria-expanded={expanded} aria-autocomplete="list"
          aria-activedescendant={results[activeIndex] ? `atlas-option-${activeIndex}` : undefined}
          onFocus={() => setPanel('search')} onClick={() => setPanel('search')}
          onChange={e => {
            setIndex(-1); setText(e.target.value); setRequested(null); setPanel('search');
          }}
          onBlur={() => setRequested(null)} onKeyDown={handleKeys} />
        {loading && <span className="sage-wait" aria-label="Loading zones" role="progressbar" />}
      </label>
      <button type="button" aria-label="Expansion Filter" aria-expanded={panel === 'filter'}
        title="Expansions" role="combobox" aria-controls="atlas-expansions"
        onClick={() => toggle('filter')} className={filter.length ? 'active' : ''}>
        <Tune />{filter.length > 0 && <span>{filter.length}</span>}
      </button>
    </div>
    {panel === 'menu' && <div className="atlas-chrome atlas-options">
      <button type="button" onClick={() => {
        finish(); modelReview();
      }}>Open Model Review</button>
      <button type="button" onClick={() => {
        finish(); directory();
      }}>{root ? 'Unlink EQ Directory' : 'Link EQ Directory'}</button>
      <button type="button" onClick={() => {
        finish(); about();
      }}>About Game Editor</button>
    </div>}
    {panel === 'filter' && <div className="atlas-chrome atlas-options atlas-filter" id="atlas-expansions"
      aria-label="Expansions" aria-multiselectable="true" role="listbox">
      <button type="button" role="option" aria-selected={!filter.length} onClick={() => setFilter([])}>All expansions</button>
      {releases.map(i => <button type="button" key={i} role="option" aria-selected={filter.includes(i)}
        onClick={() => setFilter(filter.includes(i) ? filter.filter(n => n !== i) : [...filter, i])}>
        {expansions[i] ?? (i === 99 ? 'Other' : `Expansion ${i}`)}
      </button>)}
    </div>}
    {expanded && <div className="atlas-chrome atlas-options" role="listbox" id="atlas-zones" aria-label="Zones">
      {results.map((z, n) => {
        const key = zoneKey(z);
        const isRecent = saved.has(key);
        const name = zoneName(z);
        const tabIndex = n === Math.max(0, activeIndex) ? 0 : -1;
        return <div className="atlas-row" key={`${z.id ?? z.zoneidnumber ?? n}-${key}`}>
          <button type="button" role="option" id={`atlas-option-${n}`} aria-selected={activeIndex === n}
            tabIndex={tabIndex} aria-label={optionLabel(z)} onClick={() => select(z)}>
            {isRecent && <History fontSize="small" />} {ambiguous.has(name) ? `${name} (${z.short_name})` : name}
          </button>
          {isRecent && <button type="button" className="atlas-forget" tabIndex={tabIndex} aria-label={`Remove ${name} from recent zones`}
            onClick={() => removeRecent(key)}><Close /></button>}
          {catalog.has(key) && <button type="button" className="atlas-direct" tabIndex={tabIndex}
            aria-label={`Open ${optionLabel(z)} in 3D`} title="Open in 3D (Shift+Enter)"
            onClick={() => select(z, true)}>3D</button>}
        </div>;
      })}
      {canOpenFile && <button type="button" onClick={openFile}>Open {query} in 3D</button>}
      {!results.length && !loading && !unavailable && !canOpenFile && <span role="status">No matching zones</span>}
    </div>}
    {unavailable && <div role="alert" className="atlas-chrome atlas-error">Zone catalog unavailable</div>}
  </div>;
}
