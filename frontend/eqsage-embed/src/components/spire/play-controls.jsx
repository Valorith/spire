import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Dialog } from '@mui/material';
import { EditorName, SpireHome } from './editor-brand';
import PlayArrow from '@mui/icons-material/PlayArrow';
import AccessibilityNew from '@mui/icons-material/AccessibilityNew';
import Replay from '@mui/icons-material/Replay';
import DirectionsRun from '@mui/icons-material/DirectionsRun';
import Restore from '@mui/icons-material/Restore';
import Stop from '@mui/icons-material/Stop';
import SwitchCamera from '@mui/icons-material/SwitchCamera';
import Search from '@mui/icons-material/Search';
import Construction from '@mui/icons-material/Construction';
import Layers from '@mui/icons-material/Layers';
import { useView } from './scene/workspace/visibility';
import { filtered } from '../../viewer/helpers/sceneVisibility';
import ArrowDropDown from '@mui/icons-material/ArrowDropDown';
import Menu from '@mui/icons-material/Menu';
import Add from '@mui/icons-material/Add';
import { makePlayAvatar } from '../../viewer/helpers/playAvatar';
import { PlaySession } from '../../viewer/controllers/PlaySession';
import { eqtoBabylonVector } from '../../viewer/util/vector';
import { doorEdits } from './door-edits';

function startPlay(onChange, drop, preview) {
  const controller = window.gameController.CameraController;
  const { safe_x, safe_y, safe_z } = controller.state.zoneInfo ?? {};
  const safe = eqtoBabylonVector(...[safe_x, safe_y, safe_z].map(Number));
  const session = PlaySession.start(controller, safe, () => onChange(null), drop, preview);
  if (session) {
    onChange(session);
  }
  return session;
}

// The toolbar, player drop and terrain menu all build the same collision
// cache. Wait only when the scene still has provisional doors or water.
export function usePlayStart(onChange, generation) {
  const pending = useRef(null);
  const [waiting, setWaiting] = useState(false);
  useLayoutEffect(() => () => pending.current?.(), [generation]);
  const start = (drop, preview, onStarted) => {
    const { CameraController: camera, ZoneController: zone } = window.gameController;
    if (pending.current || !zone.zoneLoaded || zone.loadGeneration !== generation) {
      return false;
    }
    const edits = zone.doorNode && doorEdits(zone.doorNode);
    const regions = zone.ensureRegions();
    const launch = () => {
      const session = startPlay(onChange, drop, preview);
      if (session) onStarted?.(session);
      return !!session;
    };
    if (!regions && !edits?.saving) {
      return launch();
    }

    camera.releaseInput();
    preview?.root.setEnabled(false);
    setWaiting(true);
    const cancel = () => {
      if (pending.current !== cancel) {
        return;
      }
      pending.current = null;
      preview?.dispose();
      setWaiting(false);
    };
    pending.current = cancel;
    Promise.all([regions, edits?.flush()]).then(() => {
      if (pending.current !== cancel) {
        return;
      }
      if (zone !== window.gameController?.ZoneController || zone.loadGeneration !== generation || !launch()) {
        cancel();
        return;
      }
      pending.current = null;
      setWaiting(false);
    }).catch(() => {
      if (pending.current !== cancel) {
        return;
      }
      cancel();
      camera.gc.openAlert?.('Could not start Play', 'error');
    });
    // Own the drop preview until the new session adopts it or we cancel.
    return true;
  };
  const cancel = () => pending.current?.();
  const dialog = waiting && <Dialog open aria-labelledby="sage-play-start" onClose={cancel}
    disableRestoreFocus sx={{ zIndex: 200150 }} PaperProps={{ className: 'sage-play-start' }}>
    <span className="sage-wait" aria-hidden="true" />
    <span id="sage-play-start">Starting Play</span>
    <Button onClick={cancel} color="inherit">Cancel</Button>
  </Dialog>;
  // Both the toolbar and terrain menu must wait for any door-only retry.
  return { start: generation === null ? null : start, dialog, isStarting: () => !!pending.current };
}

