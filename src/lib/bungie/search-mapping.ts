// Pure helpers for parsing Bungie player-search responses. No DB, no Node, no server
// state — safe to import from both server routes and browser (client-api) code.
import { formatBungieDisplayName, type BungieDisplayNameParts } from './display-name';
import type {
    BungieResponse,
    DestinyExactPlayerSearchResponse,
    DestinyUserSearchMembership,
    DestinyUserSearchResponse,
    PlayerInfo,
} from './types';

export const VALID_MEMBERSHIP_TYPES = new Set([1, 2, 3, 5, 6]);

/** The Tracker's search needs two characters, Bungie's a Base Name of three. */
export const MIN_SEARCH_TEXT = 2;
export const MIN_BUNGIE_BASE_NAME = 3;

/** Every code has exactly this many digits, zeros in front included, so nobody can match a longer one. */
export const CODE_LENGTH = 4;

export interface ParsedSearchQuery {
    /** The typed text with outer spaces, and spaces around the `#`, removed. */
    text: string;
    baseName: string;
    partialCode: string | null;
    exactCode: number | null;
}

export function parseQuery(query: string): ParsedSearchQuery {
    const text = query.trim().replace(/\s*#\s*/, '#');
    const hashIndex = text.indexOf('#');

    if (hashIndex === -1) {
        return { text, baseName: text, partialCode: null, exactCode: null };
    }

    const baseName = text.slice(0, hashIndex);
    const suffix = text.slice(hashIndex + 1);
    const partialCode = /^\d{1,3}$/.test(suffix) ? suffix : null;
    const exactCode = /^\d{4}$/.test(suffix) ? parseInt(suffix, 10) : null;

    return { text, baseName, partialCode, exactCode };
}

/**
 * How a name is compared, wherever a search compares two: the form stored in `players.search_name`
 * and `search_platform_name`, and the form of the typed text. In JavaScript, because SQLite's
 * `LOWER` only knows plain English letters. Changing what it returns means running
 * `npm run backfill-search-names` again, or the stored names no longer match.
 */
export function toSearchKey(name: string): string {
    return parseQuery(name).text
        .toLowerCase()
        // Lowercasing a capital İ leaves its dot behind as a combining character.
        .replace(/i\u0307/g, 'i')
        // Lowercasing writes Σ as ς at the end of a word only, so a name cut short would differ.
        .replace(/ς/g, 'σ');
}

export interface NameSearch {
    /** A search key. */
    name: string;
    /** The digits typed after the last `#`, or null when there are none. */
    code: string | null;
}

/**
 * What the local search looks for. Text after a `#` that is no code belongs to the name: `C#dev`.
 * Spaces around the `#` of a code don't count, even when the name has a `#` of its own.
 */
export function parseNameSearch(query: string): NameSearch {
    const { text } = parseQuery(query);
    const [, name, digits] = /(.*)#\s*(\d*)$/.exec(text) ?? [null, text, ''];
    return { name: toSearchKey(name), code: digits || null };
}

/** Whether two texts name the same player: the same name, compared as the search does, and the same code. */
export function isSameNameAndCode(a: string, b: string): boolean {
    const [first, second] = [parseNameSearch(a), parseNameSearch(b)];
    return first.name === second.name && first.code === second.code;
}

/** A player as the search box lists them, whichever search found them. */
export interface SearchRow {
    membershipId: string;
    membershipType: number;
    /** `Name#Code`, or the bare name of a player with no code. */
    displayName: string;
    baseName: string;
    /** The Platform Name. */
    secondaryDisplayName: string;
}

export function toSearchRow(player: BungieDisplayNameParts & { membershipType: number }): SearchRow {
    const { membershipId, membershipType, displayName, bungieGlobalDisplayName } = player;
    return {
        membershipId,
        membershipType,
        displayName: formatBungieDisplayName(player),
        baseName: bungieGlobalDisplayName || displayName || membershipId,
        secondaryDisplayName: displayName || membershipId,
    };
}

function isValidMembership(member: DestinyUserSearchMembership): boolean {
    return Boolean(member?.membershipId) && VALID_MEMBERSHIP_TYPES.has(Number(member?.membershipType));
}

function selectPrimaryMembership(
    memberships: DestinyUserSearchMembership[],
    owner?: DestinyUserSearchMembership
): DestinyUserSearchMembership | null {
    const validMemberships = memberships.filter(isValidMembership);
    if (validMemberships.length === 0) return null;

    const crossSaveOverride = Number(
        owner?.crossSaveOverride
        || validMemberships.find((member) => Number(member.crossSaveOverride) > 0)?.crossSaveOverride
    );
    if (VALID_MEMBERSHIP_TYPES.has(crossSaveOverride)) {
        const crossSavePrimary = validMemberships.find(
            (member) => Number(member.membershipType) === crossSaveOverride
        );
        if (crossSavePrimary) return crossSavePrimary;
    }

    const applicablePrimary = validMemberships.find((member) => {
        const applicable = member.applicableMembershipTypes;
        return Array.isArray(applicable)
            && applicable.length > 0
            && applicable.includes(Number(member.membershipType));
    });

    return applicablePrimary || validMemberships[0];
}

function memberToPlayer(
    member: DestinyUserSearchMembership,
    owner?: DestinyUserSearchMembership
): PlayerInfo | null {
    const membershipId = String(member?.membershipId || '');
    const membershipType = Number(member?.membershipType);

    if (!membershipId || !VALID_MEMBERSHIP_TYPES.has(membershipType)) {
        return null;
    }

    const bungieName = owner?.bungieGlobalDisplayName || member?.bungieGlobalDisplayName;
    const bungieCodeRaw = owner?.bungieGlobalDisplayNameCode ?? member?.bungieGlobalDisplayNameCode;
    const bungieCode = bungieCodeRaw !== undefined && bungieCodeRaw !== null
        ? Number(bungieCodeRaw)
        : undefined;

    return {
        membershipId,
        membershipType,
        displayName: member?.displayName || bungieName || membershipId,
        bungieGlobalDisplayName: bungieName || undefined,
        bungieGlobalDisplayNameCode: Number.isFinite(bungieCode as number) ? bungieCode : undefined,
    };
}

export function dedupePlayers(players: PlayerInfo[]): PlayerInfo[] {
    const deduped = new Map<string, PlayerInfo>();
    for (const player of players) {
        deduped.set(player.membershipId, player);
    }
    return [...deduped.values()];
}

export interface BungiePlayerSearch {
    players: PlayerInfo[];
    /** Bungie has further pages of this search. Only the first is ever read. */
    hasMore: boolean;
}

export function mapGlobalSearchResponse(
    rawResponse: BungieResponse<DestinyUserSearchResponse>
): BungiePlayerSearch {
    const raw = rawResponse?.Response;
    const rows = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.searchResults)
            ? raw.searchResults
            : [];

    const players: PlayerInfo[] = [];

    for (const row of rows) {
        const memberships = Array.isArray(row?.destinyMemberships) ? row.destinyMemberships : [];
        const primaryMembership = selectPrimaryMembership(memberships, row);
        if (!primaryMembership) continue;

        const player = memberToPlayer(primaryMembership, row);
        if (player) players.push(player);
    }

    return {
        players: dedupePlayers(players),
        hasMore: !Array.isArray(raw) && raw?.hasMore === true,
    };
}

export function mapExactSearchResponseToPlayers(
    rawResponse: BungieResponse<DestinyExactPlayerSearchResponse>
): PlayerInfo[] {
    const rows = Array.isArray(rawResponse?.Response) ? rawResponse.Response : [];
    const primaryMembership = selectPrimaryMembership(rows, rows[0]);
    const player = primaryMembership ? memberToPlayer(primaryMembership, primaryMembership) : null;

    return player ? [player] : [];
}

export function filterByPartialCode(players: PlayerInfo[], parsed: ParsedSearchQuery): PlayerInfo[] {
    if (!parsed.partialCode) return players;

    const typedName = toSearchKey(parsed.baseName);
    return players.filter((player) => {
        const playerName = toSearchKey(player.bungieGlobalDisplayName || player.displayName);
        const playerCode = player.bungieGlobalDisplayNameCode;
        // Stryker disable next-line ConditionalExpression: without the undefined check the code reads "undefined", which never starts with a digit
        if (playerName !== typedName || playerCode === undefined) return false;

        return String(playerCode).padStart(4, '0').startsWith(parsed.partialCode as string);
    });
}
