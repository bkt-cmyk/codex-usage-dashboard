/**
 * Error types and status codes shared by every module.
 *
 * A ProviderError never carries secrets: its message is shown on Discord and
 * written to the journal, so callers pass text through `redact()` first.
 */

/** Status codes a provider can report. Kept stable: they appear in logs. */
export const Status = Object.freeze({
  OK: 'ok',
  NOT_INSTALLED: 'not_installed',
  NOT_LOGGED_IN: 'not_logged_in',
  TIMEOUT: 'timeout',
  RATE_LIMITED: 'rate_limited',
  PARSE_FAILED: 'parse_failed',
  SCHEMA_CHANGED: 'schema_changed',
  UNAVAILABLE: 'unavailable',
  CLI_ERROR: 'cli_error',
});

export class ProviderError extends Error {
  /**
   * @param {string} status one of Status
   * @param {string} message short, human readable, already redacted
   * @param {object} [extra] e.g. { cliVersion, retryAt }
   */
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    Object.assign(this, extra);
  }
}

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

export class WebhookError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, fatal?: boolean, code?: number }} [extra]
   *   fatal = the webhook or message is gone or the token is wrong; retrying
   *   will not help and keeps adding to Discord's invalid request count.
   */
  constructor(message, extra = {}) {
    super(message);
    this.name = 'WebhookError';
    this.status = extra.status ?? null;
    this.fatal = Boolean(extra.fatal);
    this.code = extra.code ?? null;
  }
}

/** sysexits(3) codes used by the CLI. */
export const Exit = Object.freeze({
  OK: 0,
  FAILURE: 1,
  USAGE: 64,
  UNAVAILABLE: 69,
  SOFTWARE: 70,
  CONFIG: 78,
});
