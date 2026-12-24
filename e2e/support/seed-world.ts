import { getDb } from '../../src/lib/db';
import { deleteActiveSessionForPlayer, upsertActiveSession } from '../../src/lib/db/queries';
import { hoursAgo, seedPlayer, seedRun } from '../../tests/helpers/seed';
import { DP_EPIC, RAID_HASH, VOG_MASTER, VOG_NORMAL } from '../../tests/helpers/pgcr-builder';
import { fixtureRunId } from './fixture-db';

/**
 * The fixture world every e2e spec asserts against.
 *
 * Runs go in through `seedRun` from tests/helpers — deliberately shared with the
 * Vitest suite rather than reimplemented, because that helper funnels through
 * `insertFullPGCR`, the same chokepoint all four production ingestion sources
 * use. A private e2e seeder would drift, and drift in seeding is how a green
 * suite ends up asserting against rows production could never create. See
 * tests/README.md for the constraint that keeps tests/helpers usable from here.
 *
 * This module reaches `src/lib/db` on import, so it must only ever be loaded
 * *after* ./fixture-db.ts has set RAID_TRACKER_DB_PATH — see the note there.
 */

/**
 * A freshness window for checking the Tracker after a profile view: a day is far longer than
 * any window the app uses, so "no row" means none at all.
 */
export const ANY_AGE_SECONDS = 86_400;

/** Two raids with non-overlapping rosters, so filtering to one is visibly different. */
export const RAID_A = {
    key: 'salvations_edge',
    hash: 2192826039,
    name: "Salvation's Edge",
} as const;

export const RAID_B = {
    key: 'crotas_end',
    hash: 1566480315,
    name: "Crota's End",
} as const;

/**
 * A raid as the session seeders need it: the stored key, an activity hash, and the heading
 * the page renders. RAID_A and RAID_B keep `as const` rather than this type, because
 * FASTEST_CLEARS is keyed by their literal keys; they still fit it.
 */
export interface FixtureRaid {
    key: string;
    hash: number;
    name: string;
}

/**
 * Two raids no other spec seeds, adjacent in the page's raid list, for the section-order
 * spec. Using raids of their own means the spec's counts cannot be perturbed by the
 * fireteams other specs leave live on RAID_A and RAID_B.
 */
export const ORDER_EARLIER_RAID: FixtureRaid = {
    key: 'vault_of_glass',
    hash: 3881495763,
    name: 'Vault of Glass',
};

export const ORDER_LATER_RAID: FixtureRaid = {
    key: 'deep_stone_crypt',
    hash: 910380154,
    name: 'Deep Stone Crypt',
};

/**
 * A raid key the page's raid list does not know: what the page sees if a raid is added to
 * `RAID_DEFINITIONS` but not to the page. The hash is in no raid definition either, so the
 * API names it after the activity mode (4, "Raid"), which is the heading the page renders.
 */
export const UNLISTED_RAID: FixtureRaid = {
    key: 'e2e_unlisted_raid',
    hash: 1,
    name: 'Raid',
};

/**
 * A second unlisted raid with the same rendered name as UNLISTED_RAID, so two raid keys
 * share one display name: the case that would merge two raids into one section if the page
 * grouped by name.
 */
export const UNLISTED_NAMESAKE_RAID: FixtureRaid = {
    key: 'e2e_unlisted_namesake_raid',
    hash: 2,
    name: 'Raid',
};

/**
 * A raid only the list-view spec seeds, so its row count and row order cannot be perturbed
 * by the fireteams other specs leave live for 900 seconds.
 */
export const LIST_RAID: FixtureRaid = {
    key: 'garden_of_salvation',
    hash: 2659723068,
    name: 'Garden of Salvation',
};

/**
 * A raid only the expandable-rows spec seeds (#158). Its spec seeds a fireteam again partway
 * through to grow its Roster, so nothing else may share the raid.
 */
export const EXPAND_RAID: FixtureRaid = {
    key: 'last_wish',
    hash: 2122313384,
    name: 'Last Wish',
};

/**
 * Two raids only the section-collapse spec seeds (#159). Its assertions cover every section the
 * raid filter leaves visible, so it filters the page down to these two, and no other spec's
 * fireteams can be among them.
 */
export const COLLAPSE_RAID: FixtureRaid = {
    key: 'root_of_nightmares',
    hash: 2381413764,
    name: 'Root of Nightmares',
};

export const COLLAPSE_OTHER_RAID: FixtureRaid = {
    key: 'kings_fall',
    hash: 1374392663,
    name: "King's Fall",
};

/**
 * A third raid only the section-collapse spec seeds: one fireteam it ends and reseeds, so the
 * raid leaves the API's response and comes back. No other spec's fireteams may share it, or
 * ending this spec's fireteam would leave the section on the page.
 */
