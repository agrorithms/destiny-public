/**
 * One-time backfill script: enrich players missing bungie_global_display_name_code.
 *
 * Targets rows where bungie_global_display_name_code IS NULL, which covers:
 *   - Players with a bungie name but no code (partial data)
 *   - Players with only a display_name (platform name, no bungie identity at all)
 *
 * For each candidate, fetches Profile component 100 from the Bungie API to get
 * the full UserInfoCard and writes back bungie_global_display_name + code.
 *
 * Usage:
 *   npx tsx scripts/backfill-player-names.ts
 *   npx tsx scripts/backfill-player-names.ts --dry-run
 *   npx tsx scripts/backfill-player-names.ts --limit 500
 *   npx tsx scripts/backfill-player-names.ts --concurrency 10
 *
 * Without --limit it does every candidate. With one that is no positive whole number it stops before it
 * asks Bungie or writes anything. A --concurrency that is no positive number means the default, 10.
 */

import path from 'path';
import { config as loadDotenv } from 'dotenv';

// Load .env before any module that reads process.env (must be first)
loadDotenv({ path: path.resolve(process.cwd(), '.env') });
loadDotenv({ path: path.resolve(process.cwd(), '.env.local'), override: false });

import { getDb } from '../src/lib/db';
import { prepareNameWrite } from '../src/lib/db/search-names';
import { getBungieClient, BungieAPIError } from '../src/lib/bungie/client';
import { processWithConcurrency } from '../src/lib/utils/concurrent';
import type { BungieClient } from '../src/lib/bungie/client';
import { arg, parsePositiveInt } from './lib/args';

// ---- CLI args ----
const DRY_RUN = process.argv.includes('--dry-run');
const LIMIT_GIVEN = process.argv.includes('--limit');
const LIMIT_TEXT = arg('--limit') ?? '';
const LIMIT = LIMIT_GIVEN ? Number(LIMIT_TEXT) : Infinity;
const CONCURRENCY = parsePositiveInt(arg('--concurrency'), 10);

// Bungie ErrorCode 5 = SystemDisabled (maintenance window).
const BUNGIE_MAINTENANCE_CODE = 5;
// ErrorCode 1601 = DestinyAccountNotFound — player is gone, mark inactive.
const BUNGIE_ACCOUNT_NOT_FOUND = 1601;

interface CandidateRow {
    membershipId: string;
    membershipType: number;
    displayName: string | null;
    bungieGlobalDisplayName: string | null;
}

interface Stats {
    total: number;
    enriched: number;      // wrote back name + code
    noIdentity: number;    // API returned no userInfo
    noBungieName: number;  // API returned userInfo but no bungieGlobalDisplayName
    deactivated: number;   // account not found, set is_active = 0
    failed: number;        // unexpected API / network error
    skipped: number;       // dry-run skipped writes
}

let maintenanceAbort = false;

async function fetchAndEnrich(
    candidate: CandidateRow,
    client: BungieClient,
    stats: Stats
): Promise<void> {
    if (maintenanceAbort) return;

    try {
        const response = await client.getProfile(
            candidate.membershipType,
            candidate.membershipId,
            [100] // Profile component — contains userInfo with bungie name + code
        );

        const userInfo = response.Response.profile?.data?.userInfo;

        if (!userInfo) {
            stats.noIdentity++;
            console.warn(
                `\n  [NO_IDENTITY] ${candidate.membershipId} (type ${candidate.membershipType}) — profile returned no userInfo`
            );
            return;
        }

        const bungieName = userInfo.bungieGlobalDisplayName;
        const bungieCode = userInfo.bungieGlobalDisplayNameCode;

        if (!bungieName || bungieCode === undefined || bungieCode === null) {
            // Player exists but has no bungie global name (some cross-save edge cases).
            // Nothing useful to write back.
            stats.noBungieName++;
            return;
        }

        if (DRY_RUN) {
            console.log(
                `\n  [DRY_RUN] Would update: ${candidate.membershipId} → ${bungieName}#${String(bungieCode).padStart(4, '0')}`
            );
            stats.skipped++;
            return;
        }

        const db = getDb();
        prepareNameWrite(db, `
            UPDATE players
            SET
                bungie_global_display_name      = ?,
                bungie_global_display_name_code = ?,
                display_name                    = COALESCE(display_name, ?)
            WHERE membership_id = ?
        `)(
            bungieName,
            bungieCode,
            userInfo.displayName || candidate.displayName,
            candidate.membershipId
        );

        stats.enriched++;
    } catch (err) {
        if (err instanceof BungieAPIError) {
            if (err.errorCode === BUNGIE_MAINTENANCE_CODE) {
                console.error('\n⛔ Bungie maintenance window detected (ErrorCode 5). Aborting.');
                maintenanceAbort = true;
                return;
            }

            if (err.errorCode === BUNGIE_ACCOUNT_NOT_FOUND) {
                if (!DRY_RUN) {
                    const db = getDb();
                    db.prepare(`UPDATE players SET is_active = 0 WHERE membership_id = ?`)
                        .run(candidate.membershipId);
                }
                stats.deactivated++;
                return;
            }

            stats.failed++;
            console.warn(
                `\n  [BUNGIE_ERR] ${candidate.membershipId} — ErrorCode ${err.errorCode}: ${err.message}`
            );
            return;
        }

        stats.failed++;
        console.warn(
            `\n  [ERROR] ${candidate.membershipId} — ${(err as Error).message}`
        );
    }
}

