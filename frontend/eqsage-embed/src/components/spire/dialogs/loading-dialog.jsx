import React, { useEffect } from 'react';
import { Dialog } from '@mui/material';
import { useMainContext } from '../../main/context';
import { UiState, useSelector } from '../../../state';
import { SageProgress } from '../sage-loading';

const getPercentFromText = (text) => {
  const match = `${text ?? ''}`.match(/(\d+)\s+of\s+(\d+)/i);
  if (!match) {
    return null;
  }

  const loaded = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isFinite(loaded) || !Number.isFinite(total) || total <= 0) {
    return null;
  }

  return loaded >= total ? 100 : Math.min(99, Math.round((loaded / total) * 100));
};

export const LoadingDialog = () => {
  const loading = useSelector(UiState.loading);
  const loadingText = useSelector(UiState.loadingText);
  const loadingTitle = useSelector(UiState.loadingTitle);
  const { cancelLoad } = useMainContext();

  useEffect(() => {
    if (window.gameController) {
      window.gameController.loading = loading;
    }
  }, [loading]);

  if (!loading) return null;
  const percent = getPercentFromText(loadingText);
  const label = loadingTitle || 'Loading';
  const text = !loadingText || /^loading(, please wait| zone)/i.test(loadingText) ? label : loadingText;
  return (
    <Dialog open
      sx={{ pointerEvents: 'none', zIndex: 1000000 }}
      slotProps={{
        backdrop: { sx: { pointerEvents: 'none' } },
        paper: { className: 'sage-loading-window', 'aria-label': label },
      }}>
      <SageProgress label={label} text={text}
        value={percent} readout={percent == null ? null : `${percent}%`} />
      {cancelLoad && (
        <button type="button" className="sage-loading-cancel" onClick={cancelLoad}>Back to map</button>
      )}
    </Dialog>
  );
};
