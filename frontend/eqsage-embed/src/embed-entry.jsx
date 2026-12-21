import React from 'react';
import ReactDOM from 'react-dom/client';
import { flushSync } from 'react-dom';

import './index.css';

import { modelReviewRequested, setEmbedConfig } from './embed-config';
import { debugSageLog, markStage } from './debug-stage';

const roots = new WeakMap();
const SPIRE_SAGE_EMBED_BUILD = 'spire-sage-qa-cache-v2';

const notifyStage = (options, stage, detail = '', extras = {}) => {
  options?.onStageChange?.({
    stage,
    detail,
    ...extras,
  });
};

const waitForNextPaint = () =>
  new Promise((resolve) => {
    const raf = globalThis.requestAnimationFrame;
    if (!raf) {
      globalThis.setTimeout(resolve, 16);
      return;
    }
    raf(() => raf(resolve));
  });

const renderApp = async (container, spireBridge, options = {}) => {
  notifyStage(options, 'embed:loading', 'Loading Game Editor shell');
  markStage('render:imports:start');
  debugSageLog('[SageEmbed]', 'render:imports:start');
  notifyStage(options, 'embed:imports', 'Loading Game Editor modules');
  const [
    { Main },
    { GlobalStoreProvider },
    { MainProvider },
    { SettingsProvider },
    { AlertProvider },
  ] = await Promise.all([
    import('./components/main/main'),
    import('./state'),
    import('./components/main/context'),
    import('./context/settings'),
    import('./context/alerts'),
    // Load the landing screen in parallel. A missing chunk must reject mount
    // before React signals a visible UI so Spire can retry the new build.
    !modelReviewRequested() && import('./components/dialogs/zone-chooser-dialog'),
  ]);
  markStage('render:imports:done');
  debugSageLog('[SageEmbed]', 'render:imports:done');

  const root = ReactDOM.createRoot(container);
  roots.set(container, root);
  markStage('render:createRoot');
  debugSageLog('[SageEmbed]', 'render:createRoot');
  notifyStage(options, 'embed:render', 'Creating React root');
  flushSync(() => {
    markStage('render:flushSync:start');
    debugSageLog('[SageEmbed]', 'render:flushSync:start');
    root.render(
      <GlobalStoreProvider>
        <SettingsProvider storageKey="eqsage-embed-options">
          <AlertProvider>
            <MainProvider
              initialRouteState={options.initialRouteState}
              onChromeChange={options.onChromeChange}
              spireBridge={spireBridge}
            >
              <Main onBootStateChange={options.onStageChange} />
            </MainProvider>
          </AlertProvider>
        </SettingsProvider>
      </GlobalStoreProvider>
    );
  });
  markStage('render:flushSync:done');
  debugSageLog('[SageEmbed]', 'render:flushSync:done');
  notifyStage(options, 'embed:render', 'Waiting for first paint');
  await waitForNextPaint();
  markStage('render:painted');
  debugSageLog('[SageEmbed]', 'render:painted');
  notifyStage(options, 'embed:painted', 'React shell painted');
};

export const mountSpireZoneEditor = async (
  container,
  { spireBridge, initialRouteState, onChromeChange, onStageChange } = {}
) => {
  notifyStage({ onStageChange }, 'embed:mount', 'Starting Game Editor mount');
  markStage('mount:start');
  debugSageLog('[SageEmbed]', 'mount:start');
  globalThis.__spireSageEmbedBuild = SPIRE_SAGE_EMBED_BUILD;
  if (!container) {
    throw new Error('mountSpireZoneEditor requires a container element');
  }
  if (!spireBridge) {
    throw new Error('mountSpireZoneEditor requires a spireBridge');
  }

  unmountSpireZoneEditor(container);
  setEmbedConfig(globalThis.__SPIRE_EQSAGE_EMBED_CONFIG__ ?? {});
  markStage('mount:config-set');
  debugSageLog('[SageEmbed]', 'mount:config-set');
  notifyStage({ onStageChange }, 'embed:config', 'Embed configuration loaded');
  await renderApp(container, spireBridge, {
    initialRouteState,
    onChromeChange,
    onStageChange,
  });
  markStage('mount:rendered');
  debugSageLog('[SageEmbed]', 'mount:rendered');
  notifyStage({ onStageChange }, 'embed:mounted', 'Game Editor mounted');
};

export const unmountSpireZoneEditor = (container) => {
  const root = roots.get(container);
  if (root) {
    root.unmount();
    roots.delete(container);
  }
};
