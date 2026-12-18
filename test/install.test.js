import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { MESSAGE_ID, startFakeDiscord, WEBHOOK_TOKEN, WEBHOOK_URL } from './helpers/fake-discord.js';
import { FAKE_CLAUDE, FAKE_CODEX, ROOT } from './helpers/util.js';

const INSTALL = join(ROOT, 'install.sh');
let discord;
before(async () => { discord = await startFakeDiscord(); });
after(() => discord.close());

/** A temporary HOME with fake systemctl and loginctl that record their calls. */
function sandbox({ systemd = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'install-'));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const calls = join(home, 'systemctl.log');
  if (systemd) {
    writeFileSync(join(bin, 'systemctl'), `#!/bin/sh\necho "$*" >> "${calls}"\nexit 0\n`);
    writeFileSync(join(bin, 'loginctl'), '#!/bin/sh\necho no\n');
  } else {
    writeFileSync(join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
  }
  chmodSync(join(bin, 'systemctl'), 0o755);
  if (systemd) chmodSync(join(bin, 'loginctl'), 0o755);
  const envFile = join(home, 'app.env');
  return {
    home,
    envFile,
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []),
    unit: join(home, '.config/systemd/user/ai-usage-dashboard.service'),
    env: extra => ({
      HOME: home,
      USER: 'tester',
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      ENV_FILE: envFile,
      CODEX_BIN: FAKE_CODEX,
      CLAUDE_BIN: FAKE_CLAUDE,
      AI_USAGE_TEST_API_BASE: discord.base,
      NO_COLOR: '1',
      ...extra,
    }),
  };
}

