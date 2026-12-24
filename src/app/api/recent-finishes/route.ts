import { NextResponse } from 'next/server';
import { getRecentFinishes, type RecentFinish } from '@/lib/db/queries';
import { isDatabaseMaintenanceError } from '@/lib/db';
import { withCache, withNoStore } from '@/lib/http/cache';

// The homepage's Just Finished panel (#312). As in /api/live-stats, the in-process copy caps the
// database cost per worker however many homepages are open; the shared cache only helps where a
// Cloudflare rule covers this path (docs/cloudflare.md). Errors are kept in neither.
const CACHE_TTL_MS = 15_000;
let cached: { finishes: RecentFinish[]; expiresAt: number } | null = null;

export async function GET() {
    try {
        const now = Date.now();
        if (!cached || cached.expiresAt <= now) {
            cached = { finishes: getRecentFinishes(), expiresAt: now + CACHE_TTL_MS };
        }
        return withCache(NextResponse.json({ finishes: cached.finishes }), 15, 30);
    } catch (error) {
        if (isDatabaseMaintenanceError(error)) {
            return withNoStore(NextResponse.json({ error: error.message }, { status: 503 }));
        }

        console.error('[ERROR] Recent finishes query failed:', error);
        return withNoStore(NextResponse.json({ error: 'Internal server error' }, { status: 500 }));
    }
}
