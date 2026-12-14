import React from 'react';
import { Menu, MenuItem } from '@mui/material';
import CheckIcon from '@mui/icons-material/Check';
import { spawnPreviewEntry, spawnWeightLabel } from '../../../../viewer/helpers/spawnPlacement';

export function SpawnGroupMenu({ anchor, row, currentId, onChoose, onClose }) {
  const entries = row.spawnentries.filter(Boolean);
  const current = spawnPreviewEntry(entries, currentId);
  const above = anchor.top > Math.min(380, entries.length * 44 + 16) + 42;
  return (
    <Menu open onClose={onClose} anchorReference="anchorPosition"
      anchorPosition={{ left: anchor.left - 16, top: anchor.top + (above ? -18 : 18) }}
      transformOrigin={{ vertical: above ? 'bottom' : 'top', horizontal: 'left' }}
      sx={{ zIndex: 200150 }}
      PaperProps={{ className: 'sage-spawn-group' }}
      MenuListProps={{ 'aria-label': `Spawn group #${row.spawngroup_id}` }}>
      {entries.map(entry => {
        const npc = entry.npc_type;
        const name = npc?.name?.replace(/^#+/, '').replace(/_/g, ' ') || `NPC #${entry.npc_id}`;
        const selected = entry === current;
        return (
          <MenuItem key={entry.npc_id} role="menuitemradio" aria-checked={selected}
            selected={selected} disabled={!npc} onClick={() => {
              onClose();
              if (!selected) {
                onChoose(row, entry.npc_id);
              }
            }}>
            {selected && <CheckIcon />}
            <span>{name}</span>
            <span>{Number.isFinite(npc?.level) ? `Lv. ${npc.level}` : ''}</span>
            <span>{spawnWeightLabel(entry, entries)}</span>
          </MenuItem>
        );
      })}
    </Menu>
  );
}
