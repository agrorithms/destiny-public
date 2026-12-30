import { describe, expect, it } from 'vitest';
import { topFullClears, type FullClearTotals, type TotalsRaidKey } from './full-clear-totals';

/**
 * How raids are added up and ranked, on totals written out by hand. That the totals themselves are
 * right, and that the boards match the leaderboard query, is tests/db/full-clear-totals.test.ts.
 */

type Row = [player: string, completions: number, lastClearAt: number];

/** Totals holding `raids`, with players numbered in the order they first appear. */
function totalsOf(raids: [TotalsRaidKey, Row[]][]): FullClearTotals {
    const ids = [...new Set(raids.flatMap(([, rows]) => rows.map(([player]) => player)))];
    return {
        ids,
        raids: new Map(raids.map(([raidKey, rows]) => [raidKey, {
            players: Uint32Array.from(rows, ([player]) => ids.indexOf(player)),
            completions: Uint32Array.from(rows, ([, completions]) => completions),
            lastClearAt: Uint32Array.from(rows, ([, , lastClearAt]) => lastClearAt),
        }])),
    };
}

/** Each place as "rank player completions". */
function places(totals: FullClearTotals, raidKeys: TotalsRaidKey[], limit = 10): string[] {
    return topFullClears(totals, raidKeys, limit).map((p) => `${p.rank} ${p.membershipId} ${p.completions}`);
}

describe('topFullClears', () => {
    const threeRaids = totalsOf([
        ['a', [['ann', 5, 100], ['bob', 4, 200]]],
        ['b', [['bob', 3, 150], ['cat', 6, 300]]],
        [null, [['ann', 9, 400]]],
    ]);

    it('adds up the raids asked for and no others', () => {
        expect(places(threeRaids, ['a'])).toEqual(['1 ann 5', '2 bob 4']);
        expect(places(threeRaids, ['a', 'b'])).toEqual(['1 bob 7', '2 cat 6', '3 ann 5']);
        expect(places(threeRaids, ['a', 'b', null])).toEqual(['1 ann 14', '2 bob 7', '3 cat 6']);
    });

    it('says when each player\'s latest clear was and in which raid, whichever order the raids are in', () => {
        const latest = (raidKeys: TotalsRaidKey[]) =>
            topFullClears(threeRaids, raidKeys, 10).map((p) => [p.membershipId, p.raidKey, p.lastClearAt]);

        expect(latest(['a', 'b'])).toEqual([['bob', 'a', 200], ['cat', 'b', 300], ['ann', 'a', 100]]);
        expect(latest(['b', 'a'])).toEqual(latest(['a', 'b']));
        expect(latest([null, 'a'])).toEqual([['ann', null, 400], ['bob', 'a', 200]]);
    });

    it('takes the first of the totals\' raids when a player\'s latest clears in two ended together', () => {
        const totals = totalsOf([['a', [['ann', 1, 100]]], ['b', [['ann', 1, 100]]]]);

        expect(topFullClears(totals, ['b', 'a'], 10)[0].raidKey).toBe('a');
    });

    it('ranks tied players by the earlier latest clear over all the raids, and they share a rank', () => {
        const totals = totalsOf([
            ['a', [['late', 1, 500], ['early', 2, 300], ['last', 1, 100], ['top', 9, 900]]],
            ['b', [['late', 1, 10]]],
        ]);

        expect(places(totals, ['a', 'b'])).toEqual(['1 top 9', '2 early 2', '2 late 2', '4 last 1']);
    });

    it('ranks players tied on both by membership id as text', () => {
        const totals = totalsOf([['a', [['9', 1, 100], ['10', 1, 100], ['1', 1, 100]]]]);

        expect(places(totals, ['a'])).toEqual(['1 1 1', '1 10 1', '1 9 1']);
    });

    it('stops at the limit, keeping the best of a tie that crosses it', () => {
        const totals = totalsOf([['a', [['w', 1, 400], ['x', 1, 100], ['y', 2, 900], ['z', 1, 200]]]]);

        expect(places(totals, ['a'], 3)).toEqual(['1 y 2', '2 x 1', '2 z 1']);
        expect(places(totals, ['a'], 1)).toEqual(['1 y 2']);
    });

    it('is empty for a raid with no clears, or with no totals at all', () => {
        expect(places(totalsOf([['a', []]]), ['a'])).toEqual([]);
        expect(places(threeRaids, ['unknown'])).toEqual([]);
        expect(places(threeRaids, [])).toEqual([]);
    });
});
