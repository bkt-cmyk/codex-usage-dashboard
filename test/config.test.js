import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadEnvFile, parseWebhookUrl, readConfig, LIMITS } from '../src/config.js';
import { ConfigError } from '../src/errors.js';
import { WEBHOOK_ID, WEBHOOK_TOKEN, WEBHOOK_URL, MESSAGE_ID } from './helpers/fake-discord.js';

const base = { DISCORD_WEBHOOK_URL: WEBHOOK_URL, DISCORD_MESSAGE_ID: MESSAGE_ID };

test('parseWebhookUrl accepts every official URL shape', () => {
  for (const url of [
    WEBHOOK_URL,
    `https://discordapp.com/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`,
    `https://canary.discord.com/api/v10/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}/`,
    `https://ptb.discord.com/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`,
    `  ${WEBHOOK_URL}  `,
  ]) {
    assert.deepEqual(parseWebhookUrl(url), { id: WEBHOOK_ID, token: WEBHOOK_TOKEN, url: WEBHOOK_URL });
  }
});

test('parseWebhookUrl rejects look-alikes and never echoes the URL', () => {
  for (const url of [
    '',
    undefined,
    `http://discord.com/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`,
    `https://discord.com.evil.example/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`,
    `https://evil.example/discord.com/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`,
    `https://discord.com/api/webhooks/${WEBHOOK_ID}/short`,
    `https://discord.com/api/webhooks/abc/${WEBHOOK_TOKEN}`,
    `${WEBHOOK_URL}?wait=true`,
  ]) {
    assert.throws(() => parseWebhookUrl(url), err => err instanceof ConfigError && !err.message.includes(WEBHOOK_TOKEN), String(url));
  }
});

test('readConfig applies defaults', () => {
  const c = readConfig(base);
  assert.equal(c.webhook.id, WEBHOOK_ID);
  assert.equal(c.messageId, MESSAGE_ID);
  assert.equal(c.threadId, null);
  assert.deepEqual(c.providers, ['codex', 'claude']);
  assert.equal(c.intervalMinutes, LIMITS.intervalDefault);
  assert.equal(c.timeoutSeconds, LIMITS.timeoutDefault);
  assert.equal(c.codexBin, 'codex');
  assert.equal(c.claudeBin, 'claude');
  assert.equal(c.title, 'AI Usage');
  assert.equal(c.logLevel, 'info');
  assert.ok(Object.isFrozen(c));
});

test('readConfig reads every setting', () => {
  const c = readConfig({
    ...base,
    DISCORD_THREAD_ID: '111111111111111111',
    PROVIDERS: ' Claude, claude codex ',
    UPDATE_INTERVAL_MINUTES: '15',
    CLI_TIMEOUT_SECONDS: '60',
    CODEX_BIN: '/opt/codex',
    CLAUDE_BIN: '/opt/claude',
    DASHBOARD_TITLE: 'x'.repeat(100),
    LOG_LEVEL: 'debug',
  });
  assert.equal(c.threadId, '111111111111111111');
  assert.deepEqual(c.providers, ['claude', 'codex']);
  assert.equal(c.intervalMinutes, 15);
  assert.equal(c.timeoutSeconds, 60);
  assert.equal(c.codexBin, '/opt/codex');
  assert.equal(c.claudeBin, '/opt/claude');
  assert.equal(c.title.length, 80);
  assert.equal(c.logLevel, 'debug');
  assert.equal(readConfig({ ...base, LOG_LEVEL: 'loud' }).logLevel, 'info');
});

test('readConfig explains each bad value', () => {
  const bad = [
    [{}, /DISCORD_WEBHOOK_URL is required/],
    [{ DISCORD_WEBHOOK_URL: WEBHOOK_URL }, /DISCORD_MESSAGE_ID is required/],
    [{ ...base, DISCORD_MESSAGE_ID: '12' }, /DISCORD_MESSAGE_ID must be/],
    [{ ...base, DISCORD_THREAD_ID: 'abc' }, /DISCORD_THREAD_ID must be/],
    [{ ...base, PROVIDERS: ' , ' }, /at least one/],
    [{ ...base, PROVIDERS: 'codex,gemini' }, /Unknown provider "gemini"/],
    [{ ...base, UPDATE_INTERVAL_MINUTES: '0' }, /from 1 to 60/],
    [{ ...base, UPDATE_INTERVAL_MINUTES: '61' }, /from 1 to 60/],
    [{ ...base, UPDATE_INTERVAL_MINUTES: '2.5' }, /whole number/],
    [{ ...base, UPDATE_INTERVAL_MINUTES: 'five' }, /whole number/],
    [{ ...base, CLI_TIMEOUT_SECONDS: '4' }, /from 5 to 300/],
  ];
  for (const [env, re] of bad) assert.throws(() => readConfig(env), err => err instanceof ConfigError && re.test(err.message), JSON.stringify(env));
});

test('readConfig can skip the webhook and message for check and preview', () => {
  const c = readConfig({}, { requireWebhook: false, requireMessage: false });
  assert.equal(c.webhook, null);
  assert.equal(c.messageId, null);
});

test('loadEnvFile loads values without overriding the environment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfg-'));
  const file = join(dir, '.env');
  writeFileSync(file, 'UAD_TEST_A=from-file\nUAD_TEST_B=from-file\n');
  process.env.UAD_TEST_B = 'from-env';
  try {
    assert.equal(loadEnvFile(file), true);
    assert.equal(process.env.UAD_TEST_A, 'from-file');
    assert.equal(process.env.UAD_TEST_B, 'from-env');
  } finally {
    delete process.env.UAD_TEST_A;
    delete process.env.UAD_TEST_B;
  }
  assert.equal(loadEnvFile(join(dir, 'missing')), false);
  assert.equal(loadEnvFile(''), false);
});

test('loadEnvFile reports an unreadable file as a config error', { skip: process.getuid?.() === 0 && 'root can read any file' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfg-'));
  const file = join(dir, '.env');
  writeFileSync(file, 'A=1\n');
  chmodSync(file, 0o000);
  assert.throws(() => loadEnvFile(file), ConfigError);
});
