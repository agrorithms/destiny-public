'use client';

import { useLiveStats } from '@/hooks/useLiveStats';
import { maintenanceBannerText } from './maintenance-banner';

export default function BungieMaintenanceAlert() {
    const { stats } = useLiveStats();
    const text = maintenanceBannerText(stats);

    if (!text) {
        return null;
    }

    return (
        <div className="max-w-7xl mx-auto px-4 pt-4 w-full" role="status" aria-live="polite">
            <p className="ui-card border-[var(--ui-accent-soft-border)] px-4 py-3 text-sm ui-text-primary">{text}</p>
        </div>
    );
}
