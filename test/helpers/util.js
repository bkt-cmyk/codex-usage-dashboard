import { fileURLToPath } from 'node:url';

export const FAKE_CODEX = fileURLToPath(new URL('../fixtures/bin/codex', import.meta.url));
export const FAKE_CLAUDE = fileURLToPath(new URL('../fixtures/bin/claude', import.meta.url));
export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function memoryLogger() {
  const lines = [];
  const log = level => (msg, fields = {}) => lines.push({ level, msg, ...fields });
  return { lines, debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}

export const noSleep = () => Promise.resolve();
