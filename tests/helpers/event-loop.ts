/** One event-loop turn. Needs a real `setImmediate`, so leave it out of a test's faked timers. */
export function turn(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Lets work that pauses between raids, or waits in the cache's refresh queue, run until it finishes or
 * waits on a timer: more event-loop turns than there are raids.
 */
export async function backgroundWorkDone(): Promise<void> {
    for (let i = 0; i < 40; i++) await turn();
}
