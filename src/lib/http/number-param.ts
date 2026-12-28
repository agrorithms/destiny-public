/**
 * A numeric query parameter, or `fallback` when it is missing or empty. Number, not parseInt, which
 * would read `24.5` and `24abc` as 24. The caller refuses what isn't a whole number in its range.
 */
export function numberParam<F extends number | undefined>(searchParams: URLSearchParams, name: string, fallback: F): number | F {
    const value = searchParams.get(name);
    return value ? Number(value) : fallback;
}
