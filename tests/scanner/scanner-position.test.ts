import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { getBungieMaintenanceStatus } from '@/lib/bungie/maintenance';
import { resetTestDb, testDb } from '../helpers/db';
import { MAINTENANCE_STATUSES, maintenanceResponse, resetMaintenanceState } from '../helpers/bungie-maintenance';
import { bungieEnvelope } from '../helpers/bungie-profile-builder';
import { buildPGCR, NON_RAID_HASH, RAID_HASH } from '../helpers/pgcr-builder';
import { seedRun } from '../helpers/seed';

type Scanner = typeof import('@/lib/scanner');

/**
 * Drives the real scanner — startScanner/stopScanner, its real loop and timers —
 * against the per-file test database, with only `fetch` stubbed.
 *
 * The scanner keeps its missed-id set and run state at module level, so every test
 * gets a fresh copy of the module. Settings are shrunk so a run takes milliseconds:
 * one worker keeps the request order deterministic, and a high per-key rate keeps
 * the limiter's sleeps to about a millisecond. It does still sleep, so a batch's
 * requests can span several timer ticks: a test that reads a whole batch must wait
 * for all of it, not its first id.
 */

const BATCH_SIZE = 5;

/** The Scanner Position the tests start from. */
const start = BigInt('17000000000');

const SCANNER_CONFIG = {
    apiKeys: ['test-scanner-key'],
    requestsPerSecond: 10_000,
    batchSize: BATCH_SIZE,
    workers: 1,
    pauseOnCatchupMs: 5,
    maxConsecutiveMisses: BATCH_SIZE,
};

// Each wait is bounded by real 100ms gaps between batches plus the work in them,
// so vi.waitFor's default 1s leaves little headroom on a loaded CI machine.
const WAIT = { timeout: 5000 };

let scanner: Scanner;

/** Every instance id the scanner asked Bungie for, in request order. */
let requested: bigint[];

/** Records what the scanner prints and still prints it. The log wording is part of the spec. */
let consoleLog: MockInstance<typeof console.log>;
let consoleWarn: MockInstance<typeof console.warn>;

function loggedLines(): string[] {
    return consoleLog.mock.calls.map(([line]) => String(line));
}

function warnedLines(): string[] {
    return consoleWarn.mock.calls.map(([line]) => String(line));
}

function retryLines(): string[] {
    return loggedLines().filter((line) => line.includes('Retry complete'));
}

/**
 * Answers the PGCR endpoint the way Bungie does: a PGCR for an id that exists
 * (a non-raid one, so nothing is written to the database) and DestinyPGCRNotFound
 * for anything else. `answer` replaces that for the ids it returns a response for.
 */
function stubBungie(
    exists: (instanceId: bigint) => boolean,
    answer: (instanceId: bigint) => Response | undefined = () => undefined
): void {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const match = url.match(/\/PostGameCarnageReport\/(\d+)\//);
        if (!match) {
            throw new Error(`Scanner test stub only answers the PGCR endpoint, got ${url}`);
        }

        const instanceId = BigInt(match[1]);
        requested.push(instanceId);

        const answered = answer(instanceId);
        if (answered) {
            return answered;
        }

        return exists(instanceId)
            ? pgcrResponse(instanceId, NON_RAID_HASH)
            : bungieError(1653, 'DestinyPGCRNotFound');
    });
}

/** The PGCR Bungie would send for an id. The scanner stores it if the hash is a raid's. */
function pgcrResponse(instanceId: bigint, activityHash: number): Response {
    const pgcr = buildPGCR({ instanceId: instanceId.toString(), activityHash });
    return new Response(JSON.stringify(bungieEnvelope(pgcr)), { status: 200 });
}

/** A Bungie-level failure, on an HTTP 200 unless the test says otherwise. */
function bungieError(ErrorCode: number, ErrorStatus: string, status = 200): Response {
    const body = bungieEnvelope(undefined, { ErrorCode, ErrorStatus, Message: 'Stubbed Bungie error' });
    return new Response(JSON.stringify(body), { status });
}

/** How many times the scanner has asked for an id, this request included. */
function timesRequested(instanceId: bigint): number {
    return requested.filter((id) => id === instanceId).length;
}

/** Writes the stored Scanner Position the way scripts/discover.ts does. */
function writeScannerPosition(position: bigint): void {
    testDb().prepare(`
        INSERT INTO crawler_state (key, value, updated_at)
        VALUES ('scanner_position', ?, unixepoch())
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = unixepoch()
    `).run(position.toString());
}

