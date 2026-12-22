/**
 * A whole number of at least `min` from the environment, or `fallback` when it is unset, empty or
 * not one. `min` is 1 unless given; pass 0 for a knob where 0 means something. `fallback` may be
 * `undefined`, for a knob whose default belongs to the code it is handed to rather than to the
 * caller reading it.
 */
export function envCount<F extends number | undefined>(name: string, fallback: F, min = 1): number | F {
    const raw = process.env[name];
    if (!raw) return fallback;
    const parsed = parseInt(raw, 10);
    // False for NaN too, so text falls back.
    return parsed >= min ? parsed : fallback;
}

/** {@link envCount} for a number of seconds. */
export function envSeconds(name: string, fallback: number): number {
    return envCount(name, fallback);
}

/** {@link envCount} for a number of milliseconds. */
export function envMs(name: string, fallback: number, min?: number): number {
    return envCount(name, fallback, min);
}
