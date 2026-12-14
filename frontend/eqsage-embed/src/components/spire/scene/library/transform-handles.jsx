import React, { useLayoutEffect, useRef } from 'react';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { gameController } from '../../../../viewer/controllers/GameController';
import { axisDelta, resize, ringDelta, turn, wheelPose, wheelSteps } from './placement';
import { captureGesture, surfaceAt } from './gesture';

// Database axes, in Babylon's left-handed world. Keep handles the same
// physical length in the viewport regardless of model scale and distance.
const axes = [
  { id: 'z', label: 'X', color: '#ff776d' },
  { id: 'x', label: 'Y', color: '#77e398' },
  { id: 'y', label: 'Z', color: '#64beff' },
];
const degrees = (x, y) => Math.atan2(y, x) * 180 / Math.PI;

export function project(point) {
  const { canvas, ZoneController: { scene } } = gameController;
  const rect = canvas.getBoundingClientRect();
  const camera = scene.activeCamera;
  const view = camera.getViewMatrix();
  const depth = Vector3.TransformCoordinates(point, view).z;
  if (depth <= camera.minZ) return null;
  const ndc = Vector3.TransformCoordinates(point, scene.getTransformMatrix());
  if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) return null;
  const m = view.m;
  const units = 2 * depth / (rect.height * Math.abs(camera.getProjectionMatrix().m[5]));
  const directions = {};
  for (const { id } of axes) {
    const index = { x: 0, y: 4, z: 8 }[id];
    const x = m[index], y = -m[index + 1];
    const length = Math.hypot(x, y);
    directions[id] = length < 0.08
      ? { x: -0.707, y: 0.707, units }
      : { x: x / length, y: y / length, units: units / Math.max(length, 0.3) };
  }
  return {
    x: rect.left + (1 + ndc.x) * rect.width / 2,
    y: rect.top + (1 - ndc.y) * rect.height / 2,
    directions,
  };
}

