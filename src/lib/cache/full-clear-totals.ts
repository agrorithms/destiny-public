/**
 * Every player's Full Clears totals for one window and filter set, raid by raid, and the boards added
 * up from them. A run belongs to one raid, so any selection's totals are a sum, and a selection nobody
 * has asked for before costs an addition rather than a query.
 *
 * Players are numbered once and each raid's totals are typed arrays: adding up maps of player objects
 * took over 200 ms for a 720-hour window, too slow to do on every request. See docs/decisions.md,
 * 2026-12-28.
 */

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
    void totals; void raidKeys; void limit;
    return [];
}
