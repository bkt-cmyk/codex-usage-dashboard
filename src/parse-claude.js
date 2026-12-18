/**
 * Parse the plan usage text that `claude -p "/usage"` prints.
 *
 * Claude Code has no machine-readable usage output yet, so this parser is
 * deliberately lenient. It looks for a "session" and a "week" label, then for
 * a percentage and a reset time on the same line or the next few lines. Known
 * shapes it accepts:
 *
 *   Current session: 8% used · resets Aug 25, 2:29pm (America/Los_Angeles)
 *   Current week (all models): 85% used · resets Aug 26, 8pm (America/Los_Angeles)
 *
 *   Current session
 *   ████▌                     9% used
 *   Resets 2:29pm (America/Los_Angeles)
 *
 * Anything it cannot read becomes a PARSE_FAILED error, which the dashboard
 * shows for Claude only.
 */
import { ProviderError, Status } from './errors.js';
import { sanitizeLine } from './redact.js';
import { isValidTimeZone, systemTimeZone, zonedParts, zonedTimeToUtc } from './time.js';

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY = 24 * 60 * 60 * 1000;

const SESSION_RE = /\b(current\s+session|5[-\s]?hours?|five[-\s]hours?)\b/i;
const WEEK_RE = /\b(current\s+week|weekly|7[-\s]?days?|seven[-\s]days?)\b/i;
const WEEK_ALL_RE = /all\s+models/i;
const WEEK_SCOPED_RE = /\(([^)]*\b(?:only|opus|sonnet|haiku|fable)\b[^)]*)\)/i;
const PERCENT_USED_RE = /(\d{1,3}(?:\.\d+)?)\s*%\s*used\b/i;
const PERCENT_LEFT_RE = /(\d{1,3}(?:\.\d+)?)\s*%\s*(?:left|remaining)\b/i;
const PERCENT_ANY_RE = /(\d{1,3}(?:\.\d+)?)\s*%/;
const RESET_RE = /\bresets?\b\s*(?:at|on)?\s*:?\s*(.+)$/i;
const RATE_LIMITED_RE = /rate[-\s]?limited\s+until\s+([^\n]+?)\s*(?:[.;]\s*)?$/im;
const LAST_KNOWN_RE = /last[-\s]known\s+usage/i;

/** Remove ANSI codes and box-drawing borders, keep the words. */
export function cleanLine(line) {
  // eslint-disable-next-line no-control-regex
  return line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/[│┃║╭╮╰╯─━┌┐└┘├┤]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Turn a reset phrase into an epoch (ms). Returns null when unsure.
 * Accepts "Aug 25, 2:29pm (America/Los_Angeles)", "8pm (Asia/Bangkok)",
 * "Dec 3 at 14:00", "3 Jan 09:00", "Mon 9:00", "in 2h 15m", "in 3 days".
 * @param {string} text
 * @param {{ now?: number, defaultTimeZone?: string }} [opts]
 */
export function parseResetTime(text, opts = {}) {
  if (!text) return null;
  const now = opts.now ?? Date.now();
  const src = String(text).trim();

  const rel = /\bin\s+(?:(\d+)\s*d(?:ays?)?\s*)?(?:(\d+)\s*h(?:ours?|rs?)?\s*)?(?:(\d+)\s*m(?:in(?:utes?|s)?)?)?\b/i.exec(src);
  if (rel && (rel[1] || rel[2] || rel[3])) {
    const ms = ((Number(rel[1] ?? 0) * 24 + Number(rel[2] ?? 0)) * 60 + Number(rel[3] ?? 0)) * 60 * 1000;
    return now + ms;
  }

  const tzMatch = /\(([^)]+)\)/.exec(src);
  let tz = opts.defaultTimeZone ?? systemTimeZone();
  if (tzMatch) {
    const cand = tzMatch[1].trim();
    if (!isValidTimeZone(cand)) return null;
    tz = cand;
  }
  const body = tzMatch ? src.replace(tzMatch[0], ' ') : src;

  let hour;
  let minute = 0;
  const t12 = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\b/i.exec(body);
  const t24 = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(body);
  if (t12) {
    hour = Number(t12[1]);
    minute = Number(t12[2] ?? 0);
    if (hour < 1 || hour > 12 || minute > 59) return null;
    const pm = t12[3].toLowerCase() === 'p';
    hour = (hour % 12) + (pm ? 12 : 0);
  } else if (t24) {
    hour = Number(t24[1]);
    minute = Number(t24[2]);
  } else if (/\bnoon\b/i.test(body)) {
    hour = 12;
  } else if (/\bmidnight\b/i.test(body)) {
    hour = 0;
  } else {
    return null;
  }

  const today = zonedParts(now, tz);
  const md = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?![:\d])\b/i.exec(body)
    ?? /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.exec(body);
  if (md) {
    const monthToken = /^\d/.test(md[1]) ? md[2] : md[1];
    const dayToken = /^\d/.test(md[1]) ? md[1] : md[2];
    const month = MONTHS.indexOf(monthToken.slice(0, 3).toLowerCase()) + 1;
    const day = Number(dayToken);
    if (day < 1 || day > 31) return null;
    const year = today.year;
    let ts = zonedTimeToUtc({ year, month, day, hour, minute }, tz);
    // Resets lie ahead; a date far in the past means the next year.
    if (ts < now - 2 * DAY) ts = zonedTimeToUtc({ year: year + 1, month, day, hour, minute }, tz);
    return ts;
  }

  // A weekday name ("Mon 9:00") means the next such day, today included if still ahead.
  const wd = /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?\b/i.exec(body);
  if (wd) {
    const want = WEEKDAYS.indexOf(wd[1].toLowerCase());
    for (let add = 0; add <= 7; add += 1) {
      const d = zonedParts(now + add * DAY, tz);
      const weekday = new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
      if (weekday !== want) continue;
      const ts = zonedTimeToUtc({ year: d.year, month: d.month, day: d.day, hour, minute }, tz);
      if (ts >= now - 60 * 1000) return ts;
    }
    return null;
  }

  let ts = zonedTimeToUtc({ year: today.year, month: today.month, day: today.day, hour, minute }, tz);
  if (ts < now - 60 * 1000) {
    const tomorrow = zonedParts(now + DAY, tz);
    ts = zonedTimeToUtc({ year: tomorrow.year, month: tomorrow.month, day: tomorrow.day, hour, minute }, tz);
  }
  return ts;
}

