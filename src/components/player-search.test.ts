import { describe, expect, it } from 'vitest';
import {
    EMPTY_SEARCH,
    answered,
    askedBungie,
    dismissed,
    focused,
    left,
    moved,
    resolveRememberedEnter,
    shouldAskBungie,
    submitted,
    typed,
    viewSearch,
    type SearchOutcome,
    type SearchState,
} from './player-search';
import type { SearchRow } from '../lib/bungie/search-mapping';

/**
 * The player search's rules (#308). The state is only ever built the way the component builds
 * it: text typed, answers arriving, keys pressed. What the page does with them is
 * e2e/player-search.spec.ts's.
 */
function player(membershipId: string, bungieName: string, platformName = bungieName.split('#')[0]): SearchRow {
    return {
        membershipId,
        membershipType: 3,
        displayName: bungieName,
        baseName: bungieName.split('#')[0],
        secondaryDisplayName: platformName,
    };
}

const type = (text: string, from: SearchState = EMPTY_SEARCH) => typed(from, text);

const local = (state: SearchState, rows: SearchRow[], more: Partial<SearchOutcome> = {}) =>
    answered(state, 'local', { text: state.text, rows, ...more });

const bungie = (state: SearchState, rows: SearchRow[], more: Partial<SearchOutcome> = {}) =>
    answered(askedBungie(state), 'bungie', { text: state.text, rows, ...more });

const listed = (state: SearchState) => viewSearch(state).rows.map((row) => row.displayName);

const sky1 = player('1', 'Sky#1111');
const sky2 = player('2', 'Sky#2222');
const sky3 = player('3', 'Sky#3333');
const skylark = player('4', 'Skylark#4444');

