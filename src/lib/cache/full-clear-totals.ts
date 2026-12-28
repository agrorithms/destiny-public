/**
 * Every player's Full Clears totals for one window and filter set, raid by raid, and the boards added
 * up from them. A run belongs to one raid, so any selection's totals are a sum, and a selection nobody
 * has asked for before costs an addition rather than a query.
 *
 * Players are numbered once and each raid's totals are typed arrays: adding up maps of player objects
 * took over 200 ms for a 720-hour window, too slow to do on every request. See docs/decisions.md,
 * 2026-12-28.
 */

import { getClearIdentities, getFullClearTotals, type PlayerIdentity, type RaidFilters } from '../db/queries';
import { hoursAgo, yieldTick } from '../utils/helpers';
import type { LeaderboardResponseEntry } from './leaderboard-cache';
import { competitionRanks, formatDisplayName } from './leaderboard-rows';

/** A raid key, or null for the runs stored with none. Only the all-raids board counts those. */
export type TotalsRaidKey = string | null;

/** One raid's totals. The same index in each array is the same player. */
export interface RaidTotals {
    /** Indexes into {@link FullClearTotals.ids}. */
    players: Uint32Array;
    completions: Uint32Array;
    /** When each player's latest Completion ended, unix seconds. */
    lastClearAt: Uint32Array;
}

export interface FullClearTotals {
    ids: string[];
    raids: Map<TotalsRaidKey, RaidTotals>;
}

/** One place on a board. The raid and the time say which run the player's latest Completion was. */
export interface RankedPlayer {
    membershipId: string;
    completions: number;
    /** Competition rank ("1224"): tied completions share a rank, next rank skips by group size. */
    rank: number;
    raidKey: TotalsRaidKey;
    lastClearAt: number;
}

/**
 * The first `limit` players over `raidKeys` together: most Completions first, then the earliest latest
 * clear, then the membership id as text. A raid with no totals adds nothing.
 */
export function topFullClears(totals: FullClearTotals, raidKeys: readonly TotalsRaidKey[], limit: number): RankedPlayer[] {
    const { ids } = totals;
    const completions = new Uint32Array(ids.length);
    const lastClearAt = new Uint32Array(ids.length);
    /** Indexes into `selected`. */
    const lastRaid = new Uint8Array(ids.length);

    // In the totals' own raid order, so the order a selection names its raids in changes nothing.
    // Plain loops: this runs on every request, and forEach took nearly twice as long.
    const selected = [...totals.raids].filter(([raidKey]) => raidKeys.includes(raidKey));
    for (const [raidIndex, [, raid]] of selected.entries()) {
        // Stryker disable next-line EqualityOperator: one step past the end reads undefined, and what it writes is on no player
        for (let i = 0; i < raid.players.length; i++) {
            const player = raid.players[i];
            completions[player] += raid.completions[i];
            if (raid.lastClearAt[i] > lastClearAt[player]) {
                lastClearAt[player] = raid.lastClearAt[i];
                lastRaid[player] = raidIndex;
            }
        }
    }

    const isBefore = (a: number, b: number): boolean => {
        const lead = completions[a] - completions[b] || lastClearAt[b] - lastClearAt[a];
        if (lead !== 0) return lead > 0;
        // Stryker disable next-line EqualityOperator: two players never share an id
        return ids[a] < ids[b];
    };

    // Insertion into a short sorted list: nearly every player is behind its last place and stops there,
    // where sorting them all would order 100,000 players to show 100.
    const top: number[] = [];
    for (let player = 0; player < ids.length; player++) {
        if (completions[player] === 0) continue;
        let place = top.length;
        // Stryker disable next-line ConditionalExpression,EqualityOperator: no player is before a missing one, so it stops at 0 anyway
        while (place > 0 && isBefore(player, top[place - 1])) place--;
        top.splice(place, 0, player);
        if (top.length > limit) top.pop();
    }

    const ranks = competitionRanks(top.map((player) => completions[player]));
    return top.map((player, index) => ({
        membershipId: ids[player],
        completions: completions[player],
        rank: ranks[index],
        raidKey: selected[lastRaid[player]][0],
        lastClearAt: lastClearAt[player],
    }));
}

/** Totals with the names of the players on their boards. */
export interface NamedFullClearTotals extends FullClearTotals {
    filters?: RaidFilters;
    /** The names looked up so far, by {@link nameKey}. Null is a player with no name left to find. */
    names: Map<string, PlayerIdentity | null>;
}

