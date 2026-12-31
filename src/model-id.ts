/**
 * Browser-safe model ID normalization for reference-bank lookup and candidate comparison.
 * Strips provider path segments and common channel/region prefixes (e.g. `sn-`, `cn:`, `zai_`),
 * and unifies numeric version separators (`.` vs `-`) while preserving date snapshot suffixes.
 */

const KNOWN_MODEL_HEAD =
  '(?:gpt|o[1345](?:[-.]|$)|claude|gemini|deepseek|kimi|moonshot|qwen|qwq|glm|grok|llama|mistral|mixtral|minimax|doubao|seed|ernie|hunyuan|step|sonar|codex|nova|mimo|command|devstral|magistral|nemotron|gemma|phi|yi|baichuan|internlm|abab|spark|skywork)(?=[-_\\.\\d]|$)';

const CHANNEL_COLON_PREFIX_RE = new RegExp(
  `^(?:(?:cn|us|eu|ap|jp|kr|sg|hk|tw|global|intl|overseas|domestic|sn|zai|wb|rk|trae|ark|ep|free|vip|pro|plus|team|org|cc|ali|volc|hw|tx|bd|ms|aws|gcp|cf|or):(?=[a-z])|[a-z0-9_-]{1,16}:(?=${KNOWN_MODEL_HEAD}))`,
  'i',
);

const CHANNEL_UNDERSCORE_PREFIX_RE = new RegExp(
  `^(?:(?:zai|sn|cn|us|eu|ap|jp|kr|sg|hk|tw|global|intl|overseas|domestic|wb|rk|trae|ark|ep|ali|volc|hw|tx|bd|aws|gcp|cf|or|free|vip|pro)_(?=[a-z])|[a-z0-9-]{1,16}_(?=${KNOWN_MODEL_HEAD}))`,
  'i',
);

const CHANNEL_DASH_PREFIX_RE =
  /^(?:sn|zai|cn|us|eu|ap|jp|kr|sg|hk|tw|global|intl|overseas|domestic|wb|rk|trae|ark|ali|volc|hw|tx|bd|aws|gcp|azure|bedrock|vertex|cf)-(?=[a-z])/i;

/** Strip provider path (`provider/...`) and channel/region prefixes (`sn-`, `cn:`, `zai_`, etc.). */
export function stripModelPrefix(raw: string): string {
  let cur = raw.trim().toLowerCase().split('/').at(-1) ?? '';
  for (let i = 0; i < 3; i++) {
    const next = cur
      .replace(CHANNEL_COLON_PREFIX_RE, '')
      .replace(CHANNEL_UNDERSCORE_PREFIX_RE, '')
      .replace(CHANNEL_DASH_PREFIX_RE, '');
    if (next === cur || next.length < 2) break;
    cur = next;
  }
  return cur;
}

/**
 * Canonical model identifier for exact bank/target comparison:
 * - strips provider/channel prefixes (`sn-`, `cn:`, `zai_`, etc.)
 * - unifies version separators between digits (`k3.2` <-> `k3-2`, `v4.1` <-> `v4-1`)
 * - preserves date suffixes (`-1214` vs `-1017`, `-20250514`, `-2026-10-01`)
 */
export function canonicalModelId(raw: string): string {
  return stripModelPrefix(raw)
    .replace(/(\d)\.(?=\d)/g, '$1-')
    .replace(/\s+/g, '-');
}
