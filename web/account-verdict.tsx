import { StatusBadge, stripLegacyLabel } from './badge';
import { seriesByAccount, Trend, score, statusOf } from './telemetry';
import {
  accountHealth,
  accountTimelineBars,
  performanceByResult,
  poolStabilityReport,
  healthFlags,
  type HealthFlag,
} from '../src/health';
import { HealthCells, HealthDetails, HealthRules, healthLabels } from './health';
import { MagnifyingGlass, CaretDown, Copy, Check, Star } from '@phosphor-icons/react';
import { useMemo, useState, useEffect, useRef } from 'react';
import type { MonitorPolicy } from '../src/monitor-policy';
import { accountKey } from '../src/account-monitor';
import { summarize, comparisons, needsReview, type Comparison } from '../src/evidence';
import {
  failureHints,
  failureLabels,
  signals,
  ComparisonNote,
  EvidencePanel,
  EvidenceRules,
  pct,
} from './monitor-evidence';
import { failureKinds, type FailureKind } from '../src/types';
import { requestRange, type RunSettings, type TestMethod } from '../src/types';
import { skipText } from './comparison';
import { MethodPicker, methodLabel } from './method';
import type {
  Account,
  AccountVerdict,
  Model,
  Job,
  ManualVerdict,
  QuotaMeter,
  TargetResult,
  Target,
  VerdictStatus,
} from '../src/types';
import {
  DEVIATION_MAX_EXPECTED,
  DEVIATION_MIN_ALTERNATIVE,
  MANUAL_VERDICTS,
} from '../src/verdict';
import { AppMenu } from './AppMenu';
import { useSlidingThumb } from './motion';
import { ProviderPicker, resolveProvider } from './provider-picker';
import type { Locale } from './locale';

type VerdictChange = (
  jobId: string,
  resultId: string,
  status: ManualVerdict | null,
) => Promise<void>;

const translate = (locale: Locale, hans: string, hant: string, en: string) =>
  locale === 'en' ? en : locale === 'zh-Hant' ? hant : hans;

function statusLabel(locale: Locale, status: VerdictStatus, failure?: FailureKind) {
  if (status === 'failed' && failure) return failureLabels(locale)[failure];
  const labels = {
    normal: ['正常', '正常', 'Normal'],
    degraded: ['疑似降智', '疑似降智', 'Suspected degradation'],
    pending: ['待确认', '待確認', 'Inconclusive'],
    failed: ['检测失败', '檢測失敗', 'Detection failed'],
  } as const;
  const [hans, hant, en] = labels[status];
  return translate(locale, hans, hant, en);
}

function reasonLabel(locale: Locale, verdict: AccountVerdict) {
  const leaf = (id: string) => id.trim().toLowerCase().split('/').at(-1);
  const calibratedDifferent =
    Boolean(verdict.expected && verdict.best) &&
    leaf(verdict.best!.model) !== leaf(verdict.expected!.model) &&
    verdict.expected!.probability <= DEVIATION_MAX_EXPECTED &&
    verdict.best!.probability >= DEVIATION_MIN_ALTERNATIVE;
  if (verdict.sampleLeaders && !calibratedDifferent && verdict.reason === 'different')
    return translate(
      locale,
      '至少一条指纹与目标型号不符。',
      '至少一條指紋與目標型號不符。',
      'At least one fingerprint differs from the target.',
    );
  if (verdict.sampleLeaders && verdict.reason === 'match') {
    if (
      verdict.sampleLeaders.length === 3 &&
      (!verdict.expected ||
        verdict.sampleLeaders.every((x) => x && leaf(x) === leaf(verdict.expected!.model)))
    )
      return translate(
        locale,
        '三条指纹均匹配。',
        '三條指紋均符合。',
        'All three fingerprints matched.',
      );
    if (verdict.sampleLeaders.length === 1 && !verdict.expected)
      return translate(
        locale,
        '单条指纹匹配目标型号。',
        '單條指紋符合目標型號。',
        'Single fingerprint matched the target.',
      );
  }
  if (verdict.reason === 'probe' && verdict.automatic === 'degraded')
    return translate(
      locale,
      'Ciallo 快测回复不含颜文字，判定为疑似降智。',
      'Ciallo 快測回覆不含顏文字，判定為疑似降智。',
      'Ciallo reply contained no kaomoji; flagged as suspected degradation.',
    );
  if (verdict.failure) return failureHints(locale)[verdict.failure];
  const reasons = {
    combined: [
      '综合本轮有效回答，风格变化仅作提示。',
      '綜合本輪有效回覆，風格變化僅作提示。',
      'Based on valid replies. Style alone is inconclusive.',
    ],
    skipped: [
      '本轮跳过，保留上次能力结果。',
      '本輪略過，保留上次能力結果。',
      'Skipped. Prior capability retained.',
    ],
    probe: [
      '社区测试只反映本次回答，不能单独证明模型降智。',
      '社群測試僅反映本次回答，不能單獨證明模型降智。',
      'This check describes one reply and does not establish degradation.',
    ],
    match: [
      '目标型号排名第一，且达到匹配阈值。',
      '目標型號排名第一，且達到符合門檻。',
      'The target model ranked first and reached the match threshold.',
    ],
    different: [
      '目标型号概率很低，且另一个候选明显领先。',
      '目標型號機率很低，且另一個候選明顯領先。',
      'The target scored low and another candidate had a strong lead.',
    ],
    uncertain: [
      '库内候选差距不足以判定。',
      '庫內候選差距不足以判定。',
      'The candidate scores do not support a verdict.',
    ],
    'missing-reference': [
      '参考库中没有可唯一匹配的目标型号。',
      '參考庫中沒有可唯一符合的目標型號。',
      'No unique reference matches the target model.',
    ],
    insufficient: [
      '需要 3 条有效样本及校准概率。',
      '需要 3 條有效樣本及校準機率。',
      'Three valid samples and calibrated probabilities are required.',
    ],
    'route-mismatch': [
      '网关报告的实际路由与所选目标不符。',
      '閘道回報的實際路由與所選目標不符。',
      'The gateway reported a different route.',
    ],
    'run-failed': [
      '采样失败，请查看该轮的错误详情。',
      '取樣失敗，請查看該輪的錯誤詳情。',
      'Sampling failed. Check the run for details.',
    ],
    cancelled: [
      '本轮检测已取消或中断。',
      '本輪檢測已取消或中斷。',
      'The run was cancelled or interrupted.',
    ],
  } as const;
  const [hans, hant, en] = reasons[verdict.reason];
  return translate(locale, hans, hant, en);
}

export function VerdictBadge({
  verdict,
  locale,
  method,
}: {
  verdict: AccountVerdict;
  locale: Locale;
  method?: TestMethod;
}) {
  const status = verdict.override?.status ?? verdict.automatic;
  if (method === 'ciallo' && verdict.probe && !verdict.override)
    return (
      <span
        className={'verdict-badge ' + (verdict.probe === 'passed' ? 'passed' : 'degraded')}
        title={reasonLabel(locale, verdict)}
      >
        {verdict.probe === 'passed'
          ? translate(locale, '快测正常', '快測正常', 'Quick check passed')
          : translate(locale, '疑似降智', '疑似降智', 'Suspected degradation')}
      </span>
    );
  if (verdict.probe && !verdict.override)
    return (
      <span className={'verdict-badge ' + verdict.probe} title={reasonLabel(locale, verdict)}>
        {signals(locale)[verdict.probe]}
      </span>
    );
  return (
    <span
      className={`verdict-badge ${status === 'failed' ? (verdict.failure ?? status) : status}`}
      title={reasonLabel(locale, verdict)}
    >
      {statusLabel(locale, status, verdict.failure)}
      {verdict.override && <small>{translate(locale, '人工', '人工', 'Manual')}</small>}
    </span>
  );
}

