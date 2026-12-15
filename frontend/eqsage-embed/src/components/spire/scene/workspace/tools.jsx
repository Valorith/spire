import React, { useEffect } from 'react';
import { Menu, MenuItem } from '@mui/material';
import HighlightAlt from '@mui/icons-material/HighlightAlt';
import History from '@mui/icons-material/History';
import Colorize from '@mui/icons-material/Colorize';
import Layers from '@mui/icons-material/Layers';
import BookmarkBorder from '@mui/icons-material/BookmarkBorder';
import WidgetsOutlined from '@mui/icons-material/WidgetsOutlined';
import ScienceOutlined from '@mui/icons-material/ScienceOutlined';
import FactCheckOutlined from '@mui/icons-material/FactCheckOutlined';
import { gameController } from '../../../../viewer/controllers/GameController';
import { useZoneContext } from '../../../zone/zone-context';
import { collectTargets, listenForSelection } from './selection';

export function ToolsMenu({ anchor, open, close, session }) {
  const options = [
    ['select', HighlightAlt, 'Select in scene', 'Shift + drag'],
    ['sample', Colorize, 'Sample from scene'],
    ['templates', WidgetsOutlined, 'Templates'],
    ['layers', Layers, 'Scene layers'],
    ['bookmarks', BookmarkBorder, 'Bookmarks'],
    ['simulation', ScienceOutlined, session ? 'Play tests' : 'Spawn preview'],
    ['checks', FactCheckOutlined, 'Scene checks'],
    ['history', History, 'Edit history', 'Ctrl Z'],
  ];
  return <Menu open anchorReference="anchorPosition" anchorPosition={{ left: anchor.left, top: anchor.top }}
    transitionDuration={110} onClose={close} sx={{ zIndex: 200140 }} PaperProps={{ className: 'sage-scene-menu' }}
    MenuListProps={{ 'aria-label': 'Scene tools' }}>
    {options.map(([key, Icon, text, chord]) =>
      <MenuItem key={key} onClick={() => open(key)}><Icon /><span>{text}</span>{chord && <small>{chord}</small>}</MenuItem>)}
  </Menu>;
}

export function SelectInScene({ select, locations, close }) {
  const { spawns, doors } = useZoneContext();
  useEffect(() => {
    const zone = gameController.ZoneController;
    zone.pickingRaycast = true;
    const cleanup = listenForSelection(() => collectTargets(spawns, doors, locations), select, false);
    const cancel = e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    };
    window.addEventListener('keydown', cancel, true);
    return () => {
      cleanup();
      zone.pickingRaycast = false;
      window.removeEventListener('keydown', cancel, true);
    };
  }, [select, locations, close, doors, spawns]);
  return <div className="scene-library" data-active="true">
    <button className="asset-cancel" type="button" onClick={close}>Cancel selection</button>
  </div>;
}
