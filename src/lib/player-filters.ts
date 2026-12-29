/**
 * The leaderboard's Players choices, besides All: the value the page stores, its label, and the query
 * parameter and fireteam size it asks the API for. A plain module because the API route reads the list
 * too, and a server file can't use values from a 'use client' one.
 */
export const PLAYER_FILTERS = [
    { value: '1', label: 'Solo', param: 'exactPlayers', players: 1 },
    { value: '2', label: 'Duo', param: 'exactPlayers', players: 2 },
    { value: '3', label: 'Trio', param: 'exactPlayers', players: 3 },
    { value: 'lowman', label: 'Any Lowman', param: 'maxPlayers', players: 3 },
] as const;

/** '' is All. */
export type PlayersFilter = '' | (typeof PLAYER_FILTERS)[number]['value'];
export type PlayersParam = (typeof PLAYER_FILTERS)[number]['param'];

/** The fireteam sizes the page asks for through `param`. */
export function playerCountsFor(param: PlayersParam): number[] {
    return PLAYER_FILTERS.filter((filter) => filter.param === param).map((filter) => filter.players);
}
