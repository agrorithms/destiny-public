import type { Locator, Page, Route } from '@playwright/test';
import { fulfillBungie } from './bungie-stub';

/**
 * The nav's player search box, with both of its searches under the spec's control.
 *
 * The local search always reaches the real server: a held request is only delayed, then
 * continued. Bungie is answered at the network boundary (ADR 0004). A search is held until the
 * spec releases it, so the order the two answers arrive in is the spec's choice and nothing
 * sleeps to arrange it.
 */

export interface BungiePlayerFixture {
    membershipId: string;
    name: string;
    code: number;
}

export interface BungieSearchAnswer {
    players?: BungiePlayerFixture[];
    hasMore?: boolean;
    /** Bungie answers with an error envelope instead. */
    fails?: boolean;
}

/** One search held back per text; a text nobody holds goes straight through. */
class Gates {
    /** Every text searched for, in order. */
    readonly asked: string[] = [];
    private readonly held = new Map<string, { opened: Promise<void>; open: () => void }>();

    hold(text: string): void {
        let open = () => {};
        const opened = new Promise<void>((resolve) => { open = resolve; });
        this.held.set(text, { opened, open });
    }

    open(text: string): void {
        const gate = this.held.get(text);
        if (!gate) throw new Error(`"${text}" was not held`);
        gate.open();
    }

    async pass(text: string): Promise<void> {
        this.asked.push(text);
        await this.held.get(text)?.opened;
    }
}

export interface PlayerSearchDriver {
    /** Loads a page and waits until it is hydrated: text typed before that is lost. */
    open(path: string): Promise<void>;
    box: Locator;
    button: Locator;
    list: Locator;
    rows: Locator;
    status: Locator;
    row(displayName: string): Locator;
    /** The option the box names as its active descendant, or null when it names none. */
    highlighted(): Promise<string | null>;
    local: { asked: readonly string[]; hold(text: string): void; release(text: string): Promise<void>; fail(text: string): void };
    /** Keyed by the text Bungie is asked for: a Base Name, or `Name#1234` for an exact lookup. */
    bungie: {
        asked: readonly string[];
        answer(text: string, answer: BungieSearchAnswer): void;
        hold(text: string): void;
        release(text: string): Promise<void>;
    };
}

let clients = 0;

const GLOBAL_NAME = '**/User/Search/GlobalName/0/';
const EXACT_NAME = '**/Destiny2/SearchDestinyPlayerByBungieName/-1/';

function membership(player: BungiePlayerFixture) {
    return {
        membershipId: player.membershipId,
        membershipType: 3,
        displayName: player.name,
        bungieGlobalDisplayName: player.name,
        bungieGlobalDisplayNameCode: player.code,
    };
}

export interface SentSearch { to: 'tracker' | 'bungie'; at: number }

/**
 * Notes when the page sends each search, by the page's own clock, so a spec that drives that clock
 * can check a delay exactly. Call it before the page is opened.
 */
export async function recordSearchTimes(page: Page): Promise<() => Promise<SentSearch[]>> {
    await page.addInitScript(() => {
        const sent: { to: string; at: number }[] = [];
        const send = window.fetch;
        window.fetch = (input, init) => {
            const url = input instanceof Request ? input.url : String(input);
            if (url.includes('/api/players/search?')) sent.push({ to: 'tracker', at: Date.now() });
            if (url.includes('/User/Search/GlobalName/')) sent.push({ to: 'bungie', at: Date.now() });
            return send(input, init);
        };
        Object.assign(window, { sentSearches: sent });
    });
    return () => page.evaluate(() => (window as unknown as { sentSearches: SentSearch[] }).sentSearches);
}

export async function drivePlayerSearch(page: Page): Promise<PlayerSearchDriver> {
    // A client address per test, for the middleware's limit of 90 searches a minute per address:
    // this file searches more often than one visitor would. 198.51.100.0/24 is reserved for
    // documentation; .91 is active-sessions-size.spec.ts's. The worker's pid keeps a worker
    // restarted after a failure off the addresses the last one used.
    await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.100.94-${process.pid}-${++clients}` });

    const local = new Gates();
    const localFailures = new Set<string>();
    await page.route('**/api/players/search?*', async (route) => {
        const text = new URL(route.request().url()).searchParams.get('query') ?? '';
        await local.pass(text);
        // The page aborts a search it no longer wants, and a held one may outlive the test.
        const answered = localFailures.has(text)
            ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Internal server error"}' })
            : route.continue();
        await answered.catch(() => {});
    });

    const bungie = new Gates();
    const answers = new Map<string, BungieSearchAnswer>();
    const answerBungie = async (route: Route, text: string, shape: (answer: BungieSearchAnswer) => unknown) => {
        await bungie.pass(text);
        const answer = answers.get(text) ?? {};
        const overrides = answer.fails
            ? { ErrorCode: 5, ErrorStatus: 'SystemDisabled', Message: 'This system is temporarily disabled.' }
            : {};
        await fulfillBungie(route, shape(answer), overrides).catch(() => {});
    };
    await page.route(GLOBAL_NAME, (route) => {
        const { displayNamePrefix } = route.request().postDataJSON() as { displayNamePrefix: string };
        return answerBungie(route, displayNamePrefix, (answer) => ({
            searchResults: (answer.players ?? []).map((player) => ({
                bungieGlobalDisplayName: player.name,
                bungieGlobalDisplayNameCode: player.code,
                destinyMemberships: [membership(player)],
            })),
            page: 0,
            hasMore: answer.hasMore ?? false,
        }));
    });
    await page.route(EXACT_NAME, (route) => {
        const { displayName, displayNameCode } = route.request().postDataJSON() as { displayName: string; displayNameCode: number };
        return answerBungie(route, `${displayName}#${String(displayNameCode).padStart(4, '0')}`,
            (answer) => (answer.players ?? []).map(membership));
    });

    const release = async (gates: Gates, text: string, isAnswer: (url: URL) => boolean) => {
        const answered = page.waitForResponse((response) => isAnswer(new URL(response.url())));
        gates.open(text);
        await (await answered).finished();
    };

    const box = page.getByRole('combobox', { name: 'Search player' });
    const list = page.getByRole('listbox', { name: 'Players' });

    return {
        open: async (path) => {
            // The nav's own stats strip, beside the box, fetches from an effect.
            const hydrated = page.waitForRequest('**/api/live-stats*');
            await page.goto(path);
            await hydrated;
        },
        box,
        button: page.getByRole('button', { name: 'Search', exact: true }),
        list,
        rows: list.getByRole('option'),
        // Scoped to the nav: the maintenance banner and other pages have status regions too.
        status: page.getByRole('navigation').getByRole('status'),
        row: (displayName) => list.getByRole('option').filter({ hasText: displayName }),
        highlighted: () => box.evaluate((input) => {
            const id = input.getAttribute('aria-activedescendant');
            return id ? document.getElementById(id)?.textContent ?? `no element #${id}` : null;
        }),
        local: {
            asked: local.asked,
            hold: (text) => local.hold(text),
            fail: (text) => { localFailures.add(text); },
            release: (text) => release(local, text, (url) =>
                url.pathname === '/api/players/search' && url.searchParams.get('query') === text),
        },
        bungie: {
            asked: bungie.asked,
            answer: (text, answer) => { answers.set(text, answer); },
            hold: (text) => bungie.hold(text),
            release: (text) => release(bungie, text, (url) =>
                /GlobalName|SearchDestinyPlayerByBungieName/.test(url.pathname)),
        },
    };
}
