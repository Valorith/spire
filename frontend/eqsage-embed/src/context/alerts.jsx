import React, { createContext, useState, useCallback, useContext, useEffect } from 'react';
import Snackbar from '@mui/material/Snackbar';
import Alert from '@mui/material/Alert';
import Portal from '@mui/material/Portal';

export const AlertContext = createContext({});
export const useAlertContext = () => useContext(AlertContext);
const OPEN_ALERT_KEY = '__spireSageOpenAlert';

export const AlertProvider = ({ children }) => {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [severity, setSeverity] = useState('success');

  const handleClose = (_event, reason) => {
    if (reason === 'clickaway') {
      return;
    }
    setOpen(false);
  };

  const openAlert = useCallback((message, severity = 'success') => {
    setOpen(true);
    setMessage(message);
    setSeverity(severity);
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

  return (
    <AlertContext.Provider
      value={{
        openAlert,
      }}
    >
      {/* Spire sizes direct children of the Sage root to fill the viewport.
          A fixed notice must stay at its edge, clear of the selected NPC. */}
      <Portal>
        <Snackbar
          key={message}
          className="sage-notice"
          open={open}
          autoHideDuration={3000}
          onClose={handleClose}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
          sx={{
            zIndex       : 200100,
            pointerEvents: 'none',
            maxWidth     : 'calc(100vw - 32px)',
          }}
        >
          <Alert onClose={handleClose} severity={severity} variant="filled"
            sx={{ width: 'auto', maxWidth: 560, pointerEvents: 'auto' }}>
            {message}
          </Alert>
        </Snackbar>
      </Portal>
      {children}
    </AlertContext.Provider>
  );
};
