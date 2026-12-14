import { canUseSceneShortcut } from '../common/shortcuts';

export function placementControls(canvas, commands, finish, transform) {
  const events = new AbortController();
  const { signal } = events;
  const tooltip = document.createElement('div');
  tooltip.className = 'raycast-tooltip';
  tooltip.textContent = commands;
  document.body.appendChild(tooltip);
  const previousCursor = canvas.style.cursor;
  const initiator = document.activeElement;
  canvas.style.cursor = 'crosshair';
  canvas.focus({ preventScroll: true });
  // A touch screen has neither hover nor Shift-drag. Reuse the zone
  // actions row so the controls never cover the surface being picked.
  let touch = false;
  let mode;
  const modes = transform ? (transform.move ? ['Move', 'Rotate', 'Scale'] : ['Rotate', 'Scale']) : [];
  const publish = (detail) => canvas.dispatchEvent(new CustomEvent('sage-placement', { detail }));
  const select = (next) => {
    if (signal.aborted || (touch && next === mode)) return;
    touch = true;
    mode = next;
    tooltip.remove();
    publish({ modes, mode, select, finish, action: transform?.action });
  };
  if (window.matchMedia('(pointer: coarse)').matches) select(modes[0]);
  canvas.addEventListener('pointerdown', (event) => {
    if (!touch && event.pointerType === 'touch') select(modes[0]);
  }, { capture: true, signal });
  signal.addEventListener('abort', () => {
    if (touch) publish(null);
    tooltip.remove();
    canvas.style.cursor = previousCursor;
    // The triggering button may be disabled until the picker callback
    // finishes. Never steal focus from a newer control or placement.
    requestAnimationFrame(() => {
      if (document.activeElement === canvas && initiator?.isConnected &&
          canvas.style.cursor !== 'crosshair') {
        initiator.focus?.({ preventScroll: true });
      }
    });
  });
  window.addEventListener('keydown', (event) => {
    const key = event.key?.toLowerCase();
    if (key === 'enter' && event.target?.closest?.('button')) return;
    if (!['escape', 't', 'enter'].includes(key) || !canUseSceneShortcut(event)) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    finish(key !== 'escape');
  }, { capture: true, signal });
  window.addEventListener('blur', () => finish(false), { signal });

  return {
    signal,
    get mode() { return mode; },
    dispose: () => events.abort(),
    show(event, point) {
      if (touch) return;
      tooltip.textContent = point
        ? `X ${point.z.toFixed(2)}  Y ${point.x.toFixed(2)}  Z ${point.y.toFixed(2)}\n${commands}`
        : commands;
      const left = Math.min(window.innerWidth - tooltip.offsetWidth - 8, event.clientX + 16);
      const top = event.clientY + tooltip.offsetHeight + 22 < window.innerHeight
        ? event.clientY + 16 : event.clientY - tooltip.offsetHeight - 16;
      tooltip.style.left = `${Math.max(8, left)}px`;
      tooltip.style.top = `${Math.max(8, top)}px`;
    },
  };
}
