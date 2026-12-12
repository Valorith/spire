import type { Page } from '@playwright/test';

// Pause one specific request and let the ordinary fixture answer it on demand.
export async function holdAchievementRequest(page: Page, pattern: string | RegExp) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const request = page.waitForRequest(pattern);
  await page.route(pattern, async route => {
    await gate;
    await route.fallback();
  }, { times: 1 });
  return {
    request,
    async resume() {
      const held = await request;
      const finished = page.waitForResponse(response => response.request() === held);
      release();
      await (await finished).finished();
    },
  };
}
