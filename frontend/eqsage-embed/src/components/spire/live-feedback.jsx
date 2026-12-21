import React, { useEffect, useState } from 'react';
import { Delayed } from './sage-loading';

// The editor outlives a Live layer. An already dispatched action can finish
// after an instance switch, a hidden tab or even a return to Edit.
export function useLiveFeedback() {
  const [action, setPending] = useState(null);
  const [zone, setZonePending] = useState(null);
  const pending = zone || action;
  const [notice, notify] = useState(null);
  useEffect(() => {
    if (!notice) return;
    let timer;
    const resume = () => {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(() => notify(null), notice.error ? 6500 : 3000);
    };
    resume();
    document.addEventListener('visibilitychange', resume);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [notice]);
  return {
    pending: !!pending, setPending, zonePending: !!zone, setZonePending, notify,
    notice: pending ? <Delayed>
      <div className="sage-leather sage-live-notice sage-inline-wait" role="status">
        <span className="sage-wait" role="progressbar" aria-label="Awaiting confirmation" />{pending}
      </div>
    </Delayed> : notice && <div className="sage-leather sage-live-notice" role={notice.error ? 'alert' : 'status'}>{notice.text}</div>,
  };
}