function readScannerPosition(): bigint | null {
    const row = testDb().prepare(
        "SELECT value FROM crawler_state WHERE key = 'scanner_position'"
    ).get() as { value: string } | undefined;
    return row ? BigInt(row.value) : null;
}

/**
 * For a knob read once, as the module loads: the env has to be set before a fresh import.
 */
async function importScannerWithEnv(name: string, value: string): Promise<void> {
    vi.stubEnv(name, value);
    vi.resetModules();
    scanner = await import('@/lib/scanner');
}

/** `count` consecutive instance ids starting at `first`. */
function idRange(first: bigint, count: number): bigint[] {
    return Array.from({ length: count }, (_, i) => first + BigInt(i));
}

beforeEach(async () => {
    resetTestDb();
    vi.resetModules();
    scanner = await import('@/lib/scanner');
    requested = [];
    consoleLog = vi.spyOn(console, 'log');
    consoleWarn = vi.spyOn(console, 'warn');
});

afterEach(async () => {
    // Wait for the loop to actually exit. Its timers would otherwise keep writing
    // to the database the next test is about to reset.
    scanner.stopScanner();
    await vi.waitFor(() => expect(scanner.isScannerRunning()).toBe(false), WAIT);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe('scanner position', () => {
    // Discovery (scripts/discover.ts) catches a scanner that has fallen far behind by
    // writing a higher scanner_position while the scanner runs; the scanner's
    // "Position jump detected" block adopts it. That jump is intended behaviour and
    // stays until #174 decides otherwise — this pins it so the position fix in #176
    // can't remove it by accident.
    it('adopts a higher stored position written while it runs', async () => {
        const start = BigInt('17000000000');
        const jumpTo = start + BigInt(1000);
        writeScannerPosition(start);
        // Every id exists, so no misses queue up and no retry pass re-requests old ids.
        stubBungie(() => true);

        await scanner.startScanner(SCANNER_CONFIG);
        await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(BATCH_SIZE), WAIT);
        expect(requested[0]).toBe(start + BigInt(1));

        const jumpIndex = requested.length;
        const lastBeforeJump = requested[jumpIndex - 1];
        writeScannerPosition(jumpTo);

        // Two full batches past the jump, so there is something to check after it.
        await vi.waitFor(() => expect(requested).toContain(jumpTo + BigInt(2 * BATCH_SIZE)), WAIT);

        const afterJump = requested.slice(jumpIndex);
        const resumeAt = afterJump.indexOf(jumpTo + BigInt(1));
        expect(resumeAt).toBeGreaterThanOrEqual(0);

        // A batch already in flight when the write landed finishes first: whatever
        // precedes the resume is the rest of that batch and nothing more.
        const inFlightTail = afterJump.slice(0, resumeAt);
        expect(inFlightTail.length).toBeLessThan(BATCH_SIZE);
        expect(inFlightTail).toEqual(inFlightTail.map((_, i) => lastBeforeJump + BigInt(i + 1)));

        // From the resume on, nothing between the old position and the written one.
        expect(afterJump.slice(resumeAt).every((id) => id > jumpTo)).toBe(true);
    });
});

// The Scanner Position only lands on an id confirmed to exist (#176): one that came
// back from Bungie or was already stored. Before that rule, every batch moved it to
// the batch's last id whatever came back, so during Bungie maintenance — no new ids
// being issued — it stepped one batch past the Leading Edge per catch-up cycle and
// ended up tens of thousands of ids ahead.
describe('scanner position at the leading edge', () => {
    it('stays put when every id in the batch is not found', async () => {
        writeScannerPosition(start);
        stubBungie(() => false);

        await scanner.startScanner(SCANNER_CONFIG);

        // Over many cycles, the position holds and the same batch is asked for again
        // each time.
        const cycles = 12;
        await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(cycles * BATCH_SIZE), WAIT);

        expect(readScannerPosition()).toBe(start);
        const sameBatch = idRange(start + BigInt(1), BATCH_SIZE);
        expect(requested.slice(0, cycles * BATCH_SIZE)).toEqual(
            Array.from({ length: cycles }, () => sameBatch).flat()
        );
    });

    it('stops on the last id that exists and resumes just after it', async () => {
        // Mid-batch: the first batch is start+1..start+5, and only the first three exist.
        const lastExisting = start + BigInt(3);
        writeScannerPosition(start);
        stubBungie((id) => id <= lastExisting);

        await scanner.startScanner(SCANNER_CONFIG);
        await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(2 * BATCH_SIZE), WAIT);

        expect(readScannerPosition()).toBe(lastExisting);
        expect(requested.slice(BATCH_SIZE, 2 * BATCH_SIZE)).toEqual(
            idRange(lastExisting + BigInt(1), BATCH_SIZE)
        );
    });

    // The crawler stores PGCRs it finds through player histories, often for ids the
    // scanner hasn't reached yet. scanSinglePGCR skips those without asking Bungie
    // and reports them as not_raid, so the position can land on one. That is safe:
    // a stored PGCR came from Bungie, so its id exists and can't be past the Leading
    // Edge. So stored ids can only move the position onto ids that exist.
    it('stops on an id already stored, without asking Bungie for it', async () => {
        // Mid-batch: the first batch is start+1..start+5, and only start+3 is stored.
        const stored = start + BigInt(3);
        seedRun({ instanceId: stored.toString() });
        writeScannerPosition(start);
        stubBungie(() => false);

        await scanner.startScanner(SCANNER_CONFIG);
        // Four requests for the first batch (start+3 is skipped), five for the next.
        await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(2 * BATCH_SIZE - 1), WAIT);

        expect(readScannerPosition()).toBe(stored);
        expect(requested).not.toContain(stored);
        expect(requested.slice(BATCH_SIZE - 1, 2 * BATCH_SIZE - 1)).toEqual(
            idRange(stored + BigInt(1), BATCH_SIZE)
        );
    });
});

