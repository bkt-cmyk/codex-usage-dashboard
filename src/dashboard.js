/**
 * The update loop: read every provider, render, edit the Discord message.
 *
 * - One round at a time. A slow round delays the next one; rounds never overlap.
 * - The last good reading of each provider is kept in memory only, so a
 *   failed read can still show the previous numbers, marked as stale.
 * - A fatal webhook error (deleted webhook or message, bad token) stops the
 *   loop, because retrying would only add invalid requests.
 */
import { WebhookError } from './errors.js';
import { errorResult } from './providers/result.js';
import { renderDashboard } from './render.js';

export class Dashboard {
  /**
   * @param {{
   *   config: { providers: readonly string[], intervalMinutes: number, title: string, messageId: string|null },
   *   readers: Record<string, () => Promise<import('./providers/result.js').ProviderResult>>,
   *   webhook: import('./webhook.js').WebhookClient | null,
   *   logger: ReturnType<import('./logger.js').createLogger>,
   *   now?: () => number,
   * }} deps
   */
  constructor(deps) {
    this.config = deps.config;
    this.readers = deps.readers;
    this.webhook = deps.webhook;
    this.logger = deps.logger;
    this.now = deps.now ?? Date.now;
    /** @type {Map<string, { current: object, lastGood: object|null, failures: number }>} */
    this.state = new Map();
    this.stopped = false;
    this.wake = null;
    this.rounds = 0;
  }

  /** Read every enabled provider in parallel. Never throws. */
  async readAll() {
    const names = this.config.providers;
    const results = await Promise.all(names.map(async name => {
      try {
        return await this.readers[name]();
      } catch (err) {
        return errorResult(name, err, { fetchedAt: this.now() });
      }
    }));
    for (const result of results) {
      const prev = this.state.get(result.provider) ?? { current: null, lastGood: null, failures: 0 };
      const failures = result.ok ? 0 : prev.failures + 1;
      if (!result.ok && (prev.current?.ok !== false || prev.current?.status !== result.status)) {
        this.logger.warn('provider read failed', { provider: result.provider, status: result.status, message: result.message, cliVersion: result.cliVersion });
      } else if (result.ok && prev.current && !prev.current.ok) {
        this.logger.info('provider recovered', { provider: result.provider, after: prev.failures });
      }
      this.state.set(result.provider, { current: result, lastGood: result.ok ? result : prev.lastGood, failures });
    }
    return results;
  }

  entries() {
    return this.config.providers.map(name => this.state.get(name)).filter(Boolean);
  }

  render() {
    return renderDashboard(this.entries(), { title: this.config.title, intervalMinutes: this.config.intervalMinutes, now: this.now() });
  }

  /** One full round. Returns false when the loop must stop. */
  async round() {
    this.rounds += 1;
    const started = this.now();
    const results = await this.readAll();
    const payload = this.render();
    try {
      await this.webhook.editMessage(this.config.messageId, payload);
    } catch (err) {
      if (err instanceof WebhookError && err.fatal) {
        this.logger.error('discord update stopped', { error: err, status: err.status, code: err.code });
        throw err;
      }
      this.logger.warn('discord update failed; will retry next round', { error: err });
      return;
    }
    this.logger.info('dashboard updated', {
      round: this.rounds,
      ms: this.now() - started,
      providers: Object.fromEntries(results.map(r => [r.provider, r.status])),
    });
  }

  /**
   * Run rounds until stop() is called or a fatal webhook error happens.
   * @param {{ sleep?: (ms: number) => Promise<void> }} [opts]
   */
  async run(opts = {}) {
    const intervalMs = this.config.intervalMinutes * 60_000;
    const sleep = opts.sleep ?? (ms => new Promise(resolve => {
      const t = setTimeout(resolve, ms);
      this.wake = () => { clearTimeout(t); resolve(); };
    }));
    let next = this.now();
    while (!this.stopped) {
      await this.round();
      if (this.stopped) break;
      next += intervalMs;
      const now = this.now();
      if (next < now) {
        this.logger.warn('round took longer than the interval; starting the next one now', { behindMs: now - next });
        next = now;
      }
      await sleep(next - now);
    }
  }

  stop() {
    this.stopped = true;
    this.wake?.();
  }
}
