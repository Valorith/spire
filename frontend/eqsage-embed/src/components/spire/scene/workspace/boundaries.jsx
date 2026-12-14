import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { gameController } from '../../../../viewer/controllers/GameController';
import { project } from '../library/transform-handles';
import { captureGesture } from '../library/gesture';
import { useFootprints, roamColor } from '../footprints';
import { entityPoint } from './layout';
import './workspace.scss';

const tones = { trap: '#ff8664', groundSpawn: roamColor, zonePoint: '#74ceff', roam: roamColor };

function grips(kind, row, center, area) {
  const { x, y, z } = center;
  if (kind === 'roam' || kind === 'groundSpawn') {
    const active = row.max_x > row.min_x || row.max_y > row.min_y;
    if (!active && !area) return [];
    if (!active) return [{
      point: center,
      label: 'Extend area',
      change: p => ({
        min_x: Math.min(z, p.z), max_x: Math.max(z, p.z),
        min_y: Math.min(x, p.x), max_y: Math.max(x, p.x),
      }),
    }];
    return ['min_x', 'max_x'].flatMap(a => ['min_y', 'max_y'].map(b => ({
      point: new Vector3(row[b], y, row[a]),
      label: (a === 'min_x' ? 'Min X' : 'Max X') + ', ' + (b === 'min_y' ? 'min Y' : 'max Y'),
      change: p => ({
        [a]: a === 'min_x' ? Math.min(row.max_x, p.z) : Math.max(row.min_x, p.z),
        [b]: b === 'min_y' ? Math.min(row.max_y, p.x) : Math.max(row.min_y, p.x),
      }),
    })));
  }
  if (kind !== 'trap' && !(kind === 'zonePoint' && row.is_virtual)) return [];
  const trap = kind === 'trap';
  const radius = trap ? row.radius : row.width / 2;
  const h = trap ? row.maxzdiff : row.height;
  return [
    ...[[1,0], [0,1], [-1,0], [0,-1]].map(([dx, dz]) => ({
      point: new Vector3(x + radius * dx, y, z + radius * dz),
      label: trap ? 'Trap radius' : 'Zone point width',
      change: p => trap ? { radius: Math.max(0.1, Math.hypot(p.x - x, p.z - z)) }
        : { width: Math.max(1, Math.round(2 * Math.abs(dx ? p.x - x : p.z - z))) },
    })),
    { point: new Vector3(x, y + h, z), vertical: true, label: trap ? 'Vertical reach' : 'Zone point height',
      change: p => trap ? { maxzdiff: Math.max(0, p.y - y) } : { height: Math.max(1, Math.round(p.y - y)) } },
  ];
}

export function ProjectedHandle({ point, label, color, vertical, terrain, onStart, onChange, disabled, children, ...props }) {
  const ref = useRef();
  const latest = useRef();
  latest.current = point;
  const { currentScene: scene, canvas } = gameController;
  const cancel = useRef();
  useLayoutEffect(() => {
    const paint = () => {
      const node = ref.current;
      if (!node || !scene?.activeCamera) return;
      const p = project(latest.current);
      node.hidden = !p;
      if (p) node.style.transform = 'translate3d(' + p.x + 'px,' + p.y + 'px,0) translate(-50%, -50%)';
    };
    paint();
    scene.registerBeforeRender(paint);
    return () => { scene.unregisterBeforeRender(paint); cancel.current?.(); };
  }, [scene]);
  const down = event => {
    if (event.button || disabled || !onChange || cancel.current) return;
    const anchor = project(point);
    if (!anchor) return;
    event.preventDefault();
    event.stopPropagation();
    onStart?.();
    const x = event.clientX, y = event.clientY;
    const token = Symbol();
    const update = e => {
      const dx = e.clientX - x, dy = e.clientY - y;
      if (!dx && !dy) return;
      const p = point.clone();
      if (terrain) {
        const hit = gameController.ZoneController.pickZoneSurface({
          clientX: anchor.x + dx, clientY: anchor.y + dy,
        }, { objects: true });
        if (!(hit?.getNormal(true, false)?.y >= 0.5)) return;
        p.copyFrom(hit.pickedPoint);
      } else if (vertical) {
        p.y -= dy * anchor.directions.y.units;
      } else {
        const rect = canvas.getBoundingClientRect();
        const ray = scene.createPickingRay(anchor.x + dx - rect.left, anchor.y + dy - rect.top, null, scene.activeCamera);
        const distance = (point.y - ray.origin.y) / ray.direction.y;
        if (!(distance > 0 && distance < scene.activeCamera.maxZ)) return;
        p.copyFrom(ray.origin.add(ray.direction.scale(distance)));
      }
      const step = e.shiftKey ? 1 : 100;
      for (const axis of ['x', 'y', 'z']) p[axis] = Math.round(p[axis] * step) / step;
      onChange(p, token);
    };
    cancel.current = captureGesture(event, update, e => {
      cancel.current = null;
      update(e);
    }, () => { cancel.current = null; });
  };
  return createPortal(<button type="button" ref={ref} title={label} aria-label={label} disabled={disabled}
    style={{ '--grip': color }} className="sage-grip" data-vertical={vertical} onPointerDown={down}
    {...props}>{children}</button>, document.body);
}

function Outline({ kind, center, row }) {
  const shapes = useMemo(() => {
    const base = { key: kind, color: tones[kind] };
    if (kind === 'trap') return [{ ...base, label: 'Trap', radius: row.radius }];
    if (kind === 'zonePoint' && row.is_virtual) {
      const half = row.width / 2;
      return [{ ...base, label: 'Zone', min_x: center.z - half, max_x: center.z + half,
        min_y: center.x - half, max_y: center.x + half }];
    }
    return kind === 'groundSpawn' ? [{ ...base, label: 'Item', min_x: row.min_x, max_x: row.max_x,
      min_y: row.min_y, max_y: row.max_y }] : [];
  }, [kind, center, row.radius, row.is_virtual, row.width, row.min_x, row.max_x, row.min_y, row.max_y]);
  useFootprints(center, shapes, false);
  return null;
}

export function BoundaryHandles({ kind, row, center: given, disabled, change, area }) {
  const point = given ?? (row && entityPoint(kind, row));
  const center = useMemo(() => point?.clone(), [point?.x, point?.y, point?.z]);
  if (!center || !tones[kind]) return null;
  const controls = grips(kind, row, center, area);
  return <>
    {kind !== 'roam' && controls.length > 0 && <Outline kind={kind} center={center} row={row} />}
    {controls.map(({ point, label, vertical, change: move }, i) =>
      <ProjectedHandle key={i} point={point} label={label} vertical={vertical} color={tones[kind]}
        disabled={disabled} onChange={(p, token) => change(move(p), token)} />)}
  </>;
}