export function SageRibbon({ zone, zoneButton, headerText, navigation, onMenu, onHome, onZone, playing, children }) {
  return <header className={`sage-leather sage-ribbon spire-left-nav${playing ? ' is-playing' : ''}`}>
    <SpireHome goHome={onHome} />
    <button type="button" className="sage-editor-menu" aria-label="Game Editor menu" aria-expanded={navigation}
      onClick={onMenu} title="Game Editor menu">
      <EditorName /><ArrowDropDown className="sage-menu-arrow" /><Menu className="sage-compact-menu" />
    </button>
    <button type="button" className="sage-zone" title={headerText} onClick={onZone}>{zone} ›</button>
    {zoneButton}
    {children}
  </header>;
}

function SceneButtons() {
  const view = useView();
  const open = (action, event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    window.gameController.canvas.dispatchEvent(new CustomEvent('sage-quick-tool', {
      detail: { action, filter: event.shiftKey ? 'favorites' : event.altKey ? 'recent' : 'all', left: rect.left, top: rect.bottom + 18 },
    }));
  };
  return <>
    <button type="button" title="Find in zone (Ctrl+K)" aria-label="Find in zone"
      onClick={event => open('find', event)}><Search /></button>
    <button type="button" title="Scene tools" aria-label="Scene tools" onClick={event => open('tools', event)}>
      <Construction />
    </button>
    {filtered(view) && <button type="button" aria-label="Active layers" title="Active layers"
      onClick={event => open('layers', event)}><Layers style={{ color: '#64e3fa' }} /></button>}
    <button type="button" title="Add to scene (Insert) · Shift for favorites · Alt for recent" aria-label="Add to scene" className="sage-add-entity"
      onClick={event => open('library', event)}><Add />Add</button>
    <button type="button" title="Pick a location first" aria-label="Place content" className="sage-place-menu"
      onClick={event => open('create', event)}><ArrowDropDown /></button>
  </>;
}

export function PlayLauncher({ start, onLive }) {
  const [armed, setArmed] = useState(false);
  const cancel = useRef(null);
  const marker = useRef(null);
  useEffect(() => () => cancel.current?.(), []);

  // A tap arms the next canvas click. A drag places on release. Own the
  // gesture before Babylon sees it so dropping never also selects an actor.
  const arm = (event) => {
    if (event.button !== 0 || event.isPrimary === false) return;
    event.preventDefault();
    if (cancel.current) return cancel.current();
    const button = event.currentTarget;
    const { canvas, ZoneController: zone, CameraController: camera } = window.gameController;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const ghost = makePlayAvatar(zone.scene);
    ghost.root.setEnabled(false);
    const icon = marker.current;
    let frame, pointer = event.pointerId;
    let dragged = false, lastPoint = null, transferred = false;
    if (pointer != null) button.setPointerCapture(pointer);
    setArmed(true);
    const stop = cancel.current = () => {
      listeners.abort();
      cancelAnimationFrame(frame);
      if (pointer != null && button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
      if (!transferred) ghost.dispose();
      icon.hidden = true;
      cancel.current = null;
      setArmed(false);
    };
    const pick = (e) => {
      if (document.elementFromPoint(e.clientX, e.clientY) !== canvas) return null;
      const hit = zone.pickZoneSurface(e, { objects: true, water: true });
      return hit?.getNormal(true, false)?.y >= 0.65 ? hit.pickedPoint : null;
    };
    const preview = (feet) => {
      const distance = feet?.subtract(camera.camera.position).length();
      const showBody = ghost.ready && distance >= 16 && distance < 180;
      ghost.root.setEnabled(showBody);
      if (showBody) ghost.update({ feet, grounded: true }, camera.camera.rotation.y);
      icon.classList.toggle('with-body', showBody);
    };
    ghost.loaded.then(() => {
      if (!listeners.signal.aborted && lastPoint) preview(lastPoint);
    });
    window.addEventListener('pointermove', (e) => {
      if (pointer != null && e.pointerId !== pointer) return;
      if (!dragged && pointer != null && Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 5) return;
      dragged = true;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        lastPoint = pick(e);
        preview(lastPoint);
        icon.hidden = false;
        icon.style.left = e.clientX + 'px';
        icon.style.top = e.clientY + 'px';
        icon.classList.toggle('invalid', !lastPoint);
      });
    }, options);
    window.addEventListener('pointerdown', (e) => {
      if (button.contains(e.target)) return;
      if (e.target !== canvas || e.button !== 0) return stop();
      e.preventDefault();
      e.stopImmediatePropagation();
      pointer = e.pointerId;
      dragged = true;
    }, options);
    window.addEventListener('pointerup', (e) => {
      if (pointer !== e.pointerId) return;
      pointer = null;
      if (!dragged) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const feet = pick(e);
      if (feet) transferred = !!start(feet, ghost);
      stop();
    }, options);
    window.addEventListener('blur', stop, options);
    window.addEventListener('pointercancel', stop, options);
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      stop();
    }, options);
  };

  return <>
    <div className="sage-play-controls">
      <span className="sage-active-mode">Edit</span>
      <button type="button" aria-label="Play" title="Play" onClick={() => start()}><PlayArrow />Play</button>
      {onLive && <button type="button" className="sage-live-launch" onClick={onLive}>Live</button>}
      <button type="button" aria-label="Drop player" title="Drop player" aria-pressed={armed}
        onPointerDown={arm} onClick={(e) => { if (!e.detail) arm(e); }}>
        <AccessibilityNew />
      </button>
      <SceneButtons />
    </div>
    <div hidden ref={marker} className="sage-drop-marker"><AccessibilityNew /></div>
  </>;
}

