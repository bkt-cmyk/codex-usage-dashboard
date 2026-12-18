/**
 * Discord webhook client (execute, edit, get). Uses global fetch.
 *
 * Rules it follows:
 * - 429: wait for retry_after / Retry-After (RFC 9110), then retry.
 * - 5xx and network errors: retry with exponential backoff and jitter.
 * - 401, 403, 404: fatal. The webhook or message is gone or the token is
 *   wrong; retrying only adds to Discord's invalid request count, which can
 *   get the IP banned.
 * - The webhook token is never put in an error message or a log line.
 */
import { WebhookError } from './errors.js';
import { sanitizeLine } from './redact.js';
import { VERSION } from './version.js';

export const API_BASE = 'https://discord.com/api/v10';
export const USER_AGENT = `DiscordBot (https://github.com/bkt-cmyk/codex-usage-dashboard, ${VERSION})`;

const sleepDefault = ms => new Promise(r => setTimeout(r, ms));

function describe(body) {
  if (!body || typeof body !== 'object') return '';
  const parts = [];
  if (body.message) parts.push(String(body.message));
  if (body.code) parts.push(`code ${body.code}`);
  return sanitizeLine(parts.join(', '), 160);
}

export class WebhookClient {
  /**
   * @param {{ id: string, token: string, threadId?: string|null, fetch?: typeof fetch, baseUrl?: string,
   *   maxRetries?: number, timeoutMs?: number, sleep?: (ms: number) => Promise<void>, logger?: object, random?: () => number }} opts
   */
  constructor(opts) {
    this.id = opts.id;
    this.token = opts.token;
    this.threadId = opts.threadId ?? null;
    this.fetch = opts.fetch ?? globalThis.fetch;
    this.baseUrl = (opts.baseUrl ?? API_BASE).replace(/\/$/, '');
    this.maxRetries = opts.maxRetries ?? 3;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.sleep = opts.sleep ?? sleepDefault;
    this.logger = opts.logger;
    this.random = opts.random ?? Math.random;
  }

  #url(path, query = {}) {
    const url = new URL(`${this.baseUrl}/webhooks/${this.id}/${this.token}${path}`);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    if (this.threadId) url.searchParams.set('thread_id', this.threadId);
    return url;
  }

  async #request(method, path, { query, body, what }) {
    let attempt = 0;
    for (;;) {
      attempt += 1;
      let res;
      try {
        res = await this.fetch(this.#url(path, query), {
          method,
          headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        const reason = err?.name === 'TimeoutError' ? 'timed out' : sanitizeLine(err?.cause?.code ?? err?.message ?? err, 80);
        if (attempt > this.maxRetries) throw new WebhookError(`Discord ${what} failed: ${reason}.`);
        await this.#backoff(attempt, `network: ${reason}`, what);
        continue;
      }

      let data = null;
      const text = await res.text();
      if (text) { try { data = JSON.parse(text); } catch { data = null; } }

      if (res.ok) return data;

      if (res.status === 429) {
        const seconds = Number(data?.retry_after ?? res.headers.get('retry-after'));
        const waitMs = Math.min(Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 5000, 60_000) + 250;
        if (attempt > this.maxRetries) throw new WebhookError(`Discord rate limited ${what}; gave up after ${attempt} tries.`, { status: 429 });
        this.logger?.warn('discord rate limited', { what, waitMs, global: Boolean(data?.global) });
        await this.sleep(waitMs);
        continue;
      }
      if (res.status >= 500) {
        if (attempt > this.maxRetries) throw new WebhookError(`Discord ${what} failed with HTTP ${res.status}.`, { status: res.status });
        await this.#backoff(attempt, `HTTP ${res.status}`, what);
        continue;
      }

      const detail = describe(data);
      if (res.status === 401 || res.status === 403) {
        throw new WebhookError(`Discord refused ${what} (HTTP ${res.status}${detail ? `: ${detail}` : ''}). The webhook token is wrong or the webhook lost access.`, { status: res.status, fatal: true, code: data?.code });
      }
      if (res.status === 404) {
        const target = data?.code === 10008 ? 'The dashboard message was deleted' : 'The webhook was deleted';
        throw new WebhookError(`${target} (HTTP 404${detail ? `: ${detail}` : ''}). Run ./install.sh --repair.`, { status: 404, fatal: true, code: data?.code });
      }
      throw new WebhookError(`Discord rejected ${what} (HTTP ${res.status}${detail ? `: ${detail}` : ''}).`, { status: res.status, code: data?.code });
    }
  }

  async #backoff(attempt, reason, what) {
    const ms = Math.min(1000 * 2 ** (attempt - 1), 15_000) * (0.75 + this.random() * 0.5);
    this.logger?.warn('discord request retry', { what, attempt, reason, waitMs: Math.round(ms) });
    await this.sleep(ms);
  }

  /** Webhook details; also proves the URL and token work. */
  getWebhook() {
    return this.#request('GET', '', { what: 'webhook check' });
  }

  /** Post a new message and return it (wait=true). */
  postMessage(payload) {
    return this.#request('POST', '', { query: { wait: 'true', with_components: 'true' }, body: payload, what: 'message post' });
  }

  editMessage(messageId, payload) {
    return this.#request('PATCH', `/messages/${messageId}`, { query: { with_components: 'true' }, body: payload, what: 'message edit' });
  }

  getMessage(messageId) {
    return this.#request('GET', `/messages/${messageId}`, { what: 'message check' });
  }

  deleteMessage(messageId) {
    return this.#request('DELETE', `/messages/${messageId}`, { what: 'message delete' });
  }
}
