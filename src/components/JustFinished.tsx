'use client';

import { useEffect, useId, useState, type ComponentProps, type FocusEvent, type PointerEvent } from 'react';
import { DIFFICULTY_LABELS } from '@/lib/bungie/difficulty';
import { isMouse } from '@/lib/chart/pointer';
import type { RecentFinish } from '@/lib/db/queries';
import { formatRelativeTime, formatRunDuration, plural, raidReportRunUrl } from '@/lib/utils/helpers';

const HEADING = 'Just Finished';
/** Rows shown below Tailwind's `sm`. The rest are there but hidden, so no script has to know the width. */
const PHONE_ROWS = 5;
const ROWS = 10;

const REFRESH_MS = 30_000;
/** Ages are in whole minutes, so a second's lag never shows. */
const AGE_TICK_MS = 1000;

type Load = { state: 'loading' } | { state: 'failed' } | { state: 'loaded'; finishes: RecentFinish[] };

/**
 * The latest Recent Finishes (CONTEXT.md). Takes nothing from the page around it, so it can be put
 * on another one. Keeps itself up to date, and leaves itself out until it has something to show.
 */
export default function JustFinished() {
    const { load, nowMs } = useRecentFinishes();

    if (load.state === 'failed') return null;
    if (load.state === 'loaded') return <FinishList latest={load.finishes} nowMs={nowMs} />;
    return (
        <Panel>
            <div className="space-y-2">
                {Array.from({ length: ROWS }, (_, i) => (
                    <div key={i} className={`h-16 ui-skeleton rounded animate-pulse ${phoneClass(i)}`} />
                ))}
            </div>
        </Panel>
    );
}

/** The list, asked for again every 30 seconds, and the browser's clock, both stopped while the tab is hidden. */
function useRecentFinishes(): { load: Load; nowMs: number } {
    const [load, setLoad] = useState<Load>({ state: 'loading' });
    const [nowMs, setNowMs] = useState(0);

    useEffect(() => {
        let request: AbortController | undefined;
        let timers: ReturnType<typeof setInterval>[] = [];

        async function refresh() {
            // A slow answer must not land on top of a newer one.
            request?.abort();
            request = new AbortController();
            const { signal } = request;
            try {
                // no-store: the route's stale-while-revalidate would have the browser show its last copy first.
                const response = await fetch('/api/recent-finishes', { cache: 'no-store', signal });
                if (!response.ok) throw new Error(`API error: ${response.status}`);
                const { finishes } = await response.json() as { finishes: RecentFinish[] };
                setNowMs(Date.now());
                setLoad({ state: 'loaded', finishes });
            } catch (error) {
                if (signal.aborted) return;
                console.error('Failed to fetch recent finishes:', error);
                setLoad((current) => (current.state === 'loaded' ? current : { state: 'failed' }));
            }
        }

        function start() {
            void refresh();
            timers = [setInterval(refresh, REFRESH_MS), setInterval(() => setNowMs(Date.now()), AGE_TICK_MS)];
        }

        function stop() {
            timers.forEach(clearInterval);
            request?.abort();
        }

        function handleVisibilityChange() {
            stop();
            if (document.hidden) return;
            setNowMs(Date.now());
            start();
        }

        if (!document.hidden) start();
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            stop();
        };
    }, []);

    return { load, nowMs };
}

/** Shows `latest`, except while the panel is in use: then the rows stay as they are until it isn't. */
function FinishList({ latest, nowMs }: { latest: RecentFinish[]; nowMs: number }) {
    const { held, handlers } = useHold();
    const [shown, setShown] = useState({ finishes: latest, newIds: new Set<string>() });

    if (!held && shown.finishes !== latest) {
        const before = new Set(shown.finishes.map((finish) => finish.instanceId));
        const newIds = latest.map((finish) => finish.instanceId).filter((id) => !before.has(id));
        setShown({ finishes: latest, newIds: new Set(newIds) });
    }

    if (shown.finishes.length === 0) return null;
    return (
        <Panel {...handlers}>
            <ul aria-label={HEADING} className="ui-card">
                {shown.finishes.map((finish, i) => (
                    <li
                        key={finish.instanceId}
                        className={`border-t first:border-t-0 ui-divider px-4 py-3 text-sm ${phoneClass(i)} ${shown.newIds.has(finish.instanceId) ? 'row-fade-in' : ''}`}
                    >
                        <FinishRow finish={finish} nowMs={nowMs} />
                    </li>
                ))}
            </ul>
        </Panel>
    );
}

