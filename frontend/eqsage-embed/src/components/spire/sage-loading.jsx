import React, { useEffect, useState } from 'react';
import { UiState, useSelector } from '../../state';
import './sage-loading.css';

// Mount with the work, not each progress update. A warm cache or a fast
// command should finish without flashing a panel or announcing it.
export function Delayed({ children }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 250);
    return () => clearTimeout(timer);
  }, []);
  return visible ? children : null;
}

export function SageProgress({ label, text = label, value, max = 100, readout }) {
  const measured = value != null;
  return <>
    <div className="sage-loading-label">
      <p>{text}</p>
      {readout != null && <span>{readout}</span>}
    </div>
    <div className="sage-gauge" role="progressbar" aria-label={label}
      aria-valuemin={measured ? 0 : undefined} aria-valuemax={measured ? max : undefined}
      aria-valuenow={value} style={measured ? { '--progress': value / max } : undefined} />
  </>;
}

// A zone alternates between lazy imports, asset conversion and scene setup.
// Only one surface should be visible when the global loading dialog takes over.
export function LoadingOverlay({ label, error, children }) {
  const loading = useSelector(UiState.loading);
  if (loading && !error) return null;
  return <div className="sage-loading-overlay">
    {error ? (
      <div className="sage-loading-window" role="alert">
        <div>{error}</div>
        {children}
      </div>
    ) : (
      <div className="sage-loading-window"><SageProgress label={label} /></div>
    )}
  </div>;
}
