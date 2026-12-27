import { getDb } from '../../src/lib/db';
import { insertFullPGCR, recordCrawlOutcome, upsertActiveSession, upsertPlayer } from '../../src/lib/db/queries';
import { getRaidKeyFromHash } from '../../src/lib/bungie/manifest';
import { processPGCR } from '../../src/lib/crawler/pgcr';
import { readActivityDurationSeconds, readEntryStartSeconds } from '../../src/lib/bungie/pgcr-stats';
import type { DestinyPostGameCarnageReportData } from '../../src/lib/bungie/types';
import { RAID_HASH, hoursAgo, type EntryOptions } from './pgcr-builder';

// Lives in pgcr-builder so buildPGCR shares seedRun's default; re-exported so
// tests keep importing it from here.
export { hoursAgo };

/**
 * Seeds runs through the real ingestion chokepoint.
 *
 * All four production ingestion sources funnel through `insertFullPGCR`, which
 * is where `ended_at` is derived and where `players.last_seen_at` is advanced.
 * Seeding with raw INSERTs would skip both and quietly produce rows that could
 * never exist in production — so tests would pass against data the app can't
 * create. Everything here goes through the same function the crawler calls.
 */

/**
 * One member of a seeded run. A bare membership ID takes the run-level stats;
 * the object form overrides them for that member alone, so one instance can
 * hold six different KDAs or a mixed-class fireteam.
 */
export type SeedMember = string | SeedMemberStats;

/** `characterClass` defaults to 'Warlock' and `membershipType` to 3; the stats default to the run-level ones. */
export type SeedMemberStats = { membershipId: string } & Pick<
    EntryOptions,
    'kills' | 'deaths' | 'assists' | 'characterClass' | 'membershipType'
>;

export interface SeedRunOptions {
    instanceId: string;
    /** Unix seconds the activity started. */
    period?: number;
    /** Members who finished. Each becomes a completed pgcr_players row. */
    completedBy?: SeedMember[];
    /** Members present who did not finish. */
    incompleteBy?: SeedMember[];
    activityHash?: number;
    raidKey?: string;
    /** False marks a checkpoint run, which every leaderboard excludes. */
    startedFromBeginning?: boolean;
    /** Overrides the run-level completed flag; defaults to "anyone completed". */
    completed?: boolean;
    /** Tier 1 duration. Pass null to force the Tier 2 fallback from time played. */
    activityDurationSeconds?: number | null;
    timePlayedSeconds?: number;
    startSeconds?: number | null;
    /** The pgcrs.source label; the writers use 'scanner', 'crawler', and others. Defaults to 'test'. */
    source?: string;
    /** Raw Bungie difficulty tier integer. */
    difficultyTier?: number;
    /** Count of distinct membership IDs across entries. */
    uniquePlayerCount?: number;
    /** Run-level stats, applied to every member that does not set its own. */
    kills?: number;
    deaths?: number;
    assists?: number;
    /**
     * Unix seconds the Tracker stored the run. SQLite stamps the real time on insert, so a test
     * that orders by it, or fakes the clock, has to set it. Defaults to that stamp.
     */
    foundAt?: number;
}

