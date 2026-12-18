/**
 * Remove secrets from text before it is logged or shown on Discord.
 *
 * Covers Discord webhook URLs, bearer tokens, common API key shapes, JWTs and
 * long opaque strings. It is a safety net: modules should avoid putting
 * secrets in messages in the first place.
 */

const PATTERNS = [
  // Discord webhook URLs, any host variant, with or without the token part.
  [/https?:\/\/(?:[\w-]+\.)?(?:discord(?:app)?\.com)\/api(?:\/v\d+)?\/webhooks\/[^\s"'<>)]*/gi, '[webhook-url]'],
  // Authorization headers and bearer tokens.
  [/\b(bearer|authorization:?)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  // OpenAI and Anthropic style keys and tokens.
  [/\b(?:sk|rk|pk)-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, '[redacted-key]'],
  // JSON Web Tokens.
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted-jwt]'],
  // key=value or "key": "value" pairs whose key looks secret.
  [/((?:access|refresh|id)?_?token|secret|password|api[_-]?key)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1$2[redacted]'],
  // Email addresses: account identity is not needed anywhere.
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  // Any remaining long opaque run (40+ url-safe chars).
  [/[A-Za-z0-9_-]{40,}/g, '[redacted]'],
];

/**
 * @param {unknown} value
 * @returns {string}
 */
export function redact(value) {
  let text = typeof value === 'string' ? value : String(value ?? '');
  for (const [re, replacement] of PATTERNS) text = text.replace(re, replacement);
  return text;
}

/**
 * Collapse whitespace, strip control characters, redact, and cap the length.
 * Use for any text that came from a CLI and will be displayed.
 * @param {unknown} value
 * @param {number} [max]
 */
export function sanitizeLine(value, max = 160) {
  // eslint-disable-next-line no-control-regex
  const flat = redact(value).replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
