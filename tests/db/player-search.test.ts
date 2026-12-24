import { beforeEach, describe, expect, it } from 'vitest';
import { searchPlayersByName, upsertPlayer } from '@/lib/db/queries';
import { resetTestDb } from '../helpers/db';
import { hoursAgo, seedRunEndingAt } from '../helpers/seed';

/**
 * Which players the local search finds, and in what order (#309). Players are stored by the
 * crawler's writer, so what is searched is what production would hold; the other writers are
 * player-name-writers.test.ts's.
 */
interface Player {
    id: string;
    base?: string;
    code?: number;
    platform?: string;
    /** How long ago their last raid ended. Left out, the player has no last-seen time. */
    seen?: number;
}

function store(...players: Player[]): void {
    for (const { id, base, code = 1234, platform = base, seen } of players) {
        if (seen !== undefined) seedRunEndingAt(hoursAgo(seen), { instanceId: `9${id}`, completedBy: [id] });
        upsertPlayer({
            membershipId: id,
            membershipType: 3,
            displayName: platform ?? '',
            bungieGlobalDisplayName: base,
            bungieGlobalDisplayNameCode: base === undefined ? undefined : code,
        });
    }
}

const found = (query: string, limit?: number) => searchPlayersByName(query, limit).map((row) => row.membershipId);

beforeEach(() => { resetTestDb(); });

describe('which players match', () => {
    it('finds a player by their whole Base Name or Platform Name, or the start of either', () => {
        store({ id: '1', base: 'Skylark', platform: 'steamy' });
        for (const text of ['Skylark', 'Sky', 's', 'steamy', 'stea']) expect(found(text), text).toEqual(['1']);
    });

    it('does not find them by the middle or the end of a name', () => {
        store({ id: '1', base: 'Skylark', platform: 'steamy' });
        for (const text of ['kylar', 'lark', 'eamy', 'Skylarks']) expect(found(text), text).toEqual([]);
    });

    it('finds a player who has no Base Name by their Platform Name', () => {
        store({ id: '1', platform: 'OnlySteam' });
        expect(found('onlys')).toEqual(['1']);
    });

    it.each(['Фёдор', 'фёдор', 'ФЁДОР'])('ignores case outside English too: %s', (text) => {
        store({ id: '1', base: 'Фёдор', platform: 'ФЁДОР2' });
        expect(found(text)).toEqual(['1']);
    });

    it('takes % and _ for themselves', () => {
        store({ id: '1', base: 'a_b' }, { id: '2', base: 'axb' }, { id: '3', base: '100%' }, { id: '4', base: '1000' });
        expect(found('a_')).toEqual(['1']);
        expect(found('a_b')).toEqual(['1']);
        expect(found('100%')).toEqual(['3']);
        expect(found('%')).toEqual([]);
    });

    it('finds a name that has spaces in front, or a # that starts no code', () => {
        store({ id: '1', base: ' Spaced' }, { id: '2', base: 'C # dev' }, { id: '3', base: 'Cat' });
        expect(found('spaced')).toEqual(['1']);
        expect(found('C#de')).toEqual(['2']);
    });

    it('answers nothing to an empty name', () => {
        store({ id: '1', base: 'Sky' });
        for (const text of ['', '  ', '#', '#1234']) expect(found(text), text).toEqual([]);
    });

    it('returns each player as stored, and once, however many ways they match', () => {
        store({ id: '1', base: 'Sky', code: 7, platform: 'Skylark' });
        expect(searchPlayersByName('sky')).toEqual([{
            membershipId: '1', membershipType: 3, displayName: 'Skylark',
            bungieGlobalDisplayName: 'Sky', bungieGlobalDisplayNameCode: 7,
        }]);
    });
});

