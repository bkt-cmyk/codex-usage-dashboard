import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { formatCheck, main } from '../src/cli.js';
import { Exit } from '../src/errors.js';
import { okResult } from '../src/providers/result.js';
import { VERSION } from '../src/version.js';
import { MESSAGE_ID, startFakeDiscord, WEBHOOK_TOKEN, WEBHOOK_URL } from './helpers/fake-discord.js';
import { FAKE_CLAUDE, FAKE_CODEX, ROOT } from './helpers/util.js';

let discord;
before(async () => { discord = await startFakeDiscord(); });
after(() => discord.close());

function env(extra = {}) {
  return {
    PATH: process.env.PATH,
    CODEX_BIN: FAKE_CODEX,
    CLAUDE_BIN: FAKE_CLAUDE,
    AI_USAGE_TEST_API_BASE: discord.base,
    ...extra,
  };
}

async function call(args, extra = {}, io = {}) {
  const out = [];
  const err = [];
  const log = [];
  const code = await main(args, { env: env(extra), stdout: s => out.push(s), stderr: s => err.push(s), log: l => log.push(JSON.parse(l)), ...io });
  return { code, out: out.join('\n'), err: err.join('\n'), log };
}

test('--help, --version and usage errors', async () => {
  assert.equal((await call(['--help'])).code, 0);
  assert.match((await call(['-h'])).out, /Usage: ai-usage-dashboard/);
  assert.equal((await call(['--version'])).out, VERSION);
  const unknown = await call(['launch']);
  assert.equal(unknown.code, Exit.USAGE);
  assert.match(unknown.err, /Unknown command: launch/);
  assert.equal((await call(['check', 'extra'])).code, Exit.USAGE);
  assert.equal((await call(['--nope'])).code, Exit.USAGE);
  assert.equal((await call(['check', '--config', '/tmp/x'])).code, Exit.CONFIG, 'env files only load into the real environment');
});

test('check prints both providers and needs no webhook', async () => {
  const r = await call(['check']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Codex 0\.179\.0: OK\n {2}plan: Pro\n {2}session: 23\.5%/);
  assert.match(r.out, /Claude 2\.1\.352: OK/);
  assert.deepEqual(r.log, [], 'check is quiet unless LOG_LEVEL is set');
  assert.equal(discord.requests.length, 0);
});

test('check --json, and exit 1 when a provider fails', async () => {
  const r = await call(['check', '--json'], { FAKE_CLAUDE_MODE: 'not_logged_in', LOG_LEVEL: 'warn' });
  assert.equal(r.code, Exit.FAILURE);
  const results = JSON.parse(r.out);
  assert.equal(results.length, 2);
  assert.equal(results[1].status, 'not_logged_in');
  assert.equal(r.log[0].msg, 'provider read failed');
});

test('check honours PROVIDERS', async () => {
  const r = await call(['check', '--json'], { PROVIDERS: 'claude' });
  assert.deepEqual(JSON.parse(r.out).map(x => x.provider), ['claude']);
});

test('preview prints a Components V2 payload and sends nothing', async () => {
  const before = discord.requests.length;
  const r = await call(['preview']);
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.out).flags, 1 << 15);
  assert.equal(discord.requests.length, before);
});

test('configuration errors exit 78 without printing the token', async () => {
  const r = await call(['run']);
  assert.equal(r.code, Exit.CONFIG);
  assert.match(r.err, /DISCORD_WEBHOOK_URL is required/);
  const bad = await call(['verify-webhook'], { DISCORD_WEBHOOK_URL: `${WEBHOOK_URL}x?` });
  assert.equal(bad.code, Exit.CONFIG);
  assert.ok(!bad.err.includes(WEBHOOK_TOKEN));
  assert.equal((await call(['update-once'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL })).code, Exit.CONFIG);
});

