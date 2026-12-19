import React, { useState } from 'react';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import MyLocationOutlined from '@mui/icons-material/MyLocationOutlined';
import PeopleAltOutlined from '@mui/icons-material/PeopleAltOutlined';
import { canSummonPlayer, liveActorName } from './live-actions';

const narrow = () => window.matchMedia('(max-width: 850px)').matches;

export function LiveClients({ clients, selected, canSummon, pending, onClient }) {
  const [open, setOpen] = useState(() => !narrow());
  const [search, setSearch] = useState('');
  const searchable = clients.length > 8;
  const term = searchable ? search.trim().toLowerCase() : '';
  const rows = term ? clients.filter(a => a.name.toLowerCase().includes(term)) : clients;
  function choose(actor, summon = false) {
    if (narrow()) setOpen(false);
    onClient(actor, summon);
  }

  return <section className="sage-leather sage-live-clients" aria-label="Client list"
    onKeyDown={e => {
      if (e.defaultPrevented || e.key !== 'Escape' || !open) return;
      e.preventDefault();
      if (term) setSearch('');
      else setOpen(false);
    }}>
    <button type="button" className="live-clients-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <PeopleAltOutlined /> Clients <span>{clients.length}</span>
      {open ? <ExpandLess /> : <ExpandMore />}
    </button>
    {open && <>
      {searchable && <input type="search" placeholder="Find player" aria-label="Find player" value={search}
        onChange={e => setSearch(e.target.value)} />}
      <ul>
        {rows.map(actor => {
          const name = liveActorName(actor);
          return <li key={actor.id} className={selected === actor ? 'selected' : ''}>
            <button type="button" className="live-client" aria-label={`Go to ${name}`} title={`Go to ${name}`}
              onClick={() => choose(actor)}>
              {actor.level > 0 && <span>{actor.level}</span>}
              <b>{name}</b>
              <MyLocationOutlined />
            </button>
            {canSummon && canSummonPlayer(actor) && <button type="button" className="live-summon" disabled={pending}
              aria-label={`Summon ${name}`} onClick={() => choose(actor, true)}>Summon</button>}
          </li>;
        })}
        {!rows.length && <li className="no-clients">No matches</li>}
      </ul>
    </>}
  </section>;
}