export function seedRun(options: SeedRunOptions): void {
    const {
        instanceId,
        period = hoursAgo(2),
        completedBy = [],
        incompleteBy = [],
        activityHash = RAID_HASH,
        raidKey = getRaidKeyFromHash(activityHash),
        startedFromBeginning = true,
        completed = completedBy.length > 0,
        activityDurationSeconds = 1800,
        timePlayedSeconds = 1800,
        startSeconds = 0,
        source = 'test',
        difficultyTier,
        uniquePlayerCount,
        kills: runKills = 100,
        deaths: runDeaths = 2,
        assists: runAssists = 40,
        foundAt,
    } = options;

    const members = [
        ...completedBy.map((member) => ({ ...toMember(member), completed: true })),
        ...incompleteBy.map((member) => ({ ...toMember(member), completed: false })),
    ];

    insertFullPGCR(
        {
            instanceId,
            activityHash,
            raidKey,
            period,
            // Always 0: Bungie reports startingPhaseIndex as 0 on every run, and the
            // writer coerces it with `|| 0` anyway. Checkpoint runs are expressed through
            // startedFromBeginning, which is what the leaderboards actually filter on.
            startingPhaseIndex: 0,
            activityWasStartedFromBeginning: startedFromBeginning,
            completed,
            playerCount: members.length,
            source,
            activityDurationSeconds,
            difficultyTier,
            uniquePlayerCount,
        },
        members.map((member) => ({
            instanceId,
            membershipId: member.membershipId,
            membershipType: member.membershipType ?? 3,
            displayName: `Guardian-${member.membershipId}`,
            bungieGlobalDisplayName: `Guardian-${member.membershipId}`,
            characterClass: member.characterClass ?? 'Warlock',
            lightLevel: 2010,
            completed: member.completed,
            kills: member.kills ?? runKills,
            deaths: member.deaths ?? runDeaths,
            assists: member.assists ?? runAssists,
            timePlayedSeconds,
            startSeconds,
        }))
    );

    if (foundAt !== undefined) {
        getDb().prepare('UPDATE pgcrs SET fetched_at = ? WHERE instance_id = ?').run(foundAt, instanceId);
    }
}

function toMember(member: SeedMember): SeedMemberStats {
    return typeof member === 'string' ? { membershipId: member } : member;
}

/**
 * Registers a player in the `players` table so the leaderboard's LEFT JOIN finds
 * a name. Seeding a run alone does not do this — in production a player is only
 * added once crawled — which is exactly why the join is a LEFT one.
 */
export function seedPlayer(
    membershipId: string,
    bungieGlobalDisplayName?: string,
    bungieGlobalDisplayNameCode?: number
): void {
    upsertPlayer({
        membershipId,
        membershipType: 3,
        displayName: bungieGlobalDisplayName ?? `Guardian-${membershipId}`,
        bungieGlobalDisplayName,
        bungieGlobalDisplayNameCode,
    });
}

/** seedRun for a test that cares when the raid ended rather than when it began. */
export function seedRunEndingAt(
    endedAt: number,
    options: Omit<SeedRunOptions, 'period' | 'activityDurationSeconds'>
): void {
    const activityDurationSeconds = 1800;
    seedRun({ ...options, period: endedAt - activityDurationSeconds, activityDurationSeconds });
}

let raidersSeeded = 0;

/**
 * A Tracked Player whose newest stored raid ended at `lastSeenAt` (Unix seconds), which is what sets
 * `last_seen_at`. The rest is crawl scheduling state, set directly: the crawler's own writer stamps
 * the current time, and a test needs times that differ.
 */
export function seedRaider(
    membershipId: string,
    options: { lastSeenAt: number; lastAttemptAt?: number; nextEligibleAt?: number; active?: boolean }
): void {
    raidersSeeded += 1;
    seedPlayer(membershipId);
    seedRunEndingAt(options.lastSeenAt, {
        instanceId: `${18_000_000_000 + raidersSeeded}`,
        source: 'crawler',
        completedBy: [membershipId],
    });
    getDb()
        .prepare('UPDATE players SET last_attempt_at = ?, next_eligible_at = ?, is_active = ? WHERE membership_id = ?')
        .run(options.lastAttemptAt ?? 0, options.nextEligibleAt ?? null, options.active === false ? 0 : 1, membershipId);
}

/**
 * A known player the crawler is holding off because their profile was private when it last
 * looked: a `players` row in session privacy backoff for the next hour. No production writer
 * outside the crawler's `recordSessionCheck` sets this, so the test sets it directly.
 */
export function seedPrivacyBackoff(membershipId: string, bungieGlobalDisplayName = 'Private#0001'): void {
    seedPlayer(membershipId, bungieGlobalDisplayName, 1);
    getDb()
        .prepare('UPDATE players SET session_privacy_backoff = 1, next_session_eligible_at = unixepoch() + 3600 WHERE membership_id = ?')
        .run(membershipId);
}

