import { NextRequest, NextResponse } from 'next/server';
import { searchPlayersByName } from '@/lib/db/queries';
import type { PlayerSearchResult } from '@/lib/db/queries';
import { MIN_SEARCH_TEXT, parseQuery, toSearchRow, type ParsedSearchQuery, type SearchRow } from '@/lib/bungie/search-mapping';
import { withNoStore } from '@/lib/http/cache';

interface SearchResponseResult extends SearchRow {
    isExactFullMatch: boolean;
    isExactNameMatch: boolean;
}

function formatResults(parsed: ParsedSearchQuery, localResults: PlayerSearchResult[]): SearchResponseResult[] {
    const lowerQuery = parsed.text.toLowerCase();
    const nameOnly = parsed.baseName.toLowerCase();

    return localResults.map((player) => {
        const row = toSearchRow(player);
        return {
            ...row,
            isExactFullMatch: row.displayName.toLowerCase() === lowerQuery,
            isExactNameMatch: row.baseName.toLowerCase() === nameOnly,
        };
    });
}

// Local SQLite search only. The Bungie name-search fallback now runs client-side
// (see src/lib/bungie/client-api.ts) so user search traffic never consumes the
// server's Bungie API budget.
export async function GET(request: NextRequest) {
    const query = (request.nextUrl.searchParams.get('query') || '').trim();
    const limit = Math.min(Math.max(parseInt(request.nextUrl.searchParams.get('limit') || '8', 10), 1), 20);

    const parsed = parseQuery(query);
    if (parsed.text.length < MIN_SEARCH_TEXT) {
        return withNoStore(NextResponse.json({ query, results: [] }));
    }

    try {
        const localResults = searchPlayersByName(parsed.text, limit);
        const results = formatResults(parsed, localResults);

        return withNoStore(NextResponse.json({ query, results }));
    } catch (error) {
        console.error('[ERROR] Player search failed:', error);
        return withNoStore(NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        ));
    }
}
