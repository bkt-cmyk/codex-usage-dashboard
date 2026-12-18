/**
 * One JSON object per line on stderr, so journald keeps each event whole.
 * Every string goes through redact() before it is written.
 */
import { redact } from './redact.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function clean(value, depth = 0) {
  if (depth > 4) return '[depth]';
  if (typeof value === 'string') return redact(value);
  if (value instanceof Error) return { name: value.name, message: redact(value.message), status: value.status };
  if (Array.isArray(value)) return value.map(v => clean(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = clean(v, depth + 1);
    return out;
  }
  return value;
}

/**
 * @param {{ level?: string, write?: (line: string) => void, now?: () => Date }} [opts]
 */
export function createLogger(opts = {}) {
  const min = LEVELS[opts.level] ?? LEVELS.info;
  const write = opts.write ?? (line => process.stderr.write(`${line}\n`));
  const now = opts.now ?? (() => new Date());
  const log = (level, msg, fields = {}) => {
    if (LEVELS[level] < min) return;
    write(JSON.stringify({ time: now().toISOString(), level, msg: redact(msg), ...clean(fields) }));
  };
  return {
    debug: (m, f) => log('debug', m, f),
    info: (m, f) => log('info', m, f),
    warn: (m, f) => log('warn', m, f),
    error: (m, f) => log('error', m, f),
  };
}

/** A logger that drops everything; handy in tests. */
export const silentLogger = Object.freeze({ debug() {}, info() {}, warn() {}, error() {} });
