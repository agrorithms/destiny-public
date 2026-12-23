import { NextResponse } from 'next/server';
import { getCrawlerStatus, getFullClearCount } from '@/lib/db/queries';
import { countActiveRaidSessions } from '@/lib/active-session/dedupe';
import { isDatabaseMaintenanceError } from '@/lib/db';
import { getBungieMaintenanceStatus } from '@/lib/bungie/maintenance';
import { withCache, withNoStore } from '@/lib/http/cache';

// Informational feed for the StatsBar — always 200, never a health check (/api/status owns that).
// Also carries the maintenance flags and the heartbeat the StatsBar falls back to
// when the crawler goes stale, plus what MaintenanceBanner needs, so browser
// tabs poll this single endpoint.

interface LiveStatsCounts {
    live: boolean;
    secondsSinceHeartbeat: number | null;
    fullClears24h: number;
    activeRaidSessions: number;
    timestamp: number;
}

// s-maxage only helps behind a CDN configured to cache /api/*; this in-process memo
// caps DB cost per worker no matter how many tabs poll. Error paths stay uncached.
// The maintenance flags stay out of it: they cost one small file read, and kept here they
// would add up to 15s to the edge cache's own delay before the site-wide banner starts, and
// leave it up as long after.
const CACHE_TTL_MS = 15_000;
let cached: { data: LiveStatsCounts; expiresAt: number } | null = null;

function readMaintenanceFlags() {
    const { active, dbQuiesceActive } = getBungieMaintenanceStatus();
    return { bungieMaintenanceActive: active, dbQuiesceActive };
}

export async function GET() {
    try {
        const now = Date.now();
        const flags = readMaintenanceFlags();

        if (!cached || cached.expiresAt <= now) {
            const crawler = getCrawlerStatus();

            cached = {
                data: {
                    live: crawler.isRunning,
                    secondsSinceHeartbeat: crawler.secondsSinceHeartbeat,
                    fullClears24h: getFullClearCount(24),
                    activeRaidSessions: countActiveRaidSessions(),
                    timestamp: now,
                },
                expiresAt: now + CACHE_TTL_MS,
            };
        }

        const response = NextResponse.json({ ...cached.data, ...flags });
        // Not cacheable during maintenance, or a copy would keep the banner up after it ends.
        return flags.bungieMaintenanceActive || flags.dbQuiesceActive
            ? withNoStore(response)
            : withCache(response, 15, 30);
    } catch (error) {
        if (isDatabaseMaintenanceError(error)) {
            return withNoStore(NextResponse.json({
                live: false,
                secondsSinceHeartbeat: null,
                fullClears24h: 0,
                activeRaidSessions: 0,
                ...readMaintenanceFlags(),
                maintenance: true,
                timestamp: Date.now(),
            }));
        }

        console.error('[ERROR] Live stats query failed:', error);
        return withNoStore(NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        ));
    }
}
