import type { FailureKind, TargetResult } from './types';

// Inspect error fields only. A model's answer is never evidence of a service failure.
function errorText(value: unknown, depth = 0): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || depth > 3) return '';
  const obj = value as Record<string, unknown>;
  return ['code', 'type', 'message', 'error', 'detail', 'error_description']
    .map((key) => errorText(obj[key], depth + 1))
    .join(' ');
}

export function classifyFailure(error: unknown, http?: number): FailureKind | undefined {
  if (typeof error === 'string' && error.trimStart().startsWith('{')) {
    try {
      error = JSON.parse(error);
    } catch {
      // Some gateways send plain text containing incomplete JSON.
    }
  }
  const text = errorText(error).toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (
    /insufficient (?:quota|credits?|balance|funds)|out of (?:quota|credits?)|(?:quota|credits?|balance) (?:has been |is )?(?:exceeded|exhausted|depleted|too low)|exceeded (?:your )?(?:current )?quota|(?:usage|billing hard|spending) limit (?:has been )?(?:reached|exceeded)|(?:hit|reached|exceeded) (?:your |the )?(?:\w+ )?usage limit/.test(
      text,
    ) ||
    /(?:额度|額度|配额|配額|余额|餘額|用量).{0,10}(?:耗尽|耗盡|用完|不足|已满|已滿|达.{0,2}上限|達.{0,2}上限)|(?:超出|超过|超過).{0,6}(?:配额|配額|额度|額度)/.test(
      text,
    )
  )
    return 'quota';
  if (
    /overload|at capacity|capacity (?:is )?(?:full|exceeded|unavailable)|server (?:is )?busy|(?:模型|服务|容量|伺服器).{0,5}(?:满载|滿載|已满|繁忙|过载|過載)/.test(
      text,
    )
  )
    return 'overload';
  if (
    /rate limit|too many requests|requests? per (?:minute|second)|tokens? per minute|slow down|throttl|限流|限速|请求过于频繁|請求過於頻繁|速率限制/.test(
      text,
    )
  )
    return 'rate';
  if (/timed? out|timeout|deadline exceeded|超时|逾時/.test(text)) return 'timeout';
  if (
    /usage policy|policy violation|content (?:filter|policy)|prompt was flagged|model refused|refused the request|内容违规|內容違規/.test(
      text,
    )
  )
    return 'blocked';
  if (http === 408 || http === 504 || /http (408|504)\b/.test(text)) return 'timeout';
  if (http === 503 || /http 503\b/.test(text)) return 'unavailable503';
  // 429 alone can mean either a temporary throttle or exhausted usage.
  if (http === 429 || /(?:http |^|\()429\b/.test(text)) return 'limited';
}

export function failureCauses(result: TargetResult) {
  const causes = new Set<FailureKind>();
  // A structured gateway error explains the generic HTTP wrapper for that sample only.
  for (let i = 0; i < Math.max(result.samples.length, result.provenance.length); i++) {
    const detail = result.provenance[i]?.failure;
    const cause =
      !detail || detail === 'limited'
        ? (classifyFailure(result.samples[i]?.error) ?? detail)
        : detail;
    if (cause) causes.add(cause);
  }
  const overall = classifyFailure(result.error);
  if (overall && (!causes.size || (overall !== 'limited' && overall !== 'unavailable503')))
    causes.add(overall);
  // A gateway can emit the standard "Too Many Requests" even for a depleted
  // subscription. Never use that response to flag a funded account.
  if (result.quota?.state === 'empty' && causes.has('rate') && saw429(result)) {
    causes.delete('rate');
    causes.add('quota');
  }
  if (causes.has('quota')) causes.delete('limited');
  if (causes.has('limited') && result.quota) {
    causes.delete('limited');
    causes.add(result.quota.state === 'empty' ? 'quota' : 'available429');
  }
  return [...causes];
}

export function saw429(result: TargetResult) {
  const code = /(?:http\s+|^|\()429\b/i;
  return (
    result.provenance.some((p) => p?.httpStatus === 429 || p?.failure === 'limited') ||
    code.test(result.error ?? '') ||
    result.samples.some((s) => code.test(s?.error ?? ''))
  );
}

export function failureForResult(result: TargetResult): FailureKind | undefined {
  const causes = failureCauses(result);
  return causes.length > 1 ? 'mixed' : causes[0];
}