export const REAPPEAR_RAID: FixtureRaid = {
    key: 'the_desert_perpetual',
    hash: 2586252122,
    name: 'The Desert Perpetual',
};

/**
 * A raid no spec seeds, ever: the section-collapse spec filters the page down to it to get a
 * page with no raid sections at all. Seeding it anywhere breaks that spec.
 */
export const UNSEEDED_RAID: FixtureRaid = {
    key: 'vow_of_the_disciple',
    hash: 2906950631,
    name: 'Vow of the Disciple',
};

/**
 * A raid only the copy-join-code spec seeds (#160). Its rows' buttons are found by fireteam, and
 * its no-button row is checked against the rows around it, so no other spec's fireteams may
 * share it.
 */
export const COPY_RAID: FixtureRaid = {
    key: 'pantheon_calus_resplendent',
    hash: 1516551982,
    name: 'Pantheon: Calus Resplendent',
};

/**
 * A second raid only the copy-join-code spec seeds (#160): its section holds exactly two rows,
 * so the spec knows which is the list's first and which its last. Seeded by its own hash,
 * 747671496. `RAID_DEFINITIONS` has also listed 2530656885 under this raid, a hash that names
 * Pantheon: Morgeth Surpassing (SIZE_RAID); fix/manifest-dupe-2530656885 removes that listing.
 * Seeding by 747671496 keeps the two sections apart either way.
 */
export const COPY_EDGE_RAID: FixtureRaid = {
    key: 'pantheon_insurrection_prime_revolutionary',
    hash: 747671496,
    name: 'Pantheon: Insurrection Prime Revolutionary',
};

/**
 * A raid only the fireteam-size spec seeds (#161), with one fireteam of each size from 1 to 6:
 * its section's rows are counted as chips hide them, so no other spec's fireteams may share it.
 *
 * Seeded by its hash, 2530656885, which the API names Pantheon: Morgeth Surpassing; the section
 * groups by the stored raid_key, this key. RAID_DEFINITIONS has also listed that hash under
 * Insurrection Prime, with Morgeth's later entry winning the name; fix/manifest-dupe-2530656885
 * removes that listing. COPY_EDGE_RAID seeds Insurrection Prime by its own hash, 747671496, so the
 * two sections never meet either way.
 */
export const SIZE_RAID: FixtureRaid = {
    key: 'pantheon_morgeth_surpassing',
    hash: 2530656885,
    name: 'Pantheon: Morgeth Surpassing',
};

interface FixturePlayer {
    membershipId: string;
    name: string;
    code: number;
    /** Completions to seed on RAID_A. */
    raidA?: number;
    /** Completions to seed on RAID_B. */
    raidB?: number;
    /**
     * The Clear Time of each of this player's runs, in seconds, in seeding order. One
     * entry per run, so its length matches the player's count.
     */
    clearTimes: number[];
}

/**
 * Membership ids are namespaced per concern so no two specs can collide on the
 * `active_sessions` primary key or on a rate-limit cooldown keyed by player.
 * Serial execution makes that unnecessary today; the convention exists so
 * raising `workers` later stays a config change. See the plan's D2.
 */
export const LEADERBOARD_PLAYERS: FixturePlayer[] = [
    // Deliberately the top of the board so the Name#Code assertions do not
    // depend on the default page limit.
    { membershipId: '4611686018400010001', name: 'FixtureAlpha', code: 4242, raidA: 3, clearTimes: [2400, 2000, 2700] },
    // A low code, to pin the zero-padding in formatBungieDisplayName. A raw
    // "Name#7" here would be wrong; it must render "Name#0007".
    { membershipId: '4611686018400010002', name: 'FixtureBravo', code: 7, raidA: 2, clearTimes: [2100, 2200] },
    { membershipId: '4611686018400010003', name: 'FixtureCharlie', code: 1111, raidA: 1, clearTimes: [1500] },
    // Non-overlapping with the RAID_A set: filtering must swap the board wholesale.
    { membershipId: '4611686018400010011', name: 'FixtureDelta', code: 2222, raidB: 3, clearTimes: [3000, 3300, 3100] },
    { membershipId: '4611686018400010012', name: 'FixtureEcho', code: 3333, raidB: 2, clearTimes: [1900, 1260] },
    { membershipId: '4611686018400010013', name: 'FixtureFoxtrot', code: 4444, raidB: 1, clearTimes: [2900] },
];

