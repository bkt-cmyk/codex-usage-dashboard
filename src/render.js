/**
 * Build the Discord message (Components V2) from provider results.
 *
 * Discord limits for a Components V2 message: at most 40 components and
 * 4,000 characters of text in total. This layout uses one container with a
 * few text blocks, so it stays far below both.
 */
import { VERSION } from './version.js';

export const IS_COMPONENTS_V2 = 1 << 15;
export const MAX_TEXT = 4000;
const BAR_WIDTH = 15;

const COLORS = Object.freeze({ ok: 0x2ecc71, warn: 0xf1c40f, high: 0xe74c3c, error: 0x95a5a6 });

/** Escape Discord markdown in text that did not come from us. */
export function escapeMarkdown(text) {
  return String(text ?? '').replace(/([\\*_~`|>#[\]()-])/g, '\\$1').replace(/@/g, '@\u200b');
}

export function bar(used) {
  const n = Math.round((Math.max(0, Math.min(100, used)) * BAR_WIDTH) / 100);
  return '█'.repeat(n) + '░'.repeat(BAR_WIDTH - n);
}

export function level(used) {
  if (used >= 90) return 'high';
  if (used >= 70) return 'warn';
  return 'ok';
}

const DOT = { ok: '🟢', warn: '🟡', high: '🔴' };

const STATUS_TEXT = Object.freeze({
  not_installed: 'not installed',
  not_logged_in: 'not logged in',
  timeout: 'timed out',
  rate_limited: 'rate limited',
  parse_failed: 'output not understood',
  schema_changed: 'CLI output changed',
  unavailable: 'usage unavailable',
  cli_error: 'CLI error',
});

/**
 * Escape a status message but keep `inline code` spans (used for commands
 * like `codex login`) as code.
 * @param {string} text
 */
export function formatMessage(text) {
  return String(text ?? '').split(/(`[^`\n]{1,80}`)/).map((part, i) => (
    i % 2 === 1 ? part : escapeMarkdown(part)
  )).join('');
}

const ts = (ms, style) => `<t:${Math.floor(ms / 1000)}:${style}>`;

function formatPercent(n) {
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1)}%`;
}

function windowLines(name, w) {
  if (!w) return [`**${name}** · no data`];
  const head = `**${name}** ${DOT[level(w.usedPercent)]} \`${bar(w.usedPercent)}\` **${formatPercent(w.usedPercent)}** used`;
  let reset = '';
  if (w.resetsAt) reset = `-# Resets ${ts(w.resetsAt, 'R')} · ${ts(w.resetsAt, 'f')}`;
  else if (w.resetText) reset = `-# Resets ${escapeMarkdown(w.resetText)}`;
  return reset ? [head, reset] : [head];
}

/**
 * Text block for one provider.
 * @param {{ current: import('./providers/result.js').ProviderResult, lastGood: import('./providers/result.js').ProviderResult|null, failures: number }} entry
 */
export function providerBlock(entry) {
  const { current, lastGood } = entry;
  const shown = current.ok ? current : lastGood;
  const plan = shown?.plan ? ` · ${escapeMarkdown(shown.plan)}` : '';
  const lines = [];
  if (!current.ok && !shown) {
    lines.push(`### ❌ ${current.label}`);
    lines.push(formatMessage(current.message ?? 'Unavailable.'));
  } else {
    const stale = !current.ok;
    lines.push(`### ${stale ? '⚠️' : '✅'} ${shown.label}${plan}`);
    lines.push(...windowLines('Session (5h)', shown.session));
    lines.push(...windowLines('Weekly', shown.weekly));
    for (const s of shown.scoped ?? []) lines.push(...windowLines(`Weekly · ${escapeMarkdown(s.label)}`, s));
    for (const note of shown.notes ?? []) lines.push(`-# ${escapeMarkdown(note)}`);
    if (stale) lines.push(`-# ⚠️ ${formatMessage(current.message ?? 'Update failed.')} Showing values from ${ts(shown.fetchedAt, 'R')}.`);
  }
  const version = (current.cliVersion ?? shown?.cliVersion) ? ` ${current.cliVersion ?? shown.cliVersion}` : '';
  const code = current.ok ? '' : ` · ${STATUS_TEXT[current.status] ?? current.status}`;
  lines.push(`-# ${current.provider}${version}${code}`);
  return lines.join('\n');
}

function accentFor(entries) {
  let worst = 'ok';
  const rank = { ok: 0, warn: 1, high: 2, error: 3 };
  for (const { current, lastGood } of entries) {
    const shown = current.ok ? current : lastGood;
    if (!current.ok && !shown) { worst = 'error'; continue; }
    for (const w of [shown.session, shown.weekly]) {
      if (w && rank[level(w.usedPercent)] > rank[worst]) worst = level(w.usedPercent);
    }
  }
  return COLORS[worst];
}

/**
 * @param {Array<{ current: object, lastGood: object|null, failures: number }>} entries
 * @param {{ title?: string, intervalMinutes: number, now?: number }} opts
 */
export function renderDashboard(entries, opts) {
  const now = opts.now ?? Date.now();
  let children = [{ type: 10, content: `## 📊 ${escapeMarkdown(opts.title ?? 'AI Usage')}` }];
  for (const entry of entries) {
    children.push({ type: 14, divider: true, spacing: 1 });
    children.push({ type: 10, content: providerBlock(entry) });
  }
  const every = opts.intervalMinutes === 1 ? 'every minute' : `every ${opts.intervalMinutes} minutes`;
  const footer = { type: 10, content: `-# Updated ${ts(now, 'R')} · ${every} · v${VERSION}` };

  // Hard cap on text (Discord allows 4000 characters per message), in case a
  // CLI prints something unexpectedly long. The footer always fits.
  let budget = MAX_TEXT - footer.content.length;
  const kept = [];
  for (const c of children) {
    if (c.type === 10) {
      if (budget < 2) break;
      if (c.content.length > budget) c.content = `${c.content.slice(0, budget - 1)}…`;
      budget -= c.content.length;
    }
    kept.push(c);
  }
  if (kept.at(-1)?.type !== 14) kept.push({ type: 14, divider: true, spacing: 1 });
  kept.push(footer);
  children = kept;

  return {
    flags: IS_COMPONENTS_V2,
    allowed_mentions: { parse: [] },
    components: [{ type: 17, accent_color: accentFor(entries), components: children }],
  };
}

/** A placeholder message for the first post, before any data is read. */
export function renderPlaceholder(opts) {
  return {
    flags: IS_COMPONENTS_V2,
    allowed_mentions: { parse: [] },
    components: [{
      type: 17,
      accent_color: COLORS.error,
      components: [
        { type: 10, content: `## 📊 ${escapeMarkdown(opts.title ?? 'AI Usage')}` },
        { type: 10, content: 'Waiting for the first update…' },
      ],
    }],
  };
}

