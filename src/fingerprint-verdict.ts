import type { Analysis, Job, TargetResult } from './types';
import { auditProtocol, crossCheck, type ProtocolAudit } from './protocol-audit';

export type FingerprintConclusionKind =
  | 'match'
  | 'family-downgrade'
  | 'cross-family'
  | 'out-of-bank'
  | 'insufficient'
  | 'not-model';

export interface FingerprintConclusion {
  kind: FingerprintConclusionKind;
  targetStem: string;
  top1?: { model: string; family: string; probability: number | null; score: number };
  top2?: { model: string; family: string; probability: number | null; score: number };
  /** Top-1 minus Top-2 in percentage points when calibrated, else score difference. */
  margin: number | null;
  marginUnit: 'pct' | 'score' | null;
  inBank: boolean | undefined;
  protocol: ProtocolAudit;
  cross: ReturnType<typeof crossCheck>;
}

/** Normalize a model ID to compare across provider prefixes and date suffixes. */
export function normalizeModelStem(raw: string): string {
  const leaf = raw.trim().toLowerCase().split('/').at(-1) ?? '';
  return leaf
    .replace(/-(?:20\d{2}-?\d{2}-?\d{2}|v\d{4}|latest)$/i, '')
    .replace(/[:@]?\d{8}$/, '')
    .replace(/\s+/g, '-');
}

function canonicalStem(stem: string): string {
  return stem.replace(/(\d)\.(\d)/g, '$1-$2');
}

function stemsMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  return canonicalStem(a) === canonicalStem(b);
}

function modelFamilyHint(stem: string): string | undefined {
  if (/claude/.test(stem)) return 'claude';
  if (/^gpt|^o[1345](?:-|$)|codex/.test(stem)) return 'gpt';
  if (/gemini/.test(stem)) return 'gemini';
  if (/deepseek/.test(stem)) return 'deepseek';
  if (/qwen/.test(stem)) return 'qwen';
  if (/glm/.test(stem)) return 'glm';
  if (/kimi|moonshot/.test(stem)) return 'kimi';
  if (/grok/.test(stem)) return 'grok';
  if (/llama/.test(stem)) return 'llama';
  return undefined;
}

export function computeMargin(analysis: Analysis | null): {
  margin: number | null;
  marginUnit: 'pct' | 'score' | null;
} {
  const results = analysis?.results;
  if (!results?.length) return { margin: null, marginUnit: null };
  const a = results[0];
  const b = results[1];
  if (!b) return { margin: null, marginUnit: null };
  if (a.probability != null && b.probability != null) {
    return {
      margin: Math.max(0, (a.probability - b.probability) * 100),
      marginUnit: 'pct',
    };
  }
  return {
    margin: Math.max(0, a.score - b.score),
    marginUnit: 'score',
  };
}

export function buildFingerprintConclusion(
  r: TargetResult,
  bankModels?: readonly string[],
): FingerprintConclusion | null {
  if (r.probeMethod || r.steps || r.skip) return null;
  const analysis = r.analysis;
  const protocol = auditProtocol(r);
  const targetStem = normalizeModelStem(r.target.model);
  const inBank = bankModels?.length
    ? bankModels.some((m) => normalizeModelStem(m) === targetStem)
    : r.referenceFound;

  if (!analysis) return null;
  const top1 = analysis.results?.[0];
  const top2 = analysis.results?.[1];
  const { margin, marginUnit } = computeMargin(analysis);

  let kind: FingerprintConclusionKind;
  if (analysis.decision === 'not_model') {
    kind = 'not-model';
  } else if (analysis.decision === 'unscorable' || !top1 || analysis.used_outputs === 0) {
    kind = 'insufficient';
  } else if (inBank === false) {
    kind = 'out-of-bank';
  } else {
    const topStem = normalizeModelStem(top1.model || top1.display_name || '');
    const displayStem = top1.display_name ? normalizeModelStem(top1.display_name) : '';
    const targetFam = modelFamilyHint(targetStem);
    const topFam = (top1.family || '').toLowerCase() || modelFamilyHint(topStem);
    if (stemsMatch(topStem, targetStem) || stemsMatch(displayStem, targetStem)) {
      kind = 'match';
    } else if (targetFam && topFam && (topFam.includes(targetFam) || targetFam.includes(topFam))) {
      kind = 'family-downgrade';
    } else if (topFam && targetFam) {
      kind = 'cross-family';
    } else {
      kind = 'insufficient';
    }
  }

  const cross = crossCheck(kind, protocol);
  return {
    kind,
    targetStem,
    ...(top1
      ? {
          top1: {
            model: top1.display_name || top1.model,
            family: top1.family_name || top1.family,
            probability: top1.probability,
            score: top1.score,
          },
        }
      : {}),
    ...(top2
      ? {
          top2: {
            model: top2.display_name || top2.model,
            family: top2.family_name || top2.family,
            probability: top2.probability,
            score: top2.score,
          },
        }
      : {}),
    margin,
    marginUnit,
    inBank,
    protocol,
    cross,
  };
}

