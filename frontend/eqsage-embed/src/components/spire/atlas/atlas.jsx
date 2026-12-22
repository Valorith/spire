import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Close from '@mui/icons-material/Close';
import WarningAmber from '@mui/icons-material/WarningAmber';
import { IndexBar } from './index-bar';
import { WorldMap } from './world-map';
import { ZoneMap } from './zone-map';
import { Players } from './players';
import { useAtlasLive } from './atlas-live.js';
import { activeZones, zoneKey } from './world.js';
import { ZoneActivityContext } from '../zone-activity.js';
import { useLiveFeedback } from '../live-feedback';
import { prewarmTextures } from './bundled-terrain.js';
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

function ClientBanner({ status, onGrant, onDirectory, onDismiss }) {
  if (!status || status.state === 'ready') {
    return null;
  }
  const isPermission = status.state === 'permission';
  const isUnavailable = status.state === 'unavailable';
  const title = isPermission
    ? 'EQ client permission needed'
    : isUnavailable
      ? 'EQ client linking unavailable'
      : 'EQ client not linked';
  const detail = isPermission
    ? `Browser access to ${status.name || 'your EverQuest folder'} expired. Grant permission to enable 3D editing, Play mode, and local zone/map files.`
    : isUnavailable
      ? 'Use a supported browser over HTTPS or localhost to link your EverQuest folder for 3D editing and Play mode.'
      : 'Link your local EverQuest folder to enable 3D editing, Play mode, and custom local zone/map files.';

  return <section className={`atlas-chrome atlas-client-banner is-${status.state}`}
    role="status" aria-label={title}>
    <WarningAmber className="atlas-client-banner-icon" aria-hidden="true" />
    <div className="atlas-client-banner-copy">
      <strong>{title}</strong>
      <span>{detail}</span>
    </div>
    <div className="atlas-client-banner-actions">
      {isPermission && <button type="button" className="atlas-action" disabled={!!status.granting} onClick={() => void onGrant?.()}>
        {status.granting ? 'Granting…' : 'Grant Access'}
      </button>}
      {isPermission && <button type="button" disabled={!!status.granting} onClick={onDirectory}>
        Choose Folder
      </button>}
      {!isPermission && !isUnavailable && <button type="button" className="atlas-action" onClick={onDirectory}>
        Select EQ Folder
      </button>}
      {isUnavailable && <button type="button" onClick={onDirectory}>
        Learn More
      </button>}
      <button type="button" className="atlas-client-banner-close" aria-label="Dismiss EQ client notice" onClick={onDismiss}>
        <Close fontSize="small" />
      </button>
    </div>
  </section>;
}

export function Atlas(props) {
  const { atlas, zones, root, clientStatus, grantClientAccess, directory } = props;
  const feedback = useLiveFeedback();
  const [plan, setPlan] = useState(() => atlas.current.plan);
  const [panel, setPanel] = useState('');
  const [filter, setExpansions] = useState(() => atlas.current.filter ?? []);
  const [world] = useState(() => atlas.current.world ??= {});
  useEffect(() => { prewarmTextures(!!root); }, [root]);
  const status = clientStatus ?? { state: root ? 'ready' : 'unlinked', name: root?.name || '' };
  const [dismissedState, setDismissedState] = useState(() => atlas.current.clientBannerDismissed ?? null);
  useEffect(() => {
    if (status.state === 'ready' && dismissedState !== null) {
      atlas.current.clientBannerDismissed = null;
      setDismissedState(null);
    }
  }, [atlas, status.state, dismissedState]);
  const dismissBanner = () => {
    atlas.current.clientBannerDismissed = status.state;
    setDismissedState(status.state);
  };
  const showBanner = status.state !== 'ready' && dismissedState !== status.state;
  const close = () => setPanel('');
  const choose = useCallback((zone, instance) => {
    const open = atlas.current.plan;
    // Picking the zone already on screen keeps its view and Live feed.
    const next = !zone ? null : open && instance == null && zoneKey(open.zone) === zoneKey(zone) ? open : { zone, instance };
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
    <IndexBar {...props} {...ui} clientStatus={status} grantClientAccess={grantClientAccess} filter={filter} setFilter={setFilter} busy={feedback.pending} />
    {showBanner && <ClientBanner status={status} onGrant={grantClientAccess} onDirectory={directory} onDismiss={dismissBanner} />}
  </main>;
}