describe('the order', () => {
    it('is exact before longer names, then Bungie Name before Platform Name', () => {
        store(
            { id: 'longer platform', base: 'a', platform: 'Skyward', seen: 1 },
            { id: 'longer base', base: 'Skylark', platform: 'b', seen: 2 },
            { id: 'exact platform', base: 'c', platform: 'Sky', seen: 3 },
            { id: 'exact base', base: 'Sky', platform: 'd', seen: 4 },
        );
        expect(found('sky')).toEqual(['exact base', 'exact platform', 'longer base', 'longer platform']);
    });

    it.each([
        ['exact Base Names', (n: string) => ({ base: 'Sky', platform: n })],
        ['exact Platform Names', (n: string) => ({ base: n, platform: 'Sky' })],
        ['longer Base Names', (n: string) => ({ base: `Sky${n}`, platform: n })],
        ['longer Platform Names', (n: string) => ({ base: n, platform: `Sky${n}` })],
    ])('is last seen first among %s, with no last-seen time last', (_, names) => {
        store(
            { id: 'never', ...names('a') },
            { id: 'old', ...names('b'), seen: 50 },
            { id: 'new', ...names('d'), seen: 1 },
            { id: 'middle', ...names('c'), seen: 20 },
        );
        expect(found('sky')).toEqual(['new', 'middle', 'old', 'never']);
    });

    // Their Platform Name is the name they are known by, so it ranks as a Bungie Name.
    it.each([
        ['exact', 'Sky'],
        ['longer', 'Skylark'],
    ])('puts a player with no Base Name before one seen later who matches only by Platform Name: %s names', (_, platform) => {
        store(
            { id: 'platform only', base: 'other', platform, seen: 1 },
            { id: 'no base', platform, seen: 9 },
        );
        expect(found('sky')).toEqual(['no base', 'platform only']);
    });

    it('keeps the best of more matches than the limit, not the first stored', () => {
        const longer = Array.from({ length: 30 }, (_, i) => ({ id: `l${i}`, base: `Sky${i}`, seen: 100 - i }));
        const shared = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, base: 'Sky', code: 1000 + i, seen: 100 - i }));
        store(...longer, ...shared);
        expect(found('sky', 3)).toEqual(['s11', 's10', 's9']);
        expect(found('sky', 14)).toEqual([...shared.map(({ id }) => id).reverse(), 'l29', 'l28']);
        expect(found('sky')).toHaveLength(10);
    });

    it('fills the list past players who match in more than one way', () => {
        store(
            { id: 'both', base: 'Skylark', platform: 'Skyward', seen: 1 },
            { id: 'platform', base: 'other', platform: 'Skydive', seen: 9 },
        );
        expect(found('sky', 2)).toEqual(['both', 'platform']);
    });
});

describe('with a code typed', () => {
    beforeEach(() => {
        store(
            { id: '9912', base: 'Skate', code: 9912, seen: 9 },
            { id: '9930', base: 'Skate', code: 9930, seen: 5 },
            { id: '0099', base: 'Skate', code: 99, seen: 1 },
            { id: 'longer', base: 'Skateboard', code: 9912, seen: 1 },
            { id: 'platform', base: 'Other', code: 9912, platform: 'Skate', seen: 1 },
            { id: 'codeless', platform: 'Skate', seen: 1 },
        );
    });

    it.each(['Skate#9912', 'skate #9912', 'Skate# 9912', ' SKATE # 9912 '])('puts the player named by %j first, and nobody with another code', (text) => {
        expect(found(text)).toEqual(['9912', 'longer']);
    });

    it('returns nobody for a full code that no such player has', () => {
        expect(found('Skate#9913')).toEqual([]);
        expect(found('Skateboard#9930')).toEqual([]);
    });

    it('matches one to three digits from the front of the four', () => {
        expect(found('Skate#9')).toEqual(['9930', '9912', 'longer']);
        expect(found('Skate#99')).toEqual(['9930', '9912', 'longer']);
        expect(found('Skate#991')).toEqual(['9912', 'longer']);
        expect(found('Skate#0')).toEqual(['0099']);
        expect(found('Skate#009')).toEqual(['0099']);
    });

    it('needs only the start of the Base Name', () => {
        expect(found('Ska#993')).toEqual(['9930']);
    });

    it('finds nobody for more digits than a code has', () => {
        expect(found('Skate#99120')).toEqual([]);
        expect(found('Skate#00099')).toEqual([]);
    });

    it('ignores the spaces around the # of the code when the name has a # of its own', () => {
        store({ id: 'odd', base: 'a # b', code: 12 });
        for (const text of ['a # b # 0012', 'a#b #0012', 'A # B# 00']) expect(found(text), text).toEqual(['odd']);
    });

    it('waits for a digit after the # before it filters', () => {
        expect(found('Skateb#')).toEqual(['longer']);
        expect(found('Skate#')).toHaveLength(6);
    });
});
