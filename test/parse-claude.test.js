import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ProviderError, Status } from '../src/errors.js';
import { cleanLine, parseClaudeUsage, parseResetTime } from '../src/parse-claude.js';

const fixture = name => readFileSync(new URL(`./fixtures/claude/${name}`, import.meta.url), 'utf8');
// Fixed "now": 2026-08-25 10:00 in Los Angeles (17:00 UTC).
const NOW = Date.UTC(2026, 7, 25, 17, 0);
const opts = { now: NOW, defaultTimeZone: 'UTC' };

test('cleanLine strips ANSI codes and box borders', () => {
  assert.equal(cleanLine('\u001b[1m│ Current session │\u001b[0m'), 'Current session');
});

test('parseResetTime: month, day, 12-hour time and zone', () => {
  assert.equal(parseResetTime('Aug 25, 2:29pm (America/Los_Angeles)', opts), Date.UTC(2026, 7, 25, 21, 29));
  assert.equal(parseResetTime('Aug 26, 8pm (America/Los_Angeles)', opts), Date.UTC(2026, 7, 27, 3, 0));
  assert.equal(parseResetTime('Aug 26, 7:59 p.m. (America/Los_Angeles)', opts), Date.UTC(2026, 7, 27, 2, 59));
  assert.equal(parseResetTime('26 August 12am (UTC)', opts), Date.UTC(2026, 7, 26, 0, 0));
  assert.equal(parseResetTime('Aug 26 at 14:00 (UTC)', opts), Date.UTC(2026, 7, 26, 14, 0));
});

test('parseResetTime: time only means today, or tomorrow if already past', () => {
  assert.equal(parseResetTime('8pm (UTC)', opts), Date.UTC(2026, 7, 25, 20, 0));
  assert.equal(parseResetTime('9am (UTC)', opts), Date.UTC(2026, 7, 26, 9, 0));
  assert.equal(parseResetTime('noon (UTC)', opts), Date.UTC(2026, 7, 26, 12, 0));
  assert.equal(parseResetTime('midnight (UTC)', opts), Date.UTC(2026, 7, 26, 0, 0));
  assert.equal(parseResetTime('17:45', opts), Date.UTC(2026, 7, 25, 17, 45));
});

test('parseResetTime: a date long past rolls into next year', () => {
  assert.equal(parseResetTime('Jan 2, 11pm (UTC)', opts), Date.UTC(2027, 0, 2, 23, 0));
  // Within two days in the past stays this year (a stale reading, not next year).
  assert.equal(parseResetTime('Aug 24, 11pm (UTC)', opts), Date.UTC(2026, 7, 24, 23, 0));
});

test('parseResetTime: relative phrases', () => {
  assert.equal(parseResetTime('in 2h 15m', opts), NOW + (2 * 60 + 15) * 60_000);
  assert.equal(parseResetTime('in 3 days', opts), NOW + 3 * 86_400_000);
  assert.equal(parseResetTime('in 45 minutes', opts), NOW + 45 * 60_000);
  assert.equal(parseResetTime('in 1d 2h', opts), NOW + 26 * 3_600_000);
});

test('parseResetTime: weekday names', () => {
  // NOW is Tuesday 17:00 UTC.
  assert.equal(parseResetTime('Tue 6pm (UTC)', opts), Date.UTC(2026, 7, 25, 18, 0));
  assert.equal(parseResetTime('Tuesday 9am (UTC)', opts), Date.UTC(2026, 8, 1, 9, 0));
  assert.equal(parseResetTime('Wed 09:00 (UTC)', opts), Date.UTC(2026, 7, 26, 9, 0));
  assert.equal(parseResetTime('3 Jan 09:00 (UTC)', opts), Date.UTC(2027, 0, 3, 9, 0));
});

test('parseResetTime: returns null when unsure', () => {
  for (const text of ['', null, 'soon', 'tomorrow', '13pm (UTC)', '2:29pm (Mars/Base)', 'Aug 40, 2pm (UTC)', '0am']) {
    assert.equal(parseResetTime(text, opts), null, String(text));
  }
});

test('parseClaudeUsage: inline format', () => {
  const r = parseClaudeUsage(fixture('inline-la.txt'), opts);
  assert.deepEqual(r.session, { usedPercent: 8, resetsAt: Date.UTC(2026, 7, 25, 21, 29), resetText: 'Aug 25, 2:29pm (America/Los_Angeles)' });
  assert.deepEqual(r.weekly, { usedPercent: 85, resetsAt: Date.UTC(2026, 7, 27, 3, 0), resetText: 'Aug 26, 8pm (America/Los_Angeles)' });
  assert.deepEqual(r.scoped, []);
  assert.equal(r.lastKnown, false);
  assert.equal(r.rateLimitedText, null);
});

