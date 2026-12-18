/**
 * Codex provider: reads rate limits through the installed `codex` CLI's
 * app server (JSON-RPC over stdin/stdout, one JSON object per line).
 *
 *   -> initialize { clientInfo, capabilities }
 *   -> initialized (notification)
 *   -> account/read               (logged in? which plan?)
 *   -> account/rateLimits/read    (primary/secondary windows)
 *
 * Codex keeps and refreshes its own login; this program never reads tokens.
 */
import { createInterface } from 'node:readline';
import { ProviderError, Status } from '../errors.js';
import { childEnv, killGroup, runCommand, spawnGroup } from '../process.js';
import { sanitizeLine } from '../redact.js';
import { VERSION } from '../version.js';
import { errorResult, okResult, percent, versionOf } from './result.js';

const SESSION_MINS = 300;
const WEEK_MINS = 7 * 24 * 60;

export const CLIENT_INFO = Object.freeze({ name: 'ai_usage_dashboard', title: 'AI Usage Dashboard', version: VERSION });

/**
 * Minimal JSON-RPC client over a child process.
 */
export class AppServerClient {
  constructor(child, { timeoutMs }) {
    this.child = child;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';
    this.closed = false;
    child.stderr.setEncoding('utf8').on('data', d => { if (this.stderr.length < 16_384) this.stderr += d; });
    const rl = createInterface({ input: child.stdout });
    rl.on('line', line => this.#onLine(line));
    child.on('error', err => this.#failAll(err));
    child.on('close', (code, signal) => {
      this.closed = true;
      this.#failAll(Object.assign(new Error(`codex app-server exited (${signal ?? `code ${code}`})`), { code: 'EXITED' }));
    });
    child.stdin.on('error', () => { /* reported through close */ });
  }

  #onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg === null || typeof msg !== 'object' || msg.id === undefined || msg.id === null) return; // notifications
    const waiter = this.pending.get(msg.id);
    if (!waiter) return;
    this.pending.delete(msg.id);
    clearTimeout(waiter.timer);
    if (msg.error) waiter.reject(Object.assign(new Error(msg.error.message ?? 'JSON-RPC error'), { rpc: msg.error }));
    else waiter.resolve(msg.result);
  }

  #failAll(err) {
    for (const [id, w] of this.pending) {
      clearTimeout(w.timer);
      w.reject(err);
      this.pending.delete(id);
    }
  }

  #write(obj) {
    if (this.closed) throw Object.assign(new Error('codex app-server is not running'), { code: 'EXITED' });
    this.child.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error(`${method} timed out`), { code: 'ETIMEDOUT' }));
      }, this.timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.#write(params === undefined ? { id, method } : { id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  notify(method, params) {
    this.#write(params === undefined ? { method } : { method, params });
  }

  close() {
    try { this.child.stdin.end(); } catch { /* ignore */ }
    killGroup(this.child, 'SIGTERM');
    const t = setTimeout(() => killGroup(this.child, 'SIGKILL'), 2000);
    t.unref();
  }
}

function toWindow(w) {
  if (!w || typeof w !== 'object') return null;
  const used = percent(w.usedPercent);
  if (used === null) return null;
  const resetsAt = Number.isFinite(w.resetsAt) && w.resetsAt > 0 ? w.resetsAt * 1000 : null;
  return { usedPercent: used, resetsAt, resetText: null, minutes: Number.isFinite(w.windowDurationMins) ? w.windowDurationMins : null };
}

/**
 * Pick the session (about 5 hours) and weekly windows from a snapshot.
 * Uses windowDurationMins when present; otherwise primary = session and
 * secondary = weekly, which is how Codex has always ordered them.
 */
export function pickWindows(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new ProviderError(Status.SCHEMA_CHANGED, 'codex rate limits response has no snapshot.');
  }
  const windows = [toWindow(snapshot.primary), toWindow(snapshot.secondary)].filter(Boolean);
  if (windows.length === 0) {
    throw new ProviderError(Status.SCHEMA_CHANGED, 'codex returned no rate limit windows (primary and secondary are empty).');
  }
  let session = null;
  let weekly = null;
  const known = windows.every(w => w.minutes !== null);
  if (known) {
    for (const w of windows) {
      if (!session && w.minutes <= SESSION_MINS * 2) session = w;
      else if (!weekly && w.minutes >= WEEK_MINS / 2) weekly = w;
    }
  } else {
    [session = null, weekly = null] = [toWindow(snapshot.primary), toWindow(snapshot.secondary)];
  }
  if (!session && !weekly) {
    const mins = windows.map(w => w.minutes).join(', ');
    throw new ProviderError(Status.SCHEMA_CHANGED, `codex windows are not session or weekly sized (${mins} minutes).`);
  }
  const strip = w => (w ? { usedPercent: w.usedPercent, resetsAt: w.resetsAt, resetText: null } : null);
  return { session: strip(session), weekly: strip(weekly) };
}

