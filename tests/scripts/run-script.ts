import os from 'node:os';
import { vi } from 'vitest';

/**
 * Imports a script from scripts/ the way `tsx` would run it, with `args` on its command line. The
 * scripts run as they load, so this gives each call a fresh copy.
 *
 * Neither of the two ways the scripts load a `.env` may find the developer's: its values would
 * change what the test runs. `cwd` moves only while the script loads.
 *
 * Returns once the script has loaded. An async one is still running then: wait for its result.
 */
export async function runScript(load: () => Promise<unknown>, args: string[] = []): Promise<void> {
    vi.stubEnv('DOTENV_CONFIG_PATH', '/dev/null');
    vi.stubEnv('DOTENV_CONFIG_QUIET', 'true');
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(os.tmpdir());
    const { argv } = process;
    process.argv = [argv[0], 'script', ...args];
    vi.resetModules();
    try {
        await load();
    } finally {
        process.argv = argv;
        cwd.mockRestore();
    }
}
