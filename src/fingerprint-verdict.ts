import type { Analysis, Job, TargetResult } from './types';
import { canonicalModelId, stripModelPrefix } from './model-id';
import { auditProtocol, crossCheck, type ProtocolAudit } from './protocol-audit';
import { stripSecrets } from './secrets';

export type FingerprintConclusionKind =
  | 'match'
  | 'version-mismatch'
  | 'family-downgrade'
  | 'cross-family'
  | 'out-of-bank'
  | 'insufficient'
  | 'not-model';

export type FingerprintDateDetail = 'dated-variant' | 'version-diff' | 'missing-date';

export interface FingerprintConclusion {
  kind: FingerprintConclusionKind;
  dateDetail?: FingerprintDateDetail;
  targetStem: string;
  targetDate?: string | null;
  top1Date?: string | null;
  top1?: { model: string; family: string; probability: number | null; score: number };
  top2?: { model: string; family: string; probability: number | null; score: number };
  /** Top-1 minus Top-2 in percentage points when calibrated, else score difference. */
  margin: number | null;
  marginUnit: 'pct' | 'score' | null;
  inBank: boolean | undefined;
  protocol: ProtocolAudit;
  cross: ReturnType<typeof crossCheck>;
}

/** Extract a trailing date snapshot suffix (YYYY-MM-DD, YYYYMMDD, or valid -MMDD) if present. */
export function extractDateSuffix(raw: string): string | null {
  const leaf = stripModelPrefix(raw);
  const ymdDash = /-(20\d{2})-(\d{2})-(\d{2})$/.exec(leaf);
  if (ymdDash) {
    const mm = Number(ymdDash[2]);
    const dd = Number(ymdDash[3]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) return `${ymdDash[1]}${ymdDash[2]}${ymdDash[3]}`;
  }
  const ymd = /[-:@](20\d{2})(\d{2})(\d{2})$/.exec(leaf);
  if (ymd) {
    const mm = Number(ymd[2]);
    const dd = Number(ymd[3]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) return `${ymd[1]}${ymd[2]}${ymd[3]}`;
  }
  const mmdd = /-(\d{2})(\d{2})$/.exec(leaf);
  if (mmdd) {
    const mm = Number(mmdd[1]);
    const dd = Number(mmdd[2]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) return `${mmdd[1]}${mmdd[2]}`;
  }
  return null;
}

function datesEquivalent(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length === 8 && b.length === 4) return a.slice(4) === b;
  if (a.length === 4 && b.length === 8) return b.slice(4) === a;
  return false;
}

/** Normalize a model ID to compare across provider/channel prefixes and date suffixes. */
export function normalizeModelStem(raw: string): string {
  const leaf = stripModelPrefix(raw);
  return leaf
    .replace(/-(?:20\d{2}-?\d{2}-?\d{2}|v\d{4}|latest)$/i, '')
    .replace(/[:@]?\d{8}$/, '')
    .replace(/-(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/, '')
    .replace(/\s+/g, '-');
}

function canonicalStem(stem: string): string {
  return canonicalModelId(stem);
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
    ? bankModels.some((m) => stemsMatch(normalizeModelStem(m), targetStem))
    : r.referenceFound;

  if (!analysis) return null;
  const top1 = analysis.results?.[0];
  const top2 = analysis.results?.[1];
  const { margin, marginUnit } = computeMargin(analysis);

  let kind: FingerprintConclusionKind;
  let dateDetail: FingerprintDateDetail | undefined;
  const targetDate = extractDateSuffix(r.target.model);
  const top1Date = top1 ? extractDateSuffix(top1.model || top1.display_name || '') : null;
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
      const bankHasDatedSibling = Boolean(
        bankModels?.some(
          (m) => stemsMatch(normalizeModelStem(m), targetStem) && extractDateSuffix(m),
        ),
      );
      if (!targetDate && top1Date) {
        kind = 'match';
        dateDetail = 'dated-variant';
      } else if (targetDate && top1Date && !datesEquivalent(targetDate, top1Date)) {
        kind = 'version-mismatch';
        dateDetail = 'version-diff';
      } else if (targetDate && !top1Date && bankHasDatedSibling) {
        kind = 'insufficient';
        dateDetail = 'missing-date';
      } else {
        kind = 'match';
      }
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
    ...(dateDetail ? { dateDetail } : {}),
    targetStem,
    targetDate,
    top1Date,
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
  dateDetail?: FingerprintDateDetail,
): string {
  if (kind === 'match' && dateDetail === 'dated-variant') {
    return locale === 'en'
      ? 'Matches model (dated snapshot)'
      : locale === 'zh-Hant'
        ? '型號一致（識別到日期版本）'
        : '型号一致（识别到日期版本）';
  }
  if (kind === 'insufficient' && dateDetail === 'missing-date') {
    return locale === 'en'
      ? 'Insufficient evidence (snapshot undated)'
      : locale === 'zh-Hant'
        ? '證據不足（未區分日期快照）'
        : '证据不足（未区分日期快照）';
  }
  const map: Record<FingerprintConclusionKind, [string, string, string]> = {
    match: ['指纹一致', '指紋一致', 'Matches claimed model'],
    'version-mismatch': ['版本差异（同型号不同日期）', '版本差異（同型號不同日期）', 'Date snapshot mismatch'],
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
  const title = conclusionLabel(c.kind, locale, c.dateDetail);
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
  return stripSecrets(
    [
      `[模型指纹] ${title}`,
      `${locale === 'en' ? 'Target' : '声称模型'}: ${target}`,
      `${locale === 'en' ? 'Source' : '来源/账号'}: ${source}`,
      `Top-1: ${top1Text}${marginText}`,
      `${locale === 'en' ? 'Protocol' : '协议审计'}: ${proto} | resp: ${resp}`,
      `${locale === 'en' ? 'Samples' : '有效样本'}: ${r.analysis?.used_outputs ?? 0}/${r.samples.length} | ${locale === 'en' ? 'Bank' : '参考库'}: ${bank}`,
    ].join('\n'),
  );
}
