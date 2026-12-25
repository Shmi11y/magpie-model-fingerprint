import type { Api, TargetResult } from './types';
import type { FingerprintConclusionKind } from './fingerprint-verdict';

export interface ProtocolCheckItem {
  id: 'usage' | 'foreign' | 'stream' | 'fakeStream' | 'responseModel' | 'route';
  label: string;
  passed: boolean;
  warning?: string;
}

export interface ProtocolAudit {
  score: number;
  checks: ProtocolCheckItem[];
  hasWarning: boolean;
  foreignKeys: string[];
}

export type CrossCheckState =
  | 'both-clean'
  | 'match-protocol-warn'
  | 'mismatch'
  | 'uncertain';

/**
 * Inspect usage payloads for fields belonging to a different upstream protocol
 * (e.g. Anthropic cache fields leaked into OpenAI Responses/Chat).
 */
export function detectForeignUsageKeys(api: Api, usage: Record<string, unknown>): string[] {
  const keys = Object.keys(usage);
  const foreign: string[] = [];
  if (api === 'chat_completions' || api === 'responses') {
    for (const k of keys) {
      if (
        k === 'cache_creation_input_tokens' ||
        k === 'cache_read_input_tokens' ||
        k === 'cache_creation' ||
        k === 'service_tier' && api === 'chat_completions'
      ) {
        foreign.push(k);
      }
    }
  } else if (api === 'messages') {
    for (const k of keys) {
      if (
        k === 'prompt_tokens' ||
        k === 'completion_tokens' ||
        k === 'prompt_tokens_details' ||
        k === 'completion_tokens_details'
      ) {
        foreign.push(k);
      }
    }
  }
  return foreign;
}

/** Lightweight zero-extra-request protocol integrity audit from recorded sample telemetry. */
export function auditProtocol(r: TargetResult): ProtocolAudit {
  const completed = r.samples.filter((s) => s.state === 'complete' || s.state === 'truncated');
  const provs = r.provenance ?? [];
  const checks: ProtocolCheckItem[] = [];
  let score = 100;

  // 1. Usage presence (25 pts)
  const hasAnyUsage = provs.some(
    (p) => p?.usage && (p.usage.input != null || p.usage.output != null),
  );
  if (completed.length > 0 && !hasAnyUsage) {
    score -= 25;
    checks.push({
      id: 'usage',
      label: 'Usage 记账',
      passed: false,
      warning: '缺少 token usage 回传',
    });
  } else {
    checks.push({ id: 'usage', label: 'Usage 记账', passed: true });
  }

  // 2. Foreign protocol usage keys (25 pts)
  const foreignKeys = Array.from(
    new Set(provs.flatMap((p) => p?.foreignUsageKeys ?? [])),
  );
  if (foreignKeys.length > 0) {
    score -= 25;
    checks.push({
      id: 'foreign',
      label: '协议字段纯净度',
      passed: false,
      warning: `发现异源字段: ${foreignKeys.join(', ')}`,
    });
  } else {
    checks.push({ id: 'foreign', label: '协议字段纯净度', passed: true });
  }

  // 3. Stream termination cleanliness (20 pts)
  const normalized = provs.some((p) => p?.streamNormalization);
  if (normalized) {
    score -= 20;
    checks.push({
      id: 'stream',
      label: '流式结束标志',
      passed: false,
      warning: '缺少 [DONE] 终止符，已自动补全',
    });
  } else {
    checks.push({ id: 'stream', label: '流式结束标志', passed: true });
  }

  // 3b. Fake-streaming detection (15 pts, zero extra requests)
  const fakeStream = r.samples.some((s, i) => {
    if (s.state !== 'complete' && s.state !== 'truncated') return false;
    const p = provs[i];
    if (!p || (s.raw_text ?? s.text ?? '').length < 100) return false;
    const totalMs =
      p.sentAt && p.finishedAt && p.finishedAt >= p.sentAt ? p.finishedAt - p.sentAt : 0;
    const chunks = p.streamChunks ?? 0;
    const span = p.streamSpanMs ?? 0;
    if (chunks > 0 && chunks <= 2 && totalMs > 600) return true;
    if (chunks > 0 && totalMs > 800 && span < 80) return true;
    return false;
  });
  if (fakeStream) {
    score -= 15;
    checks.push({
      id: 'fakeStream',
      label: '流式真实性',
      passed: false,
      warning: '疑似假流式（后台攒完一次吐出）',
    });
  } else {
    checks.push({ id: 'fakeStream', label: '流式真实性', passed: true });
  }

  // 4. Response model echo presence (15 pts)
  const hasRespModel = completed.some((s) => Boolean(s.response_model));
  if (completed.length > 0 && !hasRespModel) {
    score -= 10;
    checks.push({
      id: 'responseModel',
      label: '上游模型回显',
      passed: false,
      warning: '未返回 response model',
    });
  } else {
    checks.push({ id: 'responseModel', label: '上游模型回显', passed: true });
  }

  // 5. Route mismatch (20 pts)
  const mismatch = provs.some((p) => p?.mismatch);
  if (mismatch) {
    score -= 20;
    checks.push({
      id: 'route',
      label: '路由一致性',
      passed: false,
      warning: '实际路由与请求目标不一致',
    });
  } else {
    checks.push({ id: 'route', label: '路由一致性', passed: true });
  }

  score = Math.max(0, Math.min(100, score));
  return {
    score,
    checks,
    hasWarning: checks.some((c) => !c.passed),
    foreignKeys,
  };
}

export function crossCheck(
  kind: FingerprintConclusionKind,
  protocol: ProtocolAudit,
): CrossCheckState {
  if (kind === 'family-downgrade' || kind === 'cross-family') return 'mismatch';
  if (kind === 'match') return protocol.hasWarning ? 'match-protocol-warn' : 'both-clean';
  return 'uncertain';
}
