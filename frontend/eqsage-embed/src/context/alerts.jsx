import React, { createContext, useState, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import Snackbar from '@mui/material/Snackbar';
import Alert from '@mui/material/Alert';
import Portal from '@mui/material/Portal';

export const AlertContext = createContext({});
export const useAlertContext = () => useContext(AlertContext);
const OPEN_ALERT_KEY = '__spireSageOpenAlert';
const DURATIONS = { error: 12000, warning: 7000 };
const isProblem = ({ severity }) => severity === 'error' || severity === 'warning';

export const AlertProvider = ({ children }) => {
  const [notice, setNotice] = useState({ id: 0, open: false, message: '', severity: 'success' });
  const waiting = useRef([]);

  const latest = useRef(notice);
  useLayoutEffect(() => { latest.current = notice; }, [notice]);

  const handleClose = (_event, reason) => {
    if (reason === 'clickaway') {
      return;
    }
    // A delayed click or timeout belongs to the notice that created it.
    setNotice((current) => current.id === notice.id ? { ...current, open: false } : current);
  };

  // Shown one at a time, after the previous notice has slid away.
  const handleExited = () => {
    const next = waiting.current.shift();
    if (next) setNotice((current) => ({ id: current.id + 1, open: true, ...next }));
  };

  const openAlert = useCallback((message, severity = 'success') => {
    const next = { message, severity };
    const { current } = latest;
    // A routine confirmation must not wipe out a problem before it is read.
    if (current.open && isProblem(current) && !isProblem(next)) {
      if (!waiting.current.some(notice => notice.message === message)) waiting.current.push(next);
      return;
    }
    latest.current = { ...next, open: true };
    setNotice((current) => ({ id: current.id + 1, open: true, ...next }));
  }, []);

  useEffect(() => {
    window[OPEN_ALERT_KEY] = openAlert;
    if (window.gameController) {
      window.gameController.openAlert = openAlert;
    }
    return () => {
      if (window[OPEN_ALERT_KEY] === openAlert) {
        delete window[OPEN_ALERT_KEY];
      }
    };
  }, [openAlert]);

  const contextValue = useMemo(() => ({ openAlert }), [openAlert]);

  return (
    <AlertContext.Provider value={contextValue}>
      {/* Spire sizes direct children of the Sage root to fill the viewport.
          A fixed notice must stay at its edge, clear of the selected NPC. */}
      <Portal>
        <Snackbar
          key={notice.id}
          className="sage-notice"
          open={notice.open}
          autoHideDuration={DURATIONS[notice.severity] ?? 3000}
          TransitionProps={{ onExited: handleExited }}
          onClose={handleClose}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
          sx={{
            zIndex       : 200100,
            pointerEvents: 'none',
            maxWidth     : 'calc(100vw - 32px)',
          }}
        >
          <Alert onClose={handleClose} severity={notice.severity} variant="filled"
            sx={{ width: 'auto', maxWidth: 560, pointerEvents: 'auto' }}>
            {notice.message}
          </Alert>
        </Snackbar>
      </Portal>
      {children}
    </AlertContext.Provider>
  );
};
