#!/usr/bin/env node
/**
 * Command line entry point.
 *
 *   ai-usage-dashboard run              update the Discord message every N minutes (service mode)
 *   ai-usage-dashboard check [--json]   read usage once and print it; sends nothing
 *   ai-usage-dashboard preview          print the Discord payload; sends nothing
 *   ai-usage-dashboard verify-webhook   check that the webhook URL works (GET only)
 *   ai-usage-dashboard post             post a new dashboard message and print its ID
 *   ai-usage-dashboard update-once      read usage and edit the message once
 *   ai-usage-dashboard delete-message   delete the dashboard message
 */
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadEnvFile, readConfig } from './config.js';
import { Dashboard } from './dashboard.js';
import { ConfigError, Exit, WebhookError } from './errors.js';
import { createLogger } from './logger.js';
import { readClaudeUsage } from './providers/claude.js';
import { readCodexUsage } from './providers/codex.js';
import { renderPlaceholder } from './render.js';
import { VERSION } from './version.js';
import { WebhookClient } from './webhook.js';

const HELP = `AI usage dashboard ${VERSION}: Claude and Codex usage on Discord via webhook.

Usage: ai-usage-dashboard <command> [--config PATH] [--json]

Commands:
  run              Update the dashboard message every UPDATE_INTERVAL_MINUTES (default 5)
  check            Read usage once and print it. Sends nothing to Discord.
  preview          Print the Discord message payload as JSON. Sends nothing.
  verify-webhook   Check DISCORD_WEBHOOK_URL with a GET request. Sends no message.
  post             Post a new dashboard message and print its message ID.
  update-once      Read usage and edit DISCORD_MESSAGE_ID once.
  delete-message   Delete DISCORD_MESSAGE_ID from the channel.

Options:
  --config PATH  Load settings from PATH (default: ./.env if it exists)
  --json           Machine-readable output for check
  -h, --help       Show this help
  -v, --version    Show the version

Exit codes: 0 ok, 1 a provider failed (check), 64 usage, 69 Discord refused, 78 configuration.`;