export function PlayCameraButton({ session, onSwitch }) {
  return <button type="button" aria-label="Switch camera" title="Switch camera" onClick={() => {
    onSwitch?.();
    session.zoom(session.distance >= 3 ? -session.distance : 14);
    session.controller.canvas.focus({ preventScroll: true });
  }}><SwitchCamera /></button>;
}

export function PlayToolbar({ session, ribbon, onLive }) {
  const paused = useSyncExternalStore(session.subscribePause, () => session.paused);
  const [adjusting, setAdjusting] = useState(false);
  const [speed, setSpeed] = useState(session.player.runSpeed);
  const speedButton = useRef();
  const slider = useRef();
  const focusScene = () => session.controller.canvas.focus({ preventScroll: true });
  const changeSpeed = value => {
    session.player.runSpeed = value;
    setSpeed(value);
  };
  useEffect(() => {
    if (!adjusting) return;
    if (paused) {
      setAdjusting(false);
      return;
    }
    const outside = e => {
      if (!slider.current?.contains(e.target) && !speedButton.current?.contains(e.target)) setAdjusting(false);
    };
    const close = e => {
      if (e.key !== 'Escape' && !(e.key === 'Enter' && e.target.type === 'range')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setAdjusting(false);
      session.controller.canvas.focus({ preventScroll: true });
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', close, true);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', close, true);
    };
  }, [adjusting, paused, session]);
  if (paused && !ribbon.navigation) {
    return null;
  }
  return <SageRibbon {...ribbon} playing>
    <div className="sage-play-controls playing">
      <span className="sage-active-mode">Play</span>
      <button type="button" aria-label="Exit Play" onClick={() => session.exit()} title="Exit Play (Esc)"><Stop />Edit</button>
      {onLive && <button type="button" className="sage-live-launch" onClick={onLive}>Live</button>}
      <button type="button" ref={speedButton} className="sage-run-speed" aria-label="Run speed" aria-expanded={adjusting}
        title={'Run speed · ' + speed + '×'} onClick={event => {
          setAdjusting(open => !open);
          if (event.detail || adjusting) focusScene();
        }}>
        <DirectionsRun />{!adjusting && speed !== 1 && <span>{speed}×</span>}
      </button>
      {adjusting && <div ref={slider} className="sage-speed-slider sage-leather">
        <input type="range" min="0.5" max="2" step="0.1" value={speed} aria-label="Run speed"
          aria-valuetext={speed + '×'} onChange={e => changeSpeed(e.target.valueAsNumber)}
          onPointerUp={focusScene} />
        <output>{speed.toFixed(1)}×</output>
        <button type="button" aria-label="Reset run speed" title="Reset to 1×" onClick={() => {
          changeSpeed(1);
          focusScene();
        }}>
          <Restore />
        </button>
      </div>}
      <button type="button" aria-label="Restart" title="Restart (R)" onClick={() => session.reset()}><Replay /></button>
      <PlayCameraButton session={session} />
      <SceneButtons />
    </div>
  </SageRibbon>;
}
