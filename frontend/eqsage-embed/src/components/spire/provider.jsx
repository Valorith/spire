import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConfirm } from 'material-ui-confirm';

/**
 * @typedef OverlayContext
 * @property {(name: string, value: boolean, clearAll: boolean) => Promise<boolean>} toggleDialog
 * @property {() => Promise<boolean>} closeDialogs
 * @property {object} dialogState
 * @property {(check: Function) => Function} registerCloseGuard
 */

const OverlayContext = React.createContext({});

/**
 *
 * @returns {OverlayContext}
 */
export const useOverlayContext = () => React.useContext(OverlayContext);

// Toolbar navigation, scene picks and direct changes of record all use the
// same decision. A second click must not replace a pending confirmation.
export function useDiscardGuard(label, dirty, blocked) {
  const { registerCloseGuard } = useOverlayContext();
  const confirm = useConfirm();
  const pending = useRef(false);
  const canLeave = useCallback(async () => {
    if (blocked || pending.current) {
      return false;
    }
    if (!dirty) {
      return true;
    }
    pending.current = true;
    try {
      // material-ui-confirm 3 hides the dialog on Escape or backdrop click
      // without settling its promise. Treat either exit as Keep editing.
      await new Promise((resolve, reject) => {
        confirm({
          title           : `Discard ${label} changes?`,
          confirmationText: 'Discard',
          cancellationText: 'Keep editing',
          dialogProps     : { onTransitionExited: reject },
        }).then(resolve, reject);
      });
      return true;
    } catch {
      return false;
    } finally {
      pending.current = false;
    }
  }, [blocked, dirty, confirm, label]);
  useEffect(() => registerCloseGuard(canLeave), [canLeave, registerCloseGuard]);
  useEffect(() => {
    if (!dirty) {
      return;
    }
    const prevent = (event) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty]);
  return canLeave;
}

export const OverlayProvider = ({ children }) => {
  const [dialogState, setDialogState] = useState({});
  const drawerRequest = useRef(0);
  const guard = useRef(null);
  const registerCloseGuard = useCallback((check) => {
    guard.current = check;
    return () => {
      if (guard.current === check) {
        guard.current = null;
      }
    };
  }, []);
  const toggleDialog = useCallback(async (name, value, clearAll = true) => {
    if (guard.current && !await guard.current()) {
      return false;
    }
    // A second request for the same drawer may be batched with its close.
    // Its records and draft must initialize from the newly accepted point.
    if (value && typeof value === 'object' && ['locations', 'items', 'doors'].includes(name)) {
      value = { ...value, requestId: ++drawerRequest.current };
    }
    setDialogState((prev) => clearAll ? { [name]: value } : { ...prev, [name]: value });
    return true;
  }, []);
  const closeDialogs = useCallback(async () => {
    if (guard.current && !await guard.current()) {
      return false;
    }
    setDialogState({});
    return true;
  }, []);
  const contextValue = useMemo(
    () => ({
      dialogState,
      toggleDialog,
      closeDialogs,
      registerCloseGuard,
    }),
    [dialogState, toggleDialog, closeDialogs, registerCloseGuard]
  );
  return (
    <OverlayContext.Provider value={contextValue}>
      {children}
    </OverlayContext.Provider>
  );
};
