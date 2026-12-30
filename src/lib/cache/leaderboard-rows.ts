/** What both leaderboards do to a row, whichever query it came from: name the player and rank them. Also
 *  the Full Clears row itself, which the totals and the whole-board query both return. */

import type { BungieDisplayNameParts } from '../bungie/display-name';

export interface LeaderboardResponseEntry {
    membershipId: string;
    membershipType: number;
    displayName: string;
    completions: number;
    /** Competition rank ("1224"): tied completions share a rank, next rank skips by group size. */
    rank: number;
}

export function formatDisplayName(entry: BungieDisplayNameParts): string {
    if (entry.bungieGlobalDisplayName && entry.bungieGlobalDisplayNameCode) {
        return `${entry.bungieGlobalDisplayName}#${String(entry.bungieGlobalDisplayNameCode).padStart(4, '0')}`;
    }
    return entry.bungieGlobalDisplayName || entry.displayName || entry.membershipId;
}

/** Competition ranks ("1224") for values already in board order: equal values share the first one's place. */
export function competitionRanks(sorted: readonly number[]): number[] {
    return sorted.map((value) => sorted.indexOf(value) + 1);
}
