/**
 * Configuration from the environment (12-Factor). An optional .env file is
 * loaded with Node's built-in loader; values already in the environment win.
 */
import { existsSync } from 'node:fs';
import { ConfigError } from './errors.js';

export const PROVIDER_NAMES = Object.freeze(['codex', 'claude']);

export const LIMITS = Object.freeze({
  intervalMin: 1,
  intervalMax: 60,
  intervalDefault: 5,
  timeoutMin: 5,
  timeoutMax: 300,
  timeoutDefault: 30,
});

const WEBHOOK_RE = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/(\d{17,20})\/([A-Za-z0-9_-]{30,100})\/?$/;
const SNOWFLAKE_RE = /^\d{17,20}$/;

/**
 * Load KEY=value pairs from a .env file into process.env without overriding
 * values that are already set. Uses process.loadEnvFile (Node >= 20.12).
 * @param {string} file
 * @returns {boolean} whether a file was loaded
 */
export function loadEnvFile(file) {
  if (!file || !existsSync(file)) return false;
  try {
    process.loadEnvFile(file);
  } catch (err) {
    throw new ConfigError(`Could not read ${file}: ${err.code ?? err.message}`);
  }
  return true;
}

/**
 * Parse and validate a Discord webhook URL.
 * @param {string} url
 * @returns {{ id: string, token: string, url: string }}
 */
export function parseWebhookUrl(url) {
  const m = WEBHOOK_RE.exec(String(url ?? '').trim());
  if (!m) throw new ConfigError('DISCORD_WEBHOOK_URL is not a valid Discord webhook URL (https://discord.com/api/webhooks/<id>/<token>).');
  return { id: m[1], token: m[2], url: `https://discord.com/api/webhooks/${m[1]}/${m[2]}` };
}

function intInRange(raw, name, { min, max, fallback }) {
  if (raw === undefined || raw === '') return fallback;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) throw new ConfigError(`${name} must be a whole number from ${min} to ${max} (got "${text}").`);
  const n = Number(text);
  if (n < min || n > max) throw new ConfigError(`${name} must be from ${min} to ${max} (got ${n}).`);
  return n;
}

/**
 * Build the runtime config.
 * @param {NodeJS.ProcessEnv} env
 * @param {{ requireWebhook?: boolean, requireMessage?: boolean }} [opts]
 */
export function readConfig(env = process.env, opts = {}) {
  const { requireWebhook = true, requireMessage = true } = opts;
  const rawUrl = env.DISCORD_WEBHOOK_URL?.trim();
  let webhook = null;
  if (rawUrl) webhook = parseWebhookUrl(rawUrl);
  else if (requireWebhook) throw new ConfigError('DISCORD_WEBHOOK_URL is required. Run ./install.sh or set it in .env.');

  const messageId = env.DISCORD_MESSAGE_ID?.trim() || null;
  if (messageId && !SNOWFLAKE_RE.test(messageId)) throw new ConfigError('DISCORD_MESSAGE_ID must be a Discord message ID (17 to 20 digits).');
  if (!messageId && requireMessage) throw new ConfigError('DISCORD_MESSAGE_ID is required. Run ./install.sh (or ./install.sh --repair) to create the dashboard message.');

  const threadId = env.DISCORD_THREAD_ID?.trim() || null;
  if (threadId && !SNOWFLAKE_RE.test(threadId)) throw new ConfigError('DISCORD_THREAD_ID must be a Discord channel ID (17 to 20 digits).');

  const providers = (env.PROVIDERS ?? PROVIDER_NAMES.join(','))
    .split(/[\s,]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
  if (providers.length === 0) throw new ConfigError(`PROVIDERS must list at least one of: ${PROVIDER_NAMES.join(', ')}.`);
  for (const p of providers) {
    if (!PROVIDER_NAMES.includes(p)) throw new ConfigError(`Unknown provider "${p}" in PROVIDERS. Use: ${PROVIDER_NAMES.join(', ')}.`);
  }

  return Object.freeze({
    webhook,
    messageId,
    threadId,
    providers: Object.freeze([...new Set(providers)]),
    intervalMinutes: intInRange(env.UPDATE_INTERVAL_MINUTES, 'UPDATE_INTERVAL_MINUTES', { min: LIMITS.intervalMin, max: LIMITS.intervalMax, fallback: LIMITS.intervalDefault }),
    timeoutSeconds: intInRange(env.CLI_TIMEOUT_SECONDS, 'CLI_TIMEOUT_SECONDS', { min: LIMITS.timeoutMin, max: LIMITS.timeoutMax, fallback: LIMITS.timeoutDefault }),
    codexBin: env.CODEX_BIN?.trim() || 'codex',
    claudeBin: env.CLAUDE_BIN?.trim() || 'claude',
    title: (env.DASHBOARD_TITLE?.trim() || 'AI Usage').slice(0, 80),
    logLevel: ['debug', 'info', 'warn', 'error'].includes(env.LOG_LEVEL) ? env.LOG_LEVEL : 'info',
  });
}