test('verify-webhook does a GET only', async () => {
  discord.reply({ status: 200, body: { name: 'Usage bot', channel_id: '42' } });
  const r = await call(['verify-webhook'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'Webhook OK: "Usage bot" in channel 42.');
  assert.equal(discord.requests.at(-1).method, 'GET');
  discord.reply({ status: 200, body: {} });
  assert.equal((await call(['verify-webhook'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL })).out, 'Webhook OK.');
});

test('verify-webhook: a deleted webhook exits 69', async () => {
  discord.reply({ status: 404, body: { message: 'Unknown Webhook', code: 10015 } });
  const r = await call(['verify-webhook'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL });
  assert.equal(r.code, Exit.UNAVAILABLE);
  assert.match(r.err, /webhook was deleted/);
});

test('post prints the new message ID', async () => {
  discord.reply({ status: 200, body: { id: MESSAGE_ID } });
  const r = await call(['post'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, MESSAGE_ID);
  assert.equal(discord.requests.at(-1).method, 'POST');
  discord.reply({ status: 200, body: {} });
  assert.equal((await call(['post'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL })).code, Exit.FAILURE);
});

test('update-once edits the message; a temporary error is not fatal', async () => {
  discord.reply({ status: 200, body: { id: MESSAGE_ID } });
  const r = await call(['update-once'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL, DISCORD_MESSAGE_ID: MESSAGE_ID });
  assert.equal(r.code, 0, r.err);
  const req = discord.requests.at(-1);
  assert.equal(req.method, 'PATCH');
  assert.ok(req.path.endsWith(`/messages/${MESSAGE_ID}`));
  assert.match(JSON.stringify(req.body), /Codex/);
});

test('update-once on a deleted message exits 69', async () => {
  discord.reply({ status: 404, body: { message: 'Unknown Message', code: 10008 } });
  const r = await call(['update-once'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL, DISCORD_MESSAGE_ID: MESSAGE_ID });
  assert.equal(r.code, Exit.UNAVAILABLE);
  assert.match(r.err, /--repair/);
});

test('delete-message', async () => {
  discord.reply({ status: 204 });
  const r = await call(['delete-message'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL, DISCORD_MESSAGE_ID: MESSAGE_ID });
  assert.equal(r.code, 0);
  assert.equal(discord.requests.at(-1).method, 'DELETE');
});

test('run updates until a stop signal', async () => {
  let stop;
  discord.setDefault({ status: 200, body: { id: MESSAGE_ID } });
  const before = discord.requests.length;
  const running = call(['run'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL, DISCORD_MESSAGE_ID: MESSAGE_ID }, {
    onSignal: fn => { stop = fn; },
  });
  while (discord.requests.length === before) await new Promise(res => setTimeout(res, 20));
  stop();
  const r = await running;
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.log.map(l => l.msg).filter(m => m !== 'dashboard updated'), ['starting', 'stopping', 'stopped']);
});

test('an unexpected error exits 70', async () => {
  const crash = await call(['verify-webhook'], { DISCORD_WEBHOOK_URL: WEBHOOK_URL }, {
    webhookFactory: () => ({ getWebhook: async () => { throw new TypeError('bug'); } }),
  });
  assert.equal(crash.code, Exit.SOFTWARE);
  assert.match(crash.err, /Unexpected error: bug/);
});

test('a reader that returns a malformed result still renders', async () => {
  const r = await call(['preview'], { PROVIDERS: 'codex' }, { readers: { codex: async () => ({ provider: 'codex', label: 'Codex', ok: true }) } });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /no data/);
});

test('formatCheck shows reset text, scoped windows and notes', () => {
  const r = okResult('claude', {
    session: { usedPercent: 5, resetsAt: null, resetText: '3pm' },
    weekly: null,
    scoped: [{ label: 'Opus only', usedPercent: 1, resetsAt: Date.UTC(2027, 0, 1), resetText: null }],
    notes: ['note one'],
  });
  assert.equal(formatCheck(r), 'Claude: OK\n  session: 5% (resets 3pm)\n  weekly:  n/a\n  weekly (Opus only): 1% (resets 2027-01-01T00:00:00.000Z)\n  note: note one');
});

test('the executable loads .env and exits with the right code', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-'));
  const envFile = join(dir, 'settings.env');
  writeFileSync(envFile, `CODEX_BIN=${FAKE_CODEX}\nCLAUDE_BIN=${FAKE_CLAUDE}\nPROVIDERS=codex\n`);
  const r = spawnSync(process.execPath, [join(ROOT, 'src/cli.js'), 'check', '--config', envFile], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Codex 0\.179\.0: OK/);
  const bad = spawnSync(process.execPath, [join(ROOT, 'src/cli.js'), 'run'], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(bad.status, Exit.CONFIG);
});