// The missed-id set holds ids worth asking for again later. A miss below the last
// confirmed id in a batch is a real gap — Bungie issued later ids, so this one may
// just not be available yet — and is queued for the retry pass. A miss past it is
// not queued: the position stops at the confirmed id, so the next forward batch
// scans it again anyway. Queuing those as well is what grew the set by a full batch
// per cycle at the Leading Edge.
//
// These tests observe the set through the ids fetch is asked for. Every catch-up
// pause retries whatever is queued, before the next forward batch, so a queued id
// shows up as a request out of forward order. Each test has one confirmed id in its
// first batch, so the forward batches after it start just past that id.
describe('missed ids', () => {
    // Five-id batches of: gap, confirmed, then misses. The first batch ends on three
    // misses, so its catch-up pause fires.
    const gapId = start + BigInt(1);
    const confirmed = start + BigInt(2);
    const pauseAfterThreeMisses = { ...SCANNER_CONFIG, maxConsecutiveMisses: 3 };

    it('retries a miss below the last id that exists at the next catch-up pause', async () => {
        writeScannerPosition(start);
        stubBungie((id) => id === confirmed);

        await scanner.startScanner(pauseAfterThreeMisses);
        await vi.waitFor(() => expect(requested.length).toBeGreaterThan(BATCH_SIZE), WAIT);

        expect(requested[BATCH_SIZE]).toBe(gapId);
    });

    // Nothing is stored past the position here, so it stays put and every batch comes
    // back empty. A set that only ran when the position moved would never be retried.
    it('keeps retrying a miss while the position is stopped', async () => {
        writeScannerPosition(start);
        stubBungie((id) => id === confirmed);

        await scanner.startScanner(pauseAfterThreeMisses);
        await vi.waitFor(() => expect(timesRequested(gapId)).toBeGreaterThanOrEqual(3), WAIT);

        expect(readScannerPosition()).toBe(confirmed);
    });

    // Asking again for an id Bungie already returned spends a request to learn nothing.
    it('does not queue an id Bungie returned', async () => {
        writeScannerPosition(start);
        stubBungie((id) => id <= confirmed);

        await scanner.startScanner(pauseAfterThreeMisses);
        // The next forward batch comes after the first catch-up pause, and any retry in it.
        await vi.waitFor(() => expect(requested).toContain(confirmed + BigInt(BATCH_SIZE)), WAIT);

        expect(timesRequested(start + BigInt(1))).toBe(1);
        expect(timesRequested(confirmed)).toBe(1);
    });

    it('does not queue misses past the last id that exists', async () => {
        // The first id exists and the four after it don't, so the first catch-up pause
        // has only those four to queue. Queued, they would be asked for before the
        // next forward batch, and the forward batches below would no longer line up.
        const firstId = start + BigInt(1);
        writeScannerPosition(start);
        stubBungie((id) => id === firstId);

        await scanner.startScanner({ ...SCANNER_CONFIG, maxConsecutiveMisses: 4 });
        await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(3 * BATCH_SIZE), WAIT);

        expect(readScannerPosition()).toBe(firstId);
        const nextBatch = idRange(firstId + BigInt(1), BATCH_SIZE);
        expect(requested.slice(BATCH_SIZE, 3 * BATCH_SIZE)).toEqual([...nextBatch, ...nextBatch]);
    });
});

