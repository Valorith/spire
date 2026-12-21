import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { IndexBar } from './index-bar';
import { WorldMap } from './world-map';
import { ZoneMap } from './zone-map';
import { Players } from './players';
import { useAtlasLive } from './atlas-live.js';
import { activeZones, zoneKey } from './world.js';
import { ZoneActivityContext } from '../zone-activity.js';
import { useLiveFeedback } from '../live-feedback';
import './atlas.scss';

function World({ Spire, liveEnabled, zones, memory, filter, choose, close, setPanel, panel }) {
  const activity = React.useContext(ZoneActivityContext);
  useEffect(() => { activity.release(); }, [activity]);
  const live = useAtlasLive(Spire, null, undefined, liveEnabled);
  const active = useMemo(() => activeZones(zones, live.counts)
    .filter(row => !filter.length || filter.includes(Number(row.zone.expansion))), [zones, live.counts, filter]);
  return <>
    <WorldMap zones={zones} active={active} memory={memory} filter={filter} choose={choose} close={close} />
    <Players live={live} active={active} opened={panel === 'players'} choose={choose}
      toggle={() => setPanel(panel === 'players' ? '' : 'players')} />
  </>;
}

export function Atlas(props) {
  const { atlas, zones } = props;
  const feedback = useLiveFeedback();
  const [plan, setPlan] = useState(() => atlas.current.plan);
  const [panel, setPanel] = useState('');
  const [filter, setExpansions] = useState(() => atlas.current.filter ?? []);
  const [world] = useState(() => atlas.current.world ??= {});
  const close = () => setPanel('');
  const choose = useCallback((zone, instance) => {
    const next = zone ? { zone, instance } : null;
    atlas.current.plan = next;
    setPlan(next);
    close();
  }, [atlas]);
  const back = useCallback(() => choose(null), [choose]);
  const setFilter = next => {
    if (plan && next.length && !next.includes(Number(plan.zone.expansion))) {
      atlas.current.plan = null;
      setPlan(null);
    }
    atlas.current.filter = next;
    setExpansions(next);
  };
  useEffect(() => {
    const dismiss = event => {
      if (!event.target.closest?.('[data-atlas-popover]')) {
        close();
      }
    };
    const keys = event => {
      if (event.defaultPrevented || document.querySelector('[role="dialog"]')) {
        return;
      }
      if (event.key === 'Escape') {
        if (panel) {
          close();
        } else if (plan) {
          back();
        }
      } else if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !event.target.isContentEditable && !event.target.matches?.('input, select, textarea')) {
        event.preventDefault();
        document.querySelector('.atlas-search input')?.focus();
      }
    };
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', keys);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', keys);
    };
  }, [panel, plan, back]);

  const ui = { panel, setPanel, choose, close };
  return <main className={`game-atlas${plan ? ' in-zone' : ''}`} aria-label="Game Editor">
    {plan ? <ZoneMap {...props} {...ui} key={zoneKey(plan.zone)} plan={plan} back={back} filter={filter} feedback={feedback} /> :
      <World {...props} {...ui} zones={zones} memory={world} filter={filter} />}
    <IndexBar {...props} {...ui} filter={filter} setFilter={setFilter} busy={feedback.pending} />
  </main>;
}
