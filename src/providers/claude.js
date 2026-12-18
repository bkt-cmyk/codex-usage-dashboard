/**
 * Claude Code provider: reads plan usage through the installed `claude` CLI.
 *
 *   claude auth status                       (is a subscription logged in?)
 *   claude -p "/usage" --output-format json  (local command, no model call)
 *
 * Runs in an empty temporary directory with --no-session-persistence, so it
 * leaves no session on disk and no project settings apply.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderError, Status } from '../errors.js';
import { parseClaudeUsage } from '../parse-claude.js';
import { childEnv, runCommand } from '../process.js';
import { sanitizeLine } from '../redact.js';
import { errorResult, okResult, versionOf } from './result.js';

export const USAGE_ARGS = Object.freeze(['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config']);
const SUBSCRIPTION_METHODS = new Set(['claude.ai', 'oauth_token']);

function lastJsonObject(text) {
  const lines = String(text ?? '').trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try { return JSON.parse(s); } catch { /* try the next line */ }
  }
  try { return JSON.parse(String(text ?? '').trim()); } catch { return null; }
}

function failFromRun(run, what, cliVersion) {
  if (run.error?.code === 'ENOENT') {
    return new ProviderError(Status.NOT_INSTALLED, 'claude was not found. Install Claude Code, or set CLAUDE_BIN to its full path.');
  }
  if (run.error?.code === 'EACCES') return new ProviderError(Status.NOT_INSTALLED, 'claude is not executable (permission denied). Check CLAUDE_BIN.');
  if (run.timedOut) return new ProviderError(Status.TIMEOUT, `claude ${what} did not finish in time.`, { cliVersion });
  if (run.error) return new ProviderError(Status.CLI_ERROR, `claude ${what} could not start: ${run.error.code ?? run.error.message}`, { cliVersion });
  return null;
}

/**
 * @param {{ bin?: string, timeoutMs?: number, now?: () => number, env?: NodeJS.ProcessEnv, signal?: AbortSignal, tmpDir?: string }} [opts]
 * @returns {Promise<import('./result.js').ProviderResult>}
 */
export async function readClaudeUsage(opts = {}) {
  const bin = opts.bin ?? 'claude';
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const now = opts.now ?? Date.now;
  const env = childEnv(opts.env ?? process.env);
  let cliVersion = null;
  let dir;
  try {
    dir = await mkdtemp(join(opts.tmpDir ?? tmpdir(), 'usage-dashboard-claude-'));
    const run = (args, what) => runCommand(bin, args, { timeoutMs, cwd: dir, env, signal: opts.signal }).then(r => {
      const failure = failFromRun(r, what, cliVersion);
      if (failure) throw failure;
      return r;
    });

    const ver = await run(['--version'], '--version');
    cliVersion = versionOf(ver.stdout);

    const auth = await run(['auth', 'status'], 'auth status');
    const status = lastJsonObject(auth.stdout);
    if (status && status.loggedIn === false) {
      throw new ProviderError(Status.NOT_LOGGED_IN, 'Claude Code is not logged in. Run `claude auth login` as the service user.', { cliVersion });
    }
    if (status?.authMethod && !SUBSCRIPTION_METHODS.has(status.authMethod)) {
      throw new ProviderError(Status.UNAVAILABLE, `Plan limits need a claude.ai subscription login; this login uses "${sanitizeLine(status.authMethod, 20)}".`, { cliVersion });
    }

    const usage = await run(USAGE_ARGS, '/usage');
    const envelope = lastJsonObject(usage.stdout);
    if (!envelope) {
      const why = sanitizeLine(usage.stderr || usage.stdout || `exit code ${usage.code}`, 120);
      throw new ProviderError(usage.code === 0 ? Status.PARSE_FAILED : Status.CLI_ERROR, `claude /usage returned no JSON (${why}).`, { cliVersion });
    }
    if (envelope.is_error || (envelope.subtype && envelope.subtype !== 'success')) {
      const why = sanitizeLine(envelope.result ?? envelope.error ?? envelope.subtype ?? 'error', 140);
      if (/not logged in|please run \/login|log in|login required|invalid api key/i.test(why)) {
        throw new ProviderError(Status.NOT_LOGGED_IN, `Claude Code needs a login: ${why}`, { cliVersion });
      }
      throw new ProviderError(Status.CLI_ERROR, `claude /usage failed: ${why}`, { cliVersion });
    }
    if (typeof envelope.result !== 'string') {
      throw new ProviderError(Status.SCHEMA_CHANGED, 'claude /usage JSON has no "result" text.', { cliVersion });
    }

    let parsed;
    try {
      parsed = parseClaudeUsage(envelope.result, { now: now() });
    } catch (err) {
      if (err instanceof ProviderError) err.cliVersion = cliVersion;
      throw err;
    }
    const notes = [];
    if (parsed.lastKnown) notes.push('Showing last-known usage from Claude Code.');
    if (parsed.rateLimitedText) notes.push(`Claude usage refresh is rate limited until ${parsed.rateLimitedText}.`);
    return okResult('claude', {
      plan: null,
      session: parsed.session,
      weekly: parsed.weekly,
      scoped: parsed.scoped,
      notes,
      cliVersion,
      fetchedAt: now(),
    });
  } catch (err) {
    return errorResult('claude', err, { cliVersion, fetchedAt: now() });
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
