import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { WebhookError } from '../src/errors.js';
import { USER_AGENT, WebhookClient } from '../src/webhook.js';
import { MESSAGE_ID, startFakeDiscord, WEBHOOK_ID, WEBHOOK_TOKEN } from './helpers/fake-discord.js';
import { memoryLogger } from './helpers/util.js';

let discord;
before(async () => { discord = await startFakeDiscord(); });
after(() => discord.close());

function client(extra = {}) {
  const sleeps = [];
  const logger = memoryLogger();
  const c = new WebhookClient({ id: WEBHOOK_ID, token: WEBHOOK_TOKEN, baseUrl: discord.base, sleep: async ms => { sleeps.push(ms); }, random: () => 0.5, logger, ...extra });
  return { c, sleeps, logger };
}
const last = () => discord.requests.at(-1);

test('postMessage posts with wait and with_components and returns the message', async () => {
  discord.reply({ status: 200, body: { id: MESSAGE_ID } });
  const { c } = client();
  const msg = await c.postMessage({ flags: 32768, components: [] });
  assert.equal(msg.id, MESSAGE_ID);
  const req = last();
  assert.equal(req.method, 'POST');
  assert.equal(req.path, `/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`);
  assert.deepEqual(req.query, { wait: 'true', with_components: 'true' });
  assert.equal(req.headers['user-agent'], USER_AGENT);
  assert.equal(req.headers['content-type'], 'application/json');
  assert.deepEqual(req.body, { flags: 32768, components: [] });
});

test('editMessage patches the message; thread_id is added when set', async () => {
  discord.reply({ status: 200, body: { id: MESSAGE_ID } });
  const { c } = client({ threadId: '555555555555555555' });
  await c.editMessage(MESSAGE_ID, { components: [] });
  assert.equal(last().method, 'PATCH');
  assert.equal(last().path, `/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}/messages/${MESSAGE_ID}`);
  assert.deepEqual(last().query, { with_components: 'true', thread_id: '555555555555555555' });
});

test('getWebhook, getMessage and deleteMessage', async () => {
  const { c } = client();
  discord.reply({ status: 200, body: { name: 'Usage', channel_id: '1' } });
  assert.deepEqual(await c.getWebhook(), { name: 'Usage', channel_id: '1' });
  assert.equal(last().method, 'GET');
  discord.reply({ status: 200, body: { id: MESSAGE_ID } });
  await c.getMessage(MESSAGE_ID);
  assert.equal(last().path.endsWith(`/messages/${MESSAGE_ID}`), true);
  discord.reply({ status: 204 });
  assert.equal(await c.deleteMessage(MESSAGE_ID), null);
  assert.equal(last().method, 'DELETE');
});

test('429 waits for retry_after from the body, then succeeds', async () => {
  discord.reply({ status: 429, body: { message: 'You are being rate limited.', retry_after: 1.5, global: false } }, { status: 200, body: { id: MESSAGE_ID } });
  const { c, sleeps, logger } = client();
  await c.editMessage(MESSAGE_ID, {});
  assert.deepEqual(sleeps, [1750]);
  assert.equal(logger.lines[0].msg, 'discord rate limited');
});

test('429 falls back to the Retry-After header and caps the wait', async () => {
  discord.reply({ status: 429, headers: { 'retry-after': '2' } }, { status: 429, body: { retry_after: 9999 } }, { status: 200, body: {} });
  const { c, sleeps } = client();
  await c.editMessage(MESSAGE_ID, {});
  assert.deepEqual(sleeps, [2250, 60_250]);
});

test('429 gives up after maxRetries', async () => {
  discord.reply(...Array.from({ length: 3 }, () => ({ status: 429, body: { retry_after: 0 } })));
  const { c } = client({ maxRetries: 2 });
  await assert.rejects(c.editMessage(MESSAGE_ID, {}), err => err instanceof WebhookError && err.status === 429 && !err.fatal);
});

test('5xx retries with exponential backoff, then gives up', async () => {
  discord.reply({ status: 502 }, { status: 503 }, { status: 500 }, { status: 500 });
  const { c, sleeps } = client();
  await assert.rejects(c.editMessage(MESSAGE_ID, {}), err => err instanceof WebhookError && err.status === 500 && !err.fatal && /HTTP 500/.test(err.message));
  assert.deepEqual(sleeps, [1000, 2000, 4000]);
});

test('network errors retry, then fail without leaking the token', async () => {
  discord.reply({ destroy: true }, { status: 200, body: {} });
  const { c, sleeps } = client();
  await c.editMessage(MESSAGE_ID, {});
  assert.equal(sleeps.length, 1);

  const dead = new WebhookClient({ id: WEBHOOK_ID, token: WEBHOOK_TOKEN, baseUrl: 'http://127.0.0.1:1', sleep: async () => {}, maxRetries: 1 });
  await assert.rejects(dead.getWebhook(), err => err instanceof WebhookError && !err.message.includes(WEBHOOK_TOKEN) && /ECONNREFUSED|failed/.test(err.message));
});

test('a request that hangs is cut off by the timeout', async () => {
  const fetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })));
  });
  const c = new WebhookClient({ id: WEBHOOK_ID, token: WEBHOOK_TOKEN, fetch, timeoutMs: 20, maxRetries: 0, sleep: async () => {} });
  await assert.rejects(c.getWebhook(), /timed out/);
});

test('401 and 403 are fatal and not retried', async () => {
  for (const status of [401, 403]) {
    discord.reply({ status, body: { message: 'Invalid Webhook Token', code: 50027 } });
    const { c, sleeps } = client();
    await assert.rejects(c.editMessage(MESSAGE_ID, {}), err => err.fatal && err.status === status && err.code === 50027 && /Invalid Webhook Token, code 50027/.test(err.message));
    assert.deepEqual(sleeps, []);
  }
});

test('404 says whether the message or the webhook is gone', async () => {
  discord.reply({ status: 404, body: { message: 'Unknown Message', code: 10008 } });
  const { c } = client();
  await assert.rejects(c.editMessage(MESSAGE_ID, {}), err => err.fatal && err.code === 10008 && /message was deleted.*--repair/.test(err.message));
  discord.reply({ status: 404, body: { message: 'Unknown Webhook', code: 10015 } });
  await assert.rejects(c.editMessage(MESSAGE_ID, {}), err => err.fatal && /webhook was deleted/.test(err.message));
});

test('other 4xx errors are reported but not fatal', async () => {
  discord.reply({ status: 400, body: { message: 'Invalid Form Body', code: 50035 } });
  const { c } = client();
  await assert.rejects(c.editMessage(MESSAGE_ID, {}), err => !err.fatal && err.status === 400 && /Invalid Form Body/.test(err.message));
  discord.reply({ status: 400, body: 'not json' });
  await assert.rejects(c.editMessage(MESSAGE_ID, {}), err => /HTTP 400\)/.test(err.message));
});
