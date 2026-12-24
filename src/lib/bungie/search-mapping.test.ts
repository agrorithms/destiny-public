import { describe, expect, it } from 'vitest';
import { filterByPartialCode, parseNameSearch, parseQuery, toSearchKey, toSearchRow } from './search-mapping';

/**
 * The search text both halves of the player search use (#308): the browser, for Bungie and for
 * what counts as an exact match, and the search route, for the Tracker.
 */
describe('parseQuery', () => {
    it.each(['Name#1234', 'Name #1234', 'Name# 1234', 'Name # 1234', '  Name#1234  '])(
        'reads %j as Name#1234',
        (typed) => {
            expect(parseQuery(typed)).toEqual({ text: 'Name#1234', baseName: 'Name', partialCode: null, exactCode: 1234 });
        },
    );

    it('keeps the spaces inside a name', () => {
        expect(parseQuery(' Two  Words ').text).toBe('Two  Words');
        expect(parseQuery('Two Words # 12')).toEqual({ text: 'Two Words#12', baseName: 'Two Words', partialCode: '12', exactCode: null });
    });

    it('keeps the leading zeros of a typed code in the text', () => {
        expect(parseQuery('Name #0007')).toMatchObject({ text: 'Name#0007', exactCode: 7 });
    });

    it('reads a name with nothing after the # as having no code', () => {
        expect(parseQuery('Name #')).toEqual({ text: 'Name#', baseName: 'Name', partialCode: null, exactCode: null });
    });
});

describe('toSearchRow', () => {
    it('names a player by Name#Code, with the Platform Name beside it', () => {
        expect(toSearchRow({ membershipId: '1', membershipType: 2, displayName: 'psn', bungieGlobalDisplayName: 'Sky', bungieGlobalDisplayNameCode: 7 }))
            .toEqual({ membershipId: '1', membershipType: 2, displayName: 'Sky#0007', baseName: 'Sky', secondaryDisplayName: 'psn' });
    });

    it('falls back to the Platform Name, then the id', () => {
        expect(toSearchRow({ membershipId: '1', membershipType: 2, displayName: 'psn' }))
            .toMatchObject({ displayName: 'psn', baseName: 'psn', secondaryDisplayName: 'psn' });
        expect(toSearchRow({ membershipId: '1', membershipType: 2, displayName: '' }))
            .toMatchObject({ displayName: '1', baseName: '1', secondaryDisplayName: '1' });
    });
});

/** The stored names and the typed text both go through this, so whatever it folds, both sides do (#309). */
describe('toSearchKey', () => {
    it.each([
        ['SkyLark', 'skylark'],
        ['ФЁДОР', 'фёдор'],
        // The dot of a capital İ would otherwise stay behind as a character of its own.
        ['İSTANBUL', 'istanbul'],
        ['Kır', 'kır'],
    ])('ignores case: %j', (name, key) => {
        expect(toSearchKey(name)).toBe(key);
    });

    it('writes a sigma at the end of a word like any other, so a longer name still starts with it', () => {
        expect(toSearchKey('ΟΔΟΣ')).toBe('οδοσ');
        expect(toSearchKey('οδος')).toBe('οδοσ');
        expect(toSearchKey('ΟΔΟΣΑ').startsWith(toSearchKey('ΟΔΟΣ'))).toBe(true);
    });

    it('keeps accents', () => {
        expect(toSearchKey('Édge')).toBe('édge');
    });

    it('drops the spaces the search box drops, and no others', () => {
        expect(toSearchKey('  Two  Words ')).toBe('two  words');
        expect(toSearchKey('A # B')).toBe('a#b');
        // Only around the first #. The stored names are written this way too.
        expect(toSearchKey('A # B # 0012')).toBe('a#b # 0012');
    });
});

describe('parseNameSearch', () => {
    it('reads a text with no # as a name', () => {
        expect(parseNameSearch(' SkyLark ')).toEqual({ name: 'skylark', code: null });
    });

    it.each([
        ['Sky#1', '1'],
        ['Sky # 0012', '0012'],
        ['SKY#12345', '12345'],
    ])('takes the digits after the # of %j as the code', (typed, code) => {
        expect(parseNameSearch(typed)).toEqual({ name: 'sky', code });
    });

    it('has no code yet when nothing follows the #', () => {
        expect(parseNameSearch('Sky #')).toEqual({ name: 'sky', code: null });
    });

    it.each(['C#dev', 'C#1x', 'C#x1'])('reads %j as a name, since what follows the # is no code', (typed) => {
        expect(parseNameSearch(typed)).toEqual({ name: typed.toLowerCase(), code: null });
    });

    it('takes only the digits after the last #, when the name has one of its own', () => {
        expect(parseNameSearch('A # B #12')).toEqual({ name: 'a#b', code: '12' });
        expect(parseNameSearch('A#5555#1234')).toEqual({ name: 'a#5555', code: '1234' });
    });

    it('ignores the spaces around that last # too, but only when a code follows it', () => {
        expect(parseNameSearch('A # B # 0012')).toEqual({ name: 'a#b', code: '0012' });
        expect(parseNameSearch('A # B # C')).toEqual({ name: toSearchKey('A # B # C'), code: null });
    });
});

/** Bungie's name search takes no code, so its answer is filtered here when part of one is typed. */
describe('filterByPartialCode', () => {
    const named = (bungieGlobalDisplayName: string, bungieGlobalDisplayNameCode?: number) =>
        ({ membershipId: '1', membershipType: 3, displayName: 'psn', bungieGlobalDisplayName, bungieGlobalDisplayNameCode });
    const kept = (typed: string, ...players: ReturnType<typeof named>[]) =>
        filterByPartialCode(players, parseQuery(typed)).map(toSearchRow).map((row) => row.displayName);

    it('keeps the players with the whole name typed and a code that starts with the digits', () => {
        const players = [named('Sky', 1234), named('Sky', 12), named('Skylark', 1234), named('Sky')];
        expect(kept('sky#12', ...players)).toEqual(['Sky#1234']);
        expect(kept('sky#0', ...players)).toEqual(['Sky#0012']);
    });

    it('keeps everybody when no part of a code is typed', () => {
        expect(kept('sky', named('Sky', 1234), named('Skylark', 1234))).toHaveLength(2);
    });

    it('compares names the way the local search does', () => {
        expect(kept('οδοσ#12', named('ΟΔΟΣ', 1234))).toEqual(['ΟΔΟΣ#1234']);
        expect(kept('istanbul#12', named('İSTANBUL', 1234))).toEqual(['İSTANBUL#1234']);
    });
});
