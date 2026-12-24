import type { Page } from '@playwright/test';

/**
 * Takes over the page's clock from now on, paused. Nothing in the page runs on a timer until
 * the spec moves the clock on, so a spec can step to either side of a delay instead of waiting
 * for it. Call `page.clock.install()` before `goto`, then this once loaded.
 */
export async function pauseClock(page: Page): Promise<void> {
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 100);
}