describe('the list', () => {
    it('puts local results first, in the order the server sent them, then Bungie-only players', () => {
        const state = bungie(local(type('Sky'), [sky2, skylark, sky1]), [sky3]);
        expect(listed(state)).toEqual(['Sky#2222', 'Skylark#4444', 'Sky#1111', 'Sky#3333']);
    });

    it('keeps that order when Bungie answers first', () => {
        const state = local(bungie(type('Sky'), [sky3]), [sky2, sky1]);
        expect(listed(state)).toEqual(['Sky#2222', 'Sky#1111', 'Sky#3333']);
    });

    it('lists a player both searches found once, where the local search put them', () => {
        const state = bungie(local(type('Sky'), [sky1, sky2]), [player('2', 'Sky#2222', 'from Bungie'), sky3, sky1]);
        expect(viewSearch(state).rows).toEqual([sky1, sky2, sky3]);
    });

    it('puts an exact Bungie Name match on top, whichever search found it and whatever its case', () => {
        expect(listed(local(type('sky#1111'), [skylark, sky1]))[0]).toBe('Sky#1111');
        // Two memberships can hold one Bungie Name: the Tracker's is listed first.
        const namesake = player('9', 'SKY#1111');
        expect(listed(bungie(local(type('sky#1111'), [sky1]), [namesake]))).toEqual(['Sky#1111', 'SKY#1111']);
        expect(listed(bungie(local(type('Sky#3333'), []), [sky3]))).toEqual(['Sky#3333']);
    });

    it('does not take a player with no code for an exact Bungie Name match', () => {
        const codeless = player('8', 'Sky');
        expect(listed(local(type('Sky'), [sky1, codeless]))).toEqual(['Sky#1111', 'Sky']);
    });

    it('matches a Bungie Name whose Base Name has a # of its own', () => {
        const odd = { ...player('7', 'x'), displayName: 'A # B#1234', baseName: 'A # B', secondaryDisplayName: 'odd' };
        for (const text of ['A # B#1234', 'A # B # 1234', 'a#b# 1234']) {
            expect(listed(local(type(text), [sky1, odd]))[0], text).toBe('A # B#1234');
        }
    });

    it('ignores an answer for other text', () => {
        const state = type('Skylark', type('Sky'));
        const late = answered(answered(state, 'local', { text: 'Sky', rows: [skylark] }), 'bungie', { text: 'Sky', rows: [sky1] });
        expect(listed(late)).toEqual([]);
        expect(late).toEqual(state);
    });

    it('is empty and closed for fewer than two characters', () => {
        const state = type('S', local(type('Sk'), [sky1]));
        expect(viewSearch(state)).toMatchObject({ open: false, rows: [] });
        expect(viewSearch(type('Sk')).open).toBe(true);
    });

    describe('while the local search is running', () => {
        const settled = bungie(local(type('Sky'), [sky1, skylark]), [sky3]);

        it('keeps only the previous rows that still match', () => {
            expect(listed(type('Skyl', settled))).toEqual(['Skylark#4444']);
            expect(listed(type('skyLARKS', settled))).toEqual([]);
        });

        // The server's rule (#309): a row it would not find would show, then vanish when it answers.
        it('keeps a row whose Base Name or Platform Name starts with the text, not one with it in the middle', () => {
            const steam = player('6', 'Other#6666', 'Skyward');
            const state = local(type('Sky'), [sky1, steam]);
            expect(listed(type('Skyw', state))).toEqual(['Other#6666']);
            const renamed = local(type('Sky'), [player('6', 'Skyward#6666', 'other')]);
            expect(listed(type('SKYW', renamed))).toEqual(['Skyward#6666']);

            expect(listed(type('kyl', settled))).toEqual([]);
            expect(listed(type('kyw', state))).toEqual([]);
        });

        it('forgets Platform Names once a code is typed, since only a Bungie Name has one', () => {
            const steam = player('6', 'Other#1666', 'Sky');
            const state = local(type('Sky'), [sky1, steam]);
            expect(listed(type('Sky#', state))).toEqual(['Sky#1111', 'Other#1666']);
            expect(listed(type('Sky#1', state))).toEqual(['Sky#1111']);
        });

        it('compares names the way the server does', () => {
            const state = local(type('ΟΔ'), [player('6', 'ΟΔΟΣΑ#6666'), player('7', 'C # dev#7777', ' ΟΔΥΣ')]);
            expect(listed(type('οδος', state))).toEqual(['ΟΔΟΣΑ#6666']);
            expect(listed(type('οδυς', state))).toHaveLength(1);
            const dev = local(type('C#'), [{ ...player('7', 'x'), displayName: 'C # dev#7777', baseName: 'C # dev' }]);
            expect(listed(type('c#de', dev))).toEqual(['C # dev#7777']);
            expect(listed(type('c#x', dev))).toEqual([]);
        });

        // The server's own answer already has only the codes typed, so nothing filters that one.
        describe('and a code is typed', () => {
            const narrowed = (text: string, rows: SearchRow[]) => listed(type(text, local(type(text.split('#')[0]), rows)));

            it('leaves out the players with another code', () => {
                expect(narrowed('Sky#9999', [sky1, sky2])).toEqual([]);
                expect(narrowed('Sky#2', [sky1, sky2])).toEqual(['Sky#2222']);
                expect(narrowed('Sky#22222', [sky1, sky2])).toEqual([]);
            });

            it('matches it from the front of the four digits', () => {
                const low = player('5', 'Sky#0007');
                expect(narrowed('Sky#00', [low, sky1])).toEqual(['Sky#0007']);
                expect(narrowed('Sky#7', [low])).toEqual([]);
            });

            it('leaves out everybody once the name is deleted', () => {
                expect(listed(type('#22', local(type('Sky#22'), [sky2])))).toEqual([]);
            });

            it('leaves out a player with no code', () => {
                expect(narrowed('Sky#1', [player('8', 'Sky'), sky1])).toEqual(['Sky#1111']);
            });

            it('does not count a # with nothing after it', () => {
                expect(narrowed('Sky#', [sky1, sky2])).toEqual(['Sky#1111', 'Sky#2222']);
            });

            it('takes the digits after the last # as the code, when a Base Name has one of its own', () => {
                const odd = { ...player('7', 'x'), displayName: 'AB#5555#1234', baseName: 'AB#5555', secondaryDisplayName: 'odd' };
                expect(narrowed('AB#5555#12', [odd])).toEqual(['AB#5555#1234']);
                expect(narrowed('AB#5555#55', [odd])).toEqual([]);
            });
        });

        it('adds what Bungie finds below them', () => {
            const next = type('Sky#', settled);
            expect(listed(bungie(next, [sky2]))).toEqual(['Sky#1111', 'Skylark#4444', 'Sky#3333', 'Sky#2222']);
        });

        it('replaces them all when the local search answers', () => {
            const next = type('Sky#', settled);
            expect(listed(local(next, [sky2]))).toEqual(['Sky#2222']);
            expect(listed(local(next, [], { error: 'Search failed (500)' }))).toEqual([]);
        });

        it('keeps the answers when only a space is added', () => {
            expect(type('Sky ', settled)).toEqual(settled);
        });
    });
});