async function preflight(client: BungieClient): Promise<void> {
    console.log('Running preflight check...');
    try {
        await client.getManifest();
        console.log('✅ Bungie API key valid and reachable.\n');
    } catch (err) {
        if (err instanceof BungieAPIError && err.errorCode === BUNGIE_MAINTENANCE_CODE) {
            console.error('❌ Bungie is currently in a maintenance window. Try again later.');
        } else {
            console.error('❌ Preflight failed — check your BUNGIE_API_KEY and network.');
            console.error('   Error:', (err as Error).message);
        }
        process.exit(1);
    }
}

async function main() {
    // Not the default instead: a typing mistake would turn a small trial into a run over everybody.
    if (LIMIT_GIVEN && !(/^\d+$/.test(LIMIT_TEXT) && LIMIT > 0)) {
        console.error(`--limit needs a positive whole number, got "${LIMIT_TEXT}". Nothing was changed.`);
        return process.exit(1);
    }

    console.log('='.repeat(60));
    console.log('Player Name Backfill Script');
    if (DRY_RUN) console.log('MODE: DRY RUN — no writes will be made');
    console.log(`Concurrency:  ${CONCURRENCY}`);
    if (Number.isFinite(LIMIT)) console.log(`Limit:        ${LIMIT}`);
    console.log('='.repeat(60) + '\n');

    // Instantiate the client once here so any missing API key error surfaces
    // immediately and clearly, rather than being silently swallowed per-item
    // inside processWithConcurrency.
    const client = getBungieClient();

    await preflight(client);

    const db = getDb();

    // Fetch all candidates ordered newest-first (recently active players are
    // more likely to have valid accounts and be worth enriching first).
    const allCandidates = db.prepare(`
        SELECT
            membership_id   AS membershipId,
            membership_type AS membershipType,
            display_name    AS displayName,
            bungie_global_display_name AS bungieGlobalDisplayName
        FROM players
        WHERE bungie_global_display_name_code IS NULL
          AND is_active = 1
        ORDER BY discovered_at DESC
    `).all() as CandidateRow[];

    const candidates = Number.isFinite(LIMIT)
        ? allCandidates.slice(0, LIMIT)
        : allCandidates;

    console.log(`Candidates found: ${allCandidates.length.toLocaleString()}`);
    if (Number.isFinite(LIMIT)) {
        console.log(`Processing first ${candidates.length.toLocaleString()} (--limit applied)`);
    }
    console.log('');

    if (candidates.length === 0) {
        console.log('✅ Nothing to backfill.');
        process.exit(0);
    }

    const stats: Stats = {
        total: candidates.length,
        enriched: 0,
        noIdentity: 0,
        noBungieName: 0,
        deactivated: 0,
        failed: 0,
        skipped: 0,
    };

    const startTime = Date.now();
    let lastProgressLog = 0;
    const PROGRESS_INTERVAL = 100;

    await processWithConcurrency(
        candidates,
        CONCURRENCY,
        async (candidate, index) => {
            await fetchAndEnrich(candidate, client, stats);

            const completed = index + 1;
            if (completed - lastProgressLog >= PROGRESS_INTERVAL || completed === candidates.length) {
                lastProgressLog = completed;
                const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
                const rate = (completed / ((Date.now() - startTime) / 1000)).toFixed(1);
                const pct = ((completed / candidates.length) * 100).toFixed(1);
                process.stdout.write(
                    `\r  Progress: ${completed.toLocaleString()} / ${candidates.length.toLocaleString()} (${pct}%) — ${rate} req/s — ${elapsed}s elapsed   `
                );
            }
        },
        undefined,
        { collectResults: false }
    );

    const totalElapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log('\n');
    console.log('='.repeat(60));
    console.log('Backfill complete');
    console.log('='.repeat(60));
    console.log(`  Total candidates:  ${stats.total.toLocaleString()}`);
    console.log(`  Enriched:          ${stats.enriched.toLocaleString()}`);
    console.log(`  No bungie name:    ${stats.noBungieName.toLocaleString()}  (account exists, no global name)`);
    console.log(`  No identity:       ${stats.noIdentity.toLocaleString()}  (profile returned no userInfo)`);
    console.log(`  Deactivated:       ${stats.deactivated.toLocaleString()}  (account not found, set is_active=0)`);
    console.log(`  Failed:            ${stats.failed.toLocaleString()}  (unexpected errors)`);
    if (DRY_RUN) {
        console.log(`  Skipped (dry-run): ${stats.skipped.toLocaleString()}`);
    }
    console.log(`  Total time:        ${totalElapsed}s`);

    if (maintenanceAbort) {
        console.log('\n⚠️  Script aborted early due to Bungie maintenance window.');
        console.log('   Re-run once maintenance is complete — already-enriched rows will be skipped.');
        process.exit(1);
    }

    process.exit(0);
}

main().catch((err) => {
    console.error('\nFatal error:', err);
    process.exit(1);
});