/**
 * The Fastest Clears boards the Clear Times above produce: each player's fastest run,
 * fastest first, as `formatRunDuration` renders it. Ordered against the Full Clears
 * boards on purpose — the player with the fewest clears is the fastest — so a tab
 * that showed the count board under the Fastest Clears heading could not pass.
 *
 * Alpha's and Echo's fastest is not their first run, so a board that took a
 * player's first or last run rather than their fastest could not pass either.
 */
export const FASTEST_CLEARS = {
    [RAID_A.key]: [
        ['FixtureCharlie#1111', '25:00'],
        ['FixtureAlpha#4242', '33:20'],
        ['FixtureBravo#0007', '35:00'],
    ],
    [RAID_B.key]: [
        ['FixtureEcho#3333', '21:00'],
        ['FixtureFoxtrot#4444', '48:20'],
        ['FixtureDelta#2222', '50:00'],
    ],
} as const;

/**
 * The Difficulty world (#41): one run per player, each on a version of Vault of Glass or The
 * Desert Perpetual, so selecting a Difficulty visibly swaps who is on those raids' cards.
 * Difficulty comes from the activity hash. GOLF's Normal run has Feats on (`difficulty_tier` 2),
 * the shape that used to count as Master, so the Normal and Master assertions both cover it.
 *
 * Vault of Glass and The Desert Perpetual have no other PGCRs in this world (the active-session
 * specs that use them write `active_sessions`, a different table). One clear each keeps these
 * players under FixtureAlpha's three on the Total Clears board.
 */
export const DIFFICULTY_VOG = { key: 'vault_of_glass', name: 'Vault of Glass' } as const;
export const DIFFICULTY_DP = { key: 'the_desert_perpetual', name: 'The Desert Perpetual' } as const;

export const DIFFICULTY_PLAYERS = {
    /** Vault of Glass: Standard, with Feats on. Normal. */
    normal: { membershipId: '4611686018400010021', name: 'FixtureGolf', code: 5555, hash: VOG_NORMAL, difficultyTier: 2 },
    /** Vault of Glass: Master. */
    master: { membershipId: '4611686018400010022', name: 'FixtureHotel', code: 6666, hash: VOG_MASTER, difficultyTier: 0 },
    /** The Desert Perpetual (Epic): Standard. */
    epic: { membershipId: '4611686018400010023', name: 'FixtureIndia', code: 7777, hash: DP_EPIC, difficultyTier: 0 },
} as const;

export function difficultyPlayerName(player: keyof typeof DIFFICULTY_PLAYERS): string {
    const { name, code } = DIFFICULTY_PLAYERS[player];
    return `${name}#${code}`;
}

/**
 * The Raid Activity chart's runs (#194, #195): what `/activity` draws in the seeded world.
 *
 * Every run of the leaderboard world above starts an hour ago, inside the two hours the
 * chart leaves uncounted, so on its own the chart would be a flat line. These give it a
 * shape, all but the last inside its 7-day window:
 *
 * - **the peak**: {@link ACTIVITY_PEAK_RAIDS} runs covering exactly one clock hour two
 *   days back, so the busiest hour averages exactly that many raids in progress;
 * - a run of two and a half hours four days back, which reads 1, 1 and 0.5;
 * - one hour-long run a day for the six days before today, a small daily rhythm;
 * - **the 24-hour peak** (#195): {@link ACTIVITY_RECENT_PEAK_RAIDS} runs of 20 minutes six
 *   hours back, the only counted runs in the last 24 hours, so its busiest 10 minutes
 *   averages exactly that many. Over 30 days the busiest 3 hours is the 7-day peak's,
 *   three hour-long runs in one 3-hour step: exactly 1;
 * - **the oldest report** (#195): an hour-long run {@link ACTIVITY_OLDEST_DAYS} days back,
 *   the oldest PGCR in the world. The chart starts counting 6 hours after the oldest report
 *   (cleanup deletes by start, so earlier steps would read low), so the 30-day chart shades
 *   its first ten days as having no data, while 24 hours and 7 days are drawn whole;
 * - **a run too recent to count** (#196): 20 minutes, ended 40 minutes before the seed ran,
 *   so the Provisional estimate has a raid to scale up (it is the only run of these that is
 *   not counted, and so the only one the dashed line can show).
 *
 * - **the other raids** (#198): hour-long runs of {@link ACTIVITY_OTHER_RAIDS}, each starting
 *   at least 4 hours from any other run and 36 hours back or more, so they lift neither the
 *   hourly peak nor any 3-hour step past the peaks above and touch nothing in the last 24
 *   hours. Over 7 or 30 days, King's Fall has 4 raid-hours, Vault of Glass 3, Last Wish 2 and
 *   Crota's End 1, behind Salvation's Edge's 12 and a bit, so the per-raid panel's default
 *   is those three in that order; over 24 hours only Salvation's Edge has run at all.
 *
 * - **the Scopes** (#204): some of the runs above are Fresh Runs, and some of those Full
 *   Clears ({@link ActivityRunKind}); every other run is a Checkpoint Run nobody finished.
 *   They were re-flagged rather than added, so All Attempts — what every spec before #204
 *   reads — is exactly what it was. Of the peak's three Salvation's Edge runs one is a Full
 *   Clear and one an unfinished Fresh Run, as is the daily run 54 hours back; both Last Wish
 *   runs are Full Clears; Vault of Glass's run 40 hours back is an unfinished Fresh Run. So
 *   over 7 days the busiest hour is 3 under All Attempts, 2 under Fresh Runs and 1 under
 *   Full Clears ({@link ACTIVITY_SCOPE_PEAKS}), and the default raids are Salvation's Edge,
 *   Last Wish and Vault of Glass under Fresh Runs and Last Wish and Salvation's Edge under
 *   Full Clears ({@link ACTIVITY_SCOPE_TOP_RAIDS}). Salvation's Edge has one Full Clear in
 *   the training week against the e2e server's minimum of 6, so it is estimated under All
 *   Attempts and not under Full Clears.
 *
 * Every Checkpoint Run and Fresh Run here was finished by nobody, and every run is by members
 * no `players` row names. The Full Clears are finished by their member, so each is a
 * Completion — but each started 44 hours back or more, past the 24 hours that every
 * leaderboard, Fastest Clears and Difficulty spec reads (the leaderboard's default window,
 * which no spec moves), so no board those specs see can count them. Their member ids and
 * instance ids carry the `92` namespace, which no spec file claims (`81`–`91` and `93` belong to the
 * files that seed active sessions; docs/e2e-coverage.md lists them), so they collide with no
 * spec's players or runs.
 */
