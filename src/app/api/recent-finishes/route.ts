import { NextResponse } from 'next/server';
import { getRecentFinishes, RECENT_FINISH_WINDOW_SECONDS, type RecentFinish } from '@/lib/db/queries';
import { getDb, isDatabaseMaintenanceError } from '@/lib/db';
import { getBungieMaintenanceStatus } from '@/lib/bungie/maintenance';
import { withCache, withNoStore } from '@/lib/http/cache';

/** Why nothing new may be showing. The panel holds the wording. */
export type RecentFinishesNotice = 'quiet' | 'maintenance' | 'unavailable';

export interface RecentFinishesAnswer {
    /** Empty when `notice` is 'unavailable', which says nothing about what has finished. */
    finishes: RecentFinish[];
    notice: RecentFinishesNotice | null;
}

// The homepage's Just Finished panel (#312). As in /api/live-stats, the in-process copy caps the
// database cost per worker however many homepages are open; the shared cache only helps where a
// Cloudflare rule covers this path (docs/cloudflare.md). The copy holds the rows alone: the notice is
// worked out for every request. Maintenance and unavailable can end at any moment, so those answers are
// cached nowhere; quiet is shared-cached like a normal answer.
const CACHE_TTL_MS = 15_000;
let cached: { finishes: RecentFinish[]; expiresAt: number } | null = null;

export async function GET() {
    try {
        // Throws while a Downtime Cleanup has the database closed, which a fresh copy would hide.
        getDb();

        const now = Date.now();
        if (!cached || cached.expiresAt <= now) {
            cached = { finishes: getRecentFinishes(), expiresAt: now + CACHE_TTL_MS };
        }
        const { finishes } = cached;

        if (getBungieMaintenanceStatus().active) {
            return withNoStore(NextResponse.json<RecentFinishesAnswer>({ finishes, notice: 'maintenance' }));
        }
        const cutoff = Math.floor(now / 1000) - RECENT_FINISH_WINDOW_SECONDS;
        const quiet = !finishes.some((finish) => finish.endedAt >= cutoff);
        return withCache(NextResponse.json<RecentFinishesAnswer>({ finishes, notice: quiet ? 'quiet' : null }), 15, 30);
    } catch (error) {
        if (isDatabaseMaintenanceError(error)) {
            return withNoStore(NextResponse.json<RecentFinishesAnswer>({ finishes: [], notice: 'unavailable' }));
        }

        console.error('[ERROR] Recent finishes query failed:', error);
        return withNoStore(NextResponse.json({ error: 'Internal server error' }, { status: 500 }));
    }
}
