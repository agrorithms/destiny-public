import { NextRequest, NextResponse } from 'next/server';
import { isDatabaseMaintenanceError } from '@/lib/db';
import { getAllRaidDefinitions } from '@/lib/bungie/manifest';
import { isDifficulty } from '@/lib/bungie/difficulty';
import { readLeaderboardSnapshot } from '@/lib/maintenance/snapshots';
import { withCache, withNoStore } from '@/lib/http/cache';
import { numberParam } from '@/lib/http/number-param';
import { MAX_LEADERBOARD_ROWS, fastestBody, getLeaderboardResponse } from '@/lib/cache/leaderboard-cache';
import { playerCountsFor, type PlayersParam } from '@/lib/player-filters';
import { DEFAULT_TIME_RANGE_HOURS, TIME_RANGE_VALUES, isTimeRangePreset } from '@/lib/time-range';
import { LEADERBOARD_BOARD_PARAM, parseLeaderboardBoard } from '@/app/leaderboard/leaderboard-board';
import type { RaidFilters } from '@/lib/db/queries';

/** Why `count` is refused for `param`, or null when it is missing or one the page offers. */
function playersError(param: PlayersParam, count: number | undefined): string | null {
    const counts = playerCountsFor(param);
    if (count === undefined || counts.includes(count)) return null;
    return `${param} must be ${counts.length > 1 ? 'one of ' : ''}${counts.join(', ')}`;
}

export async function GET(request: NextRequest) {
    const searchParams = request.nextUrl.searchParams;

    // Support comma-separated raid keys: ?raids=garden_of_salvation,salvations_edge,vow_of_the_disciple
    const raidsParam = searchParams.get('raids') || '';
    const hours = numberParam(searchParams, 'hours', DEFAULT_TIME_RANGE_HOURS);
    const limit = numberParam(searchParams, 'limit', 50);
    const mode = searchParams.get('mode') === 'individual' ? 'individual' : 'aggregate';
    // The page's own parser, so the two can't disagree: a missing or unknown value is the
    // Full Clears board, exactly as before the parameter existed. `fastest` ignores `mode`.
    const board = parseLeaderboardBoard({
        [LEADERBOARD_BOARD_PARAM]: searchParams.get(LEADERBOARD_BOARD_PARAM) ?? undefined,
    });
    // fullClearsOnly is forced true on the cache path (the only real UI path);
    // it is folded into the cache key as a constant rather than read here.

    const difficultyParam = searchParams.get('difficulty');
    const exactPlayers = numberParam(searchParams, 'exactPlayers', undefined);
    const maxPlayers = numberParam(searchParams, 'maxPlayers', undefined);

    const filters: RaidFilters = {};
    if (isDifficulty(difficultyParam)) {
        filters.difficulty = difficultyParam;
    }
    if (exactPlayers !== undefined) {
        filters.exactPlayers = exactPlayers;
    } else if (maxPlayers !== undefined) {
        filters.maxPlayers = maxPlayers;
    }
    const hasFilters = filters.difficulty || filters.exactPlayers != null || filters.maxPlayers != null;

    const allRaids = getAllRaidDefinitions();
    // A raid named twice is one raid: what counts as one raid, several or all of them is decided by
    // how many keys are here.
    const raidKeys = [...new Set(raidsParam.split(','))].filter((key) => allRaids[key]);

    // Refused, not rounded to the nearest: that would answer for a window the caller didn't ask for.
    if (!isTimeRangePreset(hours)) {
        return withNoStore(NextResponse.json(
            { error: `hours must be one of ${TIME_RANGE_VALUES.join(', ')}` },
            { status: 400 }
        ));
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LEADERBOARD_ROWS) {
        return withNoStore(NextResponse.json(
            { error: `limit must be between 1 and ${MAX_LEADERBOARD_ROWS}` },
            { status: 400 }
        ));
    }

    // Both are checked, though only one is used: an invalid value is refused even beside a valid one.
    const invalidPlayers = playersError('exactPlayers', exactPlayers) ?? playersError('maxPlayers', maxPlayers);
    if (invalidPlayers) {
        return withNoStore(NextResponse.json({ error: invalidPlayers }, { status: 400 }));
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