export const ACTIVITY_PEAK_RAIDS = 3;

/**
 * The raids that run besides RAID_A in the Raid Activity world (#198), most active first, and
 * the hours back from the seed's clock hour that each one's hour-long runs start. The names are
 * what the raid picker and the legend show. `kinds` (#204) names the runs that are not
 * Checkpoint Runs, by the hours back they start.
 */
export const ACTIVITY_OTHER_RAIDS: ReadonlyArray<
    FixtureRaid & { hoursBack: readonly number[]; kinds?: Readonly<Record<number, ActivityRunKind>> }
> = [
    { key: 'kings_fall', hash: 1374392663, name: "King's Fall", hoursBack: [36, 60, 84, 108] },
    { key: 'vault_of_glass', hash: 3881495763, name: 'Vault of Glass', hoursBack: [40, 64, 88], kinds: { 40: 'fresh' } },
    { key: 'last_wish', hash: 2122313384, name: 'Last Wish', hoursBack: [44, 68], kinds: { 44: 'fullClear', 68: 'fullClear' } },
    { key: 'crotas_end', hash: 1566480315, name: "Crota's End", hoursBack: [72] },
];

/**
 * How a Raid Activity run began and ended (#204). Absent, a Checkpoint Run nobody finished.
 * `fresh` is a Fresh Run nobody finished; `fullClear` a Fresh Run its member finished.
 */
export type ActivityRunKind = 'checkpoint' | 'fresh' | 'fullClear';

/** The 7-day chart's busiest hour under each Scope (#204), in raids in progress. */
export const ACTIVITY_SCOPE_PEAKS = { all: ACTIVITY_PEAK_RAIDS, fresh: 2, full: 1 } as const;

/** The per-raid panel's default raids over 7 days under each Scope (#204), most first. */
export const ACTIVITY_SCOPE_TOP_RAIDS = {
    all: ['salvations_edge', 'kings_fall', 'vault_of_glass'],
    fresh: ['salvations_edge', 'last_wish', 'vault_of_glass'],
    full: ['last_wish', 'salvations_edge'],
} as const;

/**
 * The class and stats of each kind of run's one member (#200), so the Raid Stats tab's KDA and
 * class split differ by Scope. Raids in Progress counts instances, not players or their stats, so
 * nothing the chart draws moved; no new instance was added. The Full Clears keep the seeder's
 * defaults, the stats every leaderboard-world run has: a Warlock at (100 + 40) / 2 = 70.
 */
const ACTIVITY_MEMBER_BY_KIND: Readonly<Record<ActivityRunKind, { characterClass: string; kills: number; deaths: number; assists: number }>> = {
    checkpoint: { characterClass: 'Titan', kills: 10, deaths: 2, assists: 0 },
    fresh: { characterClass: 'Hunter', kills: 50, deaths: 2, assists: 10 },
    fullClear: { characterClass: 'Warlock', kills: 100, deaths: 2, assists: 40 },
};