export function TransformHandles({ pose, mode, model, snap, disabled, onPreview, onCommit, gesture }) {
  const root = useRef();
  const handles = useRef({});
  const projection = useRef();
  const latest = useRef();
  const { canvas, ZoneController: zone } = gameController;

  // The cursor can be over either the canvas or an SVG handle after drop.
  // Capture before camera zoom and the browser's Ctrl+wheel zoom.
  useLayoutEffect(() => {
    const step = wheelSteps();
    const wheel = e => {
      if (e.target !== canvas && !e.target.closest?.('.placement-pivot, .placement-strip')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (disabled || gesture.current) return;
      const field = e.ctrlKey || e.metaKey ? 'scale' : 'heading';
      const direction = step(e, field);
      if (!direction) return;
      if (document.activeElement?.closest('.placement-fields')) document.activeElement.blur();
      onCommit(current => wheelPose(current, field, direction, snap || e.shiftKey, e.altKey), 'wheel-' + field);
    };
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    return () => window.removeEventListener('wheel', wheel, true);
  }, [canvas, disabled, gesture, onCommit, snap]);

  useLayoutEffect(() => {
    const paint = () => {
      if (!root.current || zone.scene?.isDisposed || !zone.scene?.activeCamera) return;
      const state = latest.current;
      const p = projection.current = project(state.pose.point);
      root.current.style.visibility = p ? 'visible' : 'hidden';
      if (!p) return;
      // Leave room to grab the handles even on a drop at the bottom of
      // the screen. Dock properties away from the point being adjusted.
      root.current.toggleAttribute('data-low', p.y > Math.max(window.innerHeight - 195, window.innerHeight * 0.6));
      root.current.toggleAttribute('data-right', p.x > window.innerWidth * 0.5);
      root.current.style.transform = 'translate3d(' + p.x + 'px,' + p.y + 'px,0)';
      for (const { id } of axes) {
        const direction = p.directions[id];
        handles.current[id]?.setAttribute('transform', 'rotate(' + degrees(direction.x, direction.y) + ')');
      }
    };
    const scene = zone.scene;
    paint();
    scene.registerBeforeRender(paint);
    return () => scene.unregisterBeforeRender(paint);
  }, [zone, mode]);

  const begin = (event, action) => {
    if (event.button !== 0 || event.isPrimary === false || disabled || gesture.current) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.nativeEvent) event.nativeEvent.stopImmediatePropagation();
    else event.stopImmediatePropagation();
    canvas.focus({ preventScroll: true });
    const startX = event.clientX, startY = event.clientY;
    const center = projection.current;
    const axis = center?.directions[action];
    let offset;
    if (action === 'move' && center && model) {
      const rect = canvas.getBoundingClientRect();
      const picked = zone.scene.pick(startX - rect.left, startY - rect.top, m => model.meshes.includes(m));
      if (picked?.hit) offset = { x: center.x - startX, y: center.y - startY };
    }
    const change = e => {
      const dx = e.clientX - startX, dy = e.clientY - startY;
      const grid = snap || e.shiftKey;
      if (axis) {
        const point = pose.point.clone();
        point[action] = axisDelta(axis, dx, dy, grid, point[action]);
        return { ...pose, point };
      }
      if (action === 'move' || action === 'surface') {
        const point = surfaceAt(e, snap, offset);
        return point ? { ...pose, point } : null;
      }
      if (action === 'scale') {
        return { ...pose, scale: resize(pose.scale * 2 ** ((dx - dy) / 150), grid) };
      }
      const delta = action === 'ring' && center
        ? ringDelta(startX - center.x, startY - center.y, e.clientX - center.x, e.clientY - center.y)
        : dx * 512 / 360;
      return { ...pose, heading: turn(pose.heading - delta, grid) };
    };
    const update = e => {
      const next = change(e);
      if (next) onPreview(next);
    };
    const complete = e => {
      gesture.current = null;
      onPreview(null);
      if (!e || (e.clientX === startX && e.clientY === startY && (action !== 'move' || offset))) return;
      const next = change(e);
      if (next) onCommit(next);
    };
    gesture.current = captureGesture(event, update, complete, () => complete(null));
    if (action === 'move' && !offset) update(event);
  };
  latest.current = { pose, begin };
  useLayoutEffect(() => {
    const down = event => latest.current.begin(event, mode);
    canvas.addEventListener('pointerdown', down, true);
    return () => {
      gesture.current?.();
      gesture.current = null;
      canvas.removeEventListener('pointerdown', down, true);
    };
  }, [canvas, mode, gesture]);

  const action = (id, label) => ({
    'data-handle': id, 'aria-label': label, role: 'button',
    onPointerDown: e => begin(e, id),
  });
  return <div className="placement-pivot" ref={root} aria-hidden={disabled}>
    <svg width="204" height="204" viewBox="-102 -102 204 204" aria-label="Transform handles">
      {mode === 'move' && axes.map(({ id, label, color }) =>
        <g key={id} ref={node => { handles.current[id] = node; }} {...action(id, 'Move ' + label)} color={color}>
          <title>Move {label}</title>
          <path d="M15 0H81" stroke="transparent" strokeWidth="19" />
          <path d="M13 0H70" stroke="currentColor" strokeWidth="3" />
          <path d="M66 -6L83 0L66 6Z" fill="currentColor" />
        </g>)}
      {mode === 'rotate' && <g {...action('ring', 'Rotate')}>
        <title>Rotate</title>
        <circle r="71" stroke="transparent" strokeWidth="24" />
        <circle r="71" stroke="currentColor" strokeWidth="3" />
        <g transform={'rotate(' + (-pose.heading * 360 / 512) + ')'}>
          <path d="M0 -16V-64" stroke="currentColor" strokeDasharray="4 4" />
          <circle cy="-71" r="7" fill="currentColor" />
        </g>
      </g>}
      {mode === 'scale' && <g {...action('scale', 'Resize')}>
        <title>Resize</title>
        <path d="M12 -12L60 -60" stroke="transparent" strokeWidth="26" />
        <path d="M10 -10L60 -60" stroke="currentColor" strokeWidth="3" />
        <rect x="49" y="-67" width="18" height="18" rx="2" fill="currentColor" />
      </g>}
      <g {...action('surface', 'Move on surface')}>
        <title>Move on surface</title>
        <circle r="13" fill="#131e29" stroke="currentColor" strokeWidth="2" />
        <path d="M-7 0H7M0 -7V7" stroke="currentColor" strokeWidth="2" />
      </g>
    </svg>
  </div>;
}