/**
 * A player in crawl backoff, written by the crawler's own writer (a private-history outcome), so
 * the row carries everything a real backoff does.
 */
export function seedCrawlBackoff(membershipId: string, bungieGlobalDisplayName = 'Backoff#0001'): void {
    seedPlayer(membershipId, bungieGlobalDisplayName, 1);
    recordCrawlOutcome(membershipId, 'privacy');
}

/** The current Unix time in whole seconds, the unit SQLite's `unixepoch()` stores. */
export function nowSec(): number {
    return Math.floor(Date.now() / 1000);
}

/**
 * Seeds an Active Session row through the crawler's own writer, `upsertActiveSession`: a
 * Salvation's Edge run with the Roster exactly as Bungie's transitory data sends it, no
 * membership type on any member. `ageSeconds` moves checked_at back, the one thing no
 * production writer does, so a test can make the row stale.
 */
export function seedActiveSession(
    anchorId: string,
    options: { roster?: string[]; ageSeconds?: number } = {}
): void {
    const roster = options.roster ?? [anchorId];
    upsertActiveSession({
        membershipId: anchorId,
        membershipType: 3,
        displayName: `Guardian-${anchorId}`,
        activityHash: RAID_HASH,
        activityModeType: 4,
        raidKey: 'salvations_edge',
        startedAt: new Date(Date.now() - 40 * 60_000).toISOString(),
        partyMembersJson: JSON.stringify(roster.map((membershipId) => ({ membershipId, emblemHash: 0, status: 1 }))),
        playerCount: roster.length,
    });
    if (options.ageSeconds) {
        getDb()
            .prepare('UPDATE active_sessions SET checked_at = ? WHERE membership_id = ?')
            .run(nowSec() - options.ageSeconds, anchorId);
    }
}

/**
 * Ingests a real captured PGCR through the same path the crawler uses.
 *
 * Mirrors the body of `fetchAndStorePGCR` minus the network call — the mapping
 * from Bungie's entry shape to our storage shape is duplicated there rather than
 * extracted, so this reproduces it exactly. If that mapping ever changes, this
 * must change with it.
 */
export function seedFromFixture(pgcr: DestinyPostGameCarnageReportData, source = 'test'): void {
    const processed = processPGCR(pgcr);

    insertFullPGCR(
        {
            instanceId: processed.instanceId,
            activityHash: processed.activityHash,
            raidKey: processed.raidKey,
            period: processed.period,
            startingPhaseIndex: pgcr.startingPhaseIndex || 0,
            activityWasStartedFromBeginning: pgcr.activityWasStartedFromBeginning || false,
            completed: processed.completed,
            playerCount: pgcr.entries.length,
            source,
            activityDurationSeconds: readActivityDurationSeconds(pgcr.entries),
            difficultyTier: processed.difficultyTier,
            uniquePlayerCount: processed.uniquePlayerCount,
        },
        pgcr.entries.map((entry) => ({
            instanceId: processed.instanceId,
            membershipId: entry.player.destinyUserInfo.membershipId,
            membershipType: entry.player.destinyUserInfo.membershipType,
            displayName: entry.player.destinyUserInfo.displayName,
            bungieGlobalDisplayName: entry.player.destinyUserInfo.bungieGlobalDisplayName,
            characterClass: entry.player.characterClass || 'Unknown',
            lightLevel: entry.player.lightLevel || 0,
            completed: entry.values?.completed?.basic?.value === 1,
            kills: entry.values?.kills?.basic?.value || 0,
            deaths: entry.values?.deaths?.basic?.value || 0,
            assists: entry.values?.assists?.basic?.value || 0,
            timePlayedSeconds: entry.values?.timePlayedSeconds?.basic?.value || 0,
            startSeconds: readEntryStartSeconds(entry),
        }))
    );
}

/** Raw row read, for asserting what the writer actually persisted. */
export function readPgcrRow(instanceId: string): Record<string, unknown> | undefined {
    return getDb()
        .prepare('SELECT * FROM pgcrs WHERE instance_id = ?')
        .get(instanceId) as Record<string, unknown> | undefined;
}