/**
 * What the Raid Stats tab (#200) shows for Salvation's Edge over 7 days. Its Full Clears are the
 * leaderboard world's six (Clear Times 25:00 to 45:00, an hour back) and the peak's one (an hour
 * long, 48 hours back): seven, so its Clear Time is 25th 33:20, Median 36:40, 75th 45:00 by nearest
 * rank. Its Player-Runs are one per run: those seven Warlocks at KDA 70, the two unfinished Fresh
 * Runs' Hunters at 30 (the peak's and the daily run 54 hours back), and the ten Checkpoint Runs'
 * Titans at 5 (the peak's, the 100-hour one, five daily runs, the two 24-hour peak runs and the
 * run too recent to count). The 30-day tab shows Full Clears, the same seven.
 */
export const RAID_STATS_WEEK = {
    raid: RAID_A,
    clearTime: {
        sample: '7 Full Clears',
        figures: [['Fastest', '25:00'], ['25th', '33:20'], ['Median', '36:40'], ['75th', '45:00']],
    },
    scopes: {
        all: {
            sample: '19 player-runs',
            figures: [['25th', '5.00'], ['Median', '5.00'], ['75th', '70.00'], ['Aggregate', '31.58']],
            classes: 'Titan 52.6% · Warlock 36.8% · Hunter 10.5%',
        },
        fresh: {
            sample: '9 player-runs',
            figures: [['25th', '70.00'], ['Median', '70.00'], ['75th', '70.00'], ['Aggregate', '61.11']],
            classes: 'Warlock 77.8% · Hunter 22.2%',
        },
        full: {
            sample: '7 player-runs',
            figures: [['25th', '70.00'], ['Median', '70.00'], ['75th', '70.00'], ['Aggregate', '70.00']],
            classes: 'Warlock 100%',
        },
    },
} as const;

/**
 * A raid with one run in every window (#200): The Desert Perpetual's Epic Full Clear from the
 * Difficulty world, so its card reads too few in both the Clear Time panel and the scope's.
 */
export const RAID_STATS_TOO_FEW = DIFFICULTY_DP;

/** How the peak's {@link ACTIVITY_PEAK_RAIDS} runs began and ended (#204). */
const ACTIVITY_PEAK_KINDS: readonly ActivityRunKind[] = ['fullClear', 'fresh', 'checkpoint'];

/** How many runs make the 24-hour range's busiest 10 minutes. */
export const ACTIVITY_RECENT_PEAK_RAIDS = 2;

/** How many days back the world's oldest PGCR started. */
export const ACTIVITY_OLDEST_DAYS = 20;

function seedActivityRuns(): void {
    const hour = 3600;
    const nowSeconds = Math.floor(Date.now() / 1000);
    const thisHour = Math.floor(nowSeconds / hour) * hour;
    const runs: Array<{ start: number; seconds: number; raid?: FixtureRaid; kind?: ActivityRunKind }> = [
        ...ACTIVITY_PEAK_KINDS.map((kind) => ({ start: thisHour - 48 * hour, seconds: hour, kind })),
        { start: thisHour - 100 * hour, seconds: 2.5 * hour },
        // The second day's, 54 hours back, is a Fresh Run (#204).
        ...Array.from({ length: 6 }, (_, day) => ({
            start: thisHour - ((day + 1) * 24 + 6) * hour,
            seconds: hour,
            kind: day === 1 ? ('fresh' as const) : undefined,
        })),
        ...Array.from({ length: ACTIVITY_RECENT_PEAK_RAIDS }, () => ({ start: thisHour - 6 * hour, seconds: hour / 3 })),
        { start: thisHour - ACTIVITY_OLDEST_DAYS * 24 * hour, seconds: hour },
        // The Provisional estimate (#196): a 20-minute run that ended 40 minutes before the seed
        // ran, so its steps are too recent to count and only the dashed line can show it. Placed
        // from the clock rather than the clock hour so it stays under 2 hours old for the 80
        // minutes after seeding that the suite needs.
        { start: nowSeconds - hour, seconds: hour / 3 },
        // Appended, so the instance and member ids above are what they were before #198.
        ...ACTIVITY_OTHER_RAIDS.flatMap((raid) =>
            raid.hoursBack.map((back) => ({ start: thisHour - back * hour, seconds: hour, raid, kind: raid.kinds?.[back] }))
        ),
    ];

    runs.forEach((run, index) => {
        const kind = run.kind ?? 'checkpoint';
        const member = { membershipId: `92000000000000${String(index + 1).padStart(2, '0')}`, ...ACTIVITY_MEMBER_BY_KIND[kind] };
        seedRun({
            instanceId: `9200${index + 1}`,
            activityHash: (run.raid ?? RAID_A).hash,
            raidKey: (run.raid ?? RAID_A).key,
            ...(kind === 'fullClear' ? { completedBy: [member] } : { incompleteBy: [member] }),
            startedFromBeginning: kind !== 'checkpoint',
            period: run.start,
            activityDurationSeconds: run.seconds,
            timePlayedSeconds: run.seconds,
        });
    });
}

