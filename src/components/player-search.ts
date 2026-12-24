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

export interface SearchMessage {
    text: string;
    isError?: boolean;
}

export interface SearchView {
    open: boolean;
    rows: SearchRow[];
    highlightedId: string | null;
    messages: SearchMessage[];
    /** Rows are listed and none has the Base Name typed: say that names can be shared. */
    namesakeHint: boolean;
}

/** What Enter or the Search button did: `open` is the player to go to, if there is a clear one. */
export interface Submission {
    state: SearchState;
    open: SearchRow | null;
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

/** The local search needs two characters, Bungie a Base Name of three. */
const MIN_TEXT = 2;
const MIN_BUNGIE_BASE_NAME = 3;

export function toRow(player: PlayerInfo): SearchRow {
    const { membershipId, membershipType, displayName, bungieGlobalDisplayName } = player;
    return {
        membershipId,
        membershipType,
        displayName: formatBungieDisplayName(player),
        baseName: bungieGlobalDisplayName || displayName || membershipId,
        secondaryDisplayName: displayName || membershipId,
    };
}

export function viewSearch(state: SearchState): SearchView {
    const rows = listRows(state);
    const baseName = parseQuery(state.text).baseName.toLowerCase();
    return {
        open: state.closed === null && canSearch(state.text),
        rows,
        highlightedId: state.highlightedId,
        messages: messagesFor(state, rows.length > 0),
        namesakeHint: rows.length > 0 && !rows.some((row) => row.baseName.toLowerCase() === baseName),
    };
}

/**
 * Enter and the Search button: opens the highlighted player, else an exact Bungie Name match,
 * else the only result once both searches have finished. Before that it is remembered.
 */
export function submitted(state: SearchState): Submission {
    const { rows, highlightedId } = viewSearch(state);
    const clear = rows.find((row) => row.membershipId === highlightedId)
        ?? rows.find((row) => isExactMatch(row, state.text));
    if (clear) return { state, open: clear };

    if (!isLocalFinished(state) || !isBungieFinished(state)) {
        return { state: { ...state, enterRemembered: true }, open: null };
    }
    // With more pages at Bungie, the one row listed is not the only answer.
    const only = rows.length === 1 && !state.bungie?.hasMore ? rows[0] : null;
    return { state: { ...state, enterRemembered: false }, open: only };
}

/** Applies a remembered Enter again, once an answer has arrived. */
export function resolveRememberedEnter(state: SearchState): Submission {
    return state.enterRemembered ? submitted(state) : { state, open: null };
}

export function typed(state: SearchState, typedText: string): SearchState {
    const { text } = parseQuery(typedText);
    const reopened = { ...state, closed: null, enterRemembered: false };
    if (text === state.text) return reopened;
    return withListedHighlight({
        ...reopened,
        text,
        previousRows: listRows(state),
        local: null,
        bungie: null,
        bungieAsked: false,
    });
}

export function answered(state: SearchState, source: SearchSource, outcome: SearchOutcome): SearchState {
    if (outcome.text !== state.text) return state;
    return withListedHighlight({ ...state, [source]: outcome });
}

/** Whether the Bungie search is still worth sending for the current text. */
export function shouldAskBungie(state: SearchState): boolean {
    return parseQuery(state.text).baseName.length >= MIN_BUNGIE_BASE_NAME
        && !state.local?.rows.some((row) => isExactMatch(row, state.text));
}

export function askedBungie(state: SearchState): SearchState {
    return { ...state, bungieAsked: true };
}

/** The arrow keys: one row down (1) or up (-1), from the last row to the first and back. */
export function moved(state: SearchState, step: 1 | -1): SearchState {
    if (state.closed) return step === 1 ? { ...state, closed: null } : state;
    const rows = listRows(state);
    if (rows.length === 0) return state;
    const current = rows.findIndex((row) => row.membershipId === state.highlightedId);
    const next = current === -1 && step === -1 ? rows.length - 1 : (current + step + rows.length) % rows.length;
    return { ...state, highlightedId: rows[next].membershipId };
}

/** Escape: closed until the text changes or the down arrow is pressed. */
export function dismissed(state: SearchState): SearchState {
    return { ...state, closed: 'escaped', highlightedId: null, enterRemembered: false };
}

/** The visitor clicked or tabbed out of the search. */
export function left(state: SearchState): SearchState {
    return { ...state, closed: state.closed ?? 'left', highlightedId: null, enterRemembered: false };
}

export function focused(state: SearchState): SearchState {
    return state.closed === 'left' ? { ...state, closed: null } : state;
}

function messagesFor(state: SearchState, hasRows: boolean): SearchMessage[] {
    const { local, bungie } = state;
    const messages = progressMessages(state, hasRows);
    const finished = isLocalFinished(state) && isBungieFinished(state);
    if (finished && local?.error && !hasRows) messages.push({ text: local.error, isError: true });
    if (finished && bungie?.error) messages.push({ text: bungie.error, isError: true });
    if (bungie?.hasMore && (hasRows || finished)) messages.push({ text: 'More players on Bungie. Keep typing or add the #code.' });
    return messages;
}

function progressMessages(state: SearchState, hasRows: boolean): SearchMessage[] {
    if (!isLocalFinished(state)) return [{ text: 'Searching…' }];
    if (!isBungieFinished(state)) return [{ text: hasRows ? 'Searching Bungie…' : 'Searching…' }];
    if (hasRows || state.local?.error) return [];
    return [{ text: state.bungie?.error ? 'No tracked players found' : 'No players found' }];
}

function isLocalFinished(state: SearchState): boolean {
    return state.local !== null || !canSearch(state.text);
}

/** Answered, or never going to be asked. */
function isBungieFinished(state: SearchState): boolean {
    return state.bungie !== null || (!state.bungieAsked && !shouldAskBungie(state));
}

/** Whether the text is long enough to search for at all. */
export function canSearch(text: string): boolean {
    return text.length >= MIN_TEXT;
}

/** An exact Bungie Name match, then local results in the server's order, then Bungie-only players. */
function listRows(state: SearchState): SearchRow[] {
    const { text, previousRows, local, bungie } = state;
    if (!canSearch(text)) return [];

    const tracked = local
        ? local.rows.filter((row) => matchesTypedCode(row, text))
        : previousRows.filter((row) => matchesText(row, text));
    const byId = new Map<string, SearchRow>();
    for (const row of [...tracked, ...(bungie?.rows ?? [])]) {
        if (!byId.has(row.membershipId)) byId.set(row.membershipId, row);
    }
    const rows = [...byId.values()];
    return [
        ...rows.filter((row) => isExactMatch(row, text)),
        ...rows.filter((row) => !isExactMatch(row, text)),
    ];
}

/** The highlight goes when its player leaves the list, and does not return with them. */
function withListedHighlight(state: SearchState): SearchState {
    const listed = listRows(state).some((row) => row.membershipId === state.highlightedId);
    return listed ? state : { ...state, highlightedId: null };
}

/** The whole `Name#Code`, ignoring case. A player with no code has no Bungie Name to match. */
function isExactMatch(row: SearchRow, text: string): boolean {
    return row.displayName !== row.baseName
        && parseQuery(row.displayName).text.toLowerCase() === text.toLowerCase();
}

/** Contains, as the local search matches today, so no row goes only to come back with its answer. */
function matchesText(row: SearchRow, text: string): boolean {
    const name = parseQuery(text).baseName.toLowerCase();
    return (row.baseName.toLowerCase().includes(name) || row.secondaryDisplayName.toLowerCase().includes(name))
        && matchesTypedCode(row, text);
}

/** True unless digits follow the `#` and the player's code doesn't start with them. */
function matchesTypedCode(row: SearchRow, text: string): boolean {
    const typedCode = /^[^#]*#(\d+)$/.exec(text)?.[1];
    return typedCode === undefined || (/#(\d{4})$/.exec(row.displayName)?.[1] ?? '').startsWith(typedCode);
}
