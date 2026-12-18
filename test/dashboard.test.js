import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Dashboard } from '../src/dashboard.js';
import { ProviderError, Status, WebhookError } from '../src/errors.js';
import { errorResult, okResult } from '../src/providers/result.js';
import { MESSAGE_ID } from './helpers/fake-discord.js';
import { memoryLogger } from './helpers/util.js';

const config = { providers: ['codex', 'claude'], intervalMinutes: 5, title: 'AI Usage', messageId: MESSAGE_ID };
const good = (p, used) => okResult(p, { session: { usedPercent: used, resetsAt: null, resetText: null }, weekly: null, fetchedAt: 1 });
const bad = (p, status = Status.TIMEOUT) => errorResult(p, new ProviderError(status, `${p} broke`), { fetchedAt: 2 });

function fakeWebhook(behaviour = []) {
  const edits = [];
  return {
    edits,
    async editMessage(id, payload) {
      edits.push({ id, payload });
      const next = behaviour.shift();
      if (next) throw next;
      return { id };
    },
  };
}

test('readAll runs providers in parallel and never throws', async () => {
  let running = 0;
  let peak = 0;
  const slow = (r) => async () => { running += 1; peak = Math.max(peak, running); await new Promise(res => setTimeout(res, 20)); running -= 1; return r; };
  const d = new Dashboard({ config, logger: memoryLogger(), webhook: null, readers: { codex: slow(good('codex', 1)), claude: slow(good('claude', 2)) } });
  await d.readAll();
  assert.equal(peak, 2, 'both CLIs are read at the same time');

  const d2 = new Dashboard({ config, logger: memoryLogger(), webhook: null, readers: { codex: async () => good('codex', 1), claude: async () => { throw new Error('kaboom'); } } });
  const results = await d2.readAll();
  assert.equal(results[0].ok, true);
  assert.equal(results[1].ok, false);
  assert.equal(results[1].status, Status.CLI_ERROR);
  assert.match(results[1].message, /kaboom/);
});

test('readAll keeps the last good reading in memory and logs changes once', async () => {
  const logger = memoryLogger();
  const queue = { codex: [good('codex', 10), bad('codex'), bad('codex'), good('codex', 30)] };
  const d = new Dashboard({ config: { ...config, providers: ['codex'] }, logger, webhook: null, readers: { codex: async () => queue.codex.shift() } });
  await d.readAll();
  assert.equal(d.state.get('codex').lastGood.session.usedPercent, 10);
  await d.readAll();
  await d.readAll();
  const s = d.state.get('codex');
  assert.equal(s.current.ok, false);
  assert.equal(s.lastGood.session.usedPercent, 10);
  assert.equal(s.failures, 2);
  assert.equal(logger.lines.filter(l => l.msg === 'provider read failed').length, 1, 'same failure is logged once');
  await d.readAll();
  assert.equal(d.state.get('codex').failures, 0);
  assert.deepEqual(logger.lines.at(-1), { level: 'info', msg: 'provider recovered', provider: 'codex', after: 2 });
});

test('a new kind of failure is logged again', async () => {
  const logger = memoryLogger();
  const queue = [bad('codex', Status.TIMEOUT), bad('codex', Status.NOT_LOGGED_IN)];
  const d = new Dashboard({ config: { ...config, providers: ['codex'] }, logger, webhook: null, readers: { codex: async () => queue.shift() } });
  await d.readAll();
  await d.readAll();
  assert.equal(logger.lines.filter(l => l.msg === 'provider read failed').length, 2);
});

test('round edits the configured message with the rendered payload', async () => {
  const webhook = fakeWebhook();
  const logger = memoryLogger();
  const d = new Dashboard({ config, logger, webhook, readers: { codex: async () => good('codex', 50), claude: async () => bad('claude') }, now: () => 1_000 });
  await d.round();
  assert.equal(webhook.edits.length, 1);
  assert.equal(webhook.edits[0].id, MESSAGE_ID);
  assert.equal(webhook.edits[0].payload.components[0].type, 17);
  const done = logger.lines.find(l => l.msg === 'dashboard updated');
  assert.deepEqual(done.providers, { codex: 'ok', claude: 'timeout' });
});

test('round survives a temporary Discord error and stops on a fatal one', async () => {
  const webhook = fakeWebhook([new WebhookError('HTTP 500', { status: 500 }), null, new WebhookError('gone', { status: 404, fatal: true, code: 10008 })]);
  const logger = memoryLogger();
  const d = new Dashboard({ config, logger, webhook, readers: { codex: async () => good('codex', 1), claude: async () => good('claude', 1) } });
  await d.round();
  assert.equal(logger.lines.at(-1).msg, 'discord update failed; will retry next round');
  await d.round();
  await assert.rejects(d.round(), err => err.fatal);
  assert.equal(logger.lines.at(-1).msg, 'discord update stopped');
});

test('run repeats on the interval without overlap and stops cleanly', async () => {
  let clock = 0;
  const sleeps = [];
  const webhook = fakeWebhook();
  const d = new Dashboard({
    config: { ...config, intervalMinutes: 5 },
    logger: memoryLogger(),
    webhook,
    readers: { codex: async () => { clock += 10_000; return good('codex', 1); }, claude: async () => good('claude', 2) },
    now: () => clock,
  });
  await d.run({ sleep: async ms => { sleeps.push(ms); clock += ms; if (sleeps.length === 3) d.stop(); } });
  assert.equal(webhook.edits.length, 3);
  assert.deepEqual(sleeps, [290_000, 290_000, 290_000], 'next round starts 5 minutes after the last one started');
});

test('run catches up when a round is slower than the interval', async () => {
  let clock = 0;
  const sleeps = [];
  const logger = memoryLogger();
  const d = new Dashboard({
    config: { ...config, providers: ['codex'], intervalMinutes: 1 },
    logger,
    webhook: fakeWebhook(),
    readers: { codex: async () => { clock += 90_000; return good('codex', 1); } },
    now: () => clock,
  });
  await d.run({ sleep: async ms => { sleeps.push(ms); d.stop(); } });
  assert.deepEqual(sleeps, [0]);
  assert.ok(logger.lines.some(l => l.msg.startsWith('round took longer')));
});

test('stop wakes the default sleep at once', async () => {
  const d = new Dashboard({ config: { ...config, providers: ['codex'], intervalMinutes: 60 }, logger: memoryLogger(), webhook: fakeWebhook(), readers: { codex: async () => good('codex', 1) } });
  const started = Date.now();
  const running = d.run();
  await new Promise(res => setTimeout(res, 50));
  d.stop();
  await running;
  assert.ok(Date.now() - started < 2000);
});

test('run rejects on a fatal webhook error so the process can exit', async () => {
  const d = new Dashboard({ config: { ...config, providers: ['codex'] }, logger: memoryLogger(), webhook: fakeWebhook([new WebhookError('bad token', { status: 401, fatal: true })]), readers: { codex: async () => good('codex', 1) } });
  await assert.rejects(d.run({ sleep: async () => {} }), /bad token/);
});
