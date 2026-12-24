import { NextRequest, NextResponse } from 'next/server';
import { searchPlayersByName } from '@/lib/db/queries';
import type { PlayerSearchResult } from '@/lib/db/queries';
import { MIN_SEARCH_TEXT, parseNameSearch, parseQuery, toSearchKey, toSearchRow, type SearchRow } from '@/lib/bungie/search-mapping';
import { withNoStore } from '@/lib/http/cache';

interface SearchResponseResult extends SearchRow {
    isExactFullMatch: boolean;
    isExactNameMatch: boolean;
}

function formatResults(text: string, localResults: PlayerSearchResult[]): SearchResponseResult[] {
    const fullName = toSearchKey(text);
    const { name } = parseNameSearch(text);

    return localResults.map((player) => {
        const row = toSearchRow(player);
        return {
            ...row,
            isExactFullMatch: toSearchKey(row.displayName) === fullName,
            isExactNameMatch: toSearchKey(row.baseName) === name,
        };
    });
}

// Local SQLite search only. The Bungie name-search fallback now runs client-side
// (see src/lib/bungie/client-api.ts) so user search traffic never consumes the
// server's Bungie API budget.
export async function GET(request: NextRequest) {
    const query = (request.nextUrl.searchParams.get('query') || '').trim();
    const limit = Math.min(Math.max(parseInt(request.nextUrl.searchParams.get('limit') || '8', 10), 1), 20);

    const { text } = parseQuery(query);
    if (text.length < MIN_SEARCH_TEXT) {
        return withNoStore(NextResponse.json({ query, results: [] }));
    }

    try {
        const localResults = searchPlayersByName(text, limit);
        const results = formatResults(text, localResults);

        return withNoStore(NextResponse.json({ query, results }));
    } catch (error) {
        console.error('[ERROR] Player search failed:', error);
        return withNoStore(NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        ));
    }
}
