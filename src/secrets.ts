const TOKEN_PATTERNS: readonly RegExp[] = [
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{12,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
];

const QUERY_SECRET_RE = /([?&](?:key|api[_-]?key|token|access[_-]?token|secret)=)([^&#\s]+)/gi;

/** Scrub API keys, Bearer tokens, and secret query parameters from logs, summaries, and alerts. */
export function stripSecrets(input: unknown, extraSecrets?: readonly string[]): string {
  let text =
    typeof input === 'string'
      ? input
      : input instanceof Error
        ? input.message
        : input == null
          ? ''
          : String(input);
  if (!text) return '';
  if (extraSecrets?.length) {
    for (const secret of extraSecrets) {
      if (secret && secret.length >= 6) {
        text = text.replaceAll(secret, '[redacted]');
      }
    }
  }
  text = text.replace(QUERY_SECRET_RE, '$1[redacted]');
  for (const re of TOKEN_PATTERNS) {
    text = text.replace(re, (match) =>
      match.toLowerCase().startsWith('bearer ') ? 'Bearer [redacted]' : '[redacted]',
    );
  }
  return text;
}

export interface ParsedExternalKeyEntry {
  apiKey: string;
  label?: string;
}

/**
 * Safely parse multi-line pasted API keys:
 * - Preserves trailing `=` / `==` padding in base64 keys.
 * - Accepts an optional leading `Bearer ` prefix (including keys with internal `=`).
 * - Legacy `label=key` syntax is only parsed when `allowLabelPrefix` is explicitly enabled.
 */
export function parseExternalKeys(
  raw: string,
  allowLabelPrefix = false,
): ParsedExternalKeyEntry[] {
  const out: ParsedExternalKeyEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^Bearer\s+/i.test(trimmed)) {
      const apiKey = trimmed.replace(/^Bearer\s+/i, '').trim();
      if (apiKey) out.push({ apiKey });
      continue;
    }
    if (allowLabelPrefix) {
      const eq = trimmed.indexOf('=');
      // Only treat as label=value when the left side is non-empty and the right side isn't just padding.
      if (eq > 0 && eq < trimmed.length - 1 && !/^=+$/.test(trimmed.slice(eq))) {
        const label = trimmed.slice(0, eq).trim();
        const apiKey = trimmed
          .slice(eq + 1)
          .trim()
          .replace(/^Bearer\s+/i, '')
          .trim();
        if (label && apiKey) {
          out.push({ label, apiKey });
          continue;
        }
      }
    }
    out.push({ apiKey: trimmed });
  }
  return out;
}
