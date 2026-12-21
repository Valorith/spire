import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import ChevronRight from '@mui/icons-material/ChevronRight';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import MyLocationOutlined from '@mui/icons-material/MyLocationOutlined';
import PeopleAltOutlined from '@mui/icons-material/PeopleAltOutlined';
import { anchorPlayerPanel, liveActorName } from './live-actions';

const narrow = () => window.matchMedia('(max-width: 850px)').matches;

export function LiveClients({ clients, selected, onClient, playerButton, header, onOpen }) {
  const playing = !!playerButton;
  const [open, setOpen] = useState(() => !playing && !narrow());
  const [search, setSearch] = useState('');
  const menu = useRef(null);
  const focused = useRef(null);
  const listId = useId();
  const searchable = clients.length > 8;
  const term = searchable ? search.trim().toLowerCase() : '';
  const rows = open && term ? clients.filter(a => liveActorName(a).toLowerCase().includes(term)) : clients;

  useLayoutEffect(() => {
    if (!open || !playerButton) return;
    const position = anchorPlayerPanel(menu.current, header.current, playerButton.current);
    const dismiss = e => {
      if (!playerButton.current?.contains(e.target) && !menu.current?.contains(e.target)) setOpen(false);
    };
    window.addEventListener('pointerdown', dismiss, true);
    window.addEventListener('focusin', dismiss, true);
    return () => {
      position();
      window.removeEventListener('pointerdown', dismiss, true);
      window.removeEventListener('focusin', dismiss, true);
    };
  }, [open, playerButton, header]);

  // A player can leave while focused, and shrinking to eight players also
  // removes the search box. Don't let the next keystroke fall through to Play.
  useLayoutEffect(() => {
    const last = focused.current;
    if (!open || !playing || !last || last.node.isConnected || document.activeElement !== document.body) return;
    const buttons = menu.current.querySelectorAll('.live-client');
    (buttons[Math.min(last.index, buttons.length - 1)] ?? playerButton.current)?.focus();
  }, [open, playing, clients, playerButton]);

  function keyDown(e) {
    if (e.defaultPrevented || e.nativeEvent.isComposing || !open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (term) setSearch('');
      else {
        setOpen(false);
        playerButton?.current?.focus({ preventScroll: true });
      }
    } else if (playing && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const items = Array.from(menu.current.querySelectorAll('input, .live-client'));
      const index = items.indexOf(e.target);
      const next = e.key === 'ArrowDown' ? index + 1 : index > 0 ? index - 1 : items.length - 1;
      (items[next] ?? items[0])?.focus();
    }
  }

  const list = open && <>
    {searchable && <input type="search" placeholder="Find player" aria-label="Find player" value={search}
      onChange={e => setSearch(e.target.value)} />}
    <ul>
      {rows.map(actor => {
        const name = liveActorName(actor);
        const label = playing ? name : `Go to ${name}`;
        return <li key={`${actor.id}/${actor.token}`} className={selected === actor ? 'selected' : ''}>
          <button type="button" className="live-client" aria-label={label} title={label} onClick={() => {
            if (playing || narrow()) setOpen(false);
            onClient(actor);
          }}>
            {actor.level > 0 && <span>{actor.level}</span>}
            <b>{name}</b>
            {playing ? <ChevronRight /> : <MyLocationOutlined />}
          </button>
        </li>;
      })}
      {!rows.length && <li className="no-clients">{clients.length ? 'No matches' : 'No players in this zone'}</li>}
    </ul>
  </>;

  if (playing) return <div className="live-player-menu" onKeyDown={keyDown}>
    <button ref={playerButton} type="button" className="live-clients-toggle" aria-label="Zone players"
      title={`Zone players (${clients.length})`} aria-expanded={open} aria-controls={open ? listId : undefined}
      onClick={() => {
        if (!open) {
          onOpen();
          focused.current = null;
          setSearch('');
        }
        setOpen(!open);
      }}>
      <PeopleAltOutlined /><span>{clients.length}</span>
    </button>
    {open && <section ref={menu} id={listId} className="sage-leather sage-live-clients player-popup"
      aria-label="Zone players" onFocus={e => {
        const row = e.target.closest('li');
        focused.current = { node: e.target, index: row ? Array.from(row.parentNode.children).indexOf(row) : 0 };
      }}>{list}</section>}
  </div>;

  return <section className="sage-leather sage-live-clients" aria-label="Client list" onKeyDown={keyDown}>
    <button type="button" className="live-clients-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <PeopleAltOutlined /> Clients <span>{clients.length}</span>
      {open ? <ExpandLess /> : <ExpandMore />}
    </button>
    {list}
  </section>;
}
