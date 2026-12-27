import { expect, type APIRequestContext } from '@playwright/test';
import { RECENT_FINISHES, seedRecentFinishes } from './seed-world';

/**
 * Seeds the Just Finished finishes and waits until the server lists them: it keeps its answer for 15
 * seconds, so one it gave before the seeding may still stand. Returns the time they were seeded at,
 * Unix seconds. The caller still calls `removeRecentFinishes` when done.
 */
export async function seedListedRecentFinishes(request: APIRequestContext): Promise<number> {
    const seededAt = seedRecentFinishes();
    await expect
        .poll(async () => (await (await request.get('/api/recent-finishes')).json()).finishes?.[0]?.instanceId, { timeout: 20_000 })
        .toBe(RECENT_FINISHES[0].instanceId);
    return seededAt;
}