// A Retry Pass can stop before it reaches every Missed Id. Before #232 the pass emptied
// the queue and put back only the ids it had tried, so the ids it never reached were
// gone: not retried, not counted as dropped, and not logged. Every early exit (maintenance,
// no clients left, a shutdown, a throw) runs the same rule, so one cut-short test stands
// for them all: an id leaves the queue only when it resolves as a raid or a non-raid.
describe('a retry pass cut short', () => {
    const raid = start + BigInt(1);
    const notRaid = start + BigInt(2);
    const drewMaintenance = start + BigInt(3);
    const firstUnreached = start + BigInt(4);
    const secondUnreached = start + BigInt(5);
    const confirmed = start + BigInt(6);
    const missedIds = [raid, notRaid, drewMaintenance, firstUnreached, secondUnreached];

    // The first batch ends on the confirmed id, which queues all five Missed Ids and
    // fires no pause. The empty batch after it fires the pause. One worker makes the ids
    // the pass never reaches exact.
    const sixIdBatches = { ...SCANNER_CONFIG, batchSize: 6 };

    it('keeps every id it did not resolve and reports only the ids it attempted', async () => {
        vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', '1');
        writeScannerPosition(start);
        // Every Missed Id misses on the first ask. On the second, three resolve the way
        // their names say, which ends the pass before it reaches the last two.
        stubBungie(
            (id) => id === confirmed || (id === notRaid && timesRequested(id) > 1),
            (id) => {
                if (id === raid && timesRequested(id) > 1) {
                    return pgcrResponse(id, RAID_HASH);
                }
                if (id === drewMaintenance && timesRequested(id) === 2) {
                    return maintenanceResponse();
                }
                return undefined;
            }
        );

        await scanner.startScanner(sixIdBatches);
        // The fourth ask opens pass 3, so pass 2 has finished. It also arrives if the
        // unreached ids were lost, so that bug fails below rather than timing out.
        await vi.waitFor(() => expect(timesRequested(drewMaintenance)).toBeGreaterThanOrEqual(4), WAIT);

        // The forward batch, the pass that was cut short, and the whole of the next pass.
        const askedForMissedIds = requested.filter((id) => missedIds.includes(id));
        expect(askedForMissedIds.slice(0, 11)).toEqual([
            ...missedIds,
            raid, notRaid, drewMaintenance,
            drewMaintenance, firstUnreached, secondUnreached,
        ]);

        // Set size is what shows the raid left the queue. Left queued, it would be found
        // stored on the next pass and never reach fetch, so the ids requested can't show it.
        // The later passes recover nothing, so they add no line.
        expect(retryLines()).toEqual([
            '[SCANNER] 🔄 Retry complete: 1 raids found of 3 retried. 1 still missing. Set size: 3 | Position: 17000000006',
        ]);
    });
});

// A catch-up pause only says the batch ended on misses. That is what an Id Hole looks
// like too, so the line must not claim the Leading Edge: that wording hid a 55-hour
// stall. The retry line is there to report raids recovered, so a pass that found none
// stays quiet.
describe('catch-up pause log lines', () => {
    const firstGap = start + BigInt(1);
    const secondGap = start + BigInt(2);
    const confirmed = start + BigInt(3);
    const pauseAfterTwoMisses = { ...SCANNER_CONFIG, maxConsecutiveMisses: 2 };

    it('reports the misses and the wait, not the Leading Edge', async () => {
        writeScannerPosition(start);
        stubBungie(() => false);

        await scanner.startScanner(SCANNER_CONFIG);
        await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(2 * BATCH_SIZE), WAIT);

        expect(loggedLines()).toContain('[SCANNER] 5 consecutive misses, pausing 0.005s | Position: 17000000000');
        expect(loggedLines().filter((line) => line.includes('Leading Edge'))).toEqual([]);
    });

    it('reports a retry pass that recovers a raid, with how many ids it retried', async () => {
        writeScannerPosition(start);
        // Both gaps miss on the first ask. On the second, one is a raid and one still misses.
        stubBungie(
            (id) => id === confirmed,
            (id) => (id === firstGap && timesRequested(id) > 1 ? pgcrResponse(id, RAID_HASH) : undefined)
        );

        await scanner.startScanner(pauseAfterTwoMisses);
        // The fourth ask opens pass 3, so pass 2 has finished and had its chance to log.
        await vi.waitFor(() => expect(timesRequested(secondGap)).toBeGreaterThanOrEqual(4), WAIT);

        // Only the first pass recovered a raid, so the later ones add no line.
        expect(retryLines()).toEqual([
            '[SCANNER] 🔄 Retry complete: 1 raids found of 2 retried. 1 still missing. Set size: 1 | Position: 17000000003',
        ]);
        expect(scanner.getScannerStats().totalRaidsFound).toBe(1);
    });

    // A stall should read as the same Position: pause after pause, so the position
    // stays last on the line even when a cap count is printed before it.
    it('puts the position after the cap count', async () => {
        await importScannerWithEnv('SCANNER_MAX_MISSED_IDS', '1');
        writeScannerPosition(start);
        // The queue holds one id: the first Missed Id takes it and the second is dropped.
        stubBungie(
            (id) => id === confirmed,
            (id) => (id === firstGap && timesRequested(id) > 1 ? pgcrResponse(id, RAID_HASH) : undefined)
        );

        await scanner.startScanner(pauseAfterTwoMisses);
        await vi.waitFor(() => expect(retryLines()).toHaveLength(1), WAIT);

        expect(retryLines()).toEqual([
            '[SCANNER] 🔄 Retry complete: 1 raids found of 1 retried. 0 still missing. Set size: 0 (1 total dropped due to cap) | Position: 17000000003',
        ]);
    });

    it('logs nothing for a retry pass that recovers no raid', async () => {
        writeScannerPosition(start);
        // One gap keeps missing. The other turns out to exist but isn't a raid, which
        // settles it and is still no raid recovered.
        stubBungie((id) => id === confirmed || (id === firstGap && timesRequested(id) > 1));

        await scanner.startScanner(pauseAfterTwoMisses);
        await vi.waitFor(() => expect(timesRequested(secondGap)).toBeGreaterThanOrEqual(3), WAIT);

        expect(timesRequested(firstGap)).toBe(2);
        expect(retryLines()).toEqual([]);
    });
});