describe('asking Bungie', () => {
    it('needs a Base Name of three characters', () => {
        expect(shouldAskBungie(type('Sk'))).toBe(false);
        expect(shouldAskBungie(type('Sk#1234'))).toBe(false);
        expect(shouldAskBungie(type('Sky'))).toBe(true);
    });

    it('is skipped for an exact local match for the current text, and only for that', () => {
        const exact = local(type('Sky#1111'), [sky1]);
        expect(shouldAskBungie(exact)).toBe(false);
        // The row is still on screen, but it was found for other text.
        expect(shouldAskBungie(type('Sky#111', exact))).toBe(true);
        expect(shouldAskBungie(type('sky#1111', type('Sky#111', exact)))).toBe(true);
        expect(shouldAskBungie(local(type('Sky'), [sky1]))).toBe(true);
    });

    it('is skipped for more digits than a code has, which nobody can match', () => {
        expect(shouldAskBungie(type('Sky#12345'))).toBe(false);
        expect(shouldAskBungie(type('Sky #001234'))).toBe(false);
        expect(shouldAskBungie(type('Sky#5555#12345'))).toBe(false);
    });

    it('is not skipped for up to four digits, leading zeros included', () => {
        for (const code of ['', '0', '00', '001', '0012', '1234']) {
            expect(shouldAskBungie(type(`Sky#${code}`)), `Sky#${code}`).toBe(true);
        }
        // Neither is a code.
        expect(shouldAskBungie(type('Sky12345'))).toBe(true);
        expect(shouldAskBungie(type('Sky#12345x'))).toBe(true);
    });
});

describe('the highlight', () => {
    const three = local(type('Sky'), [sky1, sky2, skylark]);

    it('starts on nobody', () => {
        expect(viewSearch(three).highlightedId).toBeNull();
    });

    it('moves down and up through the rows and round the ends', () => {
        const down = [three];
        for (let i = 0; i < 4; i++) down.push(moved(down[i], 1));
        expect(down.map((state) => viewSearch(state).highlightedId)).toEqual([null, '1', '2', '4', '1']);
        const up = [three];
        for (let i = 0; i < 4; i++) up.push(moved(up[i], -1));
        expect(up.map((state) => viewSearch(state).highlightedId)).toEqual([null, '4', '2', '1', '4']);
    });

    it('stays on the same player when rows arrive around them', () => {
        const state = moved(bungie(type('Sky'), [sky3]), 1);
        expect(viewSearch(local(state, [sky1, sky3])).highlightedId).toBe('3');
    });

    it('is dropped when that player leaves the list, and does not come back with them', () => {
        const gone = type('Skylark', moved(three, 1));
        expect(viewSearch(gone).highlightedId).toBeNull();
        expect(viewSearch(local(type('Sky', gone), [sky1])).highlightedId).toBeNull();
        expect(viewSearch(local(moved(three, 1), [sky2])).highlightedId).toBeNull();
    });

    it('stays on a player who still matches the new text', () => {
        expect(viewSearch(type('Skyl', moved(three, -1))).highlightedId).toBe('4');
    });

    it('has nowhere to go in an empty list', () => {
        const empty = local(type('Sky'), []);
        expect(viewSearch(moved(empty, 1)).highlightedId).toBeNull();
        expect(viewSearch(moved(empty, -1)).highlightedId).toBeNull();
    });
});

describe('closing the list', () => {
    const settled = moved(local(type('Sky'), [sky1, sky2]), 1);
    const isOpen = (state: SearchState) => viewSearch(state).open;

    it('stays closed after Escape when an answer arrives or the box is focused', () => {
        const closed = dismissed(settled);
        expect(isOpen(settled)).toBe(true);
        expect(isOpen(closed)).toBe(false);
        expect(isOpen(bungie(closed, [sky3]))).toBe(false);
        expect(isOpen(focused(closed))).toBe(false);
    });

    it('opens again after Escape on the down arrow, with nobody highlighted, or on typing', () => {
        const closed = dismissed(settled);
        expect(viewSearch(moved(closed, 1))).toMatchObject({ open: true, highlightedId: null });
        expect(viewSearch(moved(moved(closed, 1), 1)).highlightedId).toBe('1');
        expect(moved(closed, -1)).toEqual(closed);
        expect(isOpen(type('Skyl', closed))).toBe(true);
        expect(isOpen(type('Sky ', closed))).toBe(true);
    });

    it('opens again when the visitor comes back to the box, unless they pressed Escape first', () => {
        expect(viewSearch(left(settled))).toMatchObject({ open: false, highlightedId: null });
        expect(isOpen(focused(left(settled)))).toBe(true);
        expect(isOpen(focused(left(dismissed(settled))))).toBe(false);
        expect(isOpen(bungie(left(settled), [sky3]))).toBe(false);
    });
});