/**
 * Proves the *running server* opened this run's fixture database — not just
 * that this process did, and not a database left behind by an earlier run.
 * Searched for through /api/players/search, which reads local SQLite only and is
 * `no-store`, so a hit cannot come from a cache.
 *
 * The name carries the per-run nonce precisely so a stale server fails loudly.
 */
export const CANARY_MEMBERSHIP_ID = '4611686018409990001';
export const CANARY_CODE = 9999;

export function canaryName(): string {
    return `E2eCanary${fixtureRunId()}`;
}

export function canaryDisplayName(): string {
    return `${canaryName()}#${CANARY_CODE}`;
}

/**
 * Seeded once, before the server boots. Everything here is time-relative
 * (`hoursAgo`) because every leaderboard query filters on a cutoff derived from
 * Date.now() — a fixed timestamp would age out of the window.
 */
export function seedStaticWorld(): void {
    seedPlayer(CANARY_MEMBERSHIP_ID, canaryName(), CANARY_CODE);

    let instance = 1;
    for (const player of LEADERBOARD_PLAYERS) {
        seedPlayer(player.membershipId, player.name, player.code);
        let run = 0;

        for (const [raid, count] of [
            [RAID_A, player.raidA ?? 0],
            [RAID_B, player.raidB ?? 0],
        ] as const) {
            for (let i = 0; i < count; i++) {
                seedRun({
                    instanceId: `9000${instance++}`,
                    activityHash: raid.hash,
                    raidKey: raid.key,
                    completedBy: [player.membershipId],
                    // Well inside the narrowest time window the UI offers, so no
                    // spec has to care which range the slider defaults to. Every Clear
                    // Time is under an hour, so each run has ended by now.
                    period: hoursAgo(1),
                    activityDurationSeconds: player.clearTimes[run++],
                });
            }
        }
    }

    for (const player of Object.values(DIFFICULTY_PLAYERS)) {
        seedPlayer(player.membershipId, player.name, player.code);
        seedRun({
            instanceId: `9000${instance++}`,
            activityHash: player.hash,
            completedBy: [player.membershipId],
            difficultyTier: player.difficultyTier,
            period: hoursAgo(1),
            activityDurationSeconds: 1800,
        });
    }

    seedActivityRuns();
}

export interface SeedPlayerSessionOptions {
    membershipId: string;
    name: string;
    code: number;
    raid?: FixtureRaid;
    /**
     * Extra roster members, beyond the player themselves. Deliberately takes raw
     * membership ids and nothing else: this mirrors what Bungie's transitory
     * component actually sends for a teammate we have never seen, which is the
     * state the resolve flow exists to repair. Members named here are NOT seeded
     * into `players` — a spec that wants them known must seed them itself.
     */
    extraMembers?: string[];
}

/**
 * Seeds a single player with an active session. Like seedFireteams but for one
 * specific player — used when a spec needs a known membership ID rather than a
 * generated one.
 */
export function seedPlayerWithSession(options: SeedPlayerSessionOptions): void {
    const { membershipId, name, code, raid = RAID_A, extraMembers = [] } = options;
    seedPlayer(membershipId, name, code);

    const partyMembers = [
        { membershipId, displayName: name, status: 1 },
        // displayName === membershipId is what Bungie sends when it has no name
        // for a party member, and is what makes enrichPartyMembersFromJson fall
        // through to the raw id rather than to an "api name".
        ...extraMembers.map((id) => ({ membershipId: id, displayName: id, status: 1 })),
    ];

    upsertActiveSession({
        membershipId,
        membershipType: 3,
        displayName: name,
        activityHash: raid.hash,
        activityModeType: 4,
        raidKey: raid.key,
        startedAt: new Date(hoursAgo(0.5) * 1000).toISOString(),
        partyMembersJson: JSON.stringify(partyMembers),
        playerCount: partyMembers.length,
    });
}

