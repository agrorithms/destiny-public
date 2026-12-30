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

/**
 * How long a Maintenance Pause holds requests by default, and the grace after it. Written out, not
 * imported from src/, so a changed default fails a test. Unset the two env vars before relying on them.
 */
export const PAUSE_FIXED_SECONDS = 300;
export const PAUSE_GRACE_SECONDS = 120;

/** Where a Maintenance Pause lives: a file beside the test database, not in it. */
export function maintenanceStateFile(): string {
    return path.join(path.dirname(process.env.RAID_TRACKER_DB_PATH!), 'maintenance-state.json');
}

/** Where the snapshots shown while the database is closed live, beside the same file. */
export function maintenanceSnapshotDir(): string {
    return path.join(path.dirname(maintenanceStateFile()), 'maintenance-snapshots');
}

export function removeMaintenanceSnapshots(): void {
    fs.rmSync(maintenanceSnapshotDir(), { recursive: true, force: true });
}

/** Forgets any Maintenance Pause. */
export function resetMaintenanceState(): void {
    fs.rmSync(maintenanceStateFile(), { force: true });
}