describe('Enter', () => {
    const opened = (state: SearchState) => submitted(state).open?.displayName ?? null;
    const remembers = (state: SearchState) => submitted(state).state.enterRemembered;
    /** The player a remembered Enter opens once the state has moved on. */
    const resolved = (state: SearchState) => resolveRememberedEnter(state).open?.displayName ?? null;

    it('opens the highlighted player, even with an exact match in the list and a search running', () => {
        const state = moved(moved(local(type('Sky#1111'), [player('9', 'Sky#1111'), sky1]), 1), 1);
        expect(submitted(state).open?.membershipId).toBe('1');
        expect(opened(moved(local(type('Sky'), [sky1, sky2]), -1))).toBe('Sky#2222');
    });

    it('opens an exact Bungie Name match without waiting for the other search', () => {
        expect(opened(local(type('Sky#1111'), [sky1]))).toBe('Sky#1111');
        expect(opened(bungie(type('sky #1111'), [sky1]))).toBe('Sky#1111');
    });

    it('opens the first listed of two memberships with the Bungie Name typed', () => {
        const state = bungie(local(type('Sky#1111'), [sky1]), [player('9', 'Sky#1111')]);
        expect(submitted(state).open?.membershipId).toBe('1');
    });

    it('opens the only result once both searches have finished', () => {
        expect(opened(bungie(local(type('Sky'), [sky1]), []))).toBe('Sky#1111');
        expect(opened(bungie(local(type('Sky'), []), [sky3]))).toBe('Sky#3333');
    });

    it('counts a failed search as finished', () => {
        expect(opened(bungie(local(type('Sky'), [sky1]), [], { error: 'down' }))).toBe('Sky#1111');
        expect(opened(bungie(local(type('Sky'), [], { error: 'down' }), [sky3]))).toBe('Sky#3333');
    });

    it('counts Bungie as finished when the text is too short for it', () => {
        expect(opened(local(type('Sk'), [skylark]))).toBe('Skylark#4444');
        expect(remembers(local(type('Sk'), [sky1, sky2]))).toBe(false);
    });

    it('counts Bungie as finished when it is skipped for an exact local match', () => {
        const escaped = dismissed(local(type('Sky#1111'), [sky1]));
        expect(opened(escaped)).toBe('Sky#1111');
        expect(remembers(escaped)).toBe(false);
    });

    it('counts Bungie as finished when more digits are typed than a code has', () => {
        const state = local(type('Sky#12345'), []);
        expect(opened(state)).toBeNull();
        expect(remembers(state)).toBe(false);
    });

    it('after a full code opens an exact match or the highlighted player, never the only one listed', () => {
        // The start of a name with a full code finds a player whose name goes on.
        const state = bungie(local(type('Sky#4444'), [skylark]), []);
        expect(listed(state)).toEqual(['Skylark#4444']);
        expect(opened(state)).toBeNull();
        expect(remembers(state)).toBe(false);
        expect(opened(moved(state, 1))).toBe('Skylark#4444');
        expect(opened(bungie(local(type('Skylark#4444'), [skylark]), []))).toBe('Skylark#4444');
    });

    it('still opens the only one listed after part of a code', () => {
        expect(opened(bungie(local(type('Sky#444'), [skylark]), []))).toBe('Skylark#4444');
    });

    it('takes a Bungie Name for an exact match however the server would write its letters', () => {
        const odos = player('6', 'ΟΔΟΣ#6666');
        expect(opened(local(type('οδοσ#6666'), [odos]))).toBe('ΟΔΟΣ#6666');
    });

    it('opens nobody when several players are listed, and is not remembered', () => {
        const state = bungie(local(type('Sky'), [sky1, sky2]), [sky3]);
        expect(opened(state)).toBeNull();
        expect(remembers(state)).toBe(false);
        expect(viewSearch(submitted(state).state).open).toBe(true);
    });

    it('opens nobody when nobody was found', () => {
        const state = bungie(local(type('Sky'), []), []);
        expect(opened(state)).toBeNull();
        expect(remembers(state)).toBe(false);
    });

    it('does not take the one listed for the only one while Bungie has more pages', () => {
        const state = bungie(local(type('Sky'), []), [sky1], { hasMore: true });
        expect(opened(state)).toBeNull();
        expect(remembers(state)).toBe(false);
    });

    it('is remembered while either search is running, rather than opening the one row there is', () => {
        for (const state of [type('Sky'), local(type('Sky'), [sky1]), bungie(type('Sky'), [sky3])]) {
            expect(opened(state)).toBeNull();
            expect(remembers(state)).toBe(true);
        }
    });

    it('does not open the one row left from the previous list', () => {
        const next = type('Skyl', bungie(local(type('Sky'), [sky1, skylark]), []));
        expect(listed(next)).toEqual(['Skylark#4444']);
        expect(opened(next)).toBeNull();
    });

    it('does nothing, and is not remembered, in an empty box', () => {
        expect(submitted(EMPTY_SEARCH)).toEqual({ state: EMPTY_SEARCH, open: null });
    });

    it('opens the exact match once either search finds it', () => {
        const waiting = submitted(type('Sky#1111')).state;
        expect(resolved(local(waiting, [sky1]))).toBe('Sky#1111');
        expect(resolved(bungie(waiting, [sky1]))).toBe('Sky#1111');
    });

    it('waits through the first answer for the second, then opens the only result', () => {
        const first = resolveRememberedEnter(local(submitted(type('Sky')).state, [sky1]));
        expect(first.open).toBeNull();
        expect(resolved(bungie(first.state, []))).toBe('Sky#1111');
    });

    it('is forgotten when the answers leave no clear player', () => {
        const waiting = submitted(local(type('Sky'), [sky1])).state;
        const settled = resolveRememberedEnter(bungie(waiting, [sky3]));
        expect(settled.open).toBeNull();
        expect(settled.state.enterRemembered).toBe(false);
    });

    it('is cancelled by typing, Escape and leaving the search', () => {
        const waiting = submitted(type('Sky')).state;
        const retyped = type('Sky#1111', waiting);
        expect(resolved(local(retyped, [sky1]))).toBeNull();
        expect(resolved(bungie(local(dismissed(waiting), [sky1]), []))).toBeNull();
        expect(resolved(bungie(local(left(waiting), [sky1]), []))).toBeNull();
    });

    it('is cancelled by an arrow key, so only a new Enter opens the player arrowed to', () => {
        const waiting = submitted(local(type('Sky'), [sky1, sky2])).state;
        for (const [step, chosen] of [[1, 'Sky#1111'], [-1, 'Sky#2222']] as const) {
            const settled = bungie(moved(waiting, step), []);
            expect(resolved(settled)).toBeNull();
            expect(opened(settled)).toBe(chosen);
        }
    });

    it('is cancelled by an arrow key that has no row to go to', () => {
        const waiting = submitted(type('Sky#1111')).state;
        expect(resolved(local(moved(waiting, 1), [sky1]))).toBeNull();
        const closed = submitted(dismissed(type('Sky#1111'))).state;
        expect(resolved(local(moved(closed, 1), [sky1]))).toBeNull();
        expect(resolved(local(moved(closed, -1), [sky1]))).toBeNull();
    });

    it('opens nobody on an answer when Enter was not pressed', () => {
        const state = local(type('Sky#1111'), [sky1]);
        expect(resolveRememberedEnter(state)).toEqual({ state, open: null });
    });

    it('does not reopen a list closed by Escape', () => {
        const state = submitted(dismissed(local(type('Sky'), [sky1, sky2]))).state;
        expect(viewSearch(state).open).toBe(false);
        expect(state.enterRemembered).toBe(true);
    });
});