function readPercent(text) {
  let m = PERCENT_USED_RE.exec(text);
  if (m) return Number(m[1]);
  m = PERCENT_LEFT_RE.exec(text);
  if (m) return 100 - Number(m[1]);
  m = PERCENT_ANY_RE.exec(text);
  return m ? Number(m[1]) : null;
}

function readReset(text) {
  const m = RESET_RE.exec(text);
  if (!m) return null;
  return m[1].replace(/[·•|]+\s*$/, '').trim() || null;
}

function labelOf(line) {
  // Only the words before the number or the reset phrase can be a label,
  // so "resets in 5 hours" on a weekly line is not taken for a session.
  const cut = line.search(/\d{1,3}(?:\.\d+)?\s*%|\bresets?\b/i);
  const head = cut >= 0 ? line.slice(0, cut) : line;
  if (SESSION_RE.test(head)) return 'session';
  if (WEEK_RE.test(head)) {
    if (WEEK_ALL_RE.test(head)) return 'weekly';
    const scoped = WEEK_SCOPED_RE.exec(head);
    return scoped ? `weekly:${scoped[1].trim()}` : 'weekly';
  }
  return null;
}

/**
 * @param {string} text the `result` field of `claude -p "/usage" --output-format json`
 * @param {{ now?: number, defaultTimeZone?: string }} [opts]
 * @returns {{ session: object|null, weekly: object|null, scoped: object[], lastKnown: boolean, rateLimitedUntil: number|null, rateLimitedText: string|null }}
 */
export function parseClaudeUsage(text, opts = {}) {
  const raw = String(text ?? '');
  const lines = raw.split(/\r?\n/).map(cleanLine);
  const found = { session: null, weekly: null, scoped: [] };

  for (let i = 0; i < lines.length; i += 1) {
    const label = labelOf(lines[i]);
    if (!label) continue;
    let percent = null;
    let resetText = null;
    // Look at this line and up to three following lines, stopping at the next label.
    for (let j = i; j < Math.min(lines.length, i + 4); j += 1) {
      if (j > i && labelOf(lines[j])) break;
      const afterLabel = j === i ? lines[j].replace(SESSION_RE, ' ').replace(WEEK_RE, ' ') : lines[j];
      const resetPart = readReset(afterLabel);
      const percentPart = resetPart ? afterLabel.slice(0, afterLabel.search(/\bresets?\b/i)) : afterLabel;
      if (percent === null) percent = readPercent(percentPart);
      if (resetText === null && resetPart) resetText = resetPart;
    }
    if (percent === null || !Number.isFinite(percent) || percent < 0 || percent > 100) continue;
    const window = {
      usedPercent: Math.round(percent * 10) / 10,
      resetsAt: resetText ? parseResetTime(resetText, opts) : null,
      resetText: resetText ? sanitizeLine(resetText, 80) : null,
    };
    if (label === 'session' && !found.session) found.session = window;
    else if (label === 'weekly' && !found.weekly) found.weekly = window;
    else if (label.startsWith('weekly:') && found.scoped.length < 3) found.scoped.push({ label: sanitizeLine(label.slice(7), 40), ...window });
  }

  const rl = RATE_LIMITED_RE.exec(lines.join('\n'));
  const result = {
    ...found,
    lastKnown: LAST_KNOWN_RE.test(raw),
    rateLimitedText: rl ? sanitizeLine(rl[1], 60) : null,
    rateLimitedUntil: rl ? parseResetTime(rl[1], opts) : null,
  };

  if (!result.session && !result.weekly && result.scoped.length === 0) {
    if (result.rateLimitedText) {
      throw new ProviderError(Status.RATE_LIMITED, `Claude usage is rate limited until ${result.rateLimitedText}.`, { retryAt: result.rateLimitedUntil });
    }
    if (/estimated cost|total duration/i.test(raw)) {
      throw new ProviderError(Status.UNAVAILABLE, 'Claude printed no plan usage. Plan limits need a Pro, Max, Team or Enterprise login (not an API key).');
    }
    throw new ProviderError(Status.PARSE_FAILED, 'Could not find session or weekly usage in the /usage output. Its format may have changed.');
  }
  return result;
}