export interface SeedFireteamsOptions {
    /** How many distinct fireteams to create. */
    count: number;
    /** Members per fireteam. Six is a full raid roster. */
    size?: number;
    /** Namespace for membership ids and display names, so specs cannot collide. */
    prefix: string;
    raid?: FixtureRaid;
    /**
     * The seat, from 0, whose member is the Fireteam Leader: seeded with status 9
     * (FireteamMember 1 + PartyLeader 8), as Bungie sends it. Leave it out and every member
     * is status 1, so the fireteam has no leader and its row is titled after the tracked
     * player instead.
     */
    leaderSeat?: number;
    /**
     * Seats whose player is known by name but not by code: their `players` row has no
     * `bungie_global_display_name_code`, so the API sends the bare name rather than
     * `Name#Code` (see `formatBungieDisplayName`, which `/api/active-sessions` calls). Their
     * rendered name is {@link fireteamMemberName} without the `#code`.
     */
    nameOnlySeats?: number[];
    /**
     * Seats whose player the Tracker has never seen: no `players` row and no session row of
     * their own, and the Roster names them by membership id, as Bungie does for a teammate it
     * has no name for. The API then sends the raw membership id as their name.
     */
    unseenSeats?: number[];
}

/** The membership id of one seeded roster member. */
function fireteamMemberId(prefix: string, fireteam: number, seat: number): string {
    return `${prefix}${String(fireteam).padStart(2, '0')}${String(seat).padStart(2, '0')}`;
}

/** The rendered `Name#Code` of one seeded roster member. */
export function fireteamMemberName(prefix: string, fireteam: number, seat: number): string {
    return `Roster${prefix}F${fireteam}S${seat}#${1000 + fireteam}`;
}

/**
 * Seeded per spec file rather than once globally: `getActiveSessions` only
 * returns rows checked within the last 900 seconds, and `upsertActiveSession`
 * always stamps `checked_at` with `unixepoch()`. A world seeded once in
 * globalSetup would go invisible fifteen minutes into a run.
 *
 * Each fireteam gets a disjoint roster. The deduper suppresses subset and
 * superset variants of the same activity, so overlapping rosters would collapse
 * into fewer fireteams than intended and the cap assertion would be measuring
 * the wrong thing.
 */
export function seedFireteams(options: SeedFireteamsOptions): string[] {
    const { count, size = 6, prefix, raid = RAID_A, leaderSeat, nameOnlySeats = [], unseenSeats = [] } = options;
    const startedAtIso: string[] = [];

    for (let fireteam = 0; fireteam < count; fireteam++) {
        const roster = Array.from({ length: size }, (_, seat) => {
            const membershipId = fireteamMemberId(prefix, fireteam, seat);
            return {
                membershipId,
                membershipType: 3,
                // The prefix is in the display name too, not just the membership id,
                // so two specs seeding fireteams never produce two players with the
                // same rendered Name#Code and an ambiguous locator.
                displayName: unseenSeats.includes(seat) ? membershipId : `Roster${prefix}F${fireteam}S${seat}`,
                status: seat === leaderSeat ? 9 : 1,
            };
        });

        // Staggered so the display sort (newest first, after multi-member rank)
        // is total rather than arbitrary — the cap must drop a predictable set.
        const startedAt = new Date((hoursAgo(1) + fireteam * 60) * 1000).toISOString();
        startedAtIso.push(startedAt);

        for (const [seat, member] of roster.entries()) {
            if (unseenSeats.includes(seat)) continue;
            seedPlayer(member.membershipId, member.displayName, nameOnlySeats.includes(seat) ? undefined : 1000 + fireteam);

            upsertActiveSession({
                membershipId: member.membershipId,
                membershipType: 3,
                displayName: member.displayName,
                activityHash: raid.hash,
                activityModeType: 4,
                raidKey: raid.key,
                startedAt,
                partyMembersJson: JSON.stringify(roster),
                playerCount: size,
            });
        }
    }

    return startedAtIso;
}

export interface EndFireteamsOptions {
    /** How many of the prefix's fireteams to end, from fireteam 0. */
    count: number;
    /** Members per fireteam, as seeded. */
    size?: number;
    /** The namespace the fireteams were seeded under. Only its rows are touched. */
    prefix: string;
}

/**
 * Ends fireteams {@link seedFireteams} started: every member's `active_sessions` row goes,
 * so the API stops returning the fireteam, as it does once the crawler finds its players
 * have left. Deletes through `deleteActiveSessionForPlayer`, the query the crawler uses, one
 * membership id at a time, so nothing outside the prefix's own rows can be touched. The
 * players themselves stay; reseeding with the same options brings the fireteam back.
 */
export function endFireteams(options: EndFireteamsOptions): void {
    const { count, size = 6, prefix } = options;
    for (let fireteam = 0; fireteam < count; fireteam++) {
        for (let seat = 0; seat < size; seat++) {
            deleteActiveSessionForPlayer(fireteamMemberId(prefix, fireteam, seat));
        }
    }
}

