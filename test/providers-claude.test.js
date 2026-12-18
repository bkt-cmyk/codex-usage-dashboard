import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Status } from '../src/errors.js';
import { readClaudeUsage, USAGE_ARGS } from '../src/providers/claude.js';
import { FAKE_CLAUDE } from './helpers/util.js';

const read = (mode, extra = {}, env = {}) => readClaudeUsage({ bin: FAKE_CLAUDE, timeoutMs: 5000, env: { ...process.env, FAKE_CLAUDE_MODE: mode, ...env }, ...extra });

test('claude: uses print mode without saving a session or loading MCP servers', () => {
  assert.deepEqual([...USAGE_ARGS], ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config']);
});

test('claude: reads session, weekly and model-scoped weekly', async () => {
  const r = await read('ok');
  assert.equal(r.ok, true, r.message);
  assert.equal(r.label, 'Claude');
  assert.equal(r.cliVersion, '2.1.352');
  assert.equal(r.session.usedPercent, 8);
  assert.equal(r.weekly.usedPercent, 85);
  assert.equal(r.scoped[0].label, 'Sonnet only');
  assert.ok(r.session.resetsAt > Date.now() - 60_000);
});

test('claude: tolerates other lines before the JSON', async () => {
  const r = await read('noisy');
  assert.equal(r.ok, true, r.message);
});

test('claude: adds notes for last-known and rate-limited output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-fx-'));
  const file = join(dir, 'usage.txt');
  writeFileSync(file, 'Showing last-known usage\nCurrent session: 5% used\nRate limited until 3:14am (UTC).');
  const r = await read('file', {}, { FAKE_CLAUDE_FILE: file });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.notes, ['Showing last-known usage from Claude Code.', 'Claude usage refresh is rate limited until 3:14am (UTC).']);
});

test('claude: every failure maps to a clear status', async () => {
  const cases = [
    ['not_logged_in', Status.NOT_LOGGED_IN, /claude auth login/],
    ['api_key', Status.UNAVAILABLE, /subscription/],
    ['error_login', Status.NOT_LOGGED_IN, /needs a login/],
    ['error_other', Status.CLI_ERROR, /Something failed/],
    ['no_json', Status.PARSE_FAILED, /no JSON/],
    ['no_json_fail', Status.CLI_ERROR, /boom/],
    ['no_result', Status.SCHEMA_CHANGED, /"result"/],
    ['cost_only', Status.UNAVAILABLE, /API key/],
    ['garbage', Status.PARSE_FAILED, /format may have changed/],
    ['rate_limited', Status.RATE_LIMITED, /3:14am/],
    ['crash', Status.CLI_ERROR, /Segmentation fault/],
  ];
  for (const [mode, status, re] of cases) {
    const r = await read(mode);
    assert.equal(r.ok, false, mode);
    assert.equal(r.status, status, `${mode}: ${r.message}`);
    assert.match(r.message, re, mode);
    assert.equal(r.cliVersion, '2.1.352', mode);
  }
});

test('claude: an unknown auth status output still tries /usage', async () => {
  const r = await read('auth_garbage');
  assert.equal(r.ok, true, r.message);
});

test('claude: a hung /usage times out', async () => {
  const r = await read('hang', { timeoutMs: 400 });
  assert.equal(r.status, Status.TIMEOUT);
  assert.match(r.message, /\/usage/);
});

test('claude: missing binary', async () => {
  const r = await readClaudeUsage({ bin: '/nonexistent/claude', timeoutMs: 2000 });
  assert.equal(r.status, Status.NOT_INSTALLED);
  assert.match(r.message, /CLAUDE_BIN/);
});

test('claude: non-executable binary', async () => {
  const r = await readClaudeUsage({ bin: new URL('../package.json', import.meta.url).pathname, timeoutMs: 2000 });
  assert.equal(r.status, Status.NOT_INSTALLED);
});

test('claude: runs in a temporary folder and removes it', async () => {
  // A private parent folder, because other test files read Claude at the same time.
  const parent = mkdtempSync(join(tmpdir(), 'claude-tmp-'));
  const r = await read('ok', { tmpDir: parent }, { FAKE_CLAUDE_CWD_FILE: '1' });
  assert.equal(r.ok, true, r.message);
  await read('crash', { tmpDir: parent });
  assert.deepEqual(readdirSync(parent), []);
});
