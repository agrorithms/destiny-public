/** The value after `name` on the command line, if it was given. */
export function arg(name: string): string | undefined {
    const idx = process.argv.indexOf(name);
    return idx >= 0 ? process.argv[idx + 1] : undefined;
}

export function parsePositiveInt(value: string | undefined, fallback: number): number {
    if (!value) return fallback;
    const n = parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}
