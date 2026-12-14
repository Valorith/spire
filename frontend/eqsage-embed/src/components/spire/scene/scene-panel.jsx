import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Alert, Button, CircularProgress, IconButton } from '@mui/material';
import Undo from '@mui/icons-material/Undo';
import Redo from '@mui/icons-material/Redo';
import { isEditingText } from '../../../viewer/common/shortcuts';
import { gameController } from '../../../viewer/controllers/GameController';
import { useDiscardGuard } from '../provider';
import { useDraftFrame } from './draft-actor';

// Keep the map visible and navigable behind a compact editor. Own left
// clicks for its lifetime so placement can't also edit an underlying actor.
export function ScenePanel(props) {
  useDiscardGuard(props.title, props.dirty, props.busy);
  return <ScenePanelFrame {...props} />;
}

export function ScenePanelFrame({ title, icon: Icon, detail, children, error, busy, dirty, disabled, closeUp,
  loadingModel,
  onClose, onSave, saveText = 'Save', closeText, onPoint, actions, history, draggable = false }) {
  const { canvas, ZoneController: zone } = gameController;
  const picking = !!onPoint;
  const frame = useDraftFrame(closeUp);
  const pickState = useRef();
  pickState.current = { onPoint, busy, draggable };
  // Dock beside or below a compact viewport. Keep the preview and its
  // ground target in the part of the canvas the user can actually see.
  useLayoutEffect(() => {
    const controller = gameController.CameraController;
    const restore = controller.captureToolView();
    const dock = open => {
      const { clientWidth, clientHeight } = canvas;
      canvas.classList.toggle('sage-tool-open', open);
      return gameController.canvas === canvas && (canvas.clientHeight !== clientHeight ||
        canvas.clientWidth !== clientWidth);
    };
    const resized = dock(true);
    if (resized) {
      gameController.resize();
    }
    if (frame) {
      controller.restoreNearPlane();
      frame();
    }
    return () => {
      const resize = dock(false);
      if (frame || resized || resize) {
        restore(!!frame);
      }
      if (resize) {
        gameController.resize();
      }
    };
  }, [canvas, frame]);
  // Picking can start and stop within the same panel. Hide the third-person
  // player without resetting the camera or changing the canvas size.
  useLayoutEffect(() => {
    const avatar = gameController.CameraController.play?.avatar?.root;
    if ((!frame && !picking) || !avatar?.isEnabled(false)) {
      return;
    }
    avatar.setEnabled(false);
    return () => {
      if (!avatar.isDisposed()) {
        avatar.setEnabled(true);
      }
    };
  }, [frame, picking]);
  useLayoutEffect(() => {
    zone.pickingRaycast = true;
    canvas.classList.toggle('sage-pick-point', picking);
    return () => {
      zone.pickingRaycast = false;
      canvas.classList.remove('sage-pick-point');
    };
  }, [zone, canvas, picking]);
  useEffect(() => {
    const key = event => {
      if (history && (event.metaKey || event.ctrlKey) && !event.altKey && !isEditingText(event) &&
          !document.querySelector('[role=listbox],[role=menu],[role=dialog]')) {
        const key = event.key.toLowerCase();
        if (key === 'y' || key === 'z') {
          event.preventDefault();
          event.stopPropagation();
          if (!busy) {
            (key === 'y' || event.shiftKey ? history.redo : history.undo)?.();
          }
        }
        return;
      }
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[role=listbox],[role=menu],[role=dialog]')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (!busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose, history, busy]);
  useEffect(() => {
    let drag = null;
    let frame;
    const point = event => {
      const { onPoint, busy } = pickState.current;
      if (!busy && onPoint) {
        const hit = zone.pickZoneSurface(event, { objects: true });
        if (hit?.getNormal(true, false)?.y >= 0.5) {
          if (drag) {
            onPoint(hit.pickedPoint, drag.token);
          } else {
            onPoint(hit.pickedPoint);
          }
        }
      }
    };
    const pick = event => {
      if (event.button !== 0 || !event.isPrimary) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      canvas.focus({ preventScroll: true });
      if (pickState.current.draggable && !pickState.current.busy) {
        canvas.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, token: Symbol() };
      }
      point(event);
    };
    const move = event => {
      if (drag?.id !== event.pointerId) {
        return;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => point(event));
    };
    const finish = event => {
      if (drag?.id !== event.pointerId) {
        return;
      }
      cancelAnimationFrame(frame);
      if (event.type === 'pointerup') {
        point(event);
      }
      drag = null;
    };
    canvas.addEventListener('pointerdown', pick, true);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('lostpointercapture', finish);
    return () => {
      cancelAnimationFrame(frame);
      if (drag && canvas.hasPointerCapture(drag.id)) {
        canvas.releasePointerCapture(drag.id);
      }
      canvas.removeEventListener('pointerdown', pick, true);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', finish);
      canvas.removeEventListener('lostpointercapture', finish);
    };
  }, [zone, canvas]);
  return <aside className="sage-tool" aria-label={title}>
    <header>
      {loadingModel ? <CircularProgress aria-label="Loading model" color="inherit" size={20} /> : <Icon />}
      <span>{title}</span>{detail && <small>{detail}</small>}
      {history && <div className="scene-history">
        <IconButton aria-label="Undo change" title="Undo change (Ctrl+Z)" disabled={busy || !history.undo}
          onClick={history.undo} size="small"><Undo /></IconButton>
        <IconButton aria-label="Redo change" title="Redo change (Ctrl+Shift+Z)" disabled={busy || !history.redo}
          onClick={history.redo} size="small"><Redo /></IconButton>
      </div>}
    </header>
    <div className="scene-body">
      {children}
      {error && <Alert severity="warning">{error}</Alert>}
    </div>
    <div className="scene-actions">
      {actions}
      <Button disabled={busy} onClick={onClose}>{closeText ?? (onSave ? 'Cancel' : 'Close')}</Button>
      {onSave && <Button variant="contained" disabled={busy || disabled || !dirty} onClick={onSave}>
        {saveText}
      </Button>}
    </div>
  </aside>;
}