test('parseClaudeUsage: boxed TUI layout across lines, with a model-scoped week', () => {
  const r = parseClaudeUsage(fixture('tui-boxed.txt'), opts);
  assert.equal(r.session.usedPercent, 9);
  assert.equal(r.session.resetsAt, Date.UTC(2026, 7, 25, 21, 29));
  assert.equal(r.weekly.usedPercent, 62);
  assert.equal(r.weekly.resetsAt, Date.UTC(2026, 7, 27, 2, 59));
  assert.equal(r.scoped.length, 1);
  assert.equal(r.scoped[0].label, 'Sonnet only');
  assert.equal(r.scoped[0].usedPercent, 3);
});

test('parseClaudeUsage: last-known note and relative reset', () => {
  const r = parseClaudeUsage(fixture('last-known.txt'), opts);
  assert.equal(r.lastKnown, true);
  assert.equal(r.session.usedPercent, 40);
  assert.equal(r.session.resetsAt, NOW + 135 * 60_000);
  assert.equal(r.weekly.usedPercent, 70);
  // NOW is Tue Aug 25 2026, so "Mon 9:00" Bangkok is Mon Aug 31 09:00 +07:00.
  assert.equal(r.weekly.resetsAt, Date.UTC(2026, 7, 31, 2, 0));
  assert.equal(r.weekly.resetText, 'Mon 9:00 (Asia/Bangkok)');
});

test('parseClaudeUsage: "left" percentages and 24-hour times', () => {
  const r = parseClaudeUsage(fixture('left-24h.txt'), opts);
  assert.equal(r.session.usedPercent, 25);
  assert.equal(r.session.resetsAt, Date.UTC(2026, 7, 25, 16, 45) + 86_400_000);
  assert.equal(r.weekly.usedPercent, 87.5);
  assert.equal(r.weekly.resetsAt, Date.UTC(2027, 0, 3, 9, 0));
});

test('parseClaudeUsage: keeps numbers and notes a rate limit', () => {
  const r = parseClaudeUsage(fixture('rate-limited.txt'), opts);
  assert.equal(r.session.usedPercent, 55);
  assert.equal(r.rateLimitedText, '3:14am (UTC)');
  assert.equal(r.rateLimitedUntil, Date.UTC(2026, 7, 26, 3, 14));
});

test('parseClaudeUsage: one window is enough', () => {
  const r = parseClaudeUsage(fixture('session-only.txt'), opts);
  assert.equal(r.session.usedPercent, 100);
  assert.equal(r.weekly, null);
});

test('parseClaudeUsage: a weekly line mentioning hours is not a session', () => {
  const r = parseClaudeUsage('Current week (all models): 30% used · resets in 5 hours', opts);
  assert.equal(r.session, null);
  assert.equal(r.weekly.usedPercent, 30);
});

test('parseClaudeUsage: ignores impossible percentages', () => {
  const r = parseClaudeUsage('Current session: 250% used\nCurrent week: 10% used', opts);
  assert.equal(r.session, null);
  assert.equal(r.weekly.usedPercent, 10);
});

test('parseClaudeUsage: caps model-scoped weeks at three, and they count as data', () => {
  const text = ['Opus', 'Sonnet', 'Haiku', 'Fable'].map((m, i) => `Current week (${m} only): ${i}% used`).join('\n');
  const r = parseClaudeUsage(text, opts);
  assert.equal(r.scoped.length, 3);
  assert.deepEqual(r.scoped.map(s => s.label), ['Opus only', 'Sonnet only', 'Haiku only']);
});

test('parseClaudeUsage: errors by cause', () => {
  const cases = [
    ['Usage data is rate limited until 3:14am', Status.RATE_LIMITED],
    ['Estimated cost: $0.0000\nTotal duration (API): 0s', Status.UNAVAILABLE],
    ['nothing useful here', Status.PARSE_FAILED],
    ['', Status.PARSE_FAILED],
  ];
  for (const [text, status] of cases) {
    assert.throws(() => parseClaudeUsage(text, opts), err => err instanceof ProviderError && err.status === status, text);
  }
  try {
    parseClaudeUsage('rate limited until 3:14am (UTC)', opts);
  } catch (err) {
    assert.equal(err.retryAt, Date.UTC(2026, 7, 26, 3, 14));
  }
});
