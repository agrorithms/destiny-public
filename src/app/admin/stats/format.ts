/** `2026-12-28 14:03:22 UTC`, whatever timezone the server is in; `whenMissing` for a time that is absent or unreadable. */
export function formatUtc(time: string | number | null, whenMissing: string): string {
    if (time === null) return whenMissing;
    const date = new Date(time);
    if (Number.isNaN(date.getTime())) return whenMissing;
    return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

export function formatSecondsAgo(seconds: number | null): string {
    if (seconds === null) return 'never';
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    return `${Math.floor(seconds / 3600)}h ago`;
}

/** The Heartbeat's age with its exact time: `12s ago · 2026-12-28 14:03:22 UTC`. */
export function formatHeartbeat(seconds: number | null, lastHeartbeat: string | null): string {
    const time = formatUtc(lastHeartbeat, '');
    return [formatSecondsAgo(seconds), time].filter(Boolean).join(' · ');
}
