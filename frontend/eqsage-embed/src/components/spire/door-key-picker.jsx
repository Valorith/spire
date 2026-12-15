import React, { useEffect, useLayoutEffect, useState } from 'react';
import {
  Alert, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, IconButton, Stack, TextField,
} from '@mui/material';
import VpnKeyIcon from '@mui/icons-material/VpnKey';
import CloseIcon from '@mui/icons-material/Close';
import LockOpenIcon from '@mui/icons-material/LockOpen';
import { gameController } from '../../viewer/controllers/GameController';
import { useMainContext } from '../main/context';
import { useZoneContext } from '../zone/zone-context';
import { EntitySearch } from './entity-search';
import { useItemTooltip } from './item-tooltip';
import { doorEdits, patchDoor } from './door-edits';
import { RecordConflict } from './record-edit';
import { DoorToolsButton, TransformButton } from './scene/workspace/launch';
import superFancyBg from '../images/super_fancy_bg.png';

const fields = ['keyitem', 'nokeyring', 'lockpick'];

function KeyIcon({ item }) {
  return <span className="sage-key-slot" aria-hidden="true">
    {!item ? <LockOpenIcon /> : item.icon ? <span className={`item-${item.icon}`} /> : <VpnKeyIcon />}
  </span>;
}

function DoorKeyDialog({ door, node, session, close, replacement }) {
  const { Spire } = useMainContext();
  const { setDoors, trackEdit } = useZoneContext();
  const tooltip = useItemTooltip();
  const edits = doorEdits(node);
  const [original] = useState(() => edits.draft(door));
  const [item, setItem] = useState(replacement ?? (original.keyitem ? { id: original.keyitem } : null));
  const [noRing, setNoRing] = useState(!!original.nokeyring);
  const [skill, setSkill] = useState(String(original.lockpick ?? 0));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const valid = /^\d+$/.test(skill) && Number(skill) <= 32767;
  const next = { keyitem: item?.id ?? 0, nokeyring: Number(noRing), lockpick: Number(skill) };
  const changes = Object.fromEntries(fields.filter(k => next[k] !== (original[k] ?? 0)).map(k => [k, next[k]]));

  useLayoutEffect(() => {
    gameController.CameraController.releaseInput();
    return session?.pause();
  }, [session]);

  useEffect(() => {
    const id = original.keyitem;
    if (!id || replacement) {
      return;
    }
    let current = true;
    const api = new Spire.SpireApiTypes.ItemApi(...Spire.SpireApi.cfg());
    const resolve = (record) => {
      if (current) {
        setItem(prev => prev?.id === id && !prev.name ? record : prev);
      }
    };
    api.getItemsBulk({ body: { ids: [id] } })
      .then(({ data }) => resolve(data.find(row => row.id === id) ?? { id, name: 'Missing item', missing: true }))
      .catch(() => resolve({ id, name: 'Item unavailable' }));
    return () => {
      current = false;
    };
  }, [original, Spire, replacement]);

  const save = async () => {
    if (saving || !valid || !Object.keys(changes).length || node.isDisposed()) {
      return;
    }
    setSaving(true);
    setError('');
    const api = new Spire.SpireApiTypes.DoorApi(...Spire.SpireApi.cfg());
    try {
      await trackEdit(edits.save(door, changes, () => patchDoor(Spire, api, original, changes, fields), draft => {
        if (node !== gameController.ZoneController.doorNode || node.isDisposed()) {
          return;
        }
        const mesh = node.getChildren().find(child => child.dataReference?.id === door.id);
        // Never reapply the saved placement to an open or moving door.
        if (mesh) {
          for (const field of fields) {
            mesh.dataReference[field] = draft[field];
          }
        }
        setDoors(rows => [...rows]);
      }));
      close();
    } catch (err) {
      setSaving(false);
      setError(err instanceof RecordConflict
        ? 'Door changed on the server. Reload the zone before editing.' : 'Could not save door key.');
    }
  };

  return (
    <Dialog open aria-labelledby="sage-key-title" onClose={saving ? undefined : close} sx={{ zIndex: 200150 }}
      PaperProps={{ className: 'sage-key-panel', style: { backgroundImage: `url(${superFancyBg})` } }}>
      <DialogTitle id="sage-key-title">Door #{door.doorid} · {door.name}</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5}>
          <div className="sage-key-current" data-sage-item-row>
            <div className="sage-item-preview" {...tooltip(item, { focusable: true })}>
              <KeyIcon item={item} />
              <div>{item ? item.name || 'Loading…' : 'No key required'}
                {item && <small>#{item.id}</small>}</div>
            </div>
            {item && <IconButton aria-label="Remove key" title="Remove key" disabled={saving}
              onClick={() => {
                setItem(null);
                setNoRing(false);
              }}><CloseIcon /></IconButton>}
          </div>
          <EntitySearch kind="Item" label={item ? 'Replace key by name or ID' : 'Find key by name or ID'}
            selected={null} onSelect={setItem} disabled={saving} disablePortal={false}
            componentsProps={{ popper: { sx: { zIndex: 200160 } },
              paper : { className: 'sage-key-options' } }}
            renderOption={(props, row) => <li {...props} key={row.id}>
              <KeyIcon item={row} />{row.name}<small>#{row.id}</small>
            </li>} />
          <div className="sage-key-settings">
            <TextField label="Lockpick skill" type="number" size="small" disabled={saving}
              value={skill} error={!valid} onChange={event => setSkill(event.target.value)}
              inputProps={{ min: 0, max: 32767, step: 1 }} />
            <FormControlLabel label="No Key Ring" control={<Checkbox checked={noRing}
              disabled={saving || (!item && !noRing)} onChange={(_, value) => setNoRing(value)} />} />
          </div>
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <DoorToolsButton row={door} close={close} disabled={saving || !valid || !!Object.keys(changes).length} />
        <TransformButton kind="door" row={door} close={close} disabled={saving || !valid || !!Object.keys(changes).length} />
        <Button disabled={saving} onClick={close}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={saving || !valid || !Object.keys(changes).length}>
          Save door
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function DoorKeyPicker({ session }) {
  const { doors } = useZoneContext();
  const [request, setRequest] = useState(null);
  const id = request?.id ?? request;
  const node = gameController.ZoneController.doorNode;
  useEffect(() => {
    const canvas = gameController.canvas;
    const show = event => setRequest(event.detail);
    canvas?.addEventListener('sage-door-key', show);
    return () => canvas?.removeEventListener('sage-door-key', show);
  }, [node]);
  const door = id !== null && doors.find(row => row.id === id);
  return door && node ? <DoorKeyDialog key={id} door={door} node={node}
    replacement={request?.item} session={session} close={() => setRequest(null)} /> : null;
}
