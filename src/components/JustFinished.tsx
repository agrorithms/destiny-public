'use client';

import { useEffect, useId, useState } from 'react';
import { DIFFICULTY_LABELS } from '@/lib/bungie/difficulty';
import type { RecentFinish } from '@/lib/db/queries';
import { formatRelativeTime, formatRunDuration, raidReportRunUrl } from '@/lib/utils/helpers';

/** Rows shown below Tailwind's `sm`. The rest are there but hidden, so no script has to know the width. */
const PHONE_ROWS = 5;
const ROWS = 10;

/** `loadedAt` is the browser's clock, which every "ended … ago" is worked out from. */
type Load = { state: 'loading' } | { state: 'failed' } | { state: 'loaded'; finishes: RecentFinish[]; loadedAt: number };

/**
 * The latest Recent Finishes (CONTEXT.md). Takes nothing from the page around it, so it can be put
 * on another one. Loads once per visit, and leaves itself out when there is nothing to show.
 */
export default function JustFinished() {
    const headingId = useId();
    const [load, setLoad] = useState<Load>({ state: 'loading' });

    useEffect(() => {
        const controller = new AbortController();

        async function fetchFinishes() {
            try {
                // no-store: the route's stale-while-revalidate would have the browser show its last copy first.
                const response = await fetch('/api/recent-finishes', { cache: 'no-store', signal: controller.signal });
                if (!response.ok) throw new Error(`API error: ${response.status}`);
                const { finishes } = await response.json() as { finishes: RecentFinish[] };
                setLoad({ state: 'loaded', finishes, loadedAt: Date.now() });
            } catch (error) {
                if (controller.signal.aborted) return;
                console.error('Failed to fetch recent finishes:', error);
                setLoad({ state: 'failed' });
            }
        }

        void fetchFinishes();
        return () => controller.abort();
    }, []);

    if (load.state === 'failed' || (load.state === 'loaded' && load.finishes.length === 0)) return null;

    return (
        <section aria-labelledby={headingId}>
            <h2 id={headingId} className="text-xl font-bold mb-3 ui-text-primary">Just Finished</h2>
            {load.state === 'loading' ? (
                <div className="space-y-2">
                    {Array.from({ length: ROWS }, (_, i) => (
                        <div key={i} className={`h-16 ui-skeleton rounded animate-pulse ${phoneClass(i)}`} />
                    ))}
                </div>
            ) : (
                <ul aria-labelledby={headingId} className="ui-card">
                    {load.finishes.map((finish, i) => (
                        <li key={finish.instanceId} className={`border-t first:border-t-0 ui-divider px-4 py-3 text-sm ${phoneClass(i)}`}>
                            <FinishRow finish={finish} nowMs={load.loadedAt} />
                        </li>
                    ))}
                </ul>
            )}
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
                    {' '}· {countOf(finish.kills, 'kill')} · {countOf(finish.deaths, 'death')}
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

function countOf(count: number, noun: string): string {
    return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;
}