/** One finish on the homepage's Just Finished panel. Player numbers index {@link recentFinisher}. */
interface RecentFinishFixture {
    instanceId: string;
    hash: number;
    raidName: string;
    /** The run's length, and how it reads on the row. */
    seconds: number;
    duration: string;
    checkpoint?: boolean;
    finishedBy: readonly number[];
    leftBy?: readonly number[];
}

/** How many players the Just Finished finishes share. The last six have names of full length. */
const RECENT_FINISH_PLAYERS = 9;

/** The stats of every member of a Just Finished run, finisher or not. */
export const RECENT_FINISH_STATS = { kills: 40, deaths: 3 } as const;

/**
 * Ten finishes in the order the panel lists them (#312), and enough to fill it, so none of the
 * static world's runs can show beside them. In the first five, which are all a phone shows: a
 * Master Full Clear with a member who left, a Checkpoint Run, an Epic run, a two-minute solo clear,
 * and six finishers whose names are as long as a Bungie Name gets.
 */
export const RECENT_FINISHES: readonly RecentFinishFixture[] = [
    { instanceId: '95001', hash: VOG_MASTER, raidName: 'Vault of Glass', seconds: 3725, duration: '1:02:05', finishedBy: [1, 2], leftBy: [3] },
    { instanceId: '95002', hash: RAID_B.hash, raidName: RAID_B.name, seconds: 754, duration: '12:34', checkpoint: true, finishedBy: [1, 2, 3] },
    { instanceId: '95003', hash: DP_EPIC, raidName: 'The Desert Perpetual', seconds: 2700, duration: '45:00', finishedBy: [2] },
    { instanceId: '95004', hash: RAID_HASH, raidName: RAID_A.name, seconds: 120, duration: '2:00', finishedBy: [3] },
    { instanceId: '95005', hash: LIST_RAID.hash, raidName: LIST_RAID.name, seconds: 2400, duration: '40:00', finishedBy: [4, 5, 6, 7, 8, 9] },
    ...['95006', '95007', '95008', '95009', '95010'].map((instanceId) => ({
        instanceId, hash: VOG_NORMAL, raidName: 'Vault of Glass', seconds: 1800, duration: '30:00', finishedBy: [1],
    })),
];

/** A Just Finished player. Bungie Names stop at 26 characters; W is the widest letter. */
export function recentFinisher(player: number): { membershipId: string; name: string; code: number; displayName: string } {
    const name = player <= 3 ? `Recent95P${player}` : `Recent95P${player}`.padEnd(26, 'W');
    // Player 2's code needs its zeros.
    const code = player === 2 ? 95 : 9500 + player;
    return { membershipId: `95000000000000${player}`, name, code, displayName: `${name}#${String(code).padStart(4, '0')}` };
}

/**
 * Seeds {@link RECENT_FINISHES}, all found now, and ended 4½, 5½, 6½... minutes before the time
 * returned (Unix seconds). Found together, they are listed latest end first, above the static world's
 * runs, which were found when the suite started.
 *
 * Finished runs count on the leaderboards and in Raid Stats, whose specs assert exact figures, so
 * whoever calls this calls {@link removeRecentFinishes} when done.
 */
export function seedRecentFinishes(): number {
    const now = Math.floor(Date.now() / 1000);
    for (let player = 1; player <= RECENT_FINISH_PLAYERS; player++) {
        const { membershipId, name, code } = recentFinisher(player);
        seedPlayer(membershipId, name, code);
    }
    RECENT_FINISHES.forEach((finish, index) => {
        const ids = (players: readonly number[] = []) => players.map((player) => recentFinisher(player).membershipId);
        seedRun({
            instanceId: finish.instanceId,
            activityHash: finish.hash,
            completedBy: ids(finish.finishedBy),
            incompleteBy: ids(finish.leftBy),
            startedFromBeginning: !finish.checkpoint,
            period: now - 270 - index * 60 - finish.seconds,
            activityDurationSeconds: finish.seconds,
            foundAt: now,
            ...RECENT_FINISH_STATS,
        });
    });
    return now;
}

/** Removes exactly what {@link seedRecentFinishes} added. No production code deletes a run by id. */
export function removeRecentFinishes(): void {
    const db = getDb();
    for (const { instanceId } of RECENT_FINISHES) {
        db.prepare('DELETE FROM pgcr_players WHERE instance_id = ?').run(instanceId);
        db.prepare('DELETE FROM pgcrs WHERE instance_id = ?').run(instanceId);
    }
    for (let player = 1; player <= RECENT_FINISH_PLAYERS; player++) {
        db.prepare('DELETE FROM players WHERE membership_id = ?').run(recentFinisher(player).membershipId);
    }
}