// An Id Hole is a run of ids Bungie skipped, so asking for them looks exactly like
// asking past the Leading Edge. Before this, a hole at least one batch wide left the
// scanner re-requesting the same batch for good: it stopped for 55.8 hours at
// 17263546084 until a manual discover jump freed it. What tells a hole from the edge
// is an id known to exist further on, so after enough empty batches in a row the
// position moves onto the lowest stored id past it. That keeps #176's rule: a stored
// id came from Bungie, so the position still only lands on an id that exists.
describe('crossing an Id Hole', () => {
    // As wide as the hole that stopped prod. A stored id inside the batch window frees
    // the scanner with no crossing at all, so this has to be well past it.
    const landing = start + BigInt(9798);
    const firstBatch = idRange(start + BigInt(1), BATCH_SIZE);
    const crossAfterTwo = { ...SCANNER_CONFIG, holeEmptyBatches: 2 };
    const crossAfterThree = { ...SCANNER_CONFIG, holeEmptyBatches: 3 };

    const ERROR_ANSWERS: Array<[string, () => Response]> = [
        ['error', () => bungieError(1618, 'UnhandledException')],
        ['error_retryable', () => new Response('Bad gateway', { status: 502 })],
    ];

    /** Inside a stub answer: is this the last id of forward batch `batch`? */
    const atEndOfBatch = (batch: number) => requested.length === batch * BATCH_SIZE;

    /** Full batches requested before the first id past the landing id. */
    const batchesBeforeCrossing = () => requested.findIndex((id) => id > landing) / BATCH_SIZE;

    const noConfirmedIdWarnings = () => warnedLines().filter((line) => line.includes('No confirmed id'));

    const pauseLines = () => loggedLines().filter((line) => line.includes('consecutive misses'));

    async function waitForResumeAfterLanding(): Promise<void> {
        await vi.waitFor(() => expect(requested).toContain(landing + BigInt(1)), WAIT);
    }

    describe('with a stored id past the hole', () => {
        beforeEach(() => {
            seedRun({ instanceId: landing.toString() });
            writeScannerPosition(start);
        });

        it('lands on the lowest one and resumes just after it', async () => {
            // The position's own row is the realistic case: it landed on an id that
            // exists, and a raid there is stored. The lookup has to look past it.
            seedRun({ instanceId: start.toString() });
            seedRun({ instanceId: (landing + BigInt(500)).toString() });

            let storedWhenResumed: bigint | null = null;
            stubBungie(
                () => false,
                (id) => {
                    // The first ask only: that batch's own save would hide a crossing
                    // that never saved, and everything past the landing id is asked again.
                    if (id === landing + BigInt(1)) {
                        storedWhenResumed ??= readScannerPosition();
                    }
                    return undefined;
                }
            );

            await scanner.startScanner(crossAfterTwo);
            await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(3 * BATCH_SIZE), WAIT);

            expect(storedWhenResumed).toBe(landing);
            expect(requested.slice(0, 3 * BATCH_SIZE)).toEqual([
                ...firstBatch,
                ...firstBatch,
                ...idRange(landing + BigInt(1), BATCH_SIZE),
            ]);
            expect(loggedLines()).toContain(
                '[SCANNER] Crossed an Id Hole: 17000000000 → 17000009798 (+9798 ids)'
            );
        });

        // Everything past the landing id misses too, so catch-up pauses run after the
        // crossing. A retry pass would ask for anything queued, and the queue has no
        // eviction, so a hole's ids queued here would stay in it for good.
        it('never asks for the crossed ids again', async () => {
            stubBungie(() => false);

            await scanner.startScanner(crossAfterTwo);
            await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(5 * BATCH_SIZE), WAIT);
            expect(pauseLines().length).toBeGreaterThanOrEqual(3);

            expect(requested.slice(2 * BATCH_SIZE).filter((id) => id <= landing)).toEqual([]);
        });

        it.each([
            { name: 'the default', config: SCANNER_CONFIG, expected: 5 },
            { name: 'holeEmptyBatches set', config: crossAfterTwo, expected: 2 },
        ])('stays behind the hole for $expected empty batches with $name', async ({ config, expected }) => {
            stubBungie(() => false);

            await scanner.startScanner(config);
            await waitForResumeAfterLanding();

            expect(batchesBeforeCrossing()).toBe(expected);
            expect(requested.slice(0, expected * BATCH_SIZE)).toEqual(
                Array.from({ length: expected }, () => firstBatch).flat()
            );
            expect(loggedLines()).toContain(`  Hole batches:  ${expected}`);
        });

        // The configs below have no holeEmptyBatches to override the knob with.
        it('takes the empty-batch count from SCANNER_HOLE_EMPTY_BATCHES', async () => {
            await importScannerWithEnv('SCANNER_HOLE_EMPTY_BATCHES', '2');
            stubBungie(() => false);

            await scanner.startScanner(SCANNER_CONFIG);
            await waitForResumeAfterLanding();

            expect(batchesBeforeCrossing()).toBe(2);
        });

        // Below 1 the count would be met after every batch, hits included, and the scanner
        // would hop over every id between the position and the next stored one.
        it.each(['0', '-3'])('reads a SCANNER_HOLE_EMPTY_BATCHES of %s as 1', async (value) => {
            await importScannerWithEnv('SCANNER_HOLE_EMPTY_BATCHES', value);
            // Every id in the first batch exists, and none in the second.
            stubBungie((id) => id <= start + BigInt(BATCH_SIZE));

            await scanner.startScanner(SCANNER_CONFIG);
            await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(3 * BATCH_SIZE), WAIT);

            expect(requested.slice(0, 3 * BATCH_SIZE)).toEqual([
                ...idRange(start + BigInt(1), 2 * BATCH_SIZE),
                ...idRange(landing + BigInt(1), BATCH_SIZE),
            ]);
            expect(readScannerPosition()).toBe(landing);
        });

        // Three holes appeared within hours on Nov 3, so each one needs its own evidence.
        it('needs a full count of empty batches for the next hole too', async () => {
            const secondLanding = landing + BigInt(9000);
            seedRun({ instanceId: secondLanding.toString() });
            stubBungie(() => false);

            await scanner.startScanner(crossAfterTwo);
            await vi.waitFor(() => expect(requested).toContain(secondLanding + BigInt(1)), WAIT);

            const afterFirstLanding = idRange(landing + BigInt(1), BATCH_SIZE);
            expect(requested.slice(2 * BATCH_SIZE, 4 * BATCH_SIZE)).toEqual([...afterFirstLanding, ...afterFirstLanding]);
            expect(requested[4 * BATCH_SIZE]).toBe(secondLanding + BigInt(1));
        });

        it('goes to the next batch without a catch-up pause', async () => {
            stubBungie((id) => id > landing);

            // The wait below is shorter than the pause, so it only passes if the
            // crossing skipped the pause.
            await scanner.startScanner({ ...SCANNER_CONFIG, holeEmptyBatches: 1, pauseOnCatchupMs: 3000 });
            await vi.waitFor(() => expect(requested).toContain(landing + BigInt(1)), { timeout: 1500 });
        });

        // The miss count is per batch, so a threshold above the batch size means no
        // catch-up pause ever fires. A check inside the pause would never run.
        it('still crosses when no catch-up pause ever fires', async () => {
            stubBungie(() => false);

            await scanner.startScanner({ ...crossAfterTwo, maxConsecutiveMisses: BATCH_SIZE + 1 });
            await waitForResumeAfterLanding();

            expect(pauseLines()).toEqual([]);
        });
    });

    describe('with nothing stored past it', () => {
        // The Leading Edge during maintenance looks the same, so the position must not
        // move. An error batch mid-stall resets the count but isn't a move, so the
        // count reaching 2 again adds no second warning.
        it('stays put and warns once for the stall', async () => {
            writeScannerPosition(start);
            stubBungie(
                () => false,
                () => (atEndOfBatch(4) ? bungieError(1618, 'UnhandledException') : undefined)
            );

            await scanner.startScanner(crossAfterTwo);
            await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(8 * BATCH_SIZE), WAIT);

            expect(readScannerPosition()).toBe(start);
            expect(noConfirmedIdWarnings()).toEqual([
                '[SCANNER] No confirmed id past 17000000000 after 2 empty batches',
            ]);
        });

        it('warns again once the position has moved', async () => {
            const jumpTo = start + BigInt(1000);
            writeScannerPosition(start);
            stubBungie(() => false);

            await scanner.startScanner(crossAfterTwo);
            await vi.waitFor(() => expect(noConfirmedIdWarnings()).toHaveLength(1), WAIT);

            writeScannerPosition(jumpTo);
            await vi.waitFor(() => expect(noConfirmedIdWarnings()).toHaveLength(2), WAIT);

            expect(noConfirmedIdWarnings()[1]).toBe(
                '[SCANNER] No confirmed id past 17000001000 after 2 empty batches'
            );
        });

        // The crawler stored its first id past the Nov 3 hole 54s after the scanner's
        // last hit, so the row can arrive after the count has already been reached.
        it('crosses as soon as a stored id appears', async () => {
            writeScannerPosition(start);
            stubBungie(() => false);

            await scanner.startScanner(crossAfterTwo);
            await vi.waitFor(() => expect(noConfirmedIdWarnings()).toHaveLength(1), WAIT);

            seedRun({ instanceId: landing.toString() });
            await waitForResumeAfterLanding();
        });
    });

    describe('what starts the count again', () => {
        beforeEach(() => {
            seedRun({ instanceId: landing.toString() });
            writeScannerPosition(start);
        });

        it.each(ERROR_ANSWERS)('does not cross on batches that each hold an %s', async (_name, answer) => {
            stubBungie(
                () => false,
                (id) => (id === start + BigInt(1) ? answer() : undefined)
            );

            await scanner.startScanner(crossAfterTwo);
            await vi.waitFor(() => expect(requested.length).toBeGreaterThanOrEqual(6 * BATCH_SIZE), WAIT);

            expect(readScannerPosition()).toBe(start);
            expect(requested.filter((id) => !firstBatch.includes(id))).toEqual([]);
        });

        it.each<[string, () => Response]>([
            ...ERROR_ANSWERS,
            ['maintenance', () => maintenanceResponse()],
        ])('one %s batch', async (_name, answer) => {
            // Only the maintenance row pauses, and this keeps that pause short.
            vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', '1');
            stubBungie(
                () => false,
                () => (atEndOfBatch(3) ? answer() : undefined)
            );

            await scanner.startScanner(crossAfterThree);
            await waitForResumeAfterLanding();

            // Two empty, one with that answer, then three more.
            expect(batchesBeforeCrossing()).toBe(6);
        });

        it('a position jump from discovery', async () => {
            const jumpTo = start + BigInt(1000);
            stubBungie(
                () => false,
                () => {
                    if (atEndOfBatch(2)) {
                        writeScannerPosition(jumpTo);
                    }
                    return undefined;
                }
            );

            await scanner.startScanner(crossAfterThree);
            await waitForResumeAfterLanding();

            // Two empty at the old position, then three at the new one.
            expect(batchesBeforeCrossing()).toBe(5);
        });

        it('a restart', async () => {
            stubBungie(
                () => false,
                () => {
                    if (atEndOfBatch(2)) {
                        scanner.stopScanner();
                    }
                    return undefined;
                }
            );

            await scanner.startScanner(crossAfterThree);
            await vi.waitFor(() => expect(scanner.isScannerRunning()).toBe(false), WAIT);

            await scanner.startScanner(crossAfterThree);
            await waitForResumeAfterLanding();

            // Two empty before the stop, then three after it.
            expect(batchesBeforeCrossing()).toBe(5);
        });
    });
});

