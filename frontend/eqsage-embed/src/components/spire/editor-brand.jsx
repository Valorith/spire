import React from 'react';
import './editor-brand.scss';

export function EditorName() {
  return <span className="spire-editor-name">
    <b>Spire</b>{' '}<i aria-hidden="true" /><span>Game Editor</span>
  </span>;
}

export function SpireHome({ goHome, children }) {
  return <a className="spire-home" aria-label="Spire home" title="Spire home" href="/" onClick={event => {
    if (!goHome || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    goHome();
  }}>
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="17.5" fill="#122022" stroke="#bc995b" />
      <circle cx="20" cy="20" r="15" fill="none" stroke="#e8c680" strokeDasharray="1 2.93" strokeWidth="1.6" />
      <path d="M9 19.5 20 10l11 9.5-1.8 1.9-9.2-8-9.2 8zM13 21l7-6 7 6v7h-5v-6h-4v6h-5z" fill="currentColor" />
    </svg>
    {children}
  </a>;
}
