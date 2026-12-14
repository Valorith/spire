import { useCallback, useReducer } from 'react';

const empty = value => ({ value, undo: [], redo: [], group: null });

function history(state, { action, value, group, time }) {
  if (action === 'reset') {
    return empty(value);
  }
  if (action === 'undo' || action === 'redo') {
    const stack = state[action];
    if (!stack.length) {
      return state;
    }
    const other = action === 'undo' ? 'redo' : 'undo';
    return { value: stack.at(-1), [action]: stack.slice(0, -1), [other]: [...state[other], state.value], group: null };
  }
  const next = typeof value === 'function' ? value(state.value) : value;
  if (next === state.value) {
    return state;
  }
  // A pointer drag has one token, no matter how many frames it crosses.
  // Coalesce quick successive keystrokes in a number field as well.
  const combine = group && group === state.group && (typeof group === 'symbol' || time - state.time < 500);
  return { value: next, undo: combine ? state.undo : [...state.undo.slice(-39), state.value], redo: [], group, time };
}

export function useDraftHistory(initial) {
  const [state, dispatch] = useReducer(history, initial, value => empty(typeof value === 'function' ? value() : value));
  const set = useCallback((value, group) => dispatch({ value, group, time: performance.now() }), []);
  const reset = useCallback(value => dispatch({ action: 'reset', value }), []);
  return {
    value: state.value, set, reset,
    undo : state.undo.length ? () => dispatch({ action: 'undo' }) : null,
    redo : state.redo.length ? () => dispatch({ action: 'redo' }) : null,
  };
}
