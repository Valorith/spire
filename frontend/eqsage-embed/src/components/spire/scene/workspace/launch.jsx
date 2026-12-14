import React from 'react';
import { IconButton } from '@mui/material';
import OpenWith from '@mui/icons-material/OpenWith';
import { gameController } from '../../../../viewer/controllers/GameController';

export function openWorkspace(action, details = {}) {
  gameController.canvas.dispatchEvent(new CustomEvent('sage-quick-tool', { detail: { action, ...details } }));
}

export function TransformButton({ kind, row, disabled, close }) {
  const name = 'Transform in scene';
  return <IconButton title={name + ' (Shift+click)'} aria-label={name} disabled={disabled || !row?.id}
    onClick={() => {
      close?.();
      openWorkspace('layout', { refs: [{ kind, row, id: row.id }] });
    }}><OpenWith /></IconButton>;
}
