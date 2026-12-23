import fs from 'node:fs';
import path from 'node:path';
import systemDisabled from '../fixtures/bungie-system-disabled.json';

/**
 * Bungie's maintenance answer: the body prod received on 2026-11-19, which came on HTTP 503.
 * Tests that assert detection run on both statuses, since which one Bungie picks isn't ours to rely on.
 */
export const MAINTENANCE_STATUSES = [503, 200] as const;

export function maintenanceResponse(status: number = 503): Response {
    return new Response(JSON.stringify(systemDisabled), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

/** Forgets any Maintenance Pause, which lives in a file beside the test database, not in it. */
export function resetMaintenanceState(): void {
    fs.rmSync(path.join(path.dirname(process.env.RAID_TRACKER_DB_PATH!), 'maintenance-state.json'), { force: true });
}
