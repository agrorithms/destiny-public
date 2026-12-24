import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    // New in eslint-plugin-react-hooks 7.1 (came with Next 16.5.3). Flags 9 existing
    // effects; a warning until they are reworked in their own PR.
    files: ['**/*.{ts,tsx}'],
    rules: {
      'react-hooks/set-state-in-effect': 'warn',
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "dist/**",
    "next-env.d.ts",
    // Playwright output. Regenerated every run; never hand-edited.
    "test-results/**",
    "playwright-report/**",
    "blob-report/**",
    // Stryker's sandbox: a copy of the whole project, left behind when a mutate:diff run
    // crashes. Linting it reports the project's own files a second time, out of context.
    ".stryker-tmp/**",
    // Local working notes and throwaway scripts, gitignored: CI never sees them, and an error in
    // one would block every commit on this machine.
    "docs/handoffs/**",
  ]),
]);

export default eslintConfig;