describe('the messages', () => {
    const messages = (state: SearchState) => viewSearch(state).messages;
    const failed = { error: 'Search failed (500)' };
    const bungieDown = { error: 'Bungie API is under maintenance.' };
    const MORE = 'More players on Bungie. Keep typing or add the #code.';

    it('say it is searching while there is nothing to show, never that nobody was found', () => {
        const pending = [
            type('Sky'),
            local(type('Sky'), []),
            bungie(type('Sky'), []),
            local(type('Sky'), [], failed),
            bungie(type('Sky'), [], bungieDown),
        ];
        for (const state of pending) expect(messages(state)).toEqual([{ text: 'Searching…' }]);
    });

    it('say Bungie is being searched under local results', () => {
        expect(messages(local(type('Sky'), [sky1]))).toEqual([{ text: 'Searching Bungie…' }]);
        expect(messages(askedBungie(local(type('Sky'), [sky1])))).toEqual([{ text: 'Searching Bungie…' }]);
    });

    it('say it is searching under rows shown before the local search answers', () => {
        expect(messages(type('Skyl', local(type('Sky'), [skylark])))).toEqual([{ text: 'Searching…' }]);
        expect(messages(bungie(type('Sky'), [sky3]))).toEqual([{ text: 'Searching…' }]);
    });

    it('say nothing when both searches have finished with results', () => {
        expect(messages(bungie(local(type('Sky'), [sky1]), []))).toEqual([]);
    });

    it('say nothing when Bungie is not asked: the text is too short, or the player was found', () => {
        expect(messages(local(type('Sk'), [sky1]))).toEqual([]);
        expect(messages(local(type('Sky#1111'), [sky1]))).toEqual([]);
    });

    it('still say Bungie is being searched when it was asked before the exact match was found', () => {
        expect(messages(local(askedBungie(type('Sky#1111')), [sky1]))).toEqual([{ text: 'Searching Bungie…' }]);
    });

    it('say nobody was found once both searches have finished', () => {
        expect(messages(bungie(local(type('Sky'), []), []))).toEqual([{ text: 'No players found' }]);
        expect(messages(local(type('Sk'), []))).toEqual([{ text: 'No players found' }]);
        expect(messages(local(type('Sky#12345'), []))).toEqual([{ text: 'No players found' }]);
    });

    it('say no tracked player was found, and why, when Bungie failed', () => {
        expect(messages(bungie(local(type('Sky'), []), [], bungieDown)))
            .toEqual([{ text: 'No tracked players found' }, { text: bungieDown.error, isError: true }]);
    });

    it('give the Bungie error under local results', () => {
        expect(messages(bungie(local(type('Sky'), [sky1]), [], bungieDown))).toEqual([{ text: bungieDown.error, isError: true }]);
    });

    it('give no error when the local search failed and Bungie returned results', () => {
        expect(messages(bungie(local(type('Sky'), [], failed), [sky3]))).toEqual([]);
    });

    it('give both errors when both searches failed', () => {
        expect(messages(bungie(local(type('Sky'), [], failed), [], bungieDown)))
            .toEqual([{ text: failed.error, isError: true }, { text: bungieDown.error, isError: true }]);
    });

    it('give the search error when the local search failed and Bungie has nothing', () => {
        expect(messages(bungie(local(type('Sky'), [], failed), []))).toEqual([{ text: failed.error, isError: true }]);
        expect(messages(local(type('Sk'), [], failed))).toEqual([{ text: failed.error, isError: true }]);
    });

    it('end with there being more players on Bungie, when it says so', () => {
        const more = { hasMore: true };
        expect(messages(bungie(local(type('Sky'), [sky1]), [sky3], more))).toEqual([{ text: MORE }]);
        expect(messages(bungie(type('Sky'), [sky3], more))).toEqual([{ text: 'Searching…' }, { text: MORE }]);
        expect(messages(bungie(type('Sky#9'), [], more))).toEqual([{ text: 'Searching…' }]);
        expect(messages(bungie(local(type('Sky#9'), []), [], more))).toEqual([{ text: 'No players found' }, { text: MORE }]);
    });
});

describe('the namesake hint', () => {
    const hint = (state: SearchState) => viewSearch(state).namesakeHint;

    it('shows until a listed player has the Base Name typed', () => {
        expect(hint(local(type('Sk'), [sky1, skylark]))).toBe(true);
        expect(hint(local(type('SKY'), [sky1, skylark]))).toBe(false);
        expect(hint(local(type('sky#11'), [sky1]))).toBe(false);
        // A # that starts no code is part of the name.
        expect(hint(local(type('C#dev'), [{ ...sky1, displayName: 'C # Dev#1111', baseName: 'C # Dev' }]))).toBe(false);
    });

    it('is not shown with nobody listed', () => {
        expect(hint(local(type('Sky'), []))).toBe(false);
    });
});
