/**
 * The shape every provider returns, success or failure.
 *
 * @typedef {{ usedPercent: number, resetsAt: number|null, resetText: string|null }} UsageWindow
 * @typedef {{
 *   provider: 'codex'|'claude',
 *   label: string,
 *   status: string,
 *   ok: boolean,
 *   plan: string|null,
 *   session: UsageWindow|null,
 *   weekly: UsageWindow|null,
 *   scoped: Array<UsageWindow & { label: string }>,
 *   notes: string[],
 *   message: string|null,
 *   cliVersion: string|null,
 *   fetchedAt: number,
 *   retryAt: number|null,
 * }} ProviderResult
 */
import { ProviderError, Status } from '../errors.js';
import { sanitizeLine } from '../redact.js';

export const LABELS = Object.freeze({ codex: 'Codex', claude: 'Claude' });

/** @returns {ProviderResult} */
export function okResult(provider, fields) {
  return {
    provider,
    label: LABELS[provider],
    status: Status.OK,
    ok: true,
    plan: fields.plan ?? null,
    session: fields.session ?? null,
    weekly: fields.weekly ?? null,
    scoped: fields.scoped ?? [],
    notes: fields.notes ?? [],
    message: null,
    cliVersion: fields.cliVersion ?? null,
    fetchedAt: fields.fetchedAt ?? Date.now(),
    retryAt: null,
  };
}

/** @returns {ProviderResult} */
export function errorResult(provider, err, fields = {}) {
  const isKnown = err instanceof ProviderError;
  return {
    provider,
    label: LABELS[provider],
    status: isKnown ? err.status : Status.CLI_ERROR,
    ok: false,
    plan: null,
    session: null,
    weekly: null,
    scoped: [],
    notes: [],
    message: sanitizeLine(isKnown ? err.message : `Unexpected error: ${err?.message ?? err}`, 200),
    cliVersion: err?.cliVersion ?? fields.cliVersion ?? null,
    fetchedAt: fields.fetchedAt ?? Date.now(),
    retryAt: err?.retryAt ?? null,
  };
}

/** Clamp and round a percentage; null when it is not a finite number. */
export function percent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;
}

/** First x.y.z in a version banner. */
export function versionOf(text) {
  const m = /(\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.]+)?)/.exec(String(text ?? ''));
  return m ? m[1] : null;
}