/**
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, stdout?: (s: string) => void, stderr?: (s: string) => void,
 *   readers?: object, webhookFactory?: (cfg: object) => WebhookClient, onSignal?: (fn: () => void) => void }} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const out = io.stdout ?? (s => process.stdout.write(`${s}\n`));
  const err = io.stderr ?? (s => process.stderr.write(`${s}\n`));

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        // Not --env-file: Node itself reads --env-file even after the script name.
        config: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (e) {
    err(`${e.message}\n\n${HELP}`);
    return Exit.USAGE;
  }
  const { values, positionals } = parsed;
  if (values.help) { out(HELP); return Exit.OK; }
  if (values.version) { out(VERSION); return Exit.OK; }
  const command = positionals[0] ?? 'run';
  if (positionals.length > 1) { err(`Unexpected argument: ${positionals[1]}\n\n${HELP}`); return Exit.USAGE; }

  const known = ['run', 'check', 'preview', 'verify-webhook', 'post', 'update-once', 'delete-message'];
  if (!known.includes(command)) { err(`Unknown command: ${command}\n\n${HELP}`); return Exit.USAGE; }

  try {
    if (env === process.env) {
      if (values.config && !loadEnvFile(resolve(values.config))) throw new ConfigError(`Settings file not found: ${values.config}`);
      if (!values.config) loadEnvFile(resolve('.env'));
    }
    else if (values.config) throw new ConfigError('--config is not supported with an injected environment.');

    const needsWebhook = ['run', 'verify-webhook', 'post', 'update-once', 'delete-message'].includes(command);
    const needsMessage = ['run', 'update-once', 'delete-message'].includes(command);
    const config = readConfig(env, { requireWebhook: needsWebhook, requireMessage: needsMessage });
    const quiet = ['check', 'preview'].includes(command) && !env.LOG_LEVEL;
    const logger = createLogger({ level: quiet ? 'error' : config.logLevel, write: io.log });
    const timeoutMs = config.timeoutSeconds * 1000;
    const readers = io.readers ?? {
      codex: () => readCodexUsage({ bin: config.codexBin, timeoutMs, env }),
      claude: () => readClaudeUsage({ bin: config.claudeBin, timeoutMs, env }),
    };
    // Tests point the client at a local fake Discord. Only loopback http is accepted,
    // so this can never send the webhook token to another host.
    const testBase = /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(env.AI_USAGE_TEST_API_BASE ?? '') ? env.AI_USAGE_TEST_API_BASE : undefined;
    const webhook = config.webhook
      ? (io.webhookFactory ?? (c => new WebhookClient(c)))({ id: config.webhook.id, token: config.webhook.token, threadId: config.threadId, logger, baseUrl: testBase })
      : null;
    const dashboard = new Dashboard({ config, readers, webhook, logger });

    switch (command) {
      case 'check': {
        const results = await dashboard.readAll();
        if (values.json) out(JSON.stringify(results, null, 2));
        else for (const r of results) out(formatCheck(r));
        return results.every(r => r.ok) ? Exit.OK : Exit.FAILURE;
      }
      case 'preview': {
        await dashboard.readAll();
        out(JSON.stringify(dashboard.render(), null, 2));
        return Exit.OK;
      }
      case 'verify-webhook': {
        const info = await webhook.getWebhook();
        out(`Webhook OK${info?.name ? `: "${String(info.name).slice(0, 80)}"` : ''}${info?.channel_id ? ` in channel ${info.channel_id}` : ''}.`);
        return Exit.OK;
      }
      case 'post': {
        const message = await webhook.postMessage(renderPlaceholder({ title: config.title }));
        if (!message?.id) throw new WebhookError('Discord did not return the new message ID.');
        out(message.id);
        return Exit.OK;
      }
      case 'update-once': {
        await dashboard.round();
        return Exit.OK;
      }
      case 'delete-message': {
        await webhook.deleteMessage(config.messageId);
        out('Dashboard message deleted.');
        return Exit.OK;
      }
      default: {
        logger.info('starting', { version: VERSION, providers: config.providers, intervalMinutes: config.intervalMinutes });
        const onSignal = io.onSignal ?? (fn => { process.once('SIGTERM', fn); process.once('SIGINT', fn); });
        onSignal(() => { logger.info('stopping'); dashboard.stop(); });
        await dashboard.run();
        logger.info('stopped');
        return Exit.OK;
      }
    }
  } catch (e) {
    if (e instanceof ConfigError) { err(`Configuration error: ${e.message}`); return Exit.CONFIG; }
    if (e instanceof WebhookError) { err(`Discord error: ${e.message}`); return e.fatal ? Exit.UNAVAILABLE : Exit.FAILURE; }
    err(`Unexpected error: ${e?.message ?? e}`);
    return Exit.SOFTWARE;
  }
}

function pct(w) {
  if (!w) return 'n/a';
  const reset = w.resetsAt ? ` (resets ${new Date(w.resetsAt).toISOString()})` : w.resetText ? ` (resets ${w.resetText})` : '';
  return `${w.usedPercent}%${reset}`;
}

export function formatCheck(r) {
  const head = `${r.label}${r.cliVersion ? ` ${r.cliVersion}` : ''}: ${r.ok ? 'OK' : r.status.toUpperCase()}`;
  if (!r.ok) return `${head}\n  ${r.message}`;
  const lines = [head, `  session: ${pct(r.session)}`, `  weekly:  ${pct(r.weekly)}`];
  for (const s of r.scoped) lines.push(`  weekly (${s.label}): ${pct(s)}`);
  for (const n of r.notes) lines.push(`  note: ${n}`);
  if (r.plan) lines.splice(1, 0, `  plan: ${r.plan}`);
  return lines.join('\n');
}

/* c8 ignore start */
function invokedDirectly() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (invokedDirectly()) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
/* c8 ignore stop */
