'use client';

import { FocusEvent, FormEvent, KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { describeClientBungieError, isClientBungieError, searchBungiePlayerClient } from '@/lib/bungie/client-api';
import { toSearchRow, type SearchRow } from '@/lib/bungie/search-mapping';
import {
    EMPTY_SEARCH,
    answered,
    askedBungie,
    canSearch,
    dismissed,
    focused,
    left,
    moved,
    resolveRememberedEnter,
    shouldAskBungie,
    submitted,
    typed,
    viewSearch,
    type SearchOutcome,
    type SearchState,
    type Submission,
} from './player-search';

const LOCAL_DELAY_MS = 150;
/** Longer, to protect the public key that every visitor shares. */
const BUNGIE_DELAY_MS = 700;

const LISTBOX_ID = 'player-search-results';

/**
 * The nav's player search: a combobox over two searches, the Tracker's and Bungie's. What it
 * lists, says and opens is decided in player-search.ts; this holds the timers, the requests and
 * the rendering.
 */
export default function PlayerSearch() {
    const router = useRouter();
    const containerRef = useRef<HTMLDivElement | null>(null);
    const boxRef = useRef<HTMLInputElement | null>(null);

    const [query, setQuery] = useState('');
    const [search, setSearch] = useState<SearchState>(EMPTY_SEARCH);
    // The same state, for the timers and answers that outlive the render they started in.
    const latestRef = useRef<SearchState>(EMPTY_SEARCH);

    const update = useCallback((change: (latest: SearchState) => SearchState) => {
        latestRef.current = change(latestRef.current);
        setSearch(latestRef.current);
    }, []);

    const openPlayer = useCallback((row: SearchRow) => {
        setQuery('');
        update(() => EMPTY_SEARCH);
        // A focused box would keep a phone's keyboard up over the player's page.
        boxRef.current?.blur();
        router.push(`/player/${row.membershipType}/${row.membershipId}`);
    }, [router, update]);

    /** For the changes that may open a player. */
    const submit = useCallback((change: (latest: SearchState) => Submission) => {
        const { state, open } = change(latestRef.current);
        if (open) openPlayer(open);
        else update(() => state);
    }, [openPlayer, update]);

    const { text } = search;
    useEffect(() => {
        if (!canSearch(text)) return;

        const controller = new AbortController();
        const { signal } = controller;

        const localTimer = setTimeout(async () => {
            const outcome = await searchTracker(text, signal);
            if (!signal.aborted) submit((latest) => resolveRememberedEnter(answered(latest, 'local', outcome)));
        }, LOCAL_DELAY_MS);

        const bungieTimer = setTimeout(async () => {
            if (!shouldAskBungie(latestRef.current)) return;
            update(askedBungie);
            const outcome = await searchBungie(text);
            if (!signal.aborted) submit((latest) => resolveRememberedEnter(answered(latest, 'bungie', outcome)));
        }, BUNGIE_DELAY_MS);

        return () => {
            controller.abort();
            clearTimeout(localTimer);
            clearTimeout(bungieTimer);
        };
    }, [text, submit, update]);

    const leave = useCallback(() => {
        update((latest) => (latest.text ? left(latest) : latest));
    }, [update]);

    useEffect(() => {
        const onMouseDown = (event: MouseEvent) => {
            if (!containerRef.current?.contains(event.target as Node)) leave();
        };
        document.addEventListener('mousedown', onMouseDown);
        return () => document.removeEventListener('mousedown', onMouseDown);
    }, [leave]);

    const { open, rows, highlightedId, messages, namesakeHint } = viewSearch(search);
    const listed = open && rows.length > 0;

    useEffect(() => {
        if (search.highlightedId === null) return;
        document.getElementById(optionId(search.highlightedId))?.scrollIntoView({ block: 'nearest' });
    }, [search]);

    const onBlur = (event: FocusEvent) => {
        // No related target means the window lost focus, not that the visitor moved on.
        if (event.relatedTarget && !containerRef.current?.contains(event.relatedTarget)) leave();
    };

    const onSubmit = (event: FormEvent) => {
        event.preventDefault();
        submit((latest) => submitted(focused(latest)));
    };

    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (!canSearch(text)) return;
        if (event.key === 'ArrowDown') update((latest) => moved(latest, 1));
        else if (event.key === 'ArrowUp') update((latest) => moved(latest, -1));
        else if (event.key === 'Escape') update(dismissed);
        else return;
        event.preventDefault();
    };

    return (
        <div ref={containerRef} onBlur={onBlur} className="relative w-full max-w-md">
            <form onSubmit={onSubmit} className="flex items-center gap-2">
                <input
                    ref={boxRef}
                    value={query}
                    onChange={(e) => {
                        setQuery(e.target.value);
                        update((latest) => typed(latest, e.target.value));
                    }}
                    onFocus={() => update(focused)}
                    onKeyDown={onKeyDown}
                    type="text"
                    role="combobox"
                    aria-label="Search player"
                    aria-autocomplete="list"
                    aria-haspopup="listbox"
                    aria-expanded={listed}
                    aria-controls={listed ? LISTBOX_ID : undefined}
                    aria-activedescendant={listed && highlightedId ? optionId(highlightedId) : undefined}
                    autoComplete="off"
                    placeholder="Search player"
                    className="w-full rounded-lg ui-input ui-focus-accent px-3 py-2 text-sm placeholder:text-[var(--ui-text-muted)] focus:outline-none"
                />
                <button
                    type="submit"
                    className="rounded-lg ui-btn-primary text-sm px-3 py-2 shrink-0"
                    aria-label="Search"
                >
                    <span className="hidden sm:inline">Search</span>
                    <svg
                        className="sm:hidden"
                        width="20"
                        height="20"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        aria-hidden="true"
                    >
                        <circle cx="11" cy="11" r="7" />
                        <path d="m21 21-4.35-4.35" />
                    </svg>
                </button>
            </form>

            {/* Mounted while closed, for the live region in it: many screen readers only announce a
                change to a region they already know. Pressing the mouse here keeps focus in the box. */}
            <div
                onMouseDown={(event) => event.preventDefault()}
                className={open
                    ? 'absolute top-full mt-2 right-0 w-full min-w-72 rounded-lg ui-input shadow-xl z-50 overflow-hidden'
                    : 'sr-only'}
            >
                {listed && (
                    <>
                        {namesakeHint && (
                            <div className="px-3 py-2 text-xs ui-text-muted border-b ui-divider">
                                Multiple players can share the same base name. Select the exact profile.
                            </div>
                        )}
                        {/* Browsers make a scrolling box a Tab stop unless told not to. */}
                        <div
                            id={LISTBOX_ID}
                            role="listbox"
                            aria-label="Players"
                            tabIndex={-1}
                            className="max-h-72 overflow-y-auto"
                        >
                            {rows.map((row) => (
                                <PlayerOption
                                    key={row.membershipId}
                                    row={row}
                                    highlighted={row.membershipId === highlightedId}
                                    onOpen={openPlayer}
                                />
                            ))}
                        </div>
                    </>
                )}
                <div role="status" aria-live="polite">
                    {open && messages.map((message) => (
                        <div
                            key={message.text}
                            className={`px-3 py-2 ${listed ? 'text-xs border-t ui-divider' : 'text-sm'} ${message.isError
                                ? 'text-red-700 dark:text-red-400'
                                : 'ui-text-secondary'}`}
                        >
                            {message.text}
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}

/** Hovering a row only tints it: a list opening under a resting pointer must not choose for Enter. */
function PlayerOption({ row, highlighted, onOpen }: {
    row: SearchRow;
    highlighted: boolean;
    onOpen: (row: SearchRow) => void;
}) {
    return (
        <div
            id={optionId(row.membershipId)}
            role="option"
            aria-selected={highlighted}
            onClick={() => onOpen(row)}
            className={`cursor-pointer px-3 py-2 text-sm break-words ui-list-item-hover ${highlighted ? 'ui-list-item-active' : ''}`}
        >
            <div className="ui-text-primary">{row.displayName}</div>
            <div className="text-xs ui-text-muted">
                {getMembershipTypeLabel(row.membershipType)}
                {row.secondaryDisplayName.toLowerCase() !== row.displayName.toLowerCase() ? ` • ${row.secondaryDisplayName}` : ''}
            </div>
        </div>
    );
}

function optionId(membershipId: string): string {
    return `player-search-option-${membershipId}`;
}

async function searchTracker(text: string, signal: AbortSignal): Promise<SearchOutcome> {
    try {
        const res = await fetch(`/api/players/search?query=${encodeURIComponent(text)}&limit=10`, { signal });
        if (!res.ok) throw new Error(`Search failed (${res.status})`);
        const data = await res.json() as { results?: SearchRow[] };
        return { text, rows: data.results ?? [] };
    } catch (err) {
        return { text, rows: [], error: (err as Error).message };
    }
}

/**
 * Asks Bungie from the browser, with the public key, so searches never use the server's API
 * budget. No crawl is queued for what it finds: a search returns many players and runs again as
 * the visitor types. Opening a profile is what asks for one.
 */
async function searchBungie(text: string): Promise<SearchOutcome> {
    try {
        const { players, hasMore } = await searchBungiePlayerClient(text);
        return { text, rows: players.map(toSearchRow), hasMore };
    } catch (err) {
        if (!isClientBungieError(err)) console.warn('Bungie search failed:', err);
        return { text, rows: [], error: describeClientBungieError(err) };
    }
}

function getMembershipTypeLabel(membershipType: number): string {
    switch (membershipType) {
        case 1: return 'Xbox';
        case 2: return 'PlayStation';
        case 3: return 'Steam';
        case 5: return 'Stadia';
        case 6: return 'Epic';
        default: return 'Unknown Platform';
    }
}