/**
 * Whether a mouse is over the panel or keyboard focus is inside it. A tap counts as neither: it
 * never "leaves", and the link it focuses keeps that focus, so either would hold the rows for good.
 */
function useHold() {
    const [hovered, setHovered] = useState(false);
    const [focused, setFocused] = useState(false);

    const handlers = {
        onPointerEnter: (event: PointerEvent) => { if (isMouse(event)) setHovered(true); },
        onPointerLeave: (event: PointerEvent) => { if (isMouse(event)) setHovered(false); },
        // :focus-visible is the browser's own answer to whether focus came from the keyboard.
        onFocus: (event: FocusEvent) => setFocused(event.target.matches(':focus-visible')),
        onBlur: (event: FocusEvent) => {
            const movedWithin = event.currentTarget.contains(event.relatedTarget);
            // Switching windows blurs the link too, but it is still the page's focused element.
            const windowLeft = document.activeElement === event.target;
            if (!movedWithin && !windowLeft) setFocused(false);
        },
    };
    return { held: hovered || focused, handlers };
}

function Panel({ children, ...props }: ComponentProps<'section'>) {
    const headingId = useId();
    return (
        <section aria-labelledby={headingId} {...props}>
            <h2 id={headingId} className="text-xl font-bold mb-3 ui-text-primary">{HEADING}</h2>
            {children}
        </section>
    );
}

function phoneClass(index: number): string {
    return index < PHONE_ROWS ? '' : 'max-sm:hidden';
}

function FinishRow({ finish, nowMs }: { finish: RecentFinish; nowMs: number }) {
    return (
        <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="ui-text-primary">{finish.raidName}</span>
                    {finish.difficulty !== 'normal' && <Badge>{DIFFICULTY_LABELS[finish.difficulty]}</Badge>}
                    {finish.checkpoint && <Badge>Checkpoint</Badge>}
                </div>
                <ul aria-label="Finished by" className="flex flex-wrap gap-x-3 gap-y-0.5">
                    {finish.finishers.map((player) => (
                        // Broken anywhere, because a Bungie Name can be one word wider than a phone.
                        <li key={player.membershipId} className="min-w-0 wrap-anywhere">
                            <a
                                href={`/player/${player.membershipType}/${player.membershipId}`}
                                className="ui-text-secondary hover:text-[var(--ui-accent)] transition-colors"
                            >
                                {player.displayName}
                            </a>
                        </li>
                    ))}
                </ul>
                {/* "Took", never "Clear Time": that is a Full Clear's alone (CONTEXT.md). */}
                <p className="text-xs ui-text-muted">
                    Took {formatRunDuration(finish.durationSeconds)} · ended {formatRelativeTime(finish.endedAt, nowMs)}
                    {' '}· {finish.kills.toLocaleString()} {plural(finish.kills, 'kill', 'kills')}
                    {' '}· {finish.deaths.toLocaleString()} {plural(finish.deaths, 'death', 'deaths')}
                </p>
            </div>
            <a
                href={raidReportRunUrl(finish.instanceId)}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Open this run on raid.report, opens in a new tab"
                title="Open on raid.report"
                className="shrink-0 -m-1 p-1 rounded ui-text-muted hover:text-[var(--ui-accent)] transition-colors"
            >
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="w-4 h-4">
                    <path d="M8 4H4.5v11.5H16V12M11.5 4H16v4.5M16 4l-7 7" />
                </svg>
            </a>
        </div>
    );
}

function Badge({ children }: { children: string }) {
    return (
        <span className="rounded-full border border-[var(--ui-accent-soft-border)] px-2 py-0.5 text-xs leading-none ui-text-secondary">
            {children}
        </span>
    );
}
