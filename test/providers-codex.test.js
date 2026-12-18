import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProviderError, Status } from '../src/errors.js';
import { pickWindows, readCodexUsage } from '../src/providers/codex.js';
import { FAKE_CODEX } from './helpers/util.js';

const read = (mode, extra = {}) => readCodexUsage({ bin: FAKE_CODEX, timeoutMs: 5000, env: { ...process.env, FAKE_CODEX_MODE: mode }, ...extra });

test('codex: reads session, weekly and plan', async () => {
  const r = await read('ok');
  assert.equal(r.ok, true, r.message);
  assert.equal(r.status, Status.OK);
  assert.equal(r.provider, 'codex');
  assert.equal(r.label, 'Codex');
  assert.equal(r.cliVersion, '0.179.0');
  assert.equal(r.plan, 'Pro');
  assert.equal(r.session.usedPercent, 23.5);
  assert.equal(r.weekly.usedPercent, 61);
  assert.ok(r.session.resetsAt > Date.now() && r.session.resetsAt < Date.now() + 3_700_000);
  assert.ok(r.weekly.resetsAt > Date.now() + 2 * 86_400_000);
  assert.deepEqual(r.notes, []);
  assert.ok(!JSON.stringify(r).includes('person@example.com'), 'the account email never leaves the provider');
});

test('codex: prefers the codex entry of rateLimitsByLimitId', async () => {
  const r = await read('by_id');
  assert.equal(r.session.usedPercent, 23.5);
});

test('codex: limit reached adds notes', async () => {
  const r = await read('reached');
  assert.equal(r.ok, true);
  assert.equal(r.session.usedPercent, 100);
  assert.deepEqual(r.notes, ['Limit reached (rate limit reached).', 'Codex reports that included usage is not allowed right now.']);
});

test('codex: windows without durations fall back to primary and secondary', async () => {
  const r = await read('no_durations');
  assert.equal(r.session.usedPercent, 5);
  assert.equal(r.session.resetsAt, null);
  assert.equal(r.weekly.usedPercent, 50);
});

test('codex: every failure maps to a clear status', async () => {
  const cases = [
    ['not_logged_in', Status.NOT_LOGGED_IN, /codex login/],
    ['rpc_auth', Status.NOT_LOGGED_IN, /codex login/],
    ['api_key', Status.UNAVAILABLE, /API key/],
    ['usage_unavailable', Status.UNAVAILABLE, /not available/],
    ['method_missing', Status.SCHEMA_CHANGED, /Update codex/],
    ['other_error', Status.CLI_ERROR, /backend exploded/],
    ['empty', Status.SCHEMA_CHANGED, /no rate limit windows/],
    ['odd_windows', Status.SCHEMA_CHANGED, /1440 minutes/],
    ['crash', Status.CLI_ERROR, /exited/],
  ];
  for (const [mode, status, re] of cases) {
    const r = await read(mode);
    assert.equal(r.ok, false, mode);
    assert.equal(r.status, status, `${mode}: ${r.message}`);
    assert.match(r.message, re, mode);
    assert.equal(r.cliVersion, '0.179.0', mode);
  }
});

test('codex: garbage lines on stdout are ignored', async () => {
  const r = await read('garbage');
  assert.equal(r.ok, true, r.message);
});

test('codex: a hung app-server times out', async () => {
  const started = Date.now();
  const r = await read('hang', { timeoutMs: 300 });
  assert.equal(r.status, Status.TIMEOUT);
  assert.ok(Date.now() - started < 4000);
});

test('codex: a hung --version times out', async () => {
  const r = await read('version_hang', { timeoutMs: 300 });
  assert.equal(r.status, Status.TIMEOUT);
});

test('codex: missing or non-executable binary', async () => {
  const missing = await readCodexUsage({ bin: '/nonexistent/codex', timeoutMs: 2000 });
  assert.equal(missing.status, Status.NOT_INSTALLED);
  assert.match(missing.message, /CODEX_BIN/);
  const notExec = await readCodexUsage({ bin: new URL('../package.json', import.meta.url).pathname, timeoutMs: 2000 });
  assert.equal(notExec.status, Status.NOT_INSTALLED);
});

test('codex: the webhook URL is not passed to the CLI', async () => {
  // The fake prints nothing about env, so check the helper directly.
  const { childEnv } = await import('../src/process.js');
  const env = childEnv({ PATH: '/bin', DISCORD_WEBHOOK_URL: 'x', DISCORD_MESSAGE_ID: 'y' }, { RUST_LOG: 'error' });
  assert.deepEqual(env, { PATH: '/bin', NO_COLOR: '1', TERM: 'dumb', RUST_LOG: 'error' });
});

test('pickWindows: by duration, in either order', () => {
  const s = { usedPercent: 10, windowDurationMins: 300, resetsAt: 100 };
  const w = { usedPercent: 20, windowDurationMins: 10080, resetsAt: 200 };
  assert.deepEqual(pickWindows({ primary: w, secondary: s }), {
    session: { usedPercent: 10, resetsAt: 100_000, resetText: null },
    weekly: { usedPercent: 20, resetsAt: 200_000, resetText: null },
  });
  assert.deepEqual(pickWindows({ primary: w, secondary: null }).session, null);
});

test('pickWindows: clamps and rejects bad shapes', () => {
  assert.equal(pickWindows({ primary: { usedPercent: 140, windowDurationMins: 300 } }).session.usedPercent, 100);
  assert.equal(pickWindows({ primary: { usedPercent: -3, windowDurationMins: 300, resetsAt: -1 } }).session.resetsAt, null);
  for (const snap of [null, 'x', {}, { primary: { usedPercent: 'lots' } }]) {
    assert.throws(() => pickWindows(snap), err => err instanceof ProviderError && err.status === Status.SCHEMA_CHANGED);
  }
});
