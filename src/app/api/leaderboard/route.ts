import { NextRequest, NextResponse } from 'next/server';
import { isDatabaseMaintenanceError } from '@/lib/db';
import { getAllRaidDefinitions } from '@/lib/bungie/manifest';
import { isDifficulty } from '@/lib/bungie/difficulty';
import { readLeaderboardSnapshot } from '@/lib/maintenance/snapshots';
import { withCache, withNoStore } from '@/lib/http/cache';
import { fastestBody, getLeaderboardResponse } from '@/lib/cache/leaderboard-cache';
import { DEFAULT_TIME_RANGE_HOURS, TIME_RANGE_VALUES, isTimeRangePreset } from '@/lib/time-range';
import { LEADERBOARD_BOARD_PARAM, parseLeaderboardBoard } from '@/app/leaderboard/leaderboard-board';
import type { RaidFilters } from '@/lib/db/queries';

export async function GET(request: NextRequest) {
    const searchParams = request.nextUrl.searchParams;

    // Support comma-separated raid keys: ?raids=garden_of_salvation,salvations_edge,vow_of_the_disciple
    const raidsParam = searchParams.get('raids') || '';
    // Number, not parseInt, which would read `24.5` and `24abc` as 24. An empty value counts as missing.
    const hours = Number(searchParams.get('hours') || DEFAULT_TIME_RANGE_HOURS);
    const limit = Number(searchParams.get('limit') || 50);
    const mode = searchParams.get('mode') === 'individual' ? 'individual' : 'aggregate';
    // The page's own parser, so the two can't disagree: a missing or unknown value is the
    // Full Clears board, exactly as before the parameter existed. `fastest` ignores `mode`.
    const board = parseLeaderboardBoard({
        [LEADERBOARD_BOARD_PARAM]: searchParams.get(LEADERBOARD_BOARD_PARAM) ?? undefined,
    });
    // fullClearsOnly is forced true on the cache path (the only real UI path);
    // it is folded into the cache key as a constant rather than read here.

    const difficultyParam = searchParams.get('difficulty');
    const exactPlayersParam = searchParams.get('exactPlayers');
    const maxPlayersParam = searchParams.get('maxPlayers');

    const filters: RaidFilters = {};
    if (isDifficulty(difficultyParam)) {
        filters.difficulty = difficultyParam;
    }
    if (exactPlayersParam) {
        const parsed = parseInt(exactPlayersParam, 10);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 6) {
            filters.exactPlayers = parsed;
        }
    } else if (maxPlayersParam) {
        const parsed = parseInt(maxPlayersParam, 10);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 6) {
            filters.maxPlayers = parsed;
        }
    }
    const hasFilters = filters.difficulty || filters.exactPlayers != null || filters.maxPlayers != null;

    const allRaids = getAllRaidDefinitions();
    const raidKeys = raidsParam
        ? raidsParam.split(',').filter((key) => allRaids[key])
        : [];

    // Only the slider's windows, never rounded to the nearest: that would answer for a window
    // the caller didn't ask for.
    if (!isTimeRangePreset(hours)) {
        return withNoStore(NextResponse.json(
            { error: `hours must be one of ${TIME_RANGE_VALUES.join(', ')}` },
            { status: 400 }
        ));
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        return withNoStore(NextResponse.json(
            { error: 'limit must be between 1 and 500' },
            { status: 400 }
        ));
    }

    try {
        const { body, state, band } = await getLeaderboardResponse({ board, mode, hours, raidKeys, limit, filters: hasFilters ? filters : undefined });

        const response = withCache(NextResponse.json(body), band.sMaxAge, band.staleWhileRevalidate);
        response.headers.set('X-Cache', state.toUpperCase());
        return response;
    } catch (error) {
        if (isDatabaseMaintenanceError(error)) {
            // The maintenance snapshot holds a Full Clears board only (#130 keeps it that
            // way), so Fastest Clears answers with an empty, flagged body and the page
            // says the board is unavailable rather than showing counts as times.
            if (board === 'fastest') {
                return withNoStore(NextResponse.json({
                    ...fastestBody(hours, raidKeys, {}),
                    maintenance: true,
                }));
            }
            const snapshot = readLeaderboardSnapshot();
            if (snapshot?.data) {
                return withNoStore(NextResponse.json({
                    ...snapshot.data,
                    maintenance: true,
                    snapshotGeneratedAt: snapshot.snapshotGeneratedAt,
                    requestedMode: mode,
                    requestedHours: hours,
                }));
            }
        }

        console.error('[ERROR] Leaderboard query failed:', error);
        return withNoStore(NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        ));
    }
}
