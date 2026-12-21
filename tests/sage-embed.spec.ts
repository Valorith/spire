import { expect, Page, test } from '@playwright/test';

const { createPreviewServer } = require('../scripts/serve-sage-preview.js');

let previewServer: any;
let closePreviewServer: undefined | (() => Promise<void>);
let previewBaseUrl = '';

async function mockBaseApis(page: Page) {
  await page.route('**/api/v1/**', route => {
    if (!route.request().isNavigationRequest()) {
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    } else {
      route.continue();
    }
  });

  await page.route('https://api.github.com/**', route => route.abort());

  await page.route('**/api/v1/me**', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 1,
        avatar: '',
        is_admin: false,
      }),
    })
  );

  await page.route('**/api/v1/app/env**', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          is_spire_initialized: true,
          env: 'local',
          version: '1.0.0',
          features: {},
          settings: [],
          os: 'linux',
        },
      }),
    })
  );
}

async function mockEqSageEmbed(page: Page) {
  await page.route(/\/eqsage-embed\/eqsage-embed\.css(?:\?|$)/, route =>
    route.fulfill({
      status: 200,
      contentType: 'text/css',
      body: '#eqsage-native-root{display:block;}',
    })
  );

  await page.route(/\/eqsage-embed\/eqsage-embed\.js(?:\?|$)/, route =>
    route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: `
        export async function mountSpireZoneEditor(container, { spireBridge, onStageChange }) {
          window.__sageBridge = spireBridge;
          const root = document.createElement('div');
          root.id = 'eqsage-native-root';
          root.textContent = 'EQSage Embedded';
          container.appendChild(root);
          onStageChange({ uiVisible: true });
        }

        export function unmountSpireZoneEditor(container) {
          container.innerHTML = '';
        }
      `,
    })
  );
}

test.describe('Game Editor native embed', () => {
  test.beforeAll(async () => {
    const preview = createPreviewServer();
    previewServer = preview.server;
    closePreviewServer = preview.close;

    await new Promise<void>((resolve) => {
      previewServer.listen(0, '127.0.0.1', resolve);
    });

    const address = previewServer.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind sage preview server');
    }

    previewBaseUrl = `http://127.0.0.1:${address.port}`;
  });

  test.afterAll(async () => {
    if (!previewServer) {
      return;
    }

    await closePreviewServer?.();
  });

  test('lazy-loads the embed bundle and mounts without an iframe', async ({ page }) => {
    await mockBaseApis(page);
    await mockEqSageEmbed(page);

    const bundleRequests: string[] = [];
    page.on('request', request => {
      if (request.url().includes('/eqsage-embed/eqsage-embed.js')) {
        bundleRequests.push(request.url());
      }
    });

    await page.goto(`${previewBaseUrl}/`);
    await expect(page.locator('#eqsage-native-root')).toHaveCount(0);
    await expect(page.locator('.navbar')).toHaveCount(1);
    expect(bundleRequests).toHaveLength(0);

    await page.goto(`${previewBaseUrl}/sage?sageCacheBust=saved-link`);

    await expect(page.locator('iframe[title="EQSage"]')).toHaveCount(0);
    await expect(page.locator('#eqsage-native-root')).toHaveText('EQSage Embedded');
    await expect(page.locator('.navbar')).toHaveCount(0);
    expect(bundleRequests).toHaveLength(1);
    const revision = new URL(bundleRequests[0]).searchParams.get('v');
    expect(revision).toMatch(/^embed-saved-link-.+/);
    const stylesheet = await page.locator('#eqsage-embed-style').evaluate((link: HTMLLinkElement) => link.href);
    expect(new URL(stylesheet).searchParams.get('v')).toBe(revision);

    const bridgeKeys = await page.evaluate(() =>
      Object.keys((window as any).__sageBridge || {}).sort()
    );
    expect(bridgeKeys).toEqual([
      'Grid',
      'Npcs',
      'Spawn',
      'SpireApi',
      'SpireApiTypes',
      'SpireQueryBuilder',
      'Zones',
      'dismissItemPreview',
      'goHome',
      'liveApi',
      'mayManageLiveEntities',
      'mayReadZoneData',
      'mayViewLivePositions',
      'previewItem',
      'registerRouteLeaveGuard',
      'signIn',
    ]);

    const tip = page.locator('#sage-item-tooltip');
    await expect(tip).toHaveCount(1);
    await page.route('**/api/v1/items?*', route => route.fulfill({ json: [{ id: 1300, name: 'Ration' }] }));
    await page.locator('#eqsage-native-root').evaluate(root => {
      const button = document.createElement('button');
      button.textContent = 'Inspect';
      root.appendChild(button);
      (window as any).__sageBridge.previewItem(button, { id: 1300 });
    });
    await expect(tip).toBeVisible();
    await expect(tip).toContainText('Ration');
    // Dialog dismissal can remove the trigger without a pointerleave.
    await page.getByRole('button', { name: 'Inspect' }).evaluate(button => button.remove());
    await expect(tip).toBeHidden();
    await page.evaluate(() => (window as any).__sageBridge.goHome());
    await expect(page).toHaveURL(`${previewBaseUrl}/`);
    await expect(tip).toHaveCount(0);
    await expect(page.locator('.navbar')).toHaveCount(1);
    const link = page.getByRole('link', { name: 'Game Editor', exact: true });
    await expect(link).toHaveAttribute('href', '/game-editor');
    await link.click();
    await expect(page).toHaveURL(/\/game-editor$/);
    await expect(page.locator('#eqsage-native-root')).toHaveText('EQSage Embedded');
    await expect(page.locator('body')).toHaveClass(/sage-fullscreen-route/);
    await expect(page.getByRole('progressbar', { name: 'Opening Game Editor' })).toHaveCount(0);
  });
});
