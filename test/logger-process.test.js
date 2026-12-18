import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLogger } from '../src/logger.js';
import { childEnv, killGroup, runCommand } from '../src/process.js';
import { WEBHOOK_URL, WEBHOOK_TOKEN } from './helpers/fake-discord.js';

test('logger writes JSON lines, filters by level and redacts', () => {
  const lines = [];
  const log = createLogger({ level: 'info', write: l => lines.push(JSON.parse(l)), now: () => new Date(0) });
  log.debug('hidden');
  log.info(`posting to ${WEBHOOK_URL}`, { url: WEBHOOK_URL, nested: { list: [WEBHOOK_URL] }, error: new Error(`bad ${WEBHOOK_URL}`), n: 3 });
  log.warn('w');
  log.error('e');
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0], {
    time: '1970-01-01T00:00:00.000Z', level: 'info', msg: 'posting to [webhook-url]',
    url: '[webhook-url]', nested: { list: ['[webhook-url]'] }, error: { name: 'Error', message: 'bad [webhook-url]' }, n: 3,
  });
  assert.ok(!JSON.stringify(lines).includes(WEBHOOK_TOKEN));
  assert.deepEqual(lines.map(l => l.level), ['info', 'warn', 'error']);
});

test('logger caps deep objects and defaults to info on stderr', () => {
  const lines = [];
  const log = createLogger({ write: l => lines.push(JSON.parse(l)) });
  log.debug('no');
  log.info('deep', { a: { b: { c: { d: { e: { f: 1 } } } } } });
  assert.equal(lines.length, 1);
  assert.equal(lines[0].a.b.c.d.e, '[depth]');
  assert.equal(typeof createLogger().info, 'function');
});

test('childEnv removes DISCORD_ variables and disables colour', () => {
  assert.deepEqual(childEnv({ HOME: '/h', DISCORD_WEBHOOK_URL: WEBHOOK_URL }), { HOME: '/h', NO_COLOR: '1', TERM: 'dumb' });
});

test('runCommand captures output and exit codes', async () => {
  const r = await runCommand(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)'], { timeoutMs: 5000 });
  assert.deepEqual({ code: r.code, stdout: r.stdout, stderr: r.stderr, timedOut: r.timedOut }, { code: 3, stdout: 'out', stderr: 'err', timedOut: false });
});

test('runCommand stops a hung command and its children', async () => {
  const script = 'require("child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" }); setInterval(()=>{},1000)';
  const started = Date.now();
  const r = await runCommand(process.execPath, ['-e', script], { timeoutMs: 200 });
  assert.equal(r.timedOut, true);
  assert.equal(r.signal, 'SIGTERM');
  assert.ok(Date.now() - started < 3000);
});

test('runCommand escalates to SIGKILL when SIGTERM is ignored', async () => {
  const r = await runCommand(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(()=>{},1000)'], { timeoutMs: 200 });
  assert.equal(r.timedOut, true);
  assert.equal(r.signal, 'SIGKILL');
});

test('runCommand caps output at 1 MiB', async () => {
  const r = await runCommand(process.execPath, ['-e', 'process.stdout.write("x".repeat(3*1024*1024))'], { timeoutMs: 10_000 });
  assert.ok(r.stdout.length <= 1024 * 1024 + 65_536);
});

test('runCommand reports a missing binary and an abort signal', async () => {
  const r = await runCommand('/nonexistent/bin', [], { timeoutMs: 1000 });
  assert.equal(r.error.code, 'ENOENT');
  const ac = new AbortController();
  const p = runCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 10_000, signal: ac.signal });
  setTimeout(() => ac.abort(), 100);
  const aborted = await p;
  assert.equal(aborted.signal, 'SIGTERM');
  assert.equal(aborted.timedOut, false);
});

test('runCommand reports a spawn that throws', async () => {
  const r = await runCommand(process.execPath, ['-e', ''], { timeoutMs: 1000, cwd: 1 });
  assert.ok(r.error);
});

test('killGroup ignores children that already exited', () => {
  killGroup(null);
  killGroup({ exitCode: 0, signalCode: null });
  killGroup({ exitCode: null, signalCode: null, pid: 999_999_999, kill: () => { throw new Error('gone'); } });
});
