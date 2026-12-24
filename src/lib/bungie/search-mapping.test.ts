import { describe, expect, it } from 'vitest';
import { parseNameSearch, parseQuery, toSearchKey, toSearchRow } from './search-mapping';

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
});