export function VerdictEditor({
  locale,
  verdict,
  onChange,
}: {
  locale: Locale;
  verdict: AccountVerdict;
  onChange: (status: ManualVerdict | null) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const automatic = translate(locale, '本轮自动', '本輪自動', 'This run');
  return (
    <AppMenu
      label={translate(locale, '修改标记', '修改標記', 'Change verdict')}
      value={verdict.override?.status ?? ''}
      disabled={busy}
      options={[
        {
          value: '',
          label: `${automatic} · ${verdict.probe ? signals(locale)[verdict.probe] : statusLabel(locale, verdict.automatic, verdict.failure)}`,
        },
        ...MANUAL_VERDICTS.map((status) => ({
          value: status,
          label: `${translate(locale, '标为', '標為', 'Mark as')} ${statusLabel(locale, status)}`,
        })),
      ]}
      onChange={async (value) => {
        setBusy(true);
        try {
          await onChange((value as ManualVerdict) || null);
        } finally {
          setBusy(false);
        }
      }}
    />
  );
}

export function VerdictEvidence({ verdict, locale }: { verdict: AccountVerdict; locale: Locale }) {
  return (
    <div className="verdict-evidence">
      <p>{reasonLabel(locale, verdict)}</p>
      {verdict.sampleLeaders && (
        <p>
          {translate(locale, '逐次首选', '逐次首選', 'Top candidate per sample')} ·{' '}
          {verdict.sampleLeaders.map((x, i) => i + 1 + '. ' + (x || '—')).join(' / ')}
        </p>
      )}
      {verdict.aliasLabel && (
        <p>
          {translate(locale, '账号备注', '帳號備註', 'Account label')} · {verdict.aliasLabel} ·{' '}
          {verdict.aliasSync === 'ok'
            ? translate(locale, '已同步', '已同步', 'Synced')
            : verdict.aliasSync === 'error'
              ? translate(locale, '写入失败', '寫入失敗', 'Write failed')
              : translate(locale, '未同步', '未同步', 'Not synced')}
        </p>
      )}
      {verdict.expected && verdict.best && (
        <p>
          {translate(locale, '库内概率', '庫內機率', 'Within-bank probability')} ·{' '}
          {translate(locale, '目标型号', '目標型號', 'Target')} {pct(verdict.expected.probability)}
          {' · '}
          {translate(locale, '首选候选', '首選候選', 'Top candidate')} {verdict.best.model}{' '}
          {pct(verdict.best.probability)}
        </p>
      )}
    </div>
  );
}

function AccountPanel({
  title,
  children,
  close,
  label,
}: {
  title: string;
  children: React.ReactNode;
  close: () => void;
  label: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const panel = ref.current!;
    const narrow = window.matchMedia('(max-width: 1179px)');
    const sync = () => {
      panel.close();
      if (narrow.matches) panel.showModal();
      else panel.show();
    };
    sync();
    narrow.addEventListener('change', sync);
    return () => {
      narrow.removeEventListener('change', sync);
      panel.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="account-panel"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          close();
        }
      }}
      onClick={(e) => {
        if (e.target === ref.current) {
          const b = ref.current!.getBoundingClientRect();
          if (e.clientX < b.left || e.clientY < b.top) close();
        }
      }}
    >
      <header>
        <strong>{title}</strong>
        <button className="icon icon-button" aria-label={label} onClick={close}>
          ×
        </button>
      </header>
      <div className="status-details">{children}</div>
    </dialog>
  );
}
export type SummaryRow = {
  account: string;
  badge: string;
  status: string;
  m5h: string;
  m7d: string;
  rate7d: string;
  load: string;
  testedAt: string;
};

export function buildSummaryMarkdown(rows: SummaryRow[], locale: Locale): string {
  const tr = (a: string, b: string, c: string) => translate(locale, a, b, c);
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const headers = [
    tr('账号', '帳號', 'Account'),
    tr('标记', '標記', 'Badge'),
    tr('状态', '狀態', 'Status'),
    '5h',
    '7d',
    tr('7天正常率', '7天正常率', '7d Healthy'),
    tr('过载', '過載', 'Load'),
    tr('最新检测', '最新檢測', 'Tested'),
  ];
  const lines = [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) =>
      `| ${[r.account, r.badge, r.status, r.m5h, r.m7d, r.rate7d, r.load, r.testedAt]
        .map(esc)
        .join(' | ')} |`,
    ),
  ];
  return lines.join('\n');
}

export function buildSummaryCsv(rows: SummaryRow[], locale: Locale): string {
  const tr = (a: string, b: string, c: string) => translate(locale, a, b, c);
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const headers = [
    tr('账号', '帳號', 'Account'),
    tr('标记', '標記', 'Badge'),
    tr('状态', '狀態', 'Status'),
    '5h',
    '7d',
    tr('7天正常率', '7天正常率', '7d Healthy'),
    tr('过载', '過載', 'Load'),
    tr('最新检测', '最新檢測', 'Tested'),
  ];
  const lines = [
    headers.map(esc).join(','),
    ...rows.map((r) =>
      [r.account, r.badge, r.status, r.m5h, r.m7d, r.rate7d, r.load, r.testedAt]
        .map(esc)
        .join(','),
    ),
  ];
  return '\uFEFF' + lines.join('\r\n');
}

