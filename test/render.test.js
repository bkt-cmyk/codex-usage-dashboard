import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorResult, okResult } from '../src/providers/result.js';
import { ProviderError, Status } from '../src/errors.js';
import { bar, escapeMarkdown, formatMessage, IS_COMPONENTS_V2, level, MAX_TEXT, providerBlock, renderDashboard, renderPlaceholder } from '../src/render.js';
import { VERSION } from '../src/version.js';

const NOW = Date.UTC(2026, 11, 18, 8, 0);
const win = (used, resetsAt = NOW + 3600_000) => ({ usedPercent: used, resetsAt, resetText: null });
const codexOk = okResult('codex', { plan: 'Pro', session: win(23.5), weekly: win(61), cliVersion: '0.179.0', fetchedAt: NOW - 60_000 });
const claudeOk = okResult('claude', { session: win(8), weekly: win(85), scoped: [{ label: 'Sonnet only', ...win(12) }], notes: ['Showing last-known usage from Claude Code.'], cliVersion: '2.1.352', fetchedAt: NOW });
const fail = (p, status, msg) => errorResult(p, new ProviderError(status, msg, { cliVersion: '1.2.3' }), { fetchedAt: NOW });
const entry = (current, lastGood = current.ok ? current : null) => ({ current, lastGood, failures: current.ok ? 0 : 1 });
const allText = payload => payload.components[0].components.filter(c => c.type === 10).map(c => c.content).join('\n');

test('bar and level', () => {
  assert.equal(bar(0), '░'.repeat(15));
  assert.equal(bar(100), '█'.repeat(15));
  assert.equal(bar(50), `${'█'.repeat(8)}${'░'.repeat(7)}`);
  assert.equal(bar(-5), '░'.repeat(15));
  assert.equal(bar(500), '█'.repeat(15));
  assert.equal(level(69.9), 'ok');
  assert.equal(level(70), 'warn');
  assert.equal(level(89.9), 'warn');
  assert.equal(level(90), 'high');
});

test('escapeMarkdown neutralises formatting and mentions', () => {
  assert.equal(escapeMarkdown('**bold** _x_ `c` @everyone #chan'), '\\*\\*bold\\*\\* \\_x\\_ \\`c\\` @\u200beveryone \\#chan');
  assert.equal(escapeMarkdown(null), '');
});

test('formatMessage keeps inline commands as code and escapes the rest', () => {
  assert.equal(formatMessage('Run `codex login` as *you*.'), 'Run `codex login` as \\*you\\*.');
  assert.equal(formatMessage('`unclosed *x*'), '\\`unclosed \\*x\\*');
});

test('renderDashboard: Components V2 container with both providers', () => {
  const p = renderDashboard([entry(codexOk), entry(claudeOk)], { title: 'AI Usage', intervalMinutes: 5, now: NOW });
  assert.equal(p.flags, IS_COMPONENTS_V2);
  assert.deepEqual(p.allowed_mentions, { parse: [] });
  assert.equal(p.components.length, 1);
  const box = p.components[0];
  assert.equal(box.type, 17);
  assert.equal(box.accent_color, 0xf1c40f, 'worst window is 85% -> yellow');
  assert.ok(box.components.length <= 40);
  const text = allText(p);
  assert.match(text, /^## 📊 AI Usage/);
  assert.match(text, /### ✅ Codex · Pro/);
  assert.match(text, /\*\*Session \(5h\)\*\* 🟢 `█+░+` \*\*23\.5%\*\* used/);
  assert.match(text, /\*\*Weekly\*\* 🟡 `[█░]+` \*\*85%\*\* used/);
  assert.match(text, /\*\*Weekly · Sonnet only\*\* 🟢/);
  assert.match(text, new RegExp(`-# Resets <t:${(NOW + 3600_000) / 1000}:R> · <t:${(NOW + 3600_000) / 1000}:f>`));
  assert.match(text, /-# Showing last\\-known usage from Claude Code\./);
  assert.match(text, new RegExp(`-# Updated <t:${NOW / 1000}:R> · every 5 minutes · v${VERSION.replace(/\./g, '\\.')}$`));
});

test('renderDashboard: accent colors', () => {
  const color = entries => renderDashboard(entries, { intervalMinutes: 5, now: NOW }).components[0].accent_color;
  assert.equal(color([entry(okResult('codex', { session: win(10), weekly: win(20) }))]), 0x2ecc71);
  assert.equal(color([entry(okResult('codex', { session: win(95), weekly: null }))]), 0xe74c3c);
  assert.equal(color([entry(fail('codex', Status.TIMEOUT, 'slow'))]), 0x95a5a6);
});

test('providerBlock: failure with no earlier data', () => {
  const text = providerBlock(entry(fail('claude', Status.NOT_LOGGED_IN, 'Claude Code is not logged in. Run `claude auth login` as the service user.')));
  assert.equal(text, '### ❌ Claude\nClaude Code is not logged in. Run `claude auth login` as the service user.\n-# claude 1.2.3 · not logged in');
});

test('providerBlock: failure after a good read shows the old numbers as stale', () => {
  const text = providerBlock({ current: fail('codex', Status.TIMEOUT, 'codex did not finish in time.'), lastGood: codexOk, failures: 2 });
  assert.match(text, /^### ⚠️ Codex · Pro/);
  assert.match(text, /\*\*23\.5%\*\*/);
  assert.match(text, new RegExp(`-# ⚠️ codex did not finish in time\\. Showing values from <t:${(NOW - 60_000) / 1000}:R>\\.`));
  assert.match(text, /-# codex 1\.2\.3 · timed out$/);
});

test('providerBlock: windows without data or with only reset text', () => {
  const r = okResult('claude', { session: null, weekly: { usedPercent: 3, resetsAt: null, resetText: 'Mon *soon*' } });
  const text = providerBlock(entry(r));
  assert.match(text, /\*\*Session \(5h\)\*\* · no data/);
  assert.match(text, /-# Resets Mon \\\*soon\\\*/);
  assert.match(text, /-# claude$/);
});

test('renderDashboard: one-minute wording and default title', () => {
  const text = allText(renderDashboard([entry(codexOk)], { intervalMinutes: 1, now: NOW }));
  assert.match(text, /## 📊 AI Usage/);
  assert.match(text, /every minute ·/);
});

test('renderDashboard: escapes a hostile title and caps total text', () => {
  const huge = okResult('claude', { session: win(1), notes: Array.from({ length: 80 }, () => 'n'.repeat(100)) });
  const p = renderDashboard([entry(huge)], { title: '@everyone **hi**', intervalMinutes: 5, now: NOW });
  const parts = p.components[0].components.filter(c => c.type === 10);
  assert.ok(parts[0].content.includes('@\u200beveryone'));
  const total = parts.reduce((n, c) => n + c.content.length, 0);
  assert.ok(total <= MAX_TEXT, `total ${total}`);
  assert.ok(parts.some(c => c.content.endsWith('…')));
});

test('renderPlaceholder', () => {
  const p = renderPlaceholder({ title: 'Team usage' });
  assert.equal(p.flags, IS_COMPONENTS_V2);
  assert.match(allText(p), /## 📊 Team usage\nWaiting for the first update…/);
  assert.match(allText(renderPlaceholder({})), /AI Usage/);
});
