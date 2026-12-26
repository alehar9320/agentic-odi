#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const studioDir = path.resolve(__dirname, '..');

// Versions match what main's apps/studio/package-lock.json locked before the
// tooling moved out of package.json. Keep them in one place: CI installs this
// set only in the jobs that need a browser, Chromatic, or the Tauri CLI.
const PLAYWRIGHT_VERSION = '1.65.1';
const TAURI_CLI = '@tauri-apps/cli@2.12.6';
const packages = [
  `@playwright/test@${PLAYWRIGHT_VERSION}`,
  `playwright@${PLAYWRIGHT_VERSION}`,
  `playwright-core@${PLAYWRIGHT_VERSION}`,
  '@axe-core/playwright@4.14.0',
  '@vitest/browser-playwright@5.1.1',
  'vitest-browser-react@2.3.0',
  'chromatic@18.15.0',
  '@chromatic-com/vitest@1.0.4',
  TAURI_CLI,
];

const onlyArg = process.argv.slice(2).find((arg) => arg.startsWith('--only='));
const only = onlyArg ? onlyArg.slice('--only='.length) : null;
if (only !== null && only !== 'tauri') {
  console.error(`Unknown --only value: ${only}. Expected: tauri`);
  process.exit(1);
}
const selected = only === 'tauri' ? [TAURI_CLI] : packages;

const args = ['install', '--no-save', ...selected];
const child = spawn('npm', args, { cwd: studioDir, stdio: 'inherit' });
child.on('close', (code) => {
  process.exit(code ?? 1);
});
