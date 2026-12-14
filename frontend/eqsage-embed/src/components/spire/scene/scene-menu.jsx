import React, { useState } from 'react';
import { ListSubheader, Menu, MenuItem } from '@mui/material';
import AddLocationAlt from '@mui/icons-material/AddLocationAlt';
import AccessibilityNew from '@mui/icons-material/AccessibilityNew';
import PersonAddAlt from '@mui/icons-material/PersonAddAlt';
import Person from '@mui/icons-material/Person';
import Groups from '@mui/icons-material/Groups';
import ContentCopy from '@mui/icons-material/ContentCopy';
import OpenWith from '@mui/icons-material/OpenWith';
import Transform from '@mui/icons-material/Transform';
import AutoAwesome from '@mui/icons-material/AutoAwesome';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import Settings from '@mui/icons-material/Settings';
import NearMe from '@mui/icons-material/NearMe';
import ViewInAr from '@mui/icons-material/ViewInAr';
import Tune from '@mui/icons-material/Tune';
import FormatListBulleted from '@mui/icons-material/FormatListBulleted';
import FaceRetouchingNatural from '@mui/icons-material/FaceRetouchingNatural';
import Radar from '@mui/icons-material/Radar';
import CropFree from '@mui/icons-material/CropFree';
import ArrowBack from '@mui/icons-material/ArrowBack';
import ChevronRight from '@mui/icons-material/ChevronRight';
import Route from '@mui/icons-material/Route';
import Storefront from '@mui/icons-material/Storefront';
import DoorFront from '@mui/icons-material/DoorFront';
import SellOutlined from '@mui/icons-material/SellOutlined';
import AddBoxOutlined from '@mui/icons-material/AddBoxOutlined';

export const sceneName = npc => npc?.name?.replace(/^#+/, '').replace(/_/g, ' ').replace(/\d+$/, '').trim() || 'Unknown NPC';
export const isMerchant = npc => npc?.merchant_id > 0 || npc?.class === 41;

export function spawnName(row, npc) {
  if (npc) {
    return sceneName(npc);
  }
  if (!row.spawngroup) {
    return `Missing group #${row.spawngroup_id}`;
  }
  const missing = row.spawnentries?.find(entry => entry?.npc_id);
  return missing ? `Missing NPC #${missing.npc_id}` : `Empty spawn #${row.id}`;
}

export function SceneMenu({ anchor, row, npc, playing, canPlay, choose, close }) {
  const variants = row?.spawnentries?.filter(e => e?.npc_type).length > 1;
  const [details, setDetails] = useState(false);
  const unassigned = row && !npc;
  const hasGroup = npc || row?.spawngroup;
  const actions = details || unassigned ? [
    details && ['back', ArrowBack, 'Back'],
    hasGroup && (unassigned && !row.spawnentries?.length
      ? ['assign', PersonAddAlt, 'Assign NPC']
      : ['entries', FormatListBulleted, unassigned ? 'Repair entries' : 'Spawn entries']),
    unassigned && ['move', OpenWith, 'Move & turn'],
    ['spawn', Tune, 'Spawn rules'],
    hasGroup && ['group', Groups, 'Edit group'],
    hasGroup && ['roam', CropFree, 'Roam area'],
    !playing && ['inspect', Settings, 'Spawn editor'],
  ] : row ? [
    variants && ['groupPreview', Groups, 'Preview spawn'],
    ['npc', Person, 'Edit NPC'],
    ['appearance', FaceRetouchingNatural, 'Appearance'],
    ['ranges', Radar, 'Aggro & assist'],
    ['patrol', Route, 'Patrol'],
    ['loot', SellOutlined, 'Loot'],
    isMerchant(npc) && ['merchant', Storefront, 'Merchant stock'],
    ['layout', Transform, 'Transform', 'T'],
    ['move', OpenWith, 'Move & turn'],
    ['duplicate', ContentCopy, 'Duplicate', 'Ctrl D'],
    ['settings', Tune, 'Spawn settings', <ChevronRight />],
  ] : [
    ['library', AddBoxOutlined, 'Browse models', 'Insert'],
    ['create', PersonAddAlt, 'Place NPC'],
    ['door', DoorFront, 'Door'],
    ['groundSpawn', Inventory2Outlined, 'Ground item'],
    ['object', ViewInAr, 'Object'],
    ['trap', AutoAwesome, 'Trap'],
    ['zonePoint', AddLocationAlt, 'Zone point'],
    anchor.point && canPlay && ['play', AccessibilityNew, 'Play here'],
    anchor.point && ['copy', ContentCopy, 'Copy coordinates'],
  ];
  const title = row ? spawnName(row, npc) : anchor.point ? 'Place here' : 'Place content';
  const { left, top } = anchor;
  const side = left + 335 < window.innerWidth || left < window.innerWidth / 2;
  const gap = row ? 44 : 16;
  const activate = key => {
    if (key === 'settings' || key === 'back') {
      setDetails(key === 'settings');
    } else {
      choose(key);
    }
  };
  return <Menu key={String(details)} open onClose={close} anchorReference="anchorPosition"
    anchorPosition={{ left: left + (side ? gap : -gap), top: top - 12 }}
    transformOrigin={{ horizontal: side ? 'left' : 'right', vertical: 'top' }} transitionDuration={105}
    sx={{ zIndex: 200140 }} PaperProps={{ className: 'sage-scene-menu' }}
    MenuListProps={{ 'aria-label': title, subheader   : <ListSubheader disableSticky>
      {row ? <Person /> : <NearMe />}<span>{title}</span>{Number.isFinite(npc?.level) && <small>Lv. {npc.level}</small>}
    </ListSubheader> }}>
    {actions.filter(Boolean).map(([key, Icon, title, shortcut]) =>
      <MenuItem key={key} onClick={() => activate(key)} data-action={key}>
        <Icon /><span>{title}</span>{shortcut && <small>{shortcut}</small>}
      </MenuItem>)}
  </Menu>;
}
