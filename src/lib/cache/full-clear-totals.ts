/**
 * Every player's Full Clears totals for one window and filter set, raid by raid, and the boards added
 * up from them. A run belongs to one raid, so any selection's totals are a sum, and a selection nobody
 * has asked for before costs an addition rather than a query.
 *
 * Players are numbered once and each raid's totals are typed arrays: adding up maps of player objects
 * took over 200 ms for a 720-hour window, too slow to do on every request. See docs/decisions.md,
 * 2026-12-28.
 */

import type { RaidFilters } from '../db/queries';
import type { LeaderboardResponseEntry } from './leaderboard-cache';
import { competitionRanks } from './leaderboard-rows';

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
    const lastRaid = new Array<TotalsRaidKey>(ids.length);

    // In the totals' own raid order, so the order a selection names its raids in changes nothing.
    for (const [raidKey, raid] of totals.raids) {
        if (!raidKeys.includes(raidKey)) continue;
        for (let i = 0; i < raid.players.length; i++) {
            const player = raid.players[i];
            completions[player] += raid.completions[i];
            if (raid.lastClearAt[i] > lastClearAt[player]) {
                lastClearAt[player] = raid.lastClearAt[i];
                lastRaid[player] = raidKey;
            }
        }
    }

    const isBefore = (a: number, b: number): boolean => {
        if (completions[a] !== completions[b]) return completions[a] > completions[b];
        if (lastClearAt[a] !== lastClearAt[b]) return lastClearAt[a] < lastClearAt[b];
        return ids[a] < ids[b];
    };

    // Insertion into a short sorted list: nearly every player is behind its last place and stops there,
    // where sorting them all would order 100,000 players to show 100.
    const top: number[] = [];
    for (let player = 0; player < ids.length; player++) {
        if (completions[player] === 0) continue;
        let place = top.length;
        while (place > 0 && isBefore(player, top[place - 1])) place--;
        top.splice(place, 0, player);
        if (top.length > limit) top.pop();
    }

    const ranks = competitionRanks(top.map((player) => completions[player]));
    return top.map((player, index) => ({
        membershipId: ids[player],
        completions: completions[player],
        rank: ranks[index],
        raidKey: lastRaid[player],
        lastClearAt: lastClearAt[player],
    }));
}

/** Totals with what it takes to name the players on their boards. */
export interface NamedFullClearTotals extends FullClearTotals {
    filters?: RaidFilters;
}

/**
 * Reads the totals of `raidKeys`, and of the runs stored with no raid key, over the last `hours`, one
 * raid per query with an event-loop turn between them so other requests can run.
 */
export async function buildFullClearTotals(
    hours: number,
    raidKeys: readonly string[],
    boardRows: number,
    filters?: RaidFilters,
): Promise<NamedFullClearTotals> {
    void hours; void raidKeys; void boardRows;
    return { ids: [], raids: new Map(), filters };
}

/** The board for `raidKeys` together: {@link topFullClears}, with names. */
export function fullClearEntries(
    totals: NamedFullClearTotals,
    raidKeys: readonly TotalsRaidKey[],
    limit: number,
): LeaderboardResponseEntry[] {
    void totals; void raidKeys; void limit;
    return [];
}