export function AccountVerdicts({
  busy,
  onTest,
  defaultModel,
  onTestAll,
  testAllCount,
  testAllDisabled,
  testAllTitle,
  onToggleCompare,
  compareActive,
  compareDisabled,
  liveMeters,
  focusTarget,
  onToggleExclude,
  onBatchExclude,
  onSaveRemark,
  onSyncCodexOrder,
  initialMethod,
  quickSettings,
  policy,
  provider: selectedProvider,
  onProviderChange,
  jobs,
  accounts,
  availableModels,
  monitoredModels,
  locale,
  onChange,
  renderDetails,
}: {
  provider: string;
  busy?: boolean;
  onTest?: (targets: Target[], method: TestMethod) => void;
  defaultModel?: string;
  onTestAll?: (method?: TestMethod) => void;
  testAllCount?: number;
  testAllDisabled?: boolean;
  testAllTitle?: string;
  onToggleCompare?: () => void;
  compareActive?: boolean;
  compareDisabled?: boolean;
  liveMeters?: Record<string, QuotaMeter[]>;
  focusTarget?: { account: string; model?: string; seq: number };
  onToggleExclude?: (key: string, excluded: boolean) => Promise<void>;
  onBatchExclude?: (keys: string[], excluded: boolean) => Promise<void>;
  onSaveRemark?: (
    accountId: string,
    remark: string,
  ) => Promise<{ ok: boolean; alias?: string; error?: string }>;
  onSyncCodexOrder?: () => Promise<boolean>;
  initialMethod?: TestMethod;
  quickSettings?: RunSettings;
  policy?: MonitorPolicy;
  onProviderChange: (provider: string) => void;
  jobs: Job[];
  accounts: Account[];
  availableModels: Model[];
  monitoredModels: string[];
  locale: Locale;
  onChange: VerdictChange;
  renderDetails: (
    result: TargetResult,
    demo: boolean | undefined,
    close: () => void,
  ) => React.ReactNode;
}) {
  const provider = resolveProvider(accounts, selectedProvider);
  const members = provider ? accounts.filter((account) => account.provider === provider) : [];
  const latest = useMemo(() => seriesByAccount(jobs, provider), [jobs, provider]);
  const peers = useMemo(() => comparisons(jobs), [jobs]);
  const performance = useMemo(() => performanceByResult(jobs), [jobs]);
  const tr = (a: string, b: string, c: string) => translate(locale, a, b, c);
  const [search, setSearch] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [confirmBatch, setConfirmBatch] = useState('');
  const [quickChoice, setQuickChoice] = useState<TestMethod>();
  const quickMethod = quickChoice ?? initialMethod ?? 'fingerprint';
  const [choosing, setChoosing] = useState('');
  const [chosen, setChosen] = useState('');
  const providerModels = availableModels.filter((m) => m.provider === provider);
  const available = new Set(availableModels.map((model) => model.id));
  const providers = new Set(availableModels.map((model) => model.provider));
  const unavailable = translate(locale, '暂无可用模型', '暫無可用模型', 'Model unavailable');
  const priority = [
    'high',
    'degraded',
    'volatile',
    'review',
    'drift',
    'broad',
    'recovering',
    'missed',
    'visual',
    ...failureKinds,
    'failed',
    'pending',
    'unavailable',
    'untested',
    'passed',
    'normal',
  ] as const;
  const displayOrder = [
    'high',
    'degraded',
    'volatile',
    'review',
    'recovering',
    'missed',
    'visual',
    'passed',
    ...failureKinds,
    'failed',
    'pending',
    'normal',
    'untested',
    'unavailable',
  ];
  const [filter, setFilter] = useState<
    | (typeof priority)[number]
    | 'review'
    | 'emptyNow'
    | 'starred'
    | 'badge:degraded'
    | 'badge:limited'
    | HealthFlag
  >();
  const [detail, setDetail] = useState<string>();
  const [detailModel, setDetailModel] = useState<string>();
  const [modelFilter, setModelFilter] = useState('');
  const [viewMode, setViewMode] = useState<'cards' | 'list'>(() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem('fp-overview-view') === 'list'
        ? 'list'
        : 'cards';
    } catch {
      return 'cards';
    }
  });
  const [sortBy, setSortBy] = useState<'issues' | 'healthy' | 'quota'>(() => {
    try {
      const v = typeof localStorage !== 'undefined' ? localStorage.getItem('fp-overview-sort') : null;
      return v === 'healthy' || v === 'quota' ? v : 'issues';
    } catch {
      return 'issues';
    }
  });
  const [syncState, setSyncState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [excludingKey, setExcludingKey] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [pickedKeys, setPickedKeys] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied'>('idle');
  const [editingRemark, setEditingRemark] = useState(false);
  const [remarkDraft, setRemarkDraft] = useState('');
  const [remarkBusy, setRemarkBusy] = useState(false);
  const [remarkError, setRemarkError] = useState('');
  const [showInsights, setShowInsights] = useState(false);
  const [insightDays, setInsightDays] = useState<7 | 30>(7);
  const [copiedId, setCopiedId] = useState('');
  const [flippingId, setFlippingId] = useState('');
  const [starred, setStarred] = useState<string[]>(() => {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('fp-starred-accounts') : null;
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const toggleStar = (key: string) => {
    setStarred((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      try {
        if (typeof localStorage !== 'undefined')
          localStorage.setItem('fp-starred-accounts', JSON.stringify(next));
      } catch {}
      return next;
    });
  };
  const starredSet = useMemo(() => new Set(starred), [starred]);
  const moreRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeMore = (ev: Event) => {
      const el = moreRef.current;
      if (el?.open && !ev.composedPath().includes(el)) el.open = false;
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && moreRef.current?.open) moreRef.current.open = false;
    };
    document.addEventListener('pointerdown', closeMore, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', closeMore, true);
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  const lastFocusSeq = useRef(0);
  const viewThumb = useSlidingThumb<HTMLDivElement>('button.on', [viewMode, locale]);
  const insightThumb = useSlidingThumb<HTMLDivElement>('button[aria-pressed="true"]', [
    insightDays,
    showInsights,
    locale,
  ]);
  const stability = useMemo(
    () => (showInsights && provider ? poolStabilityReport(jobs, members, provider, insightDays) : null),
    [showInsights, jobs, members, provider, insightDays],
  );
  const switchView = (mode: 'cards' | 'list') => {
    setViewMode(mode);
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('fp-overview-view', mode);
    } catch {}
  };
  const switchSort = (next: 'issues' | 'healthy' | 'quota') => {
    setSortBy(next);
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem('fp-overview-sort', next);
    } catch {}
  };
  const monitored = monitoredModels.filter((id) => id.split('/')[0] === provider);
  const choices = monitored.length
    ? monitored
    : [...new Set([...latest.values()].flatMap((results) => [...results.keys()]))];
  const selectedModel = choices.length > 1 && choices.includes(modelFilter) ? modelFilter : '';
  const rows = members
    .map((account) => {
      const key = accountKey(account);
      const results = latest.get(key);
      const models = selectedModel
        ? [selectedModel]
        : monitored.length
          ? monitored
          : [...(results?.keys() ?? [])];

      const recovered = new Set<string>();
      const quotaNow =
        account.quota && account.quota.validUntil > Date.now() ? account.quota.state : undefined;
      const health = models.map((model) => {
        const points = results?.get(model);
        return points?.length ? accountHealth(points, performance) : undefined;
      });
      const statuses = models.map((model) => {
        if (!available.has(model)) return 'unavailable';
        const series = results?.get(model);
        if (!series?.length) return 'untested';
        const point = series[0];
        if (point.result.skip && !point.verdict.override)
          return point.result.skip === 'quota' ? 'quota' : 'pending';
        if (
          point.result.steps &&
          point.verdict.automatic === 'pending' &&
          !point.verdict.probe &&
          !point.verdict.override
        )
          return 'review';
        if (point.verdict.automatic === 'degraded' && peers.get(point.result)?.broad)
          return 'broad';
        const assessment = summarize(series);
        if (assessment.recovered) recovered.add(model);
        return assessment.status;
      });
      const status =
        priority.find((s) => statuses.includes(s)) ??
        (providers.has(account.provider) ? 'untested' : 'unavailable');
      const flags = [
        ...new Set(health.flatMap((h, i) => (available.has(models[i]) ? (h?.flags ?? []) : []))),
      ];
      const flagged = health.findIndex(
        (h, i) => available.has(models[i]) && h?.flags.some((f) => filter === f),
      );
      const primary = models[flagged >= 0 ? flagged : statuses.indexOf(status)];
      const issues = models
        .filter(
          (model, i) =>
            available.has(model) &&
            (needsReview(statuses[i]) ||
              statuses[i] === 'review' ||
              statuses[i] === 'broad' ||
              !!health[i]?.flags.length),
        )
        .map((model) => ({ model, account: account.id, accountName: account.name }));
      return {
        key,
        account,
        results,
        models,
        health,
        flags,
        quotaNow,
        status: status === 'drift' || status === 'broad' ? ('review' as const) : status,
        primary,
        issues,
        statuses,
        recovered: recovered.has(primary),
      };
    })
    .sort((a, b) => {
      const starDiff = Number(starredSet.has(b.key)) - Number(starredSet.has(a.key));
      if (starDiff) return starDiff;
      if (sortBy === 'healthy') {
        const rank = (r: { account: Account; status: string }) => {
          if (r.account.badge === 'limited') return 2;
          if (r.account.badge === 'degraded' || ['degraded', 'high', 'missed'].includes(r.status))
            return 1;
          if (['failed', 'rate', 'limited', 'timeout', 'overload'].includes(r.status)) return 2;
          return 0;
        };
        return (
          rank(a) - rank(b) ||
          displayOrder.indexOf(a.status) - displayOrder.indexOf(b.status)
        );
      }
      if (sortBy === 'quota') {
        const scoreQuota = (k: string) => {
          const m = liveMeters?.[k];
          if (!m?.length) return -1;
          const seven = m.find((x) => x.label === '7d') ?? m[m.length - 1];
          const five = m.find((x) => x.label === '5h') ?? m[0];
          return seven.remaining * 1000 + five.remaining;
        };
        return (
          scoreQuota(b.key) - scoreQuota(a.key) ||
          displayOrder.indexOf(a.status) - displayOrder.indexOf(b.status)
        );
      }
      return (
        Number(b.flags.includes('frequent429')) - Number(a.flags.includes('frequent429')) ||
        displayOrder.indexOf(a.status) - displayOrder.indexOf(b.status)
      );
    });
  const matches = (row: (typeof rows)[number], value: typeof filter) =>
    value === 'emptyNow'
      ? row.quotaNow === 'empty'
      : value === 'starred'
        ? starredSet.has(row.key)
        : value === 'badge:degraded'
          ? row.account.badge === 'degraded'
          : value === 'badge:limited'
            ? row.account.badge === 'limited'
            : row.status === value || row.flags.some((f) => f === value);
  const activeFilter = rows.some((row) => matches(row, filter)) ? filter : undefined;
  const query = search.trim().toLowerCase();
  const visible = rows.filter(
    (row) =>
      (!activeFilter || matches(row, activeFilter)) &&
      (!onlyIssues || row.issues.length > 0) &&
      [row.account.id, row.account.name, row.account.provider, ...row.models]
        .join(' ')
        .toLowerCase()
        .includes(query),
  );
  const retests = visible.flatMap(({ account, issues, quotaNow, models, health }) => {
    if (quotaNow === 'empty') return [];
    const matchesAccount = [account.id, account.name, provider].some((value) =>
      value?.toLowerCase().includes(query),
    );
    return issues.filter(
      (t) =>
        (matchesAccount || t.model.toLowerCase().includes(query)) &&
        (!healthFlags.some((f) => f === activeFilter) ||
          health[models.indexOf(t.model)]?.flags.some((f) => f === activeFilter)),
    );
  });
  const affected = new Set(retests.map((t) => t.account));
  const attention = visible.filter((r) => r.issues.length);
  const signature = JSON.stringify([quickMethod, retests]);
  const currentRow = visible.find((row) => row.key === detail && row.models.length);
  useEffect(() => {
    setEditingRemark(false);
    setRemarkError('');
  }, [detail]);
  useEffect(() => {
    setPickedKeys((prev) => prev.filter((k) => rows.some((r) => r.key === k)));
  }, [provider]);
  useEffect(() => {
    if (!focusTarget || focusTarget.seq === lastFocusSeq.current) return;
    const hit = rows.find((r) => r.account.id === focusTarget.account);
    if (!hit) return;
    lastFocusSeq.current = focusTarget.seq;
    setFilter(undefined);
    setOnlyIssues(false);
    setSearch('');
    setBatchMode(false);
    setDetail(hit.key);
    if (focusTarget.model && hit.models.includes(focusTarget.model)) {
      setDetailModel(focusTarget.model);
    } else {
      setDetailModel(undefined);
    }
  }, [focusTarget?.seq, rows]);
  const warnings = new Set<Comparison>();
  for (const row of visible)
    for (const model of row.models) {
      const current = row.results?.get(model)?.[0];
      const group = current && peers.get(current.result);
      if (group?.broad && current?.verdict.automatic === 'degraded') warnings.add(group);
    }
  const labels = {
    ...signals(locale),
    ...healthLabels(locale),
    emptyNow: tr('当前无额度', '目前無額度', 'No quota now'),
    review: tr('待复核', '待複核', 'Review'),
    normal: tr('正常', '正常', 'Normal'),
    degraded: tr('疑似降智', '疑似降智', 'Suspected'),
    failed: tr('检测失败', '檢測失敗', 'Failed'),
    pending: tr('待确认', '待確認', 'Inconclusive'),
    untested: tr('未检测', '未檢測', 'Not tested'),
    unavailable,
  };
  const failureTitles: Partial<Record<(typeof rows)[number]['status'], string>> =
    failureHints(locale);
  const picker = (
    <ProviderPicker
      accounts={accounts}
      locale={locale}
      value={provider}
      onChange={onProviderChange}
    />
  );
  if (!members.length) {
    return (
      <div className="list account-picker">
        {picker}
        <p className="muted-line">
          {!accounts.length
            ? tr(
                'Magpie 暂无可识别的订阅账号。',
                'Magpie 暫無可識別的訂閱帳號。',
                'No discoverable subscription accounts.',
              )
            : tr(
                '选择供应商后，可查看账号状态、历史趋势和人工标记。',
                '選擇供應商後，可查看帳號狀態、歷史趨勢和人工標記。',
                'Choose a provider to view account status, trends and manual verdicts.',
              )}
        </p>
      </div>
    );
  }
  const normalCount = rows.filter((r) => matches(r, 'normal') || matches(r, 'passed')).length;
  const issueCount = rows.filter(
    (r) =>
      r.issues.length > 0 ||
      r.account.badge === 'degraded' ||
      r.account.badge === 'limited',
  ).length;
  const emptyCount = rows.filter((r) => matches(r, 'emptyNow')).length;
  const badgeDegradedCount = rows.filter((r) => r.account.badge === 'degraded').length;
  const badgeLimitedCount = rows.filter((r) => r.account.badge === 'limited').length;
  const starredCount = rows.filter((r) => starredSet.has(r.key)).length;
  const pickedSet = new Set(pickedKeys);
  const pickedRows = visible.filter((r) => pickedSet.has(r.key));
  const togglePick = (key: string) =>
    setPickedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  const buildExportRows = (): SummaryRow[] =>
    visible.map((row) => {
      const h = row.health[row.models.indexOf(row.primary)];
      const summary = row.results?.get(row.primary)?.[0];
      const meters = liveMeters?.[row.key] ?? [];
      const m5h = meters.find((m) => m.label === '5h');
      const m7d = meters.find((m) => m.label === '7d');
      const badgeLabel =
        row.account.badge === 'normal'
          ? tr('正常', '正常', 'Normal')
          : row.account.badge === 'degraded'
            ? tr('降智', '降智', 'Degraded')
            : row.account.badge === 'limited'
              ? tr('限流降智', '限流降智', 'Limited')
              : '—';
      const loadText = h?.total ? `${h.loads}/${h.total}` : '—';
      const testedAt = summary
        ? new Date(summary.job.createdAt).toLocaleString(locale, {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })
        : '—';
      return {
        account: stripLegacyLabel(row.account.name) || row.account.id,
        badge: badgeLabel,
        status: labels[row.status] ?? row.status,
        m5h: m5h ? `${m5h.remaining}%` : '—',
        m7d: m7d ? `${m7d.remaining}%` : '—',
        rate7d: h?.healthyRate !== undefined ? `${h.healthyRate}%` : '—',
        load: loadText,
        testedAt,
      };
    });
  const copySummary = async () => {
    const md = buildSummaryMarkdown(buildExportRows(), locale);
    try {
      await navigator.clipboard.writeText(md);
      setCopyState('copied');
      setTimeout(() => setCopyState('idle'), 2000);
    } catch {}
  };
  const downloadCsv = () => {
    const csv = buildSummaryCsv(buildExportRows(), locale);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fingerprint-summary-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="account-verdicts">
      <div className="overview-kpis" role="group" aria-label={tr('状态总览', '狀態總覽', 'Status summary')}>
        <button
          type="button"
          className="kpi-card kpi-total"
          aria-pressed={!activeFilter && !onlyIssues}
          onClick={() => {
            setFilter(undefined);
            setOnlyIssues(false);
            setSearch('');
          }}
        >
          <span className="kpi-label">{tr('监控中账号', '監控中帳號', 'Monitored accounts')}</span>
          <span className="kpi-value">
            {members.length} <small>{provider}</small>
          </span>
        </button>
        <button
          type="button"
          className="kpi-card kpi-normal"
          aria-pressed={activeFilter === 'normal'}
          onClick={() => {
            setFilter(activeFilter === 'normal' ? undefined : 'normal');
            setOnlyIssues(false);
          }}
        >
          <span className="kpi-label">{tr('状态正常', '狀態正常', 'Normal')}</span>
          <span className="kpi-value">{normalCount}</span>
        </button>
        <button
          type="button"
          className={'kpi-card kpi-issues' + (issueCount > 0 ? ' has-issues' : '')}
          aria-pressed={onlyIssues}
          onClick={() => {
            setOnlyIssues(!onlyIssues);
            setFilter(undefined);
          }}
        >
          <span className="kpi-label">{tr('疑似降智 / 限流', '疑似降智 / 限流', 'Suspected / issues')}</span>
          <span className="kpi-value">{issueCount}</span>
        </button>
        <button
          type="button"
          className="kpi-card kpi-empty"
          aria-pressed={activeFilter === 'emptyNow'}
          onClick={() => {
            setFilter(activeFilter === 'emptyNow' ? undefined : 'emptyNow');
            setOnlyIssues(false);
          }}
        >
          <span className="kpi-label">{tr('当前无额度', '目前無額度', 'No quota now')}</span>
          <span className="kpi-value">{emptyCount}</span>
        </button>
      </div>
      <div className="lab-filters">
        <label>
          <MagnifyingGlass size={14} />
          <input
            type="search"
            placeholder={tr('搜索账号或模型', '搜尋帳號或模型', 'Search accounts or models')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div
          ref={viewThumb.ref}
          className={'view-mode-switch' + (viewThumb.hasThumb ? ' has-thumb' : '')}
          role="group"
          aria-label={tr('显示视图', '顯示檢視', 'Display mode')}
        >
          {viewThumb.style && (
            <span className="seg-thumb" style={viewThumb.style} aria-hidden="true" />
          )}
          <button
            type="button"
            className={viewMode === 'cards' ? 'on' : ''}
            aria-pressed={viewMode === 'cards'}
            onClick={() => switchView('cards')}
          >
            {tr('卡片', '卡片', 'Cards')}
          </button>
          <button
            type="button"
            className={viewMode === 'list' ? 'on' : ''}
            aria-pressed={viewMode === 'list'}
            onClick={() => switchView('list')}
          >
            {tr('列表', '清單', 'List')}
          </button>
        </div>
        {picker}
        {choices.length > 1 && (
          <div className="comparison-filter">
            <AppMenu
              label={tr('按模型筛选', '按模型篩選', 'Filter by model')}
              value={selectedModel}
              options={[
                { value: '', label: tr('全部模型', '全部模型', 'All models') },
                ...choices.map((id) => ({
                  value: id,
                  label:
                    availableModels.find((m) => m.id === id)?.name ?? id.slice(provider.length + 1),
                })),
              ]}
              onChange={(value) => {
                setModelFilter(value);
                setDetail(undefined);
                setDetailModel(undefined);
                setFilter(undefined);
                setConfirmBatch('');
              }}
            />
          </div>
        )}
        {onTest && (
          <MethodPicker
            compact
            savedMethod={initialMethod}
            locale={locale}
            method={quickMethod}
            onChange={setQuickChoice}
          />
        )}
        <div className="toolbar-actions">
          {onToggleCompare && (
            <button
              type="button"
              className="secondary-button"
              disabled={compareDisabled}
              aria-expanded={compareActive}
              onClick={onToggleCompare}
            >
              {tr('对比', '比較', 'Compare')}
            </button>
          )}
          {onTest && (
            <button
              type="button"
              className="secondary-button retry-issues"
              disabled={busy || !affected.size}
              onClick={() => setConfirmBatch(signature)}
            >
              {tr('复测异常', '複測異常', 'Retest issues')} · {affected.size}
            </button>
          )}
          {onTestAll && (
            <button
              type="button"
              className="primary-button"
              disabled={testAllDisabled}
              title={testAllTitle}
              onClick={() => onTestAll(quickMethod)}
            >
              {tr('一键检测全部', '一鍵檢測全部', 'Test all')}
              {testAllCount ? ' · ' + testAllCount : ''}
            </button>
          )}
        </div>
      </div>
      {onTest && retests.length > 0 && signature === confirmBatch && (
        <div className="lab-flex quick-progress">
          <span>
            {provider} · {affected.size} {tr('个账号', '個帳號', 'accounts')} · {retests.length}{' '}
            {tr('个异常组合', '個異常組合', 'affected pairs')} · {tr('预计', '預計', 'Est.')}{' '}
            {requestRange({ ...quickSettings, method: quickMethod } as RunSettings, retests.length)}{' '}
            {tr('次请求', '次請求', 'requests')} · {methodLabel(quickMethod, locale)}
          </span>
          <div className="lab-flex">
            <button type="button" className="secondary-button" onClick={() => setConfirmBatch('')}>
              {tr('取消', '取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={busy}
              onClick={() => {
                setConfirmBatch('');
                onTest(retests, quickMethod);
              }}
            >
              {tr('开始复测', '開始複測', 'Retest')}
            </button>
          </div>
        </div>
      )}
      <div className="lab-stats">
        <button
          type="button"
          aria-pressed={!activeFilter && !onlyIssues}
          onClick={() => {
            setFilter(undefined);
            setOnlyIssues(false);
            setSearch('');
          }}
        >
          {tr('全部', '全部', 'All')} <strong>{members.length}</strong>
        </button>
        {starredCount > 0 && (
          <button
            type="button"
            className="starred-filter"
            aria-pressed={activeFilter === 'starred'}
            onClick={() => {
              setFilter(activeFilter === 'starred' ? undefined : 'starred');
              setOnlyIssues(false);
            }}
          >
            ★ {tr('星标', '星標', 'Starred')} <strong>{starredCount}</strong>
          </button>
        )}
        {badgeDegradedCount > 0 && (
          <button
            type="button"
            className="degraded"
            aria-pressed={activeFilter === 'badge:degraded'}
            onClick={() => {
              setFilter(activeFilter === 'badge:degraded' ? undefined : 'badge:degraded');
              setOnlyIssues(false);
            }}
          >
            {tr('降智', '降智', 'Degraded')} <strong>{badgeDegradedCount}</strong>
          </button>
        )}
        {badgeLimitedCount > 0 && (
          <button
            type="button"
            className="failed"
            aria-pressed={activeFilter === 'badge:limited'}
            onClick={() => {
              setFilter(activeFilter === 'badge:limited' ? undefined : 'badge:limited');
              setOnlyIssues(false);
            }}
          >
            {tr('限流降智', '限流降智', 'Limited')} <strong>{badgeLimitedCount}</strong>
          </button>
        )}
        {(
          [
            ...healthFlags,
            'emptyNow',
            'passed',
            'missed',
            'visual',
            'normal',
            'high',
            'degraded',
            'volatile',
            'review',
            'recovering',
            'pending',
            ...failureKinds,
            'failed',
            'untested',
            'unavailable',
          ] as const
        ).map((status) => {
          const count = rows.filter((row) => matches(row, status)).length;
          if (!count) return null;
          return (
            <button
              type="button"
              key={status}
              className={status}
              aria-pressed={activeFilter === status}
              aria-label={labels[status] + ' · ' + count}
              onClick={() => {
                setFilter(activeFilter === status ? undefined : status);
                setOnlyIssues(false);
              }}
            >
              {labels[status]} <strong>{count}</strong>
            </button>
          );
        })}
        <div className="overview-sub-tools">
          {visible.length !== members.length && (
            <span className="filter-ratio">
              {visible.length} / {members.length}
            </span>
          )}
          <button
            type="button"
            className="sub-tool-btn"
            title={tr('切换卡片排序方式', '切換卡片排序方式', 'Change card sort order')}
            onClick={() =>
              switchSort(sortBy === 'issues' ? 'healthy' : sortBy === 'healthy' ? 'quota' : 'issues')
            }
          >
            {sortBy === 'issues'
              ? tr('排序：异常优先', '排序：異常優先', 'Sort: Issues')
              : sortBy === 'healthy'
                ? tr('排序：正常优先', '排序：正常優先', 'Sort: Healthy')
                : tr('排序：额度优先', '排序：額度優先', 'Sort: Quota')}
          </button>
          <button
            type="button"
            className={'sub-tool-btn' + (showInsights ? ' is-on' : '')}
            aria-pressed={showInsights}
            disabled={!jobs.length}
            onClick={() => setShowInsights((v) => !v)}
          >
            {tr('稳定度', '穩定度', 'Stability')}
          </button>
          <button
            type="button"
            className={'sub-tool-btn' + (batchMode ? ' is-on' : '')}
            aria-pressed={batchMode}
            onClick={() => {
              setBatchMode((v) => !v);
              setPickedKeys([]);
            }}
          >
            {batchMode ? tr('退出批量', '退出批次', 'Done') : tr('批量操作', '批次操作', 'Select')}
          </button>
          <details ref={moreRef} className="sub-more-menu">
            <summary className="sub-tool-btn">
              {copyState === 'copied'
                ? tr('已复制汇总', '已複製彙總', 'Copied')
                : syncState === 'done'
                  ? tr('已同步排序', '已同步排序', 'Synced')
                  : tr('更多', '更多', 'More')}
              <CaretDown size={10} weight="bold" aria-hidden="true" />
            </summary>
            <div className="sub-more-pop" role="menu">
              {provider === 'codex' && onSyncCodexOrder && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={syncState === 'busy'}
                  onClick={async () => {
                    if (moreRef.current) moreRef.current.open = false;
                    setSyncState('busy');
                    try {
                      await onSyncCodexOrder();
                      setSyncState('done');
                      setTimeout(() => setSyncState('idle'), 2000);
                    } catch {
                      setSyncState('idle');
                    }
                  }}
                >
                  {syncState === 'busy'
                    ? tr('同步中…', '同步中…', 'Syncing…')
                    : tr('同步 Magpie 排序', '同步 Magpie 排序', 'Sync Magpie order')}
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                disabled={!visible.length}
                onClick={() => {
                  if (moreRef.current) moreRef.current.open = false;
                  void copySummary();
                }}
              >
                {tr('复制汇总 (Markdown)', '複製彙總 (Markdown)', 'Copy summary (MD)')}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!visible.length}
                onClick={() => {
                  if (moreRef.current) moreRef.current.open = false;
                  downloadCsv();
                }}
              >
                {tr('导出 CSV 表格', '匯出 CSV 表格', 'Export CSV')}
              </button>
            </div>
          </details>
        </div>
      </div>
      {showInsights && stability && (
        <section
          className="pool-insights"
          aria-label={tr('账号池稳定度统计', '帳號池穩定度統計', 'Pool stability insights')}
        >
          <header className="insights-head">
            <div className="insights-title">
              <strong>{tr('账号池健康统计', '帳號池健康統計', 'Pool stability insights')}</strong>
              <span className="lab-meta">
                {stability.peakHour != null && stability.peakCount > 0
                  ? tr(
                      `高发异常时段 ${String(stability.peakHour).padStart(2, '0')}:00–${String((stability.peakHour + 1) % 24).padStart(2, '0')}:00（${stability.peakCount} 次）`,
                      `高發異常時段 ${String(stability.peakHour).padStart(2, '0')}:00–${String((stability.peakHour + 1) % 24).padStart(2, '0')}:00（${stability.peakCount} 次）`,
                      `Peak issue hour ${String(stability.peakHour).padStart(2, '0')}:00 (${stability.peakCount})`,
                    )
                  : tr('统计窗口内暂无异常高峰', '統計視窗內暫無異常高峰', 'No issue peak in window')}
              </span>
            </div>
            <div className="insights-actions">
              <div
                ref={insightThumb.ref}
                className={'insight-range' + (insightThumb.hasThumb ? ' has-thumb' : '')}
                role="group"
                aria-label={tr('统计范围', '統計範圍', 'Window')}
              >
                {insightThumb.style && (
                  <span className="seg-thumb" style={insightThumb.style} aria-hidden="true" />
                )}
                {([7, 30] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={insightDays === d}
                    onClick={() => setInsightDays(d)}
                  >
                    {d === 7 ? tr('近 7 天', '近 7 天', '7 d') : tr('近 30 天', '近 30 天', '30 d')}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="sub-tool-btn"
                onClick={() => setShowInsights(false)}
              >
                {tr('收起', '收合', 'Hide')}
              </button>
            </div>
          </header>
          <div className="insights-grid">
            <div className="insights-col">
              <div className="insights-subhead">
                <span>{tr('正常率排行', '正常率排行', 'Stability ranking')}</span>
                <small>{tr('按正常率从高到低', '按正常率由高至低', 'Highest first')}</small>
              </div>
              {stability.ranking.length ? (
                <ul className="insight-rank-list">
                  {stability.ranking.slice(0, 8).map((item) => {
                    const clean = stripLegacyLabel(item.name) || item.id;
                    return (
                      <li key={item.id} className="insight-rank-row">
                        <span className="insight-rank-name" title={item.id}>
                          {clean}
                        </span>
                        <span className="tl-mini-strip" aria-hidden="true">
                          {accountTimelineBars(jobs, provider, item.id, 20).map((b, bi) => (
                            <i
                              key={b.jobId + '-' + bi}
                              className={'tl-cell ' + b.state}
                              title={`${b.at.slice(0, 16).replace('T', ' ')} · ${b.label}`}
                            />
                          ))}
                        </span>
                        <span className="insight-bar-track" aria-hidden="true">
                          <i
                            className={
                              item.rate >= 80 ? 'ok' : item.rate >= 50 ? 'mid' : 'low'
                            }
                            style={{ width: `${item.rate}%` }}
                          />
                        </span>
                        <strong className="insight-rank-rate">{item.rate}%</strong>
                        <small className="insight-rank-meta">
                          {item.healthy}/{item.total}
                          {item.rate429 > 0 ? ` · 429×${item.rate429}` : ''}
                        </small>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="lab-meta">
                  {tr('当前时间窗口内暂无有效检测记录。', '目前時間視窗內暫無有效檢測記錄。', 'No usable records in this window.')}
                </p>
              )}
            </div>
            <div className="insights-col">
              <div className="insights-subhead">
                <span>{tr('24 小时异常分布', '24 小時異常分佈', '24h issue distribution')}</span>
                <small>
                  {tr(
                    `累计 ${stability.totalIssues} 次异常`,
                    `累計 ${stability.totalIssues} 次異常`,
                    `${stability.totalIssues} issues`,
                  )}
                </small>
              </div>
              <div className="insight-hours" role="img" aria-label={tr('24 小时异常分布图', '24 小時異常分佈圖', '24-hour issue chart')}>
                {stability.hourlyIssues.map((count, hr) => {
                  const pctH = stability.peakCount
                    ? Math.round((count / stability.peakCount) * 100)
                    : 0;
                  const isPeak = stability.peakHour === hr && count > 0;
                  return (
                    <span
                      key={hr}
                      className={'insight-hour-col' + (isPeak ? ' is-peak' : '')}
                      title={`${String(hr).padStart(2, '0')}:00–${String((hr + 1) % 24).padStart(2, '0')}:00 · ${count} ${tr('次异常', '次異常', 'issues')}`}
                    >
                      <i style={{ height: `${count ? Math.max(12, pctH) : 4}%` }} />
                    </span>
                  );
                })}
              </div>
              <div className="insight-hours-axis" aria-hidden="true">
                <span>00</span>
                <span>06</span>
                <span>12</span>
                <span>18</span>
                <span>23</span>
              </div>
            </div>
          </div>
        </section>
      )}
      {batchMode && (
        <div className="batch-bar" role="region" aria-label={tr('批量操作', '批次操作', 'Batch actions')}>
          <span className="batch-count">
            {tr(
              `已选 ${pickedRows.length} / ${visible.length}`,
              `已選 ${pickedRows.length} / ${visible.length}`,
              `${pickedRows.length} / ${visible.length} selected`,
            )}
          </span>
          <button
            type="button"
            className="sub-tool-btn"
            onClick={() =>
              setPickedKeys(
                pickedRows.length === visible.length ? [] : visible.map((r) => r.key),
              )
            }
          >
            {pickedRows.length === visible.length
              ? tr('取消全选', '取消全選', 'Clear')
              : tr('全选当前', '全選目前', 'Select all')}
          </button>
          {onTest && (
            <button
              type="button"
              className="sub-tool-btn primary-chip"
              disabled={busy || batchBusy || !pickedRows.length}
              onClick={() => {
                const fallbackModel = providerModels[0]?.id;
                const targets: Target[] = pickedRows.flatMap((r) => {
                  const m = available.has(r.primary) ? r.primary : fallbackModel;
                  return m
                    ? [{ model: m, account: r.account.id, accountName: r.account.name }]
                    : [];
                });
                if (targets.length) {
                  onTest(targets, quickMethod);
                  setBatchMode(false);
                  setPickedKeys([]);
                }
              }}
            >
              {tr('批量复测', '批次複測', 'Retest')}
            </button>
          )}
          <button
            type="button"
            className="sub-tool-btn"
            disabled={batchBusy || !pickedRows.length}
            onClick={async () => {
              setBatchBusy(true);
              try {
                for (const r of pickedRows) {
                  const e = r.results?.get(r.primary)?.[0];
                  if (e) await onChange(e.job.id, e.result.id, 'normal');
                }
              } finally {
                setBatchBusy(false);
              }
            }}
          >
            {tr('标为正常', '標為正常', 'Mark normal')}
          </button>
          <button
            type="button"
            className="sub-tool-btn"
            disabled={batchBusy || !pickedRows.length}
            onClick={async () => {
              setBatchBusy(true);
              try {
                for (const r of pickedRows) {
                  const e = r.results?.get(r.primary)?.[0];
                  if (e) await onChange(e.job.id, e.result.id, 'degraded');
                }
              } finally {
                setBatchBusy(false);
              }
            }}
          >
            {tr('标为降智', '標為降智', 'Mark degraded')}
          </button>
          {policy && onBatchExclude && (
            <>
              <button
                type="button"
                className="sub-tool-btn"
                disabled={batchBusy || !pickedRows.length}
                onClick={async () => {
                  setBatchBusy(true);
                  try {
                    await onBatchExclude(
                      pickedRows.map((r) => r.key),
                      true,
                    );
                  } finally {
                    setBatchBusy(false);
                  }
                }}
              >
                {tr('排除巡检', '排除巡檢', 'Exclude')}
              </button>
              <button
                type="button"
                className="sub-tool-btn"
                disabled={batchBusy || !pickedRows.length}
                onClick={async () => {
                  setBatchBusy(true);
                  try {
                    await onBatchExclude(
                      pickedRows.map((r) => r.key),
                      false,
                    );
                  } finally {
                    setBatchBusy(false);
                  }
                }}
              >
                {tr('恢复巡检', '恢復巡檢', 'Include')}
              </button>
            </>
          )}
        </div>
      )}
      <div className={'overview-content' + (currentRow ? ' has-detail' : '')}>
        <div className="overview-table">
          {!visible.length ? (
            <p className="list verdict-record">
              {tr('没有符合条件的账号', '沒有符合條件的帳號', 'No matching accounts')}
            </p>
          ) : (
            <div className={'list status-list ' + (viewMode === 'cards' ? 'view-cards' : 'view-list')}>
              <div
                className={'status-columns status-head' + (onTest ? ' has-actions' : '')}
                aria-hidden="true"
              >
                <span>{tr('账号 / 模型', '帳號 / 模型', 'Account / model')}</span>
                <span>{tr('能力 / 服务', '能力 / 服務', 'Ability / service')}</span>
                <span>{tr('指纹', '指紋', 'Match')}</span>
                <span>{tr('速度', '速度', 'Speed')}</span>
                <span
                  title={tr(
                    '最近 7 天有额度时出现 429 的轮次',
                    '最近 7 天有額度時出現 429 的輪次',
                    '429 with quota in 7 days',
                  )}
                >
                  {tr('有额 429', '有額 429', '429')}
                </span>
                <span>{tr('过载', '過載', 'Load')}</span>
                <span className="spark">{tr('近期趋势', '近期趨勢', 'Trend')}</span>
                <span className="status-time">{tr('检测时间', '檢測時間', 'Tested')}</span>
              </div>
              {visible.map(
                ({
                  key,
                  account,
                  models,
                  results,
                  status: overall,
                  primary,
                  statuses,
                  recovered,
                  health,
                  quotaNow,
                }) => {
                  const h = health[models.indexOf(primary)];
                  const current = statuses[models.indexOf(primary)];
                  const status =
                    current === 'drift' || current === 'broad' ? 'review' : (current ?? overall);
                  const series = results?.get(primary) ?? [];
                  const summary = series[0];
                  const capability = series.find(
                    (p) =>
                      p.verdict.override ||
                      (!p.result.skip &&
                        p.verdict.automatic !== 'failed' &&
                        p.verdict.probe !== 'visual'),
                  );
                  const service =
                    quotaNow === 'empty'
                      ? labels.emptyNow
                      : summary?.result.skip
                        ? skipText(summary.result.skip, locale)
                        : summary?.verdict.automatic === 'failed'
                          ? labels[summary.verdict.failure ?? 'failed']
                          : h?.flags.length
                            ? labels[h.flags[0]]
                            : summary
                              ? tr('服务正常', '服務正常', 'Service OK')
                              : '—';
                  const expanded = detail === key;
                  const name = stripLegacyLabel(account.name) || account.id;
                  const modelName = (id: string) => id.slice(account.provider.length + 1);
                  const caption = tr('趋势与详情', '趨勢與詳情', 'Trend & details');
                  const timestamp = summary && new Date(summary.job.createdAt);
                  const stale = !!(
                    h?.last &&
                    policy?.maxAgeHours &&
                    Date.now() - Date.parse(h.last.job.createdAt) > policy.maxAgeHours * 3600000
                  );
                  const excluded = policy?.excluded?.includes(key);
                  const testModel = available.has(primary)
                    ? primary
                    : defaultModel && available.has(defaultModel)
                      ? defaultModel
                      : undefined;
                  const isStarred = starredSet.has(key);
                  const run = (id: string) => {
                    setChoosing('');
                    setConfirmBatch('');
                    onTest?.(
                      [{ model: id, account: account.id, accountName: account.name }],
                      quickMethod,
                    );
                  };
                  const picked = pickedSet.has(key);
                  const interactive = models.length > 0 || batchMode;
                  const emailText = account.id.split(' · ')[0];
                  const isNormalNow =
                    account.badge === 'normal' ||
                    (!account.badge && (status === 'normal' || status === 'passed'));
                  const nextQuickStatus: ManualVerdict = isNormalNow ? 'degraded' : 'normal';
                  return (
                    <article
                      className={
                        'status-item' +
                        (expanded ? ' is-selected' : '') +
                        (batchMode && picked ? ' is-picked' : '') +
                        (isStarred ? ' is-starred' : '')
                      }
                      key={key}
                    >
                      <div className={onTest ? 'status-actions' : ''}>
                        <div
                          className="status-columns status-row"
                          {...(interactive
                            ? {
                                role: 'button' as const,
                                tabIndex: 0,
                                'aria-expanded': batchMode ? undefined : expanded,
                                'aria-pressed': batchMode ? picked : undefined,
                                title: batchMode
                                  ? tr('点击勾选或取消勾选', '點擊勾選或取消勾選', 'Toggle selection')
                                  : caption,
                                onClick: () => {
                                  if (batchMode) {
                                    togglePick(key);
                                    return;
                                  }
                                  setDetail(expanded ? undefined : key);
                                  setDetailModel(undefined);
                                },
                                onKeyDown: (ev: React.KeyboardEvent) => {
                                  if (ev.key === 'Enter' || ev.key === ' ') {
                                    ev.preventDefault();
                                    if (batchMode) {
                                      togglePick(key);
                                      return;
                                    }
                                    setDetail(expanded ? undefined : key);
                                    setDetailModel(undefined);
                                  }
                                },
                              }
                            : {})}
                        >
                          <span className="health-identity">
                            <span
                              className="status-name"
                              title={name === account.id ? name : name + ' · ' + account.id}
                            >
                              {batchMode && (
                                <span
                                  className={'pick-dot' + (picked ? ' on' : '')}
                                  aria-hidden="true"
                                >
                                  {picked ? '✓' : ''}
                                </span>
                              )}
                              {excluded && (
                                <small className="skip-tag">
                                  {tr('已排除', '已排除', 'Excluded')}
                                </small>
                              )}
                              <span className="status-name-text">{name}</span>
                              {account.badge&&<StatusBadge badge={account.badge} locale={locale}/>}
                            </span>
                            <span className="status-model" title={primary}>
                              {quotaNow === 'empty' && (
                                <small className="quota-empty">{labels.emptyNow}</small>
                              )}
                              <span>
                                {summary?.job.config.method &&
                                  methodLabel(summary.job.config.method, locale) + ' · '}
                                {primary ? modelName(primary) : '—'}
                              </span>
                              {models.length > 1 && <small>+{models.length - 1}</small>}
                            </span>
                            {liveMeters?.[key]?.length ? (
                              <span className="card-meters">
                                {liveMeters[key].map((m) => (
                                  <span
                                    key={m.label}
                                    className="card-meter"
                                    title={
                                      m.resetsAt
                                        ? `${m.label} ${tr('剩余', '剩餘', 'left')} ${m.remaining}% · ${tr('重置于', '重置於', 'Resets')} ${new Date(m.resetsAt).toLocaleString(locale)}`
                                        : `${m.label} ${tr('剩余', '剩餘', 'left')} ${m.remaining}%`
                                    }
                                  >
                                    <span className="card-meter-head">
                                      <span>{m.label}</span>
                                      <strong>{m.remaining}%</strong>
                                    </span>
                                    <span className="card-meter-track">
                                      <i
                                        className={
                                          m.remaining <= 10
                                            ? 'low'
                                            : m.remaining <= 25
                                              ? 'mid'
                                              : 'ok'
                                        }
                                        style={{ width: `${m.remaining}%` }}
                                      />
                                    </span>
                                  </span>
                                ))}
                              </span>
                            ) : null}
                          </span>
                          <span className="status-mark">
                            {summary &&
                            !summary.verdict.override &&
                            (summary.result.skip || summary.verdict.automatic === 'failed') ? (
                              capability ? (
                                <span
                                  title={new Date(capability.job.createdAt).toLocaleString(locale)}
                                >
                                  <VerdictBadge
                                    locale={locale}
                                    method={capability.result.probeMethod}
                                    verdict={capability.verdict}
                                  />{' '}
                                  <small>{tr('上次', '上次', 'Prior')}</small>
                                </span>
                              ) : (
                                <span className="lab-meta">{labels.untested}</span>
                              )
                            ) : recovered ? (
                              <span className="verdict-badge normal">
                                {tr('已恢复', '已恢復', 'Recovered')}
                              </span>
                            ) : summary &&
                              status !== 'unavailable' &&
                              status !==
                                (summary.verdict.failure ??
                                  (summary.verdict.automatic === 'degraded'
                                    ? 'degraded'
                                    : (summary.verdict.probe ?? summary.verdict.automatic))) &&
                              !summary.verdict.override ? (
                              <span
                                className={'verdict-badge ' + status}
                                title={labels[statuses[models.indexOf(primary)]]}
                              >
                                {labels[status]}
                              </span>
                            ) : summary && status !== 'unavailable' ? (
                              <VerdictBadge
                                verdict={summary.verdict}
                                locale={locale}
                                method={summary.result.probeMethod}
                              />
                            ) : (
                              <span className="lab-meta">{labels[status]}</span>
                            )}
                            <small
                              className={
                                summary?.verdict.failure
                                  ? 'verdict-badge ' + summary.verdict.failure + ' service-state'
                                  : 'service-state'
                              }
                            >
                              {service}
                            </small>
                            {!batchMode && (
                              <span className="card-quick-ops">
                                <button
                                  type="button"
                                  className={'card-op-btn' + (isStarred ? ' is-starred' : '')}
                                  aria-pressed={isStarred}
                                  title={
                                    isStarred
                                      ? tr('取消星标置顶', '取消星標置頂', 'Unstar account')
                                      : tr('星标置顶为主力号', '星標置頂為主力號', 'Star & pin account')
                                  }
                                  aria-label={tr('星标置顶', '星標置頂', 'Star account')}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    toggleStar(key);
                                  }}
                                >
                                  <Star size={11} weight={isStarred ? 'fill' : 'regular'} />
                                </button>
                                <button
                                  type="button"
                                  className={'card-op-btn' + (copiedId === key ? ' is-ok' : '')}
                                  title={
                                    copiedId === key
                                      ? tr('已复制邮箱', '已複製信箱', 'Copied')
                                      : tr('复制账号邮箱', '複製帳號信箱', 'Copy account email')
                                  }
                                  aria-label={tr('复制账号邮箱', '複製帳號信箱', 'Copy email')}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    void navigator.clipboard?.writeText(emailText).then(() => {
                                      setCopiedId(key);
                                      setTimeout(() => setCopiedId((cur) => (cur === key ? '' : cur)), 1500);
                                    });
                                  }}
                                >
                                  {copiedId === key ? <Check size={11} weight="bold" /> : <Copy size={11} />}
                                </button>
                                {summary && (
                                  <button
                                    type="button"
                                    className="card-op-btn"
                                    disabled={flippingId === key}
                                    title={
                                      nextQuickStatus === 'normal'
                                        ? tr('快捷标为正常', '快捷標為正常', 'Quick mark normal')
                                        : tr('快捷标为降智', '快捷標為降智', 'Quick mark degraded')
                                    }
                                    onClick={async (ev) => {
                                      ev.stopPropagation();
                                      setFlippingId(key);
                                      try {
                                        await onChange(
                                          summary.job.id,
                                          summary.result.id,
                                          nextQuickStatus,
                                        );
                                      } finally {
                                        setFlippingId('');
                                      }
                                    }}
                                  >
                                    {nextQuickStatus === 'normal'
                                      ? tr('标正常', '標正常', 'Normal')
                                      : tr('标降智', '標降智', 'Degraded')}
                                  </button>
                                )}
                              </span>
                            )}
                          </span>
                          <span
                            className="status-score"
                            data-label={tr('指纹', '指紋', 'Fingerprint')}
                            title={
                              h?.last
                                ? labels[h.last.verdict.automatic] +
                                  ' · ' +
                                  new Date(h.last.job.createdAt).toLocaleString(locale)
                                : undefined
                            }
                          >
                            {h?.last ? (
                              <>
                                {score(h.last)}
                                {h.last !== summary && <small>{tr('上次', '上次', 'Prior')}</small>}
                              </>
                            ) : (
                              '—'
                            )}
                            {stale && <small>{tr('已过期', '已過期', 'Stale')}</small>}
                          </span>
                          <HealthCells health={h} locale={locale} />
                          <span className="spark" aria-hidden="true">
                            {(results?.get(primary)?.length ?? 0) < 2
                              ? '—'
                              : results
                                  ?.get(primary)
                                  ?.slice(0, 10)
                                  .reverse()
                                  .map((p) => (
                                    <i
                                      key={p.job.id}
                                      className={statusOf(p)}
                                      title={labels[statusOf(p)] + ' · ' + score(p)}
                                      style={{
                                        height:
                                          (p.verdict.expected
                                            ? Math.max(
                                                3,
                                                Math.round(p.verdict.expected.probability * 20),
                                              )
                                            : 2) + 'px',
                                      }}
                                    />
                                  ))}
                          </span>
                          <span className="status-time" title={timestamp?.toLocaleString(locale)}>
                            {timestamp
                              ? timestamp.toLocaleString(locale, {
                                  month: '2-digit',
                                  day: '2-digit',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  hour12: false,
                                })
                              : '—'}
                          </span>
                          {models.length > 0 && (
                            <CaretDown size={14} aria-hidden="true" className="status-caret" />
                          )}
                        </div>
                        {onTest && (
                          <button
                            type="button"
                            className="row-test"
                            disabled={busy || !providerModels.length}
                            title={
                              name +
                              ' · ' +
                              (testModel ?? tr('选择模型', '選擇模型', 'Choose model'))
                            }
                            onClick={() => {
                              if (testModel) run(testModel);
                              else {
                                setChoosing(choosing === key ? '' : key);
                                setChosen('');
                              }
                            }}
                          >
                            {summary && testModel
                              ? tr('复测', '複測', 'Retest')
                              : tr('检测', '檢測', 'Test')}
                          </button>
                        )}
                      </div>
                      {choosing === key && !testModel && (
                        <div className="choose-test">
                          <AppMenu
                            label={tr('检测模型', '檢測模型', 'Test model')}
                            placeholder={tr('选择模型', '選擇模型', 'Choose model')}
                            value={chosen}
                            options={providerModels.map((m) => ({ label: m.name, value: m.id }))}
                            onChange={setChosen}
                          />
                          <button
                            className="secondary-button"
                            disabled={busy || !available.has(chosen)}
                            onClick={() => run(chosen)}
                          >
                            {tr('开始检测', '開始檢測', 'Test now')}
                          </button>
                        </div>
                      )}
                    </article>
                  );
                },
              )}
            </div>
          )}
        </div>
        <aside className="overview-side">
          {currentRow
            ? (() => {
                const { account, models, results, primary, statuses } = currentRow;
                const name = stripLegacyLabel(account.name) || account.id;
                const model = detailModel && models.includes(detailModel) ? detailModel : primary;
                const modelName = (id: string) => id.slice(account.provider.length + 1);
                const points = results?.get(model) ?? [];
                const entry = points[0];
                return (
                  <AccountPanel
                    key={currentRow.key}
                    title={name}
                    close={() => setDetail(undefined)}
                    label={tr('关闭详情', '關閉詳情', 'Close details')}
                  >
                    <div className="drawer-meta-row">
                      <strong className={'verdict-badge ' + statuses[models.indexOf(model)]}>
                        {labels[statuses[models.indexOf(model)]]}
                      </strong>
                      {name !== account.id && <small className="lab-meta">{account.id}</small>}
                      {account.provider === 'codex' && onSaveRemark && !editingRemark && (
                        <button
                          type="button"
                          className="sub-tool-btn remark-trigger"
                          onClick={() => {
                            const custom = stripLegacyLabel(account.name);
                            setRemarkDraft(custom === account.id ? '' : custom);
                            setRemarkError('');
                            setEditingRemark(true);
                          }}
                        >
                          {tr('编辑备注', '編輯備註', 'Edit note')}
                        </button>
                      )}
                    </div>
                    {account.provider === 'codex' && onSaveRemark && editingRemark && (() => {
                      const saveRemark = async () => {
                        if (remarkBusy) return;
                        setRemarkBusy(true);
                        setRemarkError('');
                        try {
                          const res = await onSaveRemark(account.id, remarkDraft);
                          if (res.ok) setEditingRemark(false);
                          else setRemarkError(res.error || tr('保存失败', '儲存失敗', 'Failed'));
                        } catch (err) {
                          setRemarkError(String(err));
                        } finally {
                          setRemarkBusy(false);
                        }
                      };
                      return (
                        <div className="remark-editor">
                          <input
                            type="text"
                            maxLength={120}
                            placeholder={tr(
                              '输入手写备注（留空清除，自动保留降智标记）',
                              '輸入手寫備註（留空清除，自動保留降智標記）',
                              'Custom note (empty clears; auto badge preserved)',
                            )}
                            value={remarkDraft}
                            onChange={(e) => setRemarkDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void saveRemark();
                              }
                            }}
                            disabled={remarkBusy}
                          />
                          <button
                            type="button"
                            className="primary-button"
                            disabled={remarkBusy}
                            onClick={() => void saveRemark()}
                          >
                            {remarkBusy ? tr('保存中…', '儲存中…', 'Saving…') : tr('保存', '儲存', 'Save')}
                          </button>
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={remarkBusy}
                            onClick={() => setEditingRemark(false)}
                          >
                            {tr('取消', '取消', 'Cancel')}
                          </button>
                          {remarkError && <small className="bank-error">{remarkError}</small>}
                        </div>
                      );
                    })()}
                    <div className="lab-flex status-controls">
                      {models.length > 1 ? (
                        <AppMenu
                          label={tr('查看模型', '查看模型', 'View model')}
                          value={model}
                          options={models.map((id, i) => {
                            const state = labels[statuses[i]];
                            return { value: id, label: modelName(id) + ' · ' + state };
                          })}
                          onChange={setDetailModel}
                        />
                      ) : (
                        <strong>{modelName(model)}</strong>
                      )}
                      {onTest && (
                        <button
                          className="secondary-button"
                          disabled={busy || !available.has(model)}
                          onClick={() =>
                            onTest?.(
                              [{ model, account: account.id, accountName: account.name }],
                              quickMethod,
                            )
                          }
                        >
                          {tr('复测此模型', '複測此模型', 'Retest model')}
                        </button>
                      )}
                      {entry ? (
                        <VerdictEditor
                          locale={locale}
                          verdict={entry.verdict}
                          onChange={(s) => onChange(entry.job.id, entry.result.id, s)}
                        />
                      ) : (
                        <span className="lab-meta">
                          {available.has(model) ? labels.untested : unavailable}
                        </span>
                      )}
                      {policy && onToggleExclude && (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={excludingKey === currentRow.key}
                          onClick={async () => {
                            setExcludingKey(currentRow.key);
                            try {
                              await onToggleExclude(
                                currentRow.key,
                                !policy.excluded?.includes(currentRow.key),
                              );
                            } finally {
                              setExcludingKey('');
                            }
                          }}
                        >
                          {policy.excluded?.includes(currentRow.key)
                            ? tr('恢复自动巡检', '恢復自動巡檢', 'Include in monitor')
                            : tr('排除自动巡检', '排除自動巡檢', 'Exclude from monitor')}
                        </button>
                      )}
                    </div>
                    {entry && (
                      <HealthDetails
                        account={account}
                        locale={locale}
                        entry={entry}
                        health={currentRow.health[models.indexOf(model)]!}
                      />
                    )}
                    {(() => {
                      const bars = accountTimelineBars(jobs, account.provider, account.id, 60);
                      if (!bars.length) return null;
                      return (
                        <div className="timeline-card">
                          <div className="timeline-head">
                            <span>{tr('健康彩条（最近 60 次）', '健康彩條（最近 60 次）', 'Health strip (last 60)')}</span>
                            <small>PAST → NOW</small>
                          </div>
                          <div className="timeline-strip" role="img" aria-label={tr('账号历史健康彩条', '帳號歷史健康彩條', 'Account health timeline')}>
                            {bars.map((b, i) => (
                              <i
                                key={b.jobId + '-' + i}
                                className={'tl-cell ' + b.state}
                                title={`${b.at.slice(0, 16).replace('T', ' ')} · ${b.model} · ${b.label}`}
                              />
                            ))}
                          </div>
                        </div>
                      );
                    })()}
                    {entry && !entry.result.probeMethod && !entry.result.steps && (
                      <EvidencePanel
                        points={points}
                        group={peers.get(entry.result)}
                        locale={locale}
                      />
                    )}
                    {entry && (
                      <Trend
                        key={model}
                        points={points}
                        locale={locale}
                        render={(p) =>
                          renderDetails(p.result, p.job.demo, () => setDetail(undefined))
                        }
                      />
                    )}
                  </AccountPanel>
                );
              })()
            : null}
          <div className="overview-summary" hidden={!!currentRow}>
            <section className="list attention">
              <header>
                <strong>{tr('需要关注', '需要關注', 'Needs attention')}</strong>
                <span>
                  {attention.length} / {visible.length}
                </span>
              </header>
              {!attention.length ? (
                <p className="lab-meta">
                  {tr('当前列表暂无异常', '目前清單暫無異常', 'No issues in this list')}
                </p>
              ) : (
                attention.slice(0, 5).map((r) => (
                  <button
                    type="button"
                    key={r.key}
                    onClick={() => {
                      setDetailModel(
                        r.status === 'quota'
                          ? undefined
                          : r.models.find((_, i) =>
                              r.health[i]?.flags.some((f) => f === r.flags[0]),
                            ),
                      );
                      setDetail(r.key);
                    }}
                  >
                    <span>{stripLegacyLabel(r.account.name) || r.account.id}</span>
                    <small
                      className={
                        'verdict-badge ' +
                        (r.status === 'quota' ? r.status : (r.flags[0] ?? r.status))
                      }
                      title={failureTitles[r.status]}
                    >
                      {labels[r.status === 'quota' ? r.status : (r.flags[0] ?? r.status)]}
                    </small>
                  </button>
                ))
              )}
              {attention.length > 5 && (
                <button
                  type="button"
                  className="text"
                  onClick={() => {
                    setFilter(undefined);
                    setOnlyIssues(true);
                  }}
                >
                  {tr('查看全部异常', '查看全部異常', 'View all issues')} ›
                </button>
              )}
            </section>
            {warnings.size > 0 && (
              <details className="group-summary">
                <summary>
                  {tr('群体偏移', '群體偏移', 'Group shifts')} · {warnings.size}
                </summary>
                {[...warnings].map((group, i) => (
                  <div role="status" className="group-shift" key={i}>
                    <strong>{group.model}</strong> ·{' '}
                    <ComparisonNote group={group} locale={locale} />
                  </div>
                ))}
              </details>
            )}
          </div>
        </aside>
      </div>
      <details className="verdict-rules">
        <summary>{translate(locale, '自动判定规则', '自動判定規則', 'Automatic rules')}</summary>
        <EvidenceRules locale={locale} />
        <HealthRules locale={locale} />
        <p className="muted-line">
          {translate(
            locale,
            '任意检测模式（智能检测、模型指纹、Ciallo 快测、推理单题与自由组合）的判定结果均直接更新账号标记与 Codex 备注：测试正常或通过即标为正常并清除异常前缀；任一异常或未通过标为🟠降智；不回复、请求失败或指纹不足三条有效样本标为🔴限流降智。无额度、取消、跳过及纯人工视觉题保留原标记。仅同步本机 Codex 账号，并自动将正常账号排在 Magpie 账号列表上方。',
            '任意檢測模式（智能檢測、模型指紋、Ciallo 快測、推理單題與自由組合）的判定結果均直接更新帳號標記與 Codex 備註：測試正常或通過即標為正常並清除異常前綴；任一異常或未通過標為🟠降智；不回覆、請求失敗或指紋不足三條有效樣本標為🔴限流降智。無額度、取消、略過及純人工視覺題保留原標記。僅同步本機 Codex 帳號，並自動將正常帳號排在 Magpie 帳號清單上方。',
            'Any test mode (Smart check, Fingerprint, Ciallo, single reasoning checks, or Custom mix) updates account badges and Codex aliases directly: passing/normal clears abnormal prefixes, misses or mismatches flag 🟠降智, and no-reply, failures, or incomplete fingerprints flag 🔴限流降智. Exhausted quota, cancellations, skips, and visual-only checks preserve the previous status. Local Codex only; healthy accounts are automatically sorted above degraded ones in Magpie.',
          )}
        </p>
      </details>
    </div>
  );
}
