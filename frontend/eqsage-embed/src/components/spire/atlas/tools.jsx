import React, { useCallback, useEffect, useRef, useState } from 'react';
import Add from '@mui/icons-material/Add';
import Remove from '@mui/icons-material/Remove';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import { localPoint } from './use-map-navigation.js';
import { contains, onScreen, unproject } from './projection.js';

export function Rose() {
  return <svg viewBox="-60 -60 120 120" aria-hidden="true" className="atlas-rose">
    <circle r="40" fill="#131d1c" stroke="#b8a069" strokeWidth="2" />
    <circle r="36" fill="none" stroke="#dbbf82" strokeDasharray="1 4.6549" strokeWidth="4" />
    <circle r="29" fill="#3c4236" stroke="#bb9c5e" />
    {[45, 135, 225, 315, 0, 90, 180, 270].map(angle =>
      <g key={angle} transform={`rotate(${angle}) scale(${angle % 90 ? 0.68 : 1})`}>
        <path d="M0 -47 L-8 -8 L0 1 Z" fill="#ffe6ad" stroke="#3b2c16" strokeWidth="0.7" />
        <path d="M0 -47 L8 -8 L0 1 Z" fill={angle ? '#aa7e40' : '#c3502a'} stroke="#3b2c16" strokeWidth="0.7" />
      </g>)}
    <circle r="5.5" fill="#f6d690" stroke="#624719" strokeWidth="2" />
    <text x="0" y="-48" textAnchor="middle">N</text>
  </svg>;
}

export function ZoomTools({ nav, world, children }) {
  return <div className="atlas-tools">
    {children}
    <div className="atlas-chrome atlas-zoom">
      <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => nav.zoom(1.55)}><Add /></button>
      <button type="button" aria-label={world ? 'Fit Norrath' : 'Fit zone'} title={world ? 'Fit Norrath' : 'Fit zone'}
        onClick={() => nav.travel(null)}><CenterFocusStrong /></button>
      <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => nav.zoom(1 / 1.55)}><Remove /></button>
    </div>
  </div>;
}

function Figure() {
  return <svg width="25" height="36" viewBox="0 0 26 38" aria-hidden="true">
    <circle cx="13" cy="6" r="5" fill="currentColor" stroke="#6d4018" />
    <path d="M6 22v-6c0-4 14-4 14 0v6m-10 12v-11h6v11M13 16v7"
      stroke="#674722" strokeLinecap="round" strokeLinejoin="round" strokeWidth="7" fill="none" />
    <path d="M6 22v-6c0-4 14-4 14 0v6m-10 12v-11h6v11M13 16v7"
      stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="5" fill="none" />
    <path d="M11 4q1-2 4-1M6 16q0-2 4-2" stroke="#fff6c5" strokeLinecap="round" fill="none" />
  </svg>;
}

// Pointer capture supports both desktop drag and touch. A tap or Space arms
// the crosshair so a subsequent click or keyboard Enter places the figure.
export function Mannequin({ nav, bounds, placing, setPlacing, drop, disabled }) {
  const start = useRef(null);
  const [ghost, setGhost] = useState(null);
  const dragging = Boolean(ghost);
  const cancel = useCallback(() => {
    start.current = null;
    setGhost(null);
  }, []);
  useEffect(() => {
    if (!dragging) {
      return;
    }
    const onKey = event => {
      if (event.key !== 'Escape') {
        return;
      }
      event.preventDefault();
      cancel();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', cancel);
    };
  }, [dragging, cancel]);
  const position = event => {
    const plane = nav.plane.current;
    if (!plane) {
      return { clientX: event.clientX, clientY: event.clientY, point: null, valid: false };
    }
    const pixel = localPoint(plane, event);
    const point = unproject(nav.frame, pixel);
    const valid = onScreen(nav.frame, pixel) && contains(bounds, point) &&
      plane.contains(document.elementFromPoint(event.clientX, event.clientY));
    return { clientX: event.clientX, clientY: event.clientY, point, valid };
  };
  return <>
    <button type="button" className="atlas-chrome atlas-figure" title="Drop into 3D" aria-label="Drop into 3D"
      aria-pressed={placing} disabled={disabled}
      onClick={event => {
        if (!event.detail) {
          setPlacing(!placing);
          nav.plane.current?.focus({ preventScroll: true });
        }
      }}
      onPointerDown={e => {
        if (disabled || e.button !== 0 || start.current) {
          return;
        }
        start.current = { x: e.clientX, y: e.clientY, id: e.pointerId, dragging: false };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Synthetic or already-ended pointers cannot be captured.
        }
      }}
      onPointerMove={e => {
        const s = start.current;
        if (s?.id !== e.pointerId || (!s.dragging && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 6)) {
          return;
        }
        s.dragging = true;
        setGhost(position(e));
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onPointerUp={e => {
        const s = start.current;
        if (s?.id !== e.pointerId) {
          return;
        }
        const dragged = s.dragging || Math.hypot(e.clientX - s.x, e.clientY - s.y) >= 6;
        cancel();
        if (!dragged) {
          setPlacing(!placing);
          nav.plane.current?.focus({ preventScroll: true });
          return;
        }
        const { point, valid } = position(e);
        if (valid) {
          drop(point);
        }
      }}><Figure /></button>
    {ghost && <div className={`atlas-ghost${ghost.valid ? '' : ' invalid'}`} aria-hidden="true"
      style={{ left: ghost.clientX, top: ghost.clientY }}><Figure /></div>}
  </>;
}