export function conclusionLabel(
  kind: FingerprintConclusionKind,
  locale: 'zh-Hans' | 'zh-Hant' | 'en',
): string {
  const map: Record<FingerprintConclusionKind, [string, string, string]> = {
    match: ['指纹一致', '指紋一致', 'Matches claimed model'],
    'family-downgrade': ['同家族异型号（疑似降级/变体）', '同家族異型號（疑似降級/變體）', 'Same family, different model'],
    'cross-family': ['跨家族不符（疑似替换）', '跨家族不符（疑似替換）', 'Cross-family mismatch'],
    'out-of-bank': ['库外模型（仅供参考）', '庫外模型（僅供參考）', 'Out of reference bank'],
    insufficient: ['证据不足', '證據不足', 'Insufficient evidence'],
    'not-model': ['非模型输出', '非模型輸出', 'Not a model reply'],
  };
  const pair = map[kind];
  return locale === 'en' ? pair[2] : locale === 'zh-Hant' ? pair[1] : pair[0];
}

export function buildSummaryText(
  job: Job,
  r: TargetResult,
  c: FingerprintConclusion,
  locale: 'zh-Hans' | 'zh-Hant' | 'en',
): string {
  const title = conclusionLabel(c.kind, locale);
  const top1Text = c.top1
    ? `${c.top1.model}${c.top1.probability != null ? ` (${(c.top1.probability * 100).toFixed(1)}%)` : ` (score ${c.top1.score.toFixed(3)})`}`
    : '—';
  const marginText =
    c.margin == null
      ? ''
      : c.marginUnit === 'pct'
        ? ` | ${locale === 'en' ? 'Margin vs #2' : '领先第 2 名'}: +${c.margin.toFixed(1)}%`
        : ` | ${locale === 'en' ? 'Score gap' : '分差'}: +${c.margin.toFixed(3)}`;
  const target = r.target.model;
  const source = job.external
    ? `${locale === 'en' ? 'External' : '外部接口'} (${job.external.baseUrl})`
    : r.target.accountName || r.target.account || 'auto';
  const bank = job.bank.builtAt ? job.bank.builtAt.slice(0, 10) : '—';
  const proto = `${c.protocol.score}/100`;
  const resp = r.samples.map((s) => s.response_model).filter(Boolean)[0] ?? '—';
  return [
    `[模型指纹] ${title}`,
    `${locale === 'en' ? 'Target' : '声称模型'}: ${target}`,
    `${locale === 'en' ? 'Source' : '来源/账号'}: ${source}`,
    `Top-1: ${top1Text}${marginText}`,
    `${locale === 'en' ? 'Protocol' : '协议审计'}: ${proto} | resp: ${resp}`,
    `${locale === 'en' ? 'Samples' : '有效样本'}: ${r.analysis?.used_outputs ?? 0}/${r.samples.length} | ${locale === 'en' ? 'Bank' : '参考库'}: ${bank}`,
  ].join('\n');
}
