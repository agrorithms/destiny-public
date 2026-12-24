import { formatBungieDisplayName } from '../lib/bungie/display-name';
import { parseQuery } from '../lib/bungie/search-mapping';
import type { PlayerInfo } from '../lib/bungie/types';

/**
 * What the player search shows and does (#308), with no React in it: the list, the messages and
 * Enter all follow from the text in the box and the answers of its two searches. The component
 * keeps the timers, the requests and the rendering.
 *
 * The two answers are held apart, each with the text it was asked for, and only combined for
 * display. So neither can discard the other, and an answer for other text is never shown.
 */

export interface SearchRow {
    membershipId: string;
    membershipType: number;
    /** `Name#Code`, or the bare name of a player with no code. */
    displayName: string;
    baseName: string;
    /** The Platform Name. */
    secondaryDisplayName: string;
}

export type SearchSource = 'local' | 'bungie';

/** One search's answer. A search that failed has an `error`, and counts as finished. */
export interface SearchOutcome {
    text: string;
    rows: SearchRow[];
    error?: string;
    /** Bungie has further pages, which are never read. */
    hasMore?: boolean;
}

export interface SearchState {
    /** The text in the box, as `parseQuery` normalises it. */
    text: string;
    /** The list as it stood when the text last changed, to narrow while the local search runs. */
    previousRows: SearchRow[];
    /** Null until that search answers for `text`. */
    local: SearchOutcome | null;
    bungie: SearchOutcome | null;
    bungieAsked: boolean;
    /** Held by player, so it stays on the same one when rows arrive around it. */
    highlightedId: string | null;
    /** Enter was pressed before the answer to it was known. */
    enterRemembered: boolean;
    /** Why the list is closed. Focusing the box undoes `left`, but not `escaped`. */
    closed: 'left' | 'escaped' | null;
}

export interface SearchView {
    open: boolean;
    rows: SearchRow[];
    highlightedId: string | null;
}

export const EMPTY_SEARCH: SearchState = {
    text: '',
    previousRows: [],
    local: null,
    bungie: null,
    bungieAsked: false,
    highlightedId: null,
    enterRemembered: false,
    closed: null,
};

export function toRow(player: PlayerInfo): SearchRow {
    return { ...player, displayName: formatBungieDisplayName(player), baseName: '', secondaryDisplayName: '' };
}

export function viewSearch(state: SearchState): SearchView {
    return { open: false, rows: [], highlightedId: state.highlightedId };
}

export function typed(state: SearchState, typedText: string): SearchState {
    return { ...state, text: parseQuery(typedText).text };
}

export function answered(state: SearchState, source: SearchSource, outcome: SearchOutcome): SearchState {
    return { ...state, [source]: outcome };
}

/** Whether the Bungie search is still worth sending for the current text. */
export function shouldAskBungie(state: SearchState): boolean {
    return state.bungieAsked;
}

export function askedBungie(state: SearchState): SearchState {
    return state;
}

/** The arrow keys: one row down (1) or up (-1), from the last row to the first and back. */
export function moved(state: SearchState, step: 1 | -1): SearchState {
    return step === 1 ? state : { ...state };
}

/** Escape: closed until the text changes or the down arrow is pressed. */
export function dismissed(state: SearchState): SearchState {
    return state;
}

/** The visitor clicked or tabbed out of the search. */
export function left(state: SearchState): SearchState {
    return state;
}

export function focused(state: SearchState): SearchState {
    return state;
}
