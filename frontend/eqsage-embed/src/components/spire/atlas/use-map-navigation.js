import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { frameFor, unproject, zoomTo } from './projection.js';

const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

export function localPoint(element, event) {
  const rect = element.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

export function useMapNavigation({ world, bounds, limits, memory, onZoomIn, onZoomOut, onTap, onHover }) {
  const plane = useRef(null);
  const [size, setSize] = useState(viewport);
  const [view, setView] = useState(memory.view);
  const [dragging, setDragging] = useState(false);
  // A player outside the survey can change the pan limits on every
  // position update. The painted frame only changes if the view moves.
  const { minX, minY, maxX, maxY } = limits ?? bounds;
  const current = useRef(null);
  const frame = useMemo(() => {
    const next = frameFor(size, bounds, view, world, { minX, minY, maxX, maxY });
    const previous = current.current;
    return previous && Object.keys(next).every(key => previous[key] === next[key]) ? previous : next;
  }, [size, bounds, view, world, minX, minY, maxX, maxY]);
  const pointers = useRef(new Map()).current;
  const captured = useRef(new Map()).current;
  const moved = useRef(false);
  const start = useRef(null);
  const scheduled = useRef(0);
  const began = useRef(performance.now());
  const moveRef = useRef(null);
  // Leaving a zone is a separate gesture from reaching its full view. Wheel
  // momentum and the first pixels of a pinch must not close the map.
  const settled = useRef({ wheel: 0, pinch: 1 });
  useLayoutEffect(() => {
    current.current = frame;
  });
  useLayoutEffect(() => {
    const element = plane.current;
    const resize = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width && height) {
        setSize({ width, height });
      }
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    // Map keys work straight away unless the user is already in a control.
    if (!document.activeElement || document.activeElement === document.body) {
      element.focus({ preventScroll: true });
    }
    return () => {
      observer.disconnect();
      cancelAnimationFrame(scheduled.current);
    };
  }, []);

  const move = useCallback(target => {
    const next = frameFor(size, bounds, target, world, limits);
    current.current = next;
    memory.view = { x: next.x, y: next.y, zoom: next.zoom };
    setView(memory.view);
  }, [size, bounds, limits, world, memory]);
  moveRef.current = move;

  const travel = target => {
    cancelAnimationFrame(scheduled.current);
    if (!target || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      moveRef.current(target);
      return;
    }
    const from = current.current;
    const t0 = performance.now();
    const animate = now => {
      const p = 1 - Math.pow(1 - Math.min(1, (now - t0) / 360), 3);
      moveRef.current({
        x   : from.x + (target.x - from.x) * p,
        y   : from.y + (target.y - from.y) * p,
        zoom: from.zoom + (target.zoom - from.zoom) * p,
      });
      if (p < 1) {
        scheduled.current = requestAnimationFrame(animate);
      }
    };
    scheduled.current = requestAnimationFrame(animate);
  };

  const zoom = (factor, point, wheel = false) => {
    const f = current.current;
    const anchor = point ?? { x: f.width / 2, y: f.height / 2 };
    // Ignore leftover trackpad momentum immediately after opening a plan.
    if (wheel && !world && performance.now() - began.current < 420) {
      return;
    }
    const now = performance.now();
    const paused = now - settled.current.wheel > 220;
    if (wheel) settled.current.wheel = now;
    if (factor < 1 && f.zoom === 1) {
      if (!world) {
        if (!wheel || paused) onZoomOut();
      } else {
        travel(null);
      }
      return;
    }
    if (world && factor > 1 && f.zoom >= 2.35 && onZoomIn(f, anchor)) {
      return;
    }
    cancelAnimationFrame(scheduled.current);
    const next = zoomTo(f, factor, anchor);
    if (wheel) {
      move(world && next.zoom === 1 ? null : next);
    } else {
      travel(world && next.zoom === 1 ? null : next);
    }
  };

  // React delegates wheel events passively. Register just on the map so a
  // scroll in the index, a modal, or the host Spire page stays independent.
  const wheelHandler = useRef(null);
  useLayoutEffect(() => {
    wheelHandler.current = event => {
      event.preventDefault();
      if (!event.deltaY) {
        return;
      }
      const delta = event.deltaY * (event.deltaMode ? 16 : 1);
      zoom(Math.exp(-Math.max(-350, Math.min(350, delta)) * 0.0025), localPoint(plane.current, event), true);
    };
  });
  useLayoutEffect(() => {
    const node = plane.current;
    const handle = event => wheelHandler.current(event);
    node.addEventListener('wheel', handle, { passive: false });
    return () => node.removeEventListener('wheel', handle);
  }, []);

  const capturePointer = (target, pointerId) => {
    captured.set(pointerId, target);
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // Synthetic or already-ended pointers cannot be captured.
    }
  };
  const end = event => {
    if (event.type === 'lostpointercapture' && captured.get(event.pointerId) !== event.target) {
      return;
    }
    captured.delete(event.pointerId);
    if (!pointers.delete(event.pointerId)) {
      return;
    }
    if (!pointers.size) {
      setDragging(false);
    }
    if (event.type === 'pointerup' && !moved.current && !event.target.closest('button')) {
      onTap(unproject(current.current, localPoint(plane.current, event)));
    }
  };
  const bind = {
    ref: plane,
    onPointerDown(event) {
      if (event.button !== 0 || pointers.size === 2) {
        return;
      }
      cancelAnimationFrame(scheduled.current);
      const point = localPoint(plane.current, event);
      const onButton = !!event.target.closest('button');
      if (pointers.size === 0) {
        start.current = point;
        moved.current = false;
      } else {
        moved.current = true;
        settled.current.pinch = 1;
        for (const id of pointers.keys()) {
          if (captured.get(id) !== plane.current) {
            capturePointer(plane.current, id);
          }
        }
      }
      pointers.set(event.pointerId, point);
      capturePointer(onButton && !moved.current ? event.target : plane.current, event.pointerId);
      if (!onButton) {
        plane.current.focus({ preventScroll: true });
      }
    },
    onPointerMove(event) {
      const point = localPoint(plane.current, event);
      const f = current.current;
      onHover?.(unproject(f, point));
      if (!pointers.has(event.pointerId)) {
        return;
      }
      const last = pointers.get(event.pointerId);
      if (!moved.current && distance(start.current, point) < 5) {
        return;
      }
      if (!moved.current) {
        moved.current = true;
        if (captured.get(event.pointerId) !== plane.current) {
          capturePointer(plane.current, event.pointerId);
        }
      }
      setDragging(true);
      let other = null;
      for (const [id, p] of pointers) {
        if (id !== event.pointerId) {
          other = p;
          break;
        }
      }
      pointers.set(event.pointerId, point);
      if (other) {
        const factor = distance(point, other) / Math.max(1, distance(last, other));
        const anchor = midpoint(last, other);
        if (world && factor > 1 && f.zoom >= 2.35 && onZoomIn(f, anchor)) {
          return;
        }
        if (!world && f.zoom === 1) {
          const pinch = settled.current.pinch = Math.min(1, settled.current.pinch * factor);
          if (pinch < 0.8 && performance.now() - began.current > 420) return onZoomOut();
        }
        move(zoomTo(f, factor, anchor, midpoint(point, other)));
      } else {
        move(zoomTo(f, 1, last, point));
      }
    },
    onPointerUp         : end,
    onPointerCancel     : end,
    onLostPointerCapture: end,
    onClickCapture(event) {
      if (moved.current && event.detail) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    onDoubleClick(event) {
      if (!event.target.closest('button')) {
        zoom(1.7, localPoint(plane.current, event));
      }
    },
    onKeyDown(event) {
      if (event.target !== plane.current) {
        return;
      }
      const shift = { ArrowLeft: [96, 0], ArrowRight: [-96, 0], ArrowUp: [0, 96], ArrowDown: [0, -96] }[event.key];
      if (shift) {
        cancelAnimationFrame(scheduled.current);
        move(zoomTo(current.current, 1, { x: 0, y: 0 }, { x: shift[0], y: shift[1] }));
      } else if (event.key === '+' || event.key === '=') {
        zoom(1.6);
      } else if (event.key === '-') {
        zoom(1 / 1.6);
      } else if (event.key === 'Home') {
        travel(null);
      } else if (event.key === 'Enter') {
        onTap({ x: current.current.x, y: current.current.y });
      } else {
        return;
      }
      event.preventDefault();
    },
  };
  return { frame, bind, dragging, travel, zoom, plane };
}