function run(args, env) {
  return new Promise(resolve => {
    const child = spawn('bash', [INSTALL, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => resolve({ code, out }));
  });
}

const readEnv = file => Object.fromEntries(readFileSync(file, 'utf8').trim().split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

test('install.sh passes ShellCheck', { skip: spawnSync('shellcheck', ['--version']).status !== 0 && 'shellcheck not installed' }, () => {
  const r = spawnSync('shellcheck', [INSTALL], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout);
});

test('--help and unknown options', async () => {
  const s = sandbox();
  const help = await run(['--help'], s.env());
  assert.equal(help.code, 0);
  assert.match(help.out, /Usage: \.\/install\.sh/);
  const bad = await run(['--bogus'], s.env());
  assert.equal(bad.code, 64);
});

test('refuses to prompt without a terminal', async () => {
  const s = sandbox();
  const r = await run([], s.env({ DISCORD_WEBHOOK_URL: WEBHOOK_URL }));
  assert.equal(r.code, 64);
  assert.match(r.out, /--non-interactive/);
});

test('--dry-run changes nothing and sends nothing', async () => {
  const s = sandbox();
  const before = discord.requests.length;
  const r = await run(['--dry-run', '--non-interactive', '--yes'], s.env({ DISCORD_WEBHOOK_URL: WEBHOOK_URL }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Dry run/);
  assert.match(r.out, /\[dry-run\] set DISCORD_WEBHOOK_URL=\[hidden\]/);
  assert.ok(!r.out.includes(WEBHOOK_TOKEN), 'the webhook token is never printed');
  assert.equal(existsSync(s.envFile), false);
  assert.equal(existsSync(s.unit), false);
  assert.deepEqual(s.calls().filter(c => !c.includes('show-environment')), []);
  assert.equal(discord.requests.length, before);
});

test('non-interactive install without --yes stops before posting', async () => {
  const s = sandbox();
  discord.reply({ status: 200, body: { name: 'hook' } });
  const before = discord.requests.length;
  const r = await run(['--non-interactive'], s.env({ DISCORD_WEBHOOK_URL: WEBHOOK_URL }));
  assert.equal(r.code, 78, r.out);
  assert.match(r.out, /No dashboard message/);
  assert.deepEqual(discord.requests.slice(before).map(q => q.method), ['GET']);
  assert.equal(readEnv(s.envFile).DISCORD_WEBHOOK_URL, WEBHOOK_URL, 'a verified webhook is kept for the next run');
});

test('full install: verifies, posts, saves .env (600) and starts the service', async () => {
  const s = sandbox();
  discord.reply({ status: 200, body: { name: 'hook' } }, { status: 200, body: { id: MESSAGE_ID } }, { status: 200, body: { id: MESSAGE_ID } });
  const before = discord.requests.length;
  const r = await run(['--non-interactive', '--yes'], s.env({ DISCORD_WEBHOOK_URL: WEBHOOK_URL, UPDATE_INTERVAL_MINUTES: '10' }));
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(discord.requests.slice(before).map(q => q.method), ['GET', 'POST', 'PATCH']);
  const saved = readEnv(s.envFile);
  assert.equal(saved.DISCORD_WEBHOOK_URL, WEBHOOK_URL);
  assert.equal(saved.DISCORD_MESSAGE_ID, MESSAGE_ID);
  assert.equal(saved.UPDATE_INTERVAL_MINUTES, '10');
  assert.equal(statSync(s.envFile).mode & 0o777, 0o600);
  assert.ok(!r.out.includes(WEBHOOK_TOKEN));

  const unit = readFileSync(s.unit, 'utf8');
  assert.ok(!unit.includes('@'), 'every placeholder is filled');
  assert.match(unit, new RegExp(`ExecStart=${process.execPath.replace(/[/.]/g, '\\$&')} .*/src/cli\\.js run --config ${s.envFile.replace(/[/.]/g, '\\$&')}`));
  assert.match(unit, /RestartPreventExitStatus=69 78/);
  assert.deepEqual(s.calls().filter(c => !c.includes('show-environment')), ['--user daemon-reload', '--user enable --now ai-usage-dashboard.service']);
  assert.match(r.out, /enable-linger tester/);
});

test('running again reuses the saved webhook and message', async () => {
  const s = sandbox();
  writeFileSync(s.envFile, `DISCORD_WEBHOOK_URL=${WEBHOOK_URL}\nDISCORD_MESSAGE_ID=${MESSAGE_ID}\nLOG_LEVEL=debug\n`, { mode: 0o600 });
  discord.reply({ status: 200, body: {} });
  const before = discord.requests.length;
  const r = await run(['--non-interactive', '--no-service'], s.env());
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(discord.requests.slice(before).map(q => q.method), ['GET']);
  assert.match(r.out, new RegExp(`Using dashboard message ${MESSAGE_ID}`));
  assert.equal(readEnv(s.envFile).LOG_LEVEL, 'debug', 'other settings are kept');
  assert.match(r.out, /Skipped \(--no-service\)/);
});

test('--repair posts a new message and restarts the service', async () => {
  const s = sandbox();
  writeFileSync(s.envFile, `DISCORD_WEBHOOK_URL=${WEBHOOK_URL}\nDISCORD_MESSAGE_ID=111111111111111111\n`, { mode: 0o600 });
  discord.reply({ status: 200, body: {} }, { status: 200, body: { id: MESSAGE_ID } }, { status: 200, body: {} });
  const r = await run(['--repair', '--non-interactive', '--yes'], s.env());
  assert.equal(r.code, 0, r.out);
  assert.equal(readEnv(s.envFile).DISCORD_MESSAGE_ID, MESSAGE_ID);
  assert.ok(s.calls().includes('--user restart ai-usage-dashboard.service'));
});

test('a webhook Discord rejects stops the install with exit 69', async () => {
  const s = sandbox();
  discord.reply({ status: 401, body: { message: 'Invalid Webhook Token', code: 50027 } });
  const r = await run(['--non-interactive', '--yes'], s.env({ DISCORD_WEBHOOK_URL: WEBHOOK_URL }));
  assert.equal(r.code, 69, r.out);
  assert.equal(existsSync(s.envFile), false);
});

test('a malformed webhook URL exits 78', async () => {
  const s = sandbox();
  const r = await run(['--non-interactive', '--yes'], s.env({ DISCORD_WEBHOOK_URL: 'https://example.com/hook' }));
  assert.equal(r.code, 78, r.out);
});

test('no webhook URL in non-interactive mode exits 78', async () => {
  const s = sandbox();
  const r = await run(['--non-interactive', '--yes'], s.env());
  assert.equal(r.code, 78, r.out);
  assert.match(r.out, /No webhook URL/);
});

test('providers that are not ready only warn', async () => {
  const s = sandbox();
  discord.reply({ status: 200, body: {} });
  const r = await run(['--non-interactive', '--no-service'], s.env({ DISCORD_WEBHOOK_URL: WEBHOOK_URL, FAKE_CODEX_MODE: 'not_logged_in' }));
  assert.match(r.out, /Codex 0\.179\.0: NOT_LOGGED_IN/);
  assert.match(r.out, /Some providers are not ready/);
});

test('without systemd user services it explains how to run by hand', async () => {
  const s = sandbox({ systemd: false });
  writeFileSync(s.envFile, `DISCORD_WEBHOOK_URL=${WEBHOOK_URL}\nDISCORD_MESSAGE_ID=${MESSAGE_ID}\n`, { mode: 0o600 });
  discord.reply({ status: 200, body: {} });
  const r = await run(['--non-interactive'], s.env());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /systemd user services are not available/);
});

test('an old Node.js is refused', async () => {
  const s = sandbox();
  const fakeNode = join(s.home, 'bin', 'node');
  writeFileSync(fakeNode, '#!/bin/sh\necho 18.0.0\n');
  chmodSync(fakeNode, 0o755);
  const r = await run(['--non-interactive'], s.env({ DISCORD_WEBHOOK_URL: WEBHOOK_URL }));
  assert.equal(r.code, 69, r.out);
  assert.match(r.out, /18\.0\.0 is too old/);
});

test('--uninstall removes the service and keeps .env unless confirmed', async () => {
  const s = sandbox();
  mkdirSync(dirname(s.unit), { recursive: true });
  writeFileSync(s.unit, '[Unit]\n');
  writeFileSync(s.envFile, `DISCORD_WEBHOOK_URL=${WEBHOOK_URL}\nDISCORD_MESSAGE_ID=${MESSAGE_ID}\n`, { mode: 0o600 });
  const before = discord.requests.length;
  const r = await run(['--uninstall', '--non-interactive'], s.env());
  assert.equal(r.code, 0, r.out);
  assert.equal(existsSync(s.unit), false);
  assert.equal(existsSync(s.envFile), true);
  assert.equal(discord.requests.length, before, 'the Discord message is kept');
  assert.ok(s.calls().includes('--user disable --now ai-usage-dashboard.service'));
});

test('--uninstall --yes also deletes the message and .env', async () => {
  const s = sandbox();
  writeFileSync(s.envFile, `DISCORD_WEBHOOK_URL=${WEBHOOK_URL}\nDISCORD_MESSAGE_ID=${MESSAGE_ID}\n`, { mode: 0o600 });
  discord.reply({ status: 204 });
  const r = await run(['--uninstall', '--non-interactive', '--yes'], s.env());
  assert.equal(r.code, 0, r.out);
  assert.equal(discord.requests.at(-1).method, 'DELETE');
  assert.equal(existsSync(s.envFile), false);
});