// On 2026-11-19 Bungie answered maintenance for 54 minutes and the scanner asked at full rate
// all the way through: 116,750 retries. The first such answer has to stop it.
describe('Bungie maintenance', () => {
    // Far longer than the gap between batches, and just under the wait's one-second check, so
    // each pause costs the test one check rather than two.
    const PAUSE_MS = 900;
    const drewMaintenance = start + BigInt(1);
    const confirmed = start + BigInt(2);

    beforeEach(() => {
        resetMaintenanceState();
        vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', String(PAUSE_MS));
        vi.stubEnv('BUNGIE_MAINTENANCE_GRACE_MS', undefined);
        writeScannerPosition(start);
    });

    it.each(MAINTENANCE_STATUSES)('on HTTP %i pauses the scanner, which then asks for the same ids again', async (status) => {
        const askedAt: number[] = [];
        stubBungie(
            () => true,
            () => {
                askedAt.push(Date.now());
                return requested.length === 1 ? maintenanceResponse(status) : undefined;
            }
        );

        await scanner.startScanner(SCANNER_CONFIG);
        await vi.waitFor(() => expect(getBungieMaintenanceStatus().active).toBe(true), WAIT);
        expect(requested).toEqual([drewMaintenance]);

        await vi.waitFor(() => expect(requested.length).toBeGreaterThan(BATCH_SIZE), WAIT);

        // The pause runs from the moment the answer was handled, just after it was asked for.
        expect(askedAt[1] - askedAt[0]).toBeGreaterThanOrEqual(PAUSE_MS);
        expect(requested.slice(1, 1 + BATCH_SIZE)).toEqual(idRange(drewMaintenance, BATCH_SIZE));
    });

    // At the Leading Edge "not found" is most of what the scanner hears, and it is Bungie answering
    // properly. The grace lasts two minutes by itself, so only that answer can end it this soon.
    it('ends the pause on a PGCR not found once it may ask again', async () => {
        const askedAt: number[] = [];
        stubBungie(
            () => false,
            () => {
                askedAt.push(Date.now());
                return requested.length === 1 ? maintenanceResponse() : undefined;
            }
        );

        await scanner.startScanner(SCANNER_CONFIG);
        await vi.waitFor(() => expect(requested.length).toBeGreaterThan(1), WAIT);
        await vi.waitFor(() => expect(getBungieMaintenanceStatus().active).toBe(false), WAIT);

        const { until } = getBungieMaintenanceStatus();
        expect(until).toBeGreaterThanOrEqual(askedAt[1]);
        expect(until! - askedAt[1]).toBeLessThan(PAUSE_MS);
    });

    // The batch above is asked again because the position didn't move. If discovery moves it
    // forward during the pause, the scanner never comes back to that batch, so an id that
    // drew maintenance below a confirmed one survives only as a Missed Id.
    it.each(MAINTENANCE_STATUSES)('on HTTP %i leaves an id below the last confirmed one as a Missed Id', async (status) => {
        const jumpTo = start + BigInt(1000);
        stubBungie(
            (id) => id === confirmed,
            (id) => (id === drewMaintenance && timesRequested(id) === 1 ? maintenanceResponse(status) : undefined)
        );

        // Two workers, so the confirmed id is already being asked for when maintenance arrives.
        await scanner.startScanner({ ...SCANNER_CONFIG, workers: 2 });
        await vi.waitFor(() => expect(getBungieMaintenanceStatus().active).toBe(true), WAIT);
        writeScannerPosition(jumpTo);

        // The first batch past the jump misses, which brings on a Retry Pass before the second.
        await vi.waitFor(() => expect(timesRequested(jumpTo + BigInt(BATCH_SIZE))).toBeGreaterThanOrEqual(2), WAIT);

        expect(timesRequested(drewMaintenance)).toBeGreaterThanOrEqual(2);
        // Only through the queue: nothing else at or below the jump was asked again.
        expect(requested.slice(2).filter((id) => id <= jumpTo && id !== drewMaintenance)).toEqual([]);
    });

    // A game-server throttle also arrives on a 503, and is not maintenance: the id is worth
    // asking for again, and nothing pauses beyond the key.
    it('still retries an id throttled by the game server on a 503', async () => {
        const throttled = start + BigInt(1);
        vi.stubEnv('BUNGIE_GAME_SERVER_BACKOFF_SEC', '0');
        stubBungie(
            (id) => id === confirmed,
            (id) => (id === throttled && timesRequested(id) === 1
                ? bungieError(1672, 'DestinyThrottledByGameServer', 503)
                : undefined)
        );

        await scanner.startScanner({ ...SCANNER_CONFIG, maxConsecutiveMisses: 3 });
        await vi.waitFor(() => expect(requested.length).toBeGreaterThan(BATCH_SIZE), WAIT);

        expect(requested[BATCH_SIZE]).toBe(throttled);
        expect(getBungieMaintenanceStatus().active).toBe(false);
    });
});