/** A name belongs to the player's latest run in one raid: another selection's latest run can hold another name. */
function nameKey(player: RankedPlayer): string {
    return `${player.raidKey}|${player.membershipId}`;
}

const LAST_BUILD_KEY = '__destinyFarmFinderLastTotalsBuild__';

/**
 * Runs `build` once every build asked for before it has finished, however it ended, and an event-loop
 * turn after. Which one is last is kept on `globalThis` because Next loads a copy of this module per
 * server entrypoint. A build must never ask for another one: the two would wait for each other.
 */
function afterEarlierBuilds<T>(build: () => Promise<T>): Promise<T> {
    const g = globalThis as unknown as Record<string, Promise<void> | undefined>;
    const earlier = g[LAST_BUILD_KEY] ?? Promise.resolve();
    const result = earlier.then(build);
    // Settles without the result, which would otherwise stay in memory until the next build.
    g[LAST_BUILD_KEY] = result.then(yieldTick, yieldTick);
    return result;
}

/**
 * Reads the totals of `raidKeys`, and of the runs stored with no raid key, over the last `hours`, one
 * raid per query with an event-loop turn between them so other requests can run.
 *
 * Then it looks up the names on the first `boardRows` places of the boards most asked for: all raids
 * together and each raid alone. Those need no database afterwards, so they can still be served while it
 * is closed. Any other selection's names are looked up when it is first asked for.
 *
 * One build runs at a time in each process: several side by side would each run a query in every turn.
 */
export function buildFullClearTotals(
    hours: number,
    raidKeys: readonly string[],
    boardRows: number,
    filters?: RaidFilters,
): Promise<NamedFullClearTotals> {
    return afterEarlierBuilds(() => readTotals(hours, raidKeys, boardRows, filters));
}

async function readTotals(
    hours: number,
    raidKeys: readonly string[],
    boardRows: number,
    filters?: RaidFilters,
): Promise<NamedFullClearTotals> {
    // One cutoff for every raid, though their queries run at different times. Taken here, not when the
    // build was asked for: it may have waited for others.
    const cutoff = hoursAgo(hours);
    const allRaids: TotalsRaidKey[] = [...raidKeys, null];
    const numbers = new Map<string, number>();
    const numberOf = (membershipId: string): number => {
        const known = numbers.get(membershipId);
        if (known !== undefined) return known;
        numbers.set(membershipId, numbers.size);
        return numbers.size - 1;
    };

    const raids = new Map<TotalsRaidKey, RaidTotals>();
    for (const raidKey of allRaids) {
        const rows = getFullClearTotals(cutoff, raidKey, filters);
        raids.set(raidKey, {
            players: Uint32Array.from(rows, (row) => numberOf(row.membershipId)),
            completions: Uint32Array.from(rows, (row) => row.completions),
            lastClearAt: Uint32Array.from(rows, (row) => row.lastClearAt),
        });
        await yieldTick();
    }

    const totals: NamedFullClearTotals = { ids: [...numbers.keys()], raids, filters, names: new Map() };
    const boards = [allRaids, ...raidKeys.map((raidKey) => [raidKey])];
    lookUpNames(totals, boards.flatMap((board) => topFullClears(totals, board, boardRows)));
    return totals;
}

/** Looks up whichever of `players`' names aren't known yet, in one query, or in none if they all are. */
function lookUpNames(totals: NamedFullClearTotals, players: RankedPlayer[]): void {
    const unknown = players.filter((player) => !totals.names.has(nameKey(player)));
    if (unknown.length === 0) return;
    getClearIdentities(unknown, totals.filters).forEach((identity, index) => {
        totals.names.set(nameKey(unknown[index]), identity);
    });
}

/**
 * The board for `raidKeys` together: {@link topFullClears}, with names. A player whose latest run is
 * gone and whom the Tracker has no row for is left out, and the others keep their ranks.
 */
export function fullClearEntries(
    totals: NamedFullClearTotals,
    raidKeys: readonly TotalsRaidKey[],
    limit: number,
): LeaderboardResponseEntry[] {
    const players = topFullClears(totals, raidKeys, limit);
    lookUpNames(totals, players);
    return players.flatMap((player) => {
        const identity = totals.names.get(nameKey(player));
        if (!identity) return [];
        return [{
            membershipId: player.membershipId,
            membershipType: identity.membershipType,
            displayName: formatDisplayName(identity),
            completions: player.completions,
            rank: player.rank,
        }];
    });
}