function planLabel(plan) {
  if (!plan || typeof plan !== 'string' || plan === 'unknown') return null;
  return sanitizeLine(plan.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()), 30);
}

function mapRpcError(err, cliVersion) {
  if (err instanceof ProviderError) return err;
  if (err?.code === 'ENOENT') return new ProviderError(Status.NOT_INSTALLED, 'codex was not found. Install it (npm i -g @openai/codex), or set CODEX_BIN to its full path.');
  if (err?.code === 'EACCES') return new ProviderError(Status.NOT_INSTALLED, 'codex is not executable (permission denied). Check CODEX_BIN.');
  if (err?.code === 'ETIMEDOUT') return new ProviderError(Status.TIMEOUT, `codex app-server did not answer in time (${err.message}).`, { cliVersion });
  const message = String(err?.rpc?.message ?? err?.message ?? err);
  if (/auth|log ?in|sign ?in|unauthori[sz]ed/i.test(message)) {
    return new ProviderError(Status.NOT_LOGGED_IN, 'Codex is not logged in. Run `codex login` as the service user.', { cliVersion });
  }
  if (err?.rpc?.data?.reason === 'usageUnavailable' || /usage ?unavailable/i.test(message)) {
    return new ProviderError(Status.UNAVAILABLE, 'Codex usage is not available for this account right now.', { cliVersion });
  }
  if (err?.rpc?.code === -32601) {
    return new ProviderError(Status.SCHEMA_CHANGED, 'This codex version does not support account/rateLimits/read. Update codex.', { cliVersion });
  }
  return new ProviderError(Status.CLI_ERROR, `codex app-server error: ${sanitizeLine(message, 140)}`, { cliVersion });
}

/**
 * @param {{ bin?: string, timeoutMs?: number, now?: () => number, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {Promise<import('./result.js').ProviderResult>}
 */
export async function readCodexUsage(opts = {}) {
  const bin = opts.bin ?? 'codex';
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const now = opts.now ?? Date.now;
  const env = childEnv(opts.env ?? process.env, { RUST_LOG: 'error' });
  let cliVersion = null;
  let client;
  let overall = false;
  const deadline = setTimeout(() => { overall = true; client?.close(); }, timeoutMs + 1000);
  deadline.unref();
  try {
    const ver = await runCommand(bin, ['--version'], { timeoutMs, env });
    if (ver.error) throw ver.error;
    if (ver.timedOut) throw new ProviderError(Status.TIMEOUT, 'codex --version did not finish in time.');
    cliVersion = versionOf(ver.stdout);

    const child = spawnGroup(bin, ['app-server'], { env });
    client = new AppServerClient(child, { timeoutMs });
    await client.request('initialize', { clientInfo: CLIENT_INFO, capabilities: null });
    client.notify('initialized');

    const account = await client.request('account/read', {});
    if (account && account.account === null && account.requiresOpenaiAuth) {
      throw new ProviderError(Status.NOT_LOGGED_IN, 'Codex is not logged in. Run `codex login` as the service user.', { cliVersion });
    }
    if (account?.account?.type === 'apiKey') {
      throw new ProviderError(Status.UNAVAILABLE, 'Codex is using an API key; session and weekly limits need a ChatGPT login (`codex login`).', { cliVersion });
    }

    const limits = await client.request('account/rateLimits/read');
    const snapshot = limits?.rateLimitsByLimitId?.codex ?? limits?.rateLimits;
    const { session, weekly } = pickWindows(snapshot);
    const notes = [];
    if (snapshot?.rateLimitReachedType) notes.push(`Limit reached (${sanitizeLine(snapshot.rateLimitReachedType.replace(/_/g, ' '), 50)}).`);
    if (limits?.ordinaryUsageAllowed === false) notes.push('Codex reports that included usage is not allowed right now.');
    return okResult('codex', {
      plan: planLabel(snapshot?.planType ?? account?.account?.planType),
      session,
      weekly,
      notes,
      cliVersion,
      fetchedAt: now(),
    });
  } catch (err) {
    const mapped = overall && !(err instanceof ProviderError)
      ? new ProviderError(Status.TIMEOUT, 'codex did not finish in time.', { cliVersion })
      : mapRpcError(err, cliVersion);
    return errorResult('codex', mapped, { cliVersion, fetchedAt: now() });
  } finally {
    clearTimeout(deadline);
    client?.close();
  }
}
