import { describe, expect, it } from 'vitest';
import { parseQuery, toSearchRow } from './search-mapping';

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
