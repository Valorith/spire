import React, { useLayoutEffect, useRef, useState } from 'react';
import MapOutlined from '@mui/icons-material/MapOutlined';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import { useMainContext } from '../../main/context';
import { useSheet } from './sheet.js';
import { drawPlan } from './draw-plan.js';
import { editorPosition, compassAngle } from './arrival.js';
import { coordinates } from './players';
import { minimapFrame } from './projection.js';
import './minimap.scss';

// The dial is an aid. A map it cannot draw must never take down the scene
// and any unsaved edits with it.
class MinimapBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.error('Minimap unavailable', error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export const Minimap = props => <MinimapBoundary><MinimapDial {...props} /></MinimapBoundary>;

function MinimapDial({ back, blocked, header, playing, navigation }) {
  const { selectedZone, atlas, rootFileSystemHandle, gameController } = useMainContext();
  const sheet = useSheet(atlas, selectedZone, rootFileSystemHandle, true);
  const root = useRef(null), canvas = useRef(null), arrow = useRef(null), readout = useRef(null);
  const [collapsed, collapse] = useState(false);

  useLayoutEffect(() => {
    if (!header?.current) {
      return;
    }
    const node = header.current;
    const place = () => root.current?.style.setProperty('--compass-top', `${node.offsetHeight + 10}px`);
    const observer = new ResizeObserver(place);
    observer.observe(node);
    place();
    return () => observer.disconnect();
  }, [header]);

  const scene = gameController?.ZoneController?.scene ?? null;
  useLayoutEffect(() => {
    if (collapsed) {
      return;
    }
    const controller = gameController?.CameraController;
    const map = canvas.current;
    if (!scene || !controller || !map) {
      return;
    }
    let last = null, lastHeading = NaN, next = 0, size = map.clientWidth;
    const update = () => {
      const now = performance.now();
      if (now < next || !size || !controller.camera || document.hidden || canvas.current !== map) {
        return;
      }
      next = now + 100;
      const p = editorPosition(controller);
      if (!p) {
        return;
      }
      const heading = compassAngle(controller.camera.getForwardRay(1).direction);
      if (arrow.current && (!Number.isFinite(lastHeading) || Math.abs(heading - lastHeading) > 1e-4)) {
        lastHeading = heading;
        arrow.current.style.transform = `translate(-50%, -50%) rotate(${heading}rad)`;
      }
      if (last && Math.abs(last.x - p.x) < 0.05 && Math.abs(last.y - p.y) < 0.05 && Math.abs(last.z - p.z) < 0.05) {
        return;
      }
      if (readout.current) {
        readout.current.textContent = coordinates(p);
      }
      last = p;
      if (sheet) {
        drawPlan(map, minimapFrame(p, sheet, size), sheet, true);
      }
    };
    const observer = new ResizeObserver(() => {
      size = map.clientWidth;
      last = null;
      next = 0;
      update();
    });
    observer.observe(map);
    update();
    scene.registerAfterRender(update);
    return () => {
      scene.unregisterAfterRender(update);
      observer.disconnect();
    };
  }, [gameController, scene, selectedZone, sheet, collapsed]);

  return <aside ref={root} className={`sage-compass atlas-mini${playing ? ' playing' : ''}`}
    aria-label="Zone minimap">
    {!collapsed && <>
      <div className={`atlas-paper atlas-mini-dial${
        sheet?.style.dungeon && (sheet.terrain || sheet.survey) ? ' dungeon' : ''}`} aria-label="Compass">
        <canvas ref={canvas} aria-hidden="true" />
        <b>N</b>
        <svg ref={arrow} viewBox="0 0 30 34" aria-hidden="true">
          <path d="M15 2 28 31 15 25 2 31Z" fill="#bf3920" stroke="#fff7d7" strokeWidth="2.5" />
          <path d="M15 6v17L5 28Z" fill="#ffba4d" />
        </svg>
      </div>
      <output ref={readout} aria-label="Y, X, Z" aria-live="off" />
    </>}
    <div className="atlas-mini-tools">
      {!navigation && <button type="button" aria-label="Back to map" title="Back to map" onClick={back} disabled={blocked}>
        <MapOutlined fontSize="small" /> Map
      </button>}
      <button type="button" aria-label={collapsed ? 'Show minimap' : 'Hide minimap'}
        title={collapsed ? 'Show minimap' : 'Hide minimap'} onClick={() => collapse(!collapsed)}>
        {collapsed ? <ExpandMore fontSize="small" /> : <ExpandLess fontSize="small" />}
      </button>
    </div>
  </aside>;
}
