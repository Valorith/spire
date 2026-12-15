import React from 'react';
import { IconButton } from '@mui/material';
import OpenWith from '@mui/icons-material/OpenWith';
import Link from '@mui/icons-material/Link';
import { gameController } from '../../../../viewer/controllers/GameController';

export function openWorkspace(action, details = {}) {
  gameController.canvas.dispatchEvent(new CustomEvent('sage-quick-tool', { detail: { action, ...details } }));
}

export function DoorToolsButton({ row, disabled, close }) {
  return <IconButton aria-label="Door behavior" title="Door behavior" disabled={disabled || !row?.id}
    onClick={() => {
      close?.();
      openWorkspace('doorBehavior', { id: row.id });
    }}><Link /></IconButton>;
}

export function TransformButton({ kind, row, disabled, close }) {
  const name = 'Transform in scene';
  return <IconButton title={name + ' (Shift+click)'} aria-label={name} disabled={disabled || !row?.id}
    onClick={() => {
      close?.();
      openWorkspace('layout', { refs: [{ kind, row, id: row.id }] });
    }}><OpenWith /></IconButton>;
}
