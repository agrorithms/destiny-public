export function formatUtc(time: string | number | null, whenMissing: string): string {
    return `not written yet: ${time} ${whenMissing}`;
}

export function formatSecondsAgo(seconds: number | null): string {
    return `not written yet: ${seconds}`;
}

export function formatHeartbeat(seconds: number | null, lastHeartbeat: string | null): string {
    return `not written yet: ${seconds} ${lastHeartbeat}`;
}
