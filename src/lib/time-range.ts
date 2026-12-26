/**
 * The time windows the site offers, in hours. A plain module rather than part of the slider:
 * API routes read this list too, and a server file can't use values from a 'use client' one.
 */
export const TIME_RANGE_PRESETS = [
    { value: 1, label: '1h' },
    { value: 2, label: '2h' },
    { value: 6, label: '6h' },
    { value: 12, label: '12h' },
    { value: 24, label: '24h' },
    { value: 48, label: '48h' },
    { value: 168, label: '7d' },
    { value: 720, label: '30d' },
] as const;

export type TimeRangeHours = (typeof TIME_RANGE_PRESETS)[number]['value'];

export const TIME_RANGE_VALUES = TIME_RANGE_PRESETS.map((preset) => preset.value);
export const DEFAULT_TIME_RANGE_HOURS = 24;

export function isTimeRangePreset(value: number): value is TimeRangeHours {
    return TIME_RANGE_VALUES.includes(value as TimeRangeHours);
}
