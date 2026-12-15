import React, { createContext, useState, useCallback, useContext, useEffect, useMemo } from 'react';
import Snackbar from '@mui/material/Snackbar';
import Alert from '@mui/material/Alert';
import Portal from '@mui/material/Portal';

export const AlertContext = createContext({});
export const useAlertContext = () => useContext(AlertContext);
const OPEN_ALERT_KEY = '__spireSageOpenAlert';

export const AlertProvider = ({ children }) => {
  const [notice, setNotice] = useState({ id: 0, open: false, message: '', severity: 'success' });

  const handleClose = (_event, reason) => {
    if (reason === 'clickaway') {
      return;
    }
    // A delayed click or timeout belongs to the notice that created it.
    setNotice((current) => current.id === notice.id ? { ...current, open: false } : current);
  };

  const openAlert = useCallback((message, severity = 'success') => {
    setNotice((current) => ({ id: current.id + 1, open: true, message, severity }));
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
          autoHideDuration={3000}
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
