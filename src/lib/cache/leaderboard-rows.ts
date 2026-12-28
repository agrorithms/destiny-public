/** What both leaderboards do to a row, whichever query it came from: name the player and rank them. */

import type { BungieDisplayNameParts } from '../bungie/display-name';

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
