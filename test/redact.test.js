import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redact, sanitizeLine } from '../src/redact.js';
import { WEBHOOK_URL, WEBHOOK_TOKEN } from './helpers/fake-discord.js';

test('redact removes webhook URLs on every Discord host', () => {
  for (const host of ['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com']) {
    const text = `failed: https://${host}/api/v10/webhooks/123/${WEBHOOK_TOKEN}?wait=true`;
    const out = redact(text);
    assert.equal(out, 'failed: [webhook-url]');
  }
  assert.ok(!redact(`x ${WEBHOOK_URL} y`).includes(WEBHOOK_TOKEN));
});

test('redact removes tokens, keys, JWTs, secrets and emails', () => {
  const cases = [
    ['Authorization: Bearer abcdefghijklmnop', 'Authorization: Bearer [redacted]'],
    ['key sk-ant-api03-abcdefghijklmnopqrstuv end', 'key [redacted-key] end'],
    ['key sk-proj-ABCDEFGHIJKLMNOPQRST', 'key [redacted-key]'],
    ['jwt eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeKK', 'jwt [redacted-jwt]'],
    ['access_token=abc123def', 'access_token=[redacted]'],
    ['{"password": "hunter2"}', '{"password": "[redacted]"}'],
    ['signed in as person@example.com', 'signed in as [email]'],
    [`opaque ${'a'.repeat(45)}`, 'opaque [redacted]'],
  ];
  for (const [input, expected] of cases) assert.equal(redact(input), expected, input);
});

test('redact keeps ordinary text and handles non-strings', () => {
  assert.equal(redact('Current session: 8% used'), 'Current session: 8% used');
  assert.equal(redact(undefined), '');
  assert.equal(redact(42), '42');
});

test('sanitizeLine strips ANSI and control characters, collapses space and truncates', () => {
  assert.equal(sanitizeLine('\u001b[31mred\u001b[0m\ttext\n\nmore'), 'red text more');
  assert.equal(sanitizeLine('a\u0007b'), 'a b');
  const long = sanitizeLine('x '.repeat(200), 20);
  assert.equal(long.length, 20);
  assert.ok(long.endsWith('…'));
});
