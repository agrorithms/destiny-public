'use client';

import { TIME_RANGE_PRESETS } from '@/lib/time-range';

interface TimeSliderProps {
    value: number;
    onChange: (value: number) => void;
}

export function formatTimeRange(hours: number): string {
    if (hours === 1) return '1 hour';
    if (hours === 168) return '7 days';
    if (hours === 720) return '30 days';
    return `${hours} hours`;
}

export default function TimeSlider({ value, onChange }: TimeSliderProps) {
    return (
        <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
                <label className="text-sm font-medium ui-text-secondary">
                    Time Window
                </label>
                <span className="text-sm font-bold ui-text-primary">
                    Last {formatTimeRange(value)}
                </span>
            </div>
            <div className="flex flex-wrap gap-2">
                {TIME_RANGE_PRESETS.map((preset) => (
                    <button
                        key={preset.value}
                        type="button"
                        onClick={() => onChange(preset.value)}
                        className={`px-3 py-1.5 text-sm rounded-md transition-colors ${value === preset.value
                            ? 'ui-toggle-active'
                            : 'bg-gray-100 text-gray-800 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600'
                            }`}
                        aria-pressed={value === preset.value}
                    >
                        {preset.label}
                    </button>
                ))}
            </div>
        </div>
    );
}
