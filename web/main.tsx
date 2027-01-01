import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { homepage, version as buildVersion } from '../package.json';
import {
  Timer,
  Fingerprint,
  ArrowClockwise,
  ArrowSquareOut,
  CaretDown,
  ChatCircleDots,
  Check,
  CheckCircle,
  CircleNotch,
  Clipboard,
  ClockCounterClockwise,
  Database,
  DownloadSimple,
  GithubLogo,
  Info,
  Lightning,
  MagnifyingGlass,
  Moon,
  Monitor,
  Pulse,
  ShieldCheck,
  Stop,
  Sun,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {
  BankCheckResponse,
  Bootstrap,
  Job,
  ManualVerdict,
  Model,
  Preset,
  RunConfig,
  RunRequest,
  Target,
  TargetResult,
  Updates,
} from '../src/types';
import { MAX_TARGETS, failureKinds, type RunSettings } from '../src/types';
import { failureLabels } from './monitor-evidence';
import {
  defaultSettings,
  commonEfforts,
  MAX_DEADLINE_SECONDS,
  recommendedDeadlineSeconds,
} from '../src/run-settings';
import { EffortField, SamplingOptions, ConvertPlan } from './run-options';
import { resolveAccount } from '../src/accounts';
import { parseRequestHeaders } from '../src/request-headers';
import {
  headerPresets as defaultHeaderPresets,
  presetHeaderText,
  resolveRerunPlan,
  type HeaderPreset,
} from '../src/header-presets';
import { HeaderPresetPicker } from './HeaderPresetPicker';
import { bankHasModel, type ExternalTarget } from '../src/external';
import {
  buildFingerprintConclusion,
  buildSummaryText,
  conclusionLabel,
} from '../src/fingerprint-verdict';
import { redactJobForExport } from '../src/export-redact';
import { embedded, subscribeTheme } from './magpie';
import { AppMenu } from './AppMenu';
import { MethodPicker, methodLabel, ProbeReply } from './method';
import { Comparison, Evidence, UsageReport, skipText, sent } from './comparison';
import { StrategyOptions, strategyError, selectMethod } from './strategy-options';
import { requestsPerTarget, requestRange, type TestMethod } from '../src/types';
import { signals } from './monitor-evidence';
import { ProviderPicker, resolveProvider } from './provider-picker';
import { ACCOUNT_MONITOR_ID } from '../src/types';
import { MonitorSettings, type MonitorAction } from './monitor-settings';
import { stripLegacyLabel } from './badge';
import { useSlidingThumb } from './motion';
import { copyText } from './clipboard';
import { AccountVerdicts, VerdictBadge, VerdictEditor, VerdictEvidence } from './account-verdict';
import { localeFor, type Locale } from './locale';
import {
  FeedbackDialog,
  type FeedbackListResponse,
  type FeedbackPrefill,
} from './FeedbackDialog';
import {
  scrubText,
  type FeedbackKind,
  type FeedbackSummary,
  type PublicTicket,
} from '../src/feedback-shared';
import './vendor/magpie-ui.css';
import './style.css';
import './lab.css';
import './strategy.css';
import './redesign.css';
import './feedback.css';
import { SamplePlot, AlertCenter } from './telemetry';

declare global {
  interface Window {
    __FINGERPRINT__?: { token?: string; initialProvider?: string; theme?: string; lang?: string };
  }
}
const apiUrl = (path: string) => new URL(path.replace(/^\//, ''), document.baseURI).toString();
const token = () => window.__FINGERPRINT__?.token;
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (token()) headers.set('Authorization', `Bearer ${token()}`);
  if (init?.body) headers.set('content-type', 'application/json');
  const r = await fetch(apiUrl(path), { ...init, headers });
  if (r.status === 401) location.reload();
  if (!r.ok) {
    const data = await r.json().catch(() => null);
    throw new Error(data?.error || `${r.status} ${r.statusText}`);
  }
  return r.json();
}
type Text = {
  locale: Locale;
  detect: string;
  history: string;
  about: string;
  ready: string;
  offline: string;
  start: string;
  cancel: string;
  account: string;
  targetParallel: string;
  sampleParallel: string;
  deadline: string;
  live: string;
  results: string;
  candidates: string;
  details: string;
  export: string;
  demo: string;
  clear: string;
  completed: string;
  running: string;
  failed: string;
  queued: string;
  cancelled: string;
};
const zh: Text = {
  locale: 'zh-Hans',
  detect: '指纹检测',
  history: '检测历史',
  about: '关于',
  ready: '服务已连接',
  offline: '服务离线',
  start: '开始检测',
  cancel: '取消任务',
  account: '账号',
  targetParallel: '目标并行',
  sampleParallel: '样本并行',
  deadline: '超时（秒）',
  live: '实时进度',
  results: '检测结果',
  candidates: '候选排名',
  details: '样本详情',
  export: '导出 JSON',
  demo: '示例数据',
  clear: '清空选择',
  completed: '已完成',
  running: '运行中',
  failed: '失败',
  queued: '排队中',
  cancelled: '已取消',
};
const zhHant: Text = {
  locale: 'zh-Hant',
  detect: '指紋檢測',
  history: '檢測歷史',
  about: '關於',
  ready: '服務已連線',
  offline: '服務離線',
  start: '開始檢測',
  cancel: '取消任務',
  account: '帳號',
  targetParallel: '目標並行',
  sampleParallel: '樣本並行',
  deadline: '逾時（秒）',
  live: '即時進度',
  results: '檢測結果',
  candidates: '候選排名',
  details: '樣本詳情',
  export: '匯出 JSON',
  demo: '示例資料',
  clear: '清除選擇',
  completed: '已完成',
  running: '執行中',
  failed: '失敗',
  queued: '排隊中',
  cancelled: '已取消',
};
const en: Text = {
  locale: 'en',
  detect: 'Fingerprint',
  history: 'History',
  about: 'About',
  ready: 'Service connected',
  offline: 'Service offline',
  start: 'Start detection',
  cancel: 'Cancel job',
  account: 'Account',
  targetParallel: 'Parallel targets',
  sampleParallel: 'Sample parallelism',
  deadline: 'Deadline (sec)',
  live: 'Live progress',
  results: 'Results',
  candidates: 'Candidate ranking',
  details: 'Sample details',
  export: 'Export JSON',
  demo: 'Demo data',
  clear: 'Clear selection',
  completed: 'Completed',
  running: 'Running',
  failed: 'Failed',
  queued: 'Queued',
  cancelled: 'Cancelled',
};

const terminal = (state: string) => !['queued', 'running'].includes(state);
const integerInRange = (value: unknown, min: number, max: number) =>
  Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max;
const stateLabel = (t: Text, state: string) =>
  ({
    completed: t.completed,
    running: t.running,
    failed: t.failed,
    queued: t.queued,
    cancelled: t.cancelled,
    interrupted: t.locale === 'en' ? 'Interrupted' : t.locale === 'zh-Hant' ? '已中斷' : '已中断',
    scored: t.locale === 'en' ? 'Scored' : t.locale === 'zh-Hant' ? '已評分' : '已评分',
    partial: t.locale === 'en' ? 'Partial' : t.locale === 'zh-Hant' ? '部分樣本' : '部分样本',
    unscorable: t.locale === 'en' ? 'Unscorable' : t.locale === 'zh-Hant' ? '不可評分' : '不可评分',
    not_model:
      t.locale === 'en'
        ? 'Unexpected sequence'
        : t.locale === 'zh-Hant'
          ? '序列不符合檢測假設'
          : '序列不符合检测假设',
    complete: t.locale === 'en' ? 'Complete' : t.locale === 'zh-Hant' ? '完成' : '完成',
    truncated: t.locale === 'en' ? 'Truncated' : t.locale === 'zh-Hant' ? '已截斷' : '已截断',
    waiting: t.locale === 'en' ? 'Waiting' : t.locale === 'zh-Hant' ? '等待回應' : '等待响应',
    streaming: t.locale === 'en' ? 'Streaming' : t.locale === 'zh-Hant' ? '接收中' : '接收中',
  })[state] || state;
const localize = (t: Text, hans: string, hant: string, english: string) =>
  t.locale === 'en' ? english : t.locale === 'zh-Hant' ? hant : hans;
const sections = ['accounts', 'manual', 'monitor', 'history'] as const;

function readSavedModel(provider: string): string {
  if (!provider) return '';
  try {
    return typeof localStorage !== 'undefined'
      ? localStorage.getItem('fp-last-model:' + provider) || ''
      : '';
  } catch {
    return '';
  }
}

function saveLastModel(modelId: string) {
  const provider = modelId.split('/')[0];
  if (!provider || !modelId) return;
  try {
    if (typeof localStorage !== 'undefined')
      localStorage.setItem('fp-last-model:' + provider, modelId);
  } catch {}
}

function formatEta(seconds: number, t: Text): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return localize(t, `约 ${s} 秒`, `約 ${s} 秒`, `~${s}s`);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem
    ? localize(t, `约 ${m} 分 ${rem} 秒`, `約 ${m} 分 ${rem} 秒`, `~${m}m ${rem}s`)
    : localize(t, `约 ${m} 分钟`, `約 ${m} 分鐘`, `~${m}m`);
}

function estimateRemainingSec(job: Job, now: number): number | undefined {
  if (terminal(job.state)) return undefined;
  const total = job.results.length || job.config.targets.length;
  const done = job.results.filter((r) => terminal(r.state)).length;
  const remaining = Math.max(0, total - done);
  if (!remaining) return undefined;
  const elapsedSec = Math.max(0, (now - Date.parse(job.createdAt)) / 1000);
  if (done >= 1 && elapsedSec >= 1) {
    return Math.min(3600, (elapsedSec / done) * remaining);
  }
  const pace = job.config.paceSeconds ?? 0;
  const perReq = requestsPerTarget(job.config.method) * 4;
  const perTarget = (perReq + pace) / Math.max(1, job.config.targetParallel || 1);
  return Math.min(3600, Math.max(2, remaining * perTarget));
}

function detectChallengeLang(prompt: string | undefined, t: Text): string | null {
  if (!prompt) return null;
  if (/[\uac00-\ud7af]/.test(prompt)) return localize(t, '韩文', '韓文', 'KO');
  if (/[\u3040-\u30ff]/.test(prompt)) return localize(t, '日文', '日文', 'JA');
  if (/[\u4e00-\u9fff]/.test(prompt)) return localize(t, '中文', '中文', 'ZH');
  if (/[àâçéèêëîïôùûüÿœ]/i.test(prompt)) return localize(t, '法文', '法文', 'FR');
  if (/[a-z]{3,}/i.test(prompt)) return localize(t, '英文', '英文', 'EN');
  return null;
}

type ExternalPreset = {
  baseUrl: string;
  models: string;
  api: 'auto' | 'chat_completions' | 'responses' | 'messages';
};

function readExternalPresets(): ExternalPreset[] {
  try {
    const raw = localStorage.getItem('fp-external-presets');
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is ExternalPreset =>
          !!x &&
          typeof x === 'object' &&
          typeof (x as ExternalPreset).baseUrl === 'string' &&
          typeof (x as ExternalPreset).models === 'string',
      )
      .slice(0, 8);
  } catch {
    return [];
  }
}

function saveExternalPresets(list: ExternalPreset[]) {
  try {
    localStorage.setItem('fp-external-presets', JSON.stringify(list.slice(0, 8)));
  } catch {}
}

function parseExternalModels(raw: string): string[] {
  return [...new Set(raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))];
}

function formatBankDate(builtAt: string | undefined): string {
  if (!builtAt) return '';
  const m = builtAt.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : builtAt.slice(0, 10);
}

function pickLatestModel(list: Model[]): Model | undefined {
  if (!list.length) return undefined;
  const rank = (m: Model) => {
    const stem = (m.id.split('/').slice(1).join('/') || m.name).toLowerCase();
    const verMatch = stem.match(/(?:^|[-_\s/])(\d+)(?:\.(\d+))?(?:\.(\d+))?(?=$|[-_\s/a-z])/);
    const maj = verMatch ? Number(verMatch[1]) : 0;
    const min = verMatch?.[2] ? Number(verMatch[2]) : 0;
    const pat = verMatch?.[3] ? Number(verMatch[3]) : 0;
    const tier =
      /(?:^|[-_\s/])(mini|nano|flash|haiku|lite|spark)(?=$|[-_\s/])/.test(stem)
        ? -2
        : /(?:^|[-_\s/])(astra|opus|pro|max|ultra)(?=$|[-_\s/])/.test(stem)
          ? 2
          : /(?:^|[-_\s/])(sonnet|codex|terra)(?=$|[-_\s/])/.test(stem)
            ? 1
            : 0;
    const dated = /(?:^|[-_\s/])20\d{6}(?=$|[-_\s/])/.test(stem) ? -0.1 : 0;
    return maj * 1_000_000 + min * 10_000 + pat * 100 + tier + dated;
  };
  return list.reduce((best, cur) => (rank(cur) > rank(best) ? cur : best), list[0]);
}

function App() {
  const [lang, setLang] = useState<Locale>(() => {
    try {
      const saved = !embedded ? localStorage.getItem('fp-lang') : null;
      return localeFor(saved || window.__FINGERPRINT__?.lang);
    } catch {
      return localeFor(window.__FINGERPRINT__?.lang);
    }
  });
  const t = lang === 'en' ? en : lang === 'zh-Hant' ? zhHant : zh;
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(() => {
    try {
      return (
        (!embedded && (localStorage.getItem('fp-theme') as any)) ||
        window.__FINGERPRINT__?.theme ||
        'system'
      );
    } catch {
      return (window.__FINGERPRINT__?.theme as 'light' | 'dark') || 'system';
    }
  });
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [error, setError] = useState('');
  const [showComparison, setShowComparison] = useState(false);
  const [section, setSection] = useState<(typeof sections)[number]>('accounts');
  const stopQueue = useRef(false);
  const [batchProgress, setBatchProgress] = useState('');
  const [statusProvider, setStatusProvider] = useState('');
  const [progressJobId, setProgressJobId] = useState<string>();
  const [progressOpen, setProgressOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackSummary, setFeedbackSummary] = useState<FeedbackSummary>({
    totalCount: 0,
    totalUnread: 0,
    fixedUnseenCount: 0,
  });
  const [feedbackPrefill, setFeedbackPrefill] = useState<FeedbackPrefill | null>(null);
  const [feedbackToast, setFeedbackToast] = useState<{
    kind: 'reply' | 'fixed';
    code: string;
    title: string;
    subtitle: string;
  } | null>(null);
  const feedbackPrefillSeq = useRef(0);
  const feedbackSyncInFlight = useRef(false);
  const feedbackLastSyncAt = useRef(0);
  const feedbackPrevSnap = useRef<Map<string, { unreadCount: number; fixedUnseen: boolean; updatedAt: number }> | null>(null);
  const feedbackToastedKeys = useRef<Set<string>>(new Set());
  const feedbackToastTimer = useRef<number | null>(null);
  const feedbackOpenRef = useRef(false);
  feedbackOpenRef.current = feedbackOpen;
  const [standaloneAuto, setStandaloneAuto] = useState(false);
  const initializedStandalone = useRef(false);
  useEffect(() => {
    if (!progressOpen && !aboutOpen && !feedbackOpen) return;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (feedbackOpen) setFeedbackOpen(false);
        else if (aboutOpen) setAboutOpen(false);
        else setProgressOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
    };
  }, [progressOpen, aboutOpen, feedbackOpen]);
  const [focusAccount, setFocusAccount] = useState<{
    account: string;
    model?: string;
    seq: number;
  }>();
  const [job, setJob] = useState<Job | null>(null);
  const [history, setHistory] = useState<Job[]>([]);
  const [monitor, setMonitor] = useState<Preset>();
  const [clearingHistory, setClearingHistory] = useState(false);
  const historyRevision = useRef(-1);
  const updatesEpoch = useRef(0);
  const [scope, setScope] = useState<'all' | 'pairs'>('all');
  const [sourceMode, setSourceMode] = useState<'magpie' | 'external'>('magpie');
  const isExternal = sourceMode === 'external';
  const [groupChoice, setGroupChoice] = useState('');
  const [extUrl, setExtUrl] = useState('');
  const [extKey, setExtKey] = useState('');
  const [extModel, setExtModel] = useState('');
  const [extApi, setExtApi] = useState<'auto' | 'chat_completions' | 'responses' | 'messages'>('auto');
  const [extPresets, setExtPresets] = useState<ExternalPreset[]>(() => readExternalPresets());
  const [showManualAdvanced, setShowManualAdvanced] = useState(false);
  const [converting, setConverting] = useState(false);
  const tr = (cn: string, tw: string, en: string) => localize(t, cn, tw, en);
  const trRef = useRef(tr);
  trRef.current = tr;

  const dismissFeedbackToast = () => {
    if (feedbackToastTimer.current !== null) {
      window.clearTimeout(feedbackToastTimer.current);
      feedbackToastTimer.current = null;
    }
    setFeedbackToast(null);
  };

  const applyFeedbackOverview = (
    summary: FeedbackSummary,
    tickets: PublicTicket[],
    allowToast = false,
  ) => {
    setFeedbackSummary(summary);
    const prev = feedbackPrevSnap.current;
    const next = new Map<string, { unreadCount: number; fixedUnseen: boolean; updatedAt: number }>();
    for (const tk of tickets) {
      next.set(tk.code, {
        unreadCount: tk.unreadCount ?? 0,
        fixedUnseen: Boolean(tk.fixedUnseen),
        updatedAt: tk.updatedAt,
      });
    }
    if (allowToast && !feedbackOpenRef.current && tickets.length > 0) {
      const candidates = tickets
        .filter((tk) => {
          const curUnread = tk.unreadCount ?? 0;
          const curFixed = Boolean(tk.fixedUnseen);
          const old = prev?.get(tk.code);
          const unreadUp = old ? curUnread > old.unreadCount : curUnread > 0;
          const fixedNew = old ? !old.fixedUnseen && curFixed : curFixed;
          return unreadUp || fixedNew;
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const top = candidates[0];
      if (top) {
        const topUnread = top.unreadCount ?? 0;
        const hasUnread = topUnread > 0;
        const hasFixed = Boolean(top.fixedUnseen);
        const toastKind: 'reply' | 'fixed' = hasFixed ? 'fixed' : 'reply';
        const dedupKey = `${top.code}:${hasUnread ? topUnread : 0}:${hasFixed ? 1 : 0}:${top.updatedAt}`;
        if (!feedbackToastedKeys.current.has(dedupKey)) {
          feedbackToastedKeys.current.add(dedupKey);
          const fn = trRef.current;
          const title =
            hasUnread && hasFixed
              ? fn('作者已回复并标记修复', '作者已回覆並標記修復', 'Author replied & marked fixed')
              : hasFixed
                ? fn('反馈已标记为已修复', '回饋已標記為已修復', 'Feedback marked as fixed')
                : fn(
                    `收到作者新回复 (${topUnread})`,
                    `收到作者新回覆 (${topUnread})`,
                    `New author reply (${topUnread})`,
                  );
          setFeedbackToast({
            kind: toastKind,
            code: top.code,
            title,
            subtitle: `${top.code} · ${top.summary}`,
          });
          if (feedbackToastTimer.current !== null) window.clearTimeout(feedbackToastTimer.current);
          feedbackToastTimer.current = window.setTimeout(() => {
            feedbackToastTimer.current = null;
            setFeedbackToast(null);
          }, 6000);
        }
      }
    }
    feedbackPrevSnap.current = next;
  };

  useEffect(() => {
    if (!boot) return;
    let alive = true;
    const syncInBg = async (force = false) => {
      if (!alive || feedbackOpenRef.current || feedbackSyncInFlight.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (!force && now - feedbackLastSyncAt.current < 4000) return;
      feedbackSyncInFlight.current = true;
      feedbackLastSyncAt.current = now;
      try {
        const res = await api<FeedbackListResponse>('api/feedback/sync', {
          method: 'POST',
          body: '{}',
        });
        if (alive && res?.summary) {
          applyFeedbackOverview(res.summary, res.tickets || [], true);
        }
      } catch {
        // Offline or unreachable — keep local cache quietly
      } finally {
        feedbackSyncInFlight.current = false;
      }
    };

    // Instant local badge restore from disk, then non-blocking remote sync
    void api<FeedbackListResponse>('api/feedback')
      .then((res) => {
        if (alive && res?.summary) {
          applyFeedbackOverview(res.summary, res.tickets || [], false);
        }
      })
      .catch(() => {});

    const startupTimer = window.setTimeout(() => {
      void syncInBg(true);
    }, 1200);
    const pollTimer = window.setInterval(() => {
      void syncInBg(false);
    }, 45_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncInBg(false);
    };
    const onOnline = () => {
      void syncInBg(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      alive = false;
      window.clearTimeout(startupTimer);
      window.clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [Boolean(boot)]);

  useEffect(() => {
    return () => {
      if (feedbackToastTimer.current !== null) window.clearTimeout(feedbackToastTimer.current);
    };
  }, []);

  const openFeedbackFromResult = (targetJob: Job, r?: TargetResult) => {
    const seq = ++feedbackPrefillSeq.current;
    if (!r) {
      const cleanErr = scrubText(targetJob.error || error || '');
      setFeedbackPrefill({
        seq,
        kind: 'bug',
        summary: cleanErr
          ? tr('检测任务执行失败', '檢測任務執行失敗', 'Detection job failed') +
            `: ${cleanErr.slice(0, 60)}`
          : tr('检测任务异常反馈', '檢測任務異常回饋', 'Detection job issue'),
        description: [
          tr('检测类型：', '檢測類型：', 'Detection type: ') +
            methodLabel(targetJob.config.method, t.locale),
          tr('任务状态：', '任務狀態：', 'Job state: ') + stateLabel(t, targetJob.state),
          cleanErr ? tr('脱敏报错：', '脫敏報錯：', 'Redacted error: ') + cleanErr : '',
          '',
          tr('补充说明（可自由编辑）：', '補充說明（可自由編輯）：', 'Additional notes (editable):'),
        ]
          .filter((x, i, arr) => x || (i > 0 && arr[i - 1]))
          .join('\n'),
        jobId: targetJob.id,
        contextLabel: `${methodLabel(targetJob.config.method, t.locale)} · ${stateLabel(t, targetJob.state)}`,
        recentError: cleanErr || undefined,
        initialTab: 'new',
      });
      setFeedbackOpen(true);
      return;
    }

    const firstSampleErr = r.samples.find((s) => s.error)?.error || '';
    const cleanErr = scrubText(r.error || firstSampleErr || '');
    const httpStatuses = Array.from(
      new Set(r.provenance.map((p) => p.httpStatus).filter((x): x is number => typeof x === 'number')),
    );
    const verdictStatus = r.verdict?.override?.status ?? r.verdict?.automatic;
    const verdictLabelMap: Record<string, string> = {
      normal: tr('正常', '正常', 'Normal'),
      degraded: tr('疑似降智', '疑似降智', 'Degraded'),
      failed: tr('失败', '失敗', 'Failed'),
      pending: tr('待确认', '待確認', 'Pending'),
    };
    const failureKind = r.verdict?.failure ?? (r.service && r.service !== 'error' ? r.service : undefined);
    const isErr = r.state === 'failed' || Boolean(r.error) || verdictStatus === 'failed' || r.service === 'error';
    const kind: FeedbackKind = isErr ? 'bug' : 'false_positive';
    const methodText = methodLabel(r.strategy ?? r.probeMethod ?? targetJob.config.method, t.locale);
    const verdictText =
      (verdictStatus ? verdictLabelMap[verdictStatus] ?? verdictStatus : '') ||
      r.analysis?.prediction_name ||
      stateLabel(t, r.state);
    const summaryText = isErr
      ? `${r.target.model} ${tr('检测报错', '檢測報錯', 'detection error')}${httpStatuses.length ? ` (HTTP ${httpStatuses.join('/')})` : ''}`
      : `${r.target.model} ${tr('判定异常 / 疑为误判', '判定異常 / 疑為誤判', 'unexpected verdict / mismatch')}（${verdictText}）`;

    const lines = [
      `${tr('被检测模型：', '被檢測模型：', 'Model: ')}${r.target.model}`,
      `${tr('检测类型：', '檢測類型：', 'Method: ')}${methodText} (${r.api})`,
      `${tr('结果摘要：', '結果摘要：', 'Summary: ')}${verdictText}${failureKind ? ` · ${failureKind}` : ''}${httpStatuses.length ? ` · HTTP ${httpStatuses.join(', ')}` : ''}`,
    ];
    if (cleanErr) {
      lines.push(`${tr('脱敏错误信息：', '脫敏錯誤資訊：', 'Redacted error: ')}${cleanErr}`);
    }
    lines.push(
      '',
      tr(
        '期望结果 / 补充说明（可自由编辑）：',
        '期望結果 / 補充說明（可自由編輯）：',
        'Expected behavior / notes (editable):',
      ),
    );

    setFeedbackPrefill({
      seq,
      kind,
      summary: summaryText.slice(0, 110),
      description: lines.join('\n'),
      jobId: targetJob.id,
      resultId: r.id,
      contextLabel: `${r.target.model} · ${methodText}`,
      recentError: cleanErr || undefined,
      initialTab: 'new',
    });
    setFeedbackOpen(true);
  };
  const [manualModel, setManualModel] = useState('');
  const [manualProvider, setProvider] = useState('');
  const [selected, setSelected] = useState<Target[]>([]);
  const [accountChoice, setAccountChoice] = useState('');
  const [manualAccount, setManualAccount] = useState('');
  const [headerText, setHeaderText] = useState('');
  const [headerPresetId, setHeaderPresetId] = useState('');
  const [rerunNotice, setRerunNotice] = useState('');
  const [syncedPresets, setSyncedPresets] = useState<HeaderPreset[] | null>(null);
  const liveHeaderPresets = syncedPresets ?? boot?.headerPresets ?? defaultHeaderPresets;
  const syncHeaderPresets = async (): Promise<HeaderPreset[] | null> => {
    try {
      const res = await api<{ presets: HeaderPreset[] }>('api/header-presets/sync', {
        method: 'POST',
      });
      if (Array.isArray(res.presets) && res.presets.length) {
        setSyncedPresets(res.presets);
        return res.presets;
      }
      return null;
    } catch {
      return null;
    }
  };
  const headerConfig = useMemo(() => {
    try {
      return { headers: parseRequestHeaders(headerText), error: '' };
    } catch (error) {
      return { headers: {}, error: error instanceof Error ? error.message : String(error) };
    }
  }, [headerText]);
  const [config, setConfig] = useState<RunSettings>({
    ...defaultSettings,
    method: 'fingerprint',
    fingerprintRounds: 3,
  });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [scheduleRefresh, setScheduleRefresh] = useState(0);
  const [monitorRunning, setMonitorRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [checkingBank, setCheckingBank] = useState(false);
  const bankCheckInFlight = useRef(false);
  const bankCheckTimer = useRef<number>(undefined);
  const pageMounted = useRef(false);
  const configValid =
    !strategyError(config) &&
    integerInRange(config.targetParallel, 1, 3) &&
    integerInRange(config.sampleParallel, 1, 3) &&
    integerInRange(config.paceSeconds ?? defaultSettings.paceSeconds ?? 3, 0, 60) &&
    integerInRange(config.deadlineSeconds, 10, MAX_DEADLINE_SECONDS);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const paint = () => {
      document.documentElement.dataset.theme =
        theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
    };
    paint();
    media.addEventListener('change', paint);
    try {
      if (!embedded) localStorage.setItem('fp-theme', theme);
    } catch {}
    return () => media.removeEventListener('change', paint);
  }, [theme]);
  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      if (!embedded) localStorage.setItem('fp-lang', lang);
    } catch {}
  }, [lang]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window.parent) return;
      const m = e.data;
      if (m?.magpie === 1 && m.event === 'action' && m.data?.provider?.id) {
        setStatusProvider(m.data.provider.id);
        setProvider(m.data.provider.id);
        setAccountChoice('');
        setManualAccount('');
        setSection('accounts');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  useEffect(
    () =>
      subscribeTheme((next) => {
        setTheme(next.dark ? 'dark' : 'light');
        const locale = localeFor(next.lang);
        document.documentElement.lang = locale;
        setLang(locale);
      }),
    [],
  );
  const checkBank = async (force = false) => {
    if (!pageMounted.current || bankCheckInFlight.current) return;
    window.clearTimeout(bankCheckTimer.current);
    bankCheckInFlight.current = true;
    setCheckingBank(true);
    let checkAgainInMs: number | null = 15 * 60 * 1000;
    try {
      const result = await api<BankCheckResponse>(`api/bank/check${force ? '?force=1' : ''}`, {
        method: 'POST',
      });
      const { checkAgainInMs: delay, ...bank } = result;
      checkAgainInMs = delay;
      setBoot((current) => current && { ...current, ...bank, bankError: undefined });
    } catch (e) {
      setBoot(
        (current) =>
          current && {
            ...current,
            bankUpdate: { state: 'failed', error: String(e) },
          },
      );
    } finally {
      bankCheckInFlight.current = false;
      setCheckingBank(false);
      if (pageMounted.current && checkAgainInMs !== null)
        bankCheckTimer.current = window.setTimeout(() => void checkBank(), checkAgainInMs + 100);
    }
  };
  const applyUpdates = (data: Updates) => {
    if (data.historyRevision < historyRevision.current) return;
    setMonitor(data.presets.find((p) => p.id === ACCOUNT_MONITOR_ID));
    setMonitorRunning(data.monitorRunning);
    if (data.requestsToday != null)
      setBoot((b) => b && { ...b, requestsToday: data.requestsToday });
    if (data.liveMeters)
      setBoot((b) => b && { ...b, liveMeters: data.liveMeters });
    const catalog = data.catalog;
    if (catalog)
      setBoot(
        (current) =>
          current && { ...current, ...catalog, gateway: { ...current.gateway, reachable: true } },
      );
    const jobs = data.jobs;
    if (!jobs) return;
    historyRevision.current = data.historyRevision;
    setHistory(jobs);
    const running = jobs.find((j) => !terminal(j.state));
    setJob((current) => {
      if (!current || (running && running.id !== current.id)) return running || null;
      if (current.batch && current.roundId) {
        const latest = jobs.find((j) => j.roundId === current.roundId);
        if (latest?.batch && latest.batch.index > current.batch.index) return latest;
      }
      const updated = jobs.find((j) => j.id === current.id);
      return updated ? (terminal(updated.state) ? updated : current) : null;
    });
  };
  const load = async () => {
    setError('');
    const epoch = updatesEpoch.current;
    try {
      const b = await api<Bootstrap>('api/bootstrap');
      setBoot(b);
      if (epoch === updatesEpoch.current) applyUpdates(b);
      if (window.__FINGERPRINT__?.initialProvider) {
        setStatusProvider(window.__FINGERPRINT__.initialProvider);
        setProvider(window.__FINGERPRINT__.initialProvider);
        setAccountChoice('');
        setManualAccount('');
        setSection('accounts');
        setError(b.gateway.error || '');
      } else if (!embedded && !b.demo && !b.gateway.reachable) {
        if (!initializedStandalone.current) {
          initializedStandalone.current = true;
          setStandaloneAuto(true);
          setSourceMode('external');
          setSection('manual');
        }
        setError('');
      } else {
        setStandaloneAuto(false);
        setError(b.gateway.error || '');
      }
      if (!b.demo) void checkBank();
    } catch (e) {
      setError(String(e));
    }
  };
  useEffect(() => {
    pageMounted.current = true;
    void load();
    return () => {
      pageMounted.current = false;
      window.clearTimeout(bankCheckTimer.current);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer = 0;
    const refresh = async () => {
      const epoch = updatesEpoch.current;
      try {
        const data = await api<Updates>(`api/updates?since=${historyRevision.current}`, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted && epoch === updatesEpoch.current) applyUpdates(data);
      } catch {
        // The normal reload control still reports connection errors.
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 4000);
      }
    };
    timer = window.setTimeout(refresh, scheduleRefresh ? 300 : 4000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [scheduleRefresh]);
  useEffect(() => {
    if (!job || terminal(job.state)) return;
    const controller = new AbortController();
    const id = job.id;
    const watch = async () => {
      let done = false;
      while (!controller.signal.aborted && !done) {
        try {
          const response = await fetch(apiUrl(`api/jobs/${id}/events`), {
            headers: { Authorization: `Bearer ${token()}` },
            signal: controller.signal,
          });
          if (response.status === 401) location.reload();
          if (!response.ok || !response.body)
            throw new Error(`Progress connection: HTTP ${response.status}`);
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          try {
            while (!controller.signal.aborted) {
              const part = await reader.read();
              if (part.done) break;
              buffer += decoder.decode(part.value, { stream: true });
              let split: number;
              while ((split = buffer.indexOf('\n\n')) >= 0) {
                const event = buffer.slice(0, split);
                buffer = buffer.slice(split + 2);
                const data = event.split('\n').find((line) => line.startsWith('data: '));
                if (!data) continue;
                const next = JSON.parse(data.slice(6)) as Job;
                setJob((current) => (current?.id === id ? next : current));
                setHistory((list) => [next, ...list.filter((j) => j.id !== id)]);
                done = terminal(next.state);
              }
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
        } catch (e) {
          if (!controller.signal.aborted) setError(String(e));
        }
        if (!done && !controller.signal.aborted)
          await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    };
    void watch();
    return () => controller.abort();
  }, [job?.id]);
  const models = boot?.models || [];
  const provider =
    manualProvider ||
    resolveProvider(boot?.accounts ?? [], '') ||
    models.find((m) => m.provider.toLowerCase() === 'codex')?.provider ||
    '';
  const providerModels = models.filter((m) => provider === 'all' || m.provider === provider);
  const defaultManualModel = pickLatestModel(providerModels)?.id ?? '';
  const chosenModel = providerModels.some((m) => m.id === manualModel)
    ? manualModel
    : defaultManualModel;
  const providerAccounts = boot?.accounts.filter((account) => account.provider === provider) ?? [];
  const defaultAccount = localize(t, '自动路由', '自動路由', 'Automatic routing');
  const accountText = accountChoice === 'manual' ? manualAccount.trim() : accountChoice.slice(3);
  const matchedAccount = accountText
    ? resolveAccount(providerAccounts, provider, accountText)
    : undefined;
  const account = matchedAccount?.id ?? accountText;
  const accountReady = accountChoice !== 'manual' || Boolean(account);
  const allAccounts = scope === 'all' && provider !== 'all' && providerAccounts.length > 0;
  const selectedModels = models.filter((m) =>
    allAccounts || !selected.length
      ? m.id === chosenModel
      : selected.some((target) => target.model === m.id),
  );
  const modelNames = new Map(models.map(({ id, name }) => [id, name]));
  const effortChoices = commonEfforts(selectedModels);
  const effort = effortChoices.includes(config.effort) ? config.effort : '';
  const targetCount = allAccounts ? (chosenModel ? providerAccounts.length : 0) : selected.length;
  const estimate = requestRange(config, targetCount);
  useEffect(() => {
    setConverting(false);
  }, [provider, chosenModel, allAccounts, monitor?.savedAt]);
  const selectedKeys = new Set(selected.map(targetKey));
  const addTarget = (model: string) => {
    const target: Target = {
      model,
      ...(account ? { account, accountName: matchedAccount?.name } : {}),
    };
    const key = targetKey(target);
    setSelected((current) => {
      if (current.length >= MAX_TARGETS || current.some((item) => targetKey(item) === key))
        return current;
      return [...current, target];
    });
  };
  const setField = (
    k: 'targetParallel' | 'sampleParallel' | 'paceSeconds' | 'deadlineSeconds',
    v: string,
  ) =>
    setConfig((c) => ({ ...c, [k]: v === '' ? NaN : Number(v) }));
  const settings: RunSettings = { ...config, effort };
  const overviewSource = resolveProvider(boot?.accounts ?? [], statusProvider);
  const overviewAccounts = boot?.accounts.filter((a) => a.provider === overviewSource) ?? [];
  const overviewProviderModels = models.filter((m) => m.provider === overviewSource);
  const overviewModels = overviewProviderModels.filter((m) =>
    monitor?.monitorModels?.includes(m.id),
  );
  const savedOverviewModel = overviewProviderModels.find(
    (m) => m.id === readSavedModel(overviewSource),
  );
  const recentOverviewModel = (() => {
    for (const h of history) {
      const m = h.results.find((r) => r.target.model.startsWith(overviewSource + '/'))?.target.model;
      const hit = m && overviewProviderModels.find((x) => x.id === m);
      if (hit) return hit;
    }
    return undefined;
  })();
  const planModel =
    overviewModels.length === 1
      ? overviewModels[0]
      : (savedOverviewModel ?? recentOverviewModel ?? pickLatestModel(overviewProviderModels));
  const readyPlan =
    planModel &&
    overviewAccounts.length > 0 &&
    (!monitor ||
      (!overviewAccounts.some((a) =>
        monitor.policy?.excluded?.includes(JSON.stringify([a.provider, a.id])),
      ) &&
        (!monitor.config.effort || planModel.efforts.includes(monitor.config.effort))))
      ? {
          model: planModel.id,
          settings: monitor
            ? monitor.config
            : ({ ...defaultSettings, method: 'fingerprint', fingerprintRounds: 3 } as RunSettings),
          count: overviewAccounts.length,
        }
      : undefined;
  const extModelList = parseExternalModels(extModel);
  const extValid =
    /^https?:\/\/\S+$/i.test(extUrl.trim()) &&
    extKey.trim().length > 0 &&
    !/[\r\n\s]/.test(extKey.trim()) &&
    extModelList.length > 0;
  const startExternal = async (override?: {
    baseUrl: string;
    model: string;
    api?: RunSettings['api'];
    settings?: RunSettings;
    headerPreset?: string;
    headers?: Record<string, string>;
  }) => {
    const baseUrl = (override?.baseUrl ?? extUrl).trim();
    const modelsToRun = override ? [override.model] : extModelList;
    const apiMode = (override?.api ?? extApi) as ExternalPreset['api'];
    const key = extKey.trim();
    if (
      baseBusy ||
      !baseUrl ||
      !key ||
      !modelsToRun.length ||
      (!override && (!configValid || headerConfig.error))
    )
      return;
    if (!override) {
      const next: ExternalPreset[] = [
        { baseUrl, models: modelsToRun.join(', '), api: apiMode },
        ...extPresets.filter((p) => p.baseUrl !== baseUrl),
      ].slice(0, 8);
      setExtPresets(next);
      saveExternalPresets(next);
    }
    setStarting(true);
    setError('');
    setRerunNotice('');
    stopQueue.current = false;
    try {
      const runSettings = override?.settings ?? settings;
      const runPreset = override ? override.headerPreset : headerPresetId || undefined;
      const runHeaders = override
        ? override.headers
        : Object.keys(headerConfig.headers).length
          ? headerConfig.headers
          : undefined;
      for (let i = 0; i < modelsToRun.length && !stopQueue.current && pageMounted.current; i++) {
        const modelId = modelsToRun[i];
        if (modelsToRun.length > 1) {
          setBatchProgress(`${i + 1}/${modelsToRun.length} · ${modelId}`);
        }
        updatesEpoch.current++;
        const external: ExternalTarget = {
          baseUrl,
          apiKey: key,
          model: modelId,
          api: apiMode,
        };
        const cfg = {
          ...runSettings,
          api: apiMode,
          effort: '',
          targets: [{ model: `external/${modelId}` }],
          external,
          ...(runPreset ? { headerPreset: runPreset } : {}),
          ...(runHeaders && Object.keys(runHeaders).length ? { headers: runHeaders } : {}),
        };
        let j = await api<Job>('api/jobs', {
          method: 'POST',
          body: JSON.stringify(cfg),
        });
        updatesEpoch.current++;
        setJob(j);
        setProgressJobId(j.id);
        setHistory((h) => [j, ...h.filter((x) => x.id !== j.id)]);
        setExpanded(j.results[0]?.id || null);
        if (i === 0) setProgressOpen(true);
        while (i < modelsToRun.length - 1 && !terminal(j.state) && !stopQueue.current && pageMounted.current) {
          await new Promise((r) => setTimeout(r, 900));
          try {
            j = await api<Job>(`api/jobs/${j.id}`);
            setJob(j);
            setHistory((h) => [j, ...h.filter((x) => x.id !== j.id)]);
          } catch {}
        }
      }
    } catch (e) {
      setError(String(e));
    } finally {
      updatesEpoch.current++;
      setBatchProgress('');
      setStarting(false);
    }
  };
  const start = async (plan?: typeof readyPlan) => {
    if (quickBusy || (!plan && (!targetCount || !configValid || headerConfig.error))) return;
    if (plan?.model) saveLastModel(plan.model);
    else if (allAccounts && chosenModel) saveLastModel(chosenModel);
    else if (selected[0]?.model) saveLastModel(selected[0].model);
    setStarting(true);
    setError('');
    setRerunNotice('');
    updatesEpoch.current++;
    const cfg = plan
      ? {
          ...plan,
          ...(monitor?.policy?.customHeaders
            ? { headers: monitor.policy.customHeaders }
            : monitor?.policy?.headerPreset
              ? { headerPreset: monitor.policy.headerPreset }
              : {}),
        }
      : {
          ...(allAccounts
            ? { model: chosenModel, settings, count: targetCount }
            : { ...settings, targets: selected }),
          ...(headerPresetId ? { headerPreset: headerPresetId } : {}),
          ...(Object.keys(headerConfig.headers).length ? { headers: headerConfig.headers } : {}),
        };
    try {
      const j = await api<Job>(plan || allAccounts ? 'api/jobs?scope=all' : 'api/jobs', {
        method: 'POST',
        body: JSON.stringify(cfg),
      });
      if (!plan) {
        setConverting(false);
      }
      setJob(j);
      setProgressJobId(j.id);
      setHistory((h) => [j, ...h.filter((x) => x.id !== j.id)]);
      setExpanded(j.results[0]?.id || null);
      if (!plan) setProgressOpen(true);
    } catch (e) {
      setError(String(e));
    } finally {
      updatesEpoch.current++;
      setStarting(false);
    }
  };
  const activeJob = history.find((j) => !terminal(j.state));
  const [liveNow, setLiveNow] = useState(() => Date.now());
  useEffect(() => {
    if (!activeJob) return;
    setLiveNow(Date.now());
    const id = window.setInterval(() => setLiveNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeJob?.id]);
  const baseBusy = starting || !!activeJob || monitorRunning || clearingHistory;
  const quickBusy = baseBusy || !boot?.gateway.reachable;
  const quickTest = async (
    targets: Target[],
    method: TestMethod = 'fingerprint',
    original?: RunConfig | RunSettings,
    extra?: { headers?: Record<string, string>; headerPreset?: string },
  ) => {
    if (quickBusy || !targets.length) return;
    if (targets[0]?.model) saveLastModel(targets[0].model);
    setStarting(true);
    setError('');
    setRerunNotice('');
    stopQueue.current = false;
    const count = Math.ceil(targets.length / MAX_TARGETS);
    try {
      if (history.length + count > 200)
        throw new Error(
          localize(
            t,
            '历史记录空间不足，请先备份并清理。',
            '歷史記錄空間不足，請先備份並清理。',
            'Back up and clear some history first.',
          ),
        );
      const runPreset =
        extra?.headerPreset ??
        (original && 'headerPreset' in original ? original.headerPreset : undefined) ??
        (!original && !monitor?.policy?.customHeaders ? monitor?.policy?.headerPreset || undefined : undefined);
      const runHeaders =
        extra?.headers ?? (!original ? monitor?.policy?.customHeaders : undefined);
      for (let i = 0; i < count && !stopQueue.current && pageMounted.current; i++) {
        const batch = targets.slice(i * MAX_TARGETS, (i + 1) * MAX_TARGETS);
        if (count > 1)
          setBatchProgress(localize(t, '批次', '批次', 'Batch') + ' ' + (i + 1) + '/' + count);
        const config: RunRequest = {
          ...defaultSettings,
          ...(original ?? monitor?.config),
          account: undefined,
          accountName: undefined,
          headerNames: undefined,
          headerPreset: runPreset || undefined,
          targets: batch,
          method,
          deadlineSeconds: original?.deadlineSeconds ?? defaultSettings.deadlineSeconds,
          ...(runHeaders && Object.keys(runHeaders).length ? { headers: runHeaders } : {}),
        };
        if (
          !original &&
          !commonEfforts(models.filter((m) => batch.some((t) => t.model === m.id))).includes(
            config.effort,
          )
        )
          config.effort = '';
        if (!original) {
          config.deadlineSeconds = recommendedDeadlineSeconds(config, batch.length);
        }
        updatesEpoch.current++;
        let j = await api<Job>('api/jobs?targeted=1', {
          method: 'POST',
          body: JSON.stringify(config),
        });
        updatesEpoch.current++;
        setJob(j);
        setProgressJobId(j.id);
        setHistory((h) => [j, ...h.filter((x) => x.id !== j.id)]);
        if (i + 1 < count) {
          while (!terminal(j.state) && !stopQueue.current && pageMounted.current) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            j = await api<Job>('api/jobs/' + j.id);
          }
          if (j.state === 'cancelled' || j.state === 'interrupted') break;
        }
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setStarting(false);
      setBatchProgress('');
      setScheduleRefresh((v) => v + 1);
    }
  };
  const loadJobIntoManual = (
    j: Job,
    targetsOverride?: Target[],
    reason?: 'temp-headers' | 'external-key',
  ) => {
    setProgressOpen(false);
    setSection('manual');
    const c = j.config;
    setConfig({
      ...defaultSettings,
      method: c.method ?? 'fingerprint',
      ...(c.selectedTests ? { selectedTests: [...c.selectedTests] } : {}),
      ...(c.question ? { question: c.question } : {}),
      ...(c.auditPercent !== undefined ? { auditPercent: c.auditPercent } : {}),
      api: c.api,
      effort: c.effort,
      serviceTier: c.serviceTier,
      strict: c.strict,
      targetParallel: c.targetParallel,
      sampleParallel: c.sampleParallel,
      paceSeconds: c.paceSeconds ?? defaultSettings.paceSeconds,
      fingerprintRounds: c.fingerprintRounds ?? 3,
      deadlineSeconds: c.deadlineSeconds,
    });
    if (c.headerPreset) {
      const hit = liveHeaderPresets.find((p) => p.id === c.headerPreset);
      if (hit) {
        setHeaderPresetId(hit.id);
        setHeaderText(presetHeaderText(hit));
      }
    }
    if (j.external) {
      setSourceMode('external');
      setExtUrl(j.external.baseUrl);
      setExtModel(j.external.model);
      setExtApi(c.api);
    } else {
      const nextTargets = (targetsOverride?.length ? targetsOverride : c.targets).slice(
        0,
        MAX_TARGETS,
      );
      setSourceMode('magpie');
      setScope('pairs');
      setSelected(nextTargets);
      const firstModel = models.find((m) => m.id === nextTargets[0]?.model);
      if (firstModel) setProvider(firstModel.provider);
    }
    if (reason === 'temp-headers' || c.headerNames?.length) {
      setShowManualAdvanced(true);
    }
    if (reason === 'external-key') {
      setRerunNotice(
        localize(
          t,
          '已载入原外部中转地址与参数，请输入 API Key 后点击「开始检测」。',
          '已載入原外部中轉位址與參數，請輸入 API Key 後點擊「開始檢測」。',
          'Loaded original external relay settings. Enter the API Key and click Start.',
        ),
      );
    } else {
      const hdrs = c.headerNames?.join(', ') || '';
      setRerunNotice(
        localize(
          t,
          `已载入原检测目标与参数。该记录包含未保存值的临时请求头（${hdrs}），请重新选择客户端伪装或填写请求头后点击「开始检测」。`,
          `已載入原檢測目標與參數。該紀錄包含未儲存值的臨時請求標頭（${hdrs}），請重新選擇用戶端偽裝或填寫請求標頭後點擊「開始檢測」。`,
          `Loaded original targets and parameters. Re-select the client header preset or re-enter temporary headers (${hdrs}) and click Start.`,
        ),
      );
    }
  };
  const getRerunAction = (j: Job, targetsOverride?: Target[]) => {
    const plan = resolveRerunPlan(j, {
      extKey,
      sessionHeaders: headerConfig.headers,
      monitorCustomHeaders: monitor?.policy?.customHeaders,
      monitorPresetId: ACCOUNT_MONITOR_ID,
    });
    if (plan.mode === 'direct') {
      return {
        direct: true,
        label: localize(t, '原条件复测', '原條件複測', 'Re-run'),
        title: plan.headerPreset
          ? localize(
              t,
              `保留客户端请求头预设（${plan.headerPreset}）原条件复测`,
              `保留用戶端請求標頭預設（${plan.headerPreset}）原條件複測`,
              `Re-run with saved client header preset (${plan.headerPreset})`,
            )
          : undefined,
        run: () => {
          if (j.external) {
            void startExternal({
              baseUrl: j.external.baseUrl,
              model: j.external.model,
              api: j.config.api,
              settings: j.config,
              headerPreset: plan.headerPreset,
              headers: plan.headers,
            });
          } else {
            void quickTest(
              targetsOverride ?? j.config.targets,
              j.config.method ?? 'fingerprint',
              j.config,
              { headerPreset: plan.headerPreset, headers: plan.headers },
            );
          }
        },
      };
    }
    return {
      direct: false,
      label: localize(t, '载入条件复测', '載入條件複測', 'Load to re-run'),
      title:
        plan.reason === 'external-key'
          ? localize(
              t,
              'API Key 仅保存在内存中，点击载入原条件并重填 API Key',
              'API Key 僅保存在記憶體中，點擊載入原條件並重填 API Key',
              'API Key is memory-only; click to load original settings and re-enter it',
            )
          : localize(
              t,
              '自定义请求头值未落盘保存，点击载入原条件并确认请求头',
              '自訂請求標頭值未落盤儲存，點擊載入原條件並確認請求標頭',
              'Temporary custom header values are not stored; click to load original settings',
            ),
      run: () => loadJobIntoManual(j, targetsOverride, plan.reason),
    };
  };
  const cancel = async (id: string) => {
    stopQueue.current = true;
    try {
      const x = await api<Job>(`api/jobs/${id}/cancel`, { method: 'POST' });
      setJob((current) => (current?.id === id ? x : current));
      setHistory((list) => list.map((item) => (item.id === id ? x : item)));
    } catch (e) {
      setError(String(e));
    }
  };
  const download = async (id: string, redact = false) => {
    try {
      const r = await fetch(apiUrl(`api/jobs/${id}/export${redact ? '?redact=1' : ''}`), {
        headers: token() ? { Authorization: `Bearer ${token()}` } : {},
      });
      if (!r.ok) throw new Error('Export failed');
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `fingerprint-${id}${redact ? '-redacted' : ''}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      setError(String(e));
    }
  };
  const toggleProtect = async (id: string, next: boolean) => {
    updatesEpoch.current++;
    try {
      await api(`api/jobs/${id}/protect`, {
        method: 'POST',
        body: JSON.stringify({ protected: next }),
      });
      setJob((c) => (c?.id === id ? { ...c, protected: next || undefined } : c));
      setHistory((list) =>
        list.map((item) => (item.id === id ? { ...item, protected: next || undefined } : item)),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      updatesEpoch.current++;
    }
  };
  const redrawSample = async (jobId: string, resultId: string, sampleIndex: number) => {
    setError('');
    updatesEpoch.current++;
    try {
      const updated = await api<Job>(
        `api/jobs/${jobId}/results/${resultId}/samples/${sampleIndex}/redraw`,
        { method: 'POST' },
      );
      setJob((c) => (c?.id === jobId ? updated : c));
      setHistory((list) => list.map((item) => (item.id === jobId ? updated : item)));
    } catch (e) {
      setError(String(e));
    } finally {
      updatesEpoch.current++;
    }
  };
  const deleteJob = async (id: string) => {
    updatesEpoch.current++;
    try {
      await api(`api/jobs/${id}`, { method: 'DELETE' });
      setHistory((h) => h.filter((x) => x.id !== id));
      if (job?.id === id) setJob(null);
    } catch (e) {
      setError(String(e));
    } finally {
      updatesEpoch.current++;
    }
  };
  const changeVerdict = async (jobId: string, resultId: string, status: ManualVerdict | null) => {
    setError('');
    updatesEpoch.current++;
    try {
      const updated = await api<Job>(`api/jobs/${jobId}/results/${resultId}/verdict`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      const result = updated.results.find((item) => item.id === resultId);
      if (!result) return;
      const merge = (current: Job) =>
        current.id === jobId
          ? {
              ...current,
              results: current.results.map((item) => (item.id === resultId ? result : item)),
            }
          : current;
      setJob((current) => (current ? merge(current) : null));
      setHistory((current) => current.map(merge));
      setScheduleRefresh((v) => v + 1);
    } catch (error) {
      setError(String(error));
    } finally {
      updatesEpoch.current++;
    }
  };
  const markRead = async (id: string) => {
    updatesEpoch.current++;
    try {
      await api('api/jobs/' + id + '/ack', { method: 'POST' });
      setHistory((current) =>
        current.map((item) => (item.id === id ? { ...item, alert: 'read' } : item)),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      updatesEpoch.current++;
    }
  };
  const markAllRead = async () => {
    updatesEpoch.current++;
    try {
      await api('api/jobs/ack-all', { method: 'POST' });
      setHistory((current) =>
        current.map((item) => (item.alert === 'unread' ? { ...item, alert: 'read' } : item)),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      updatesEpoch.current++;
    }
  };
  const clearHistory = async () => {
    setClearingHistory(true);
    setError('');
    updatesEpoch.current++;
    try {
      await api('api/jobs', { method: 'DELETE' });
      setHistory((list) => list.filter((item) => item.protected));
      setJob((current) => (current?.protected ? current : null));
    } catch (e) {
      setError(String(e));
    } finally {
      updatesEpoch.current++;
      setClearingHistory(false);
    }
  };
  const changeMonitor = async (action: MonitorAction) => {
    setError('');
    updatesEpoch.current++;
    try {
      const item = await api<Preset>('api/monitor', {
        method: 'POST',
        body: JSON.stringify(action),
      });
      setMonitor(item);
      if (action.action === 'convert') {
        setConverting(false);
        setSection('monitor');
      }
      setScheduleRefresh((v) => v + 1);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      updatesEpoch.current++;
    }
  };
  const titles = {
    accounts: localize(t, '总览', '總覽', 'Overview'),
    manual: localize(t, '手动检测', '手動檢測', 'Manual Test'),
    monitor: localize(t, '自动巡检', '自動巡檢', 'Auto Monitor'),
    history: localize(t, '检测历史', '檢測歷史', 'History'),
    progress: localize(t, '检测进度', '檢測進度', 'Progress'),
    about: t.about,
  };
  const monitorStatusLabel = monitorRunning
    ? t.running
    : monitor?.nextRunAt != null
      ? localize(t, '下次自动检测 ', '下次自動檢測 ', 'Next ') +
        new Date(
          Math.min(monitor.nextRunAt, monitor.recheck?.at ?? Infinity),
        ).toLocaleString(t.locale, {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        })
      : monitor
        ? localize(t, '自动检测已暂停', '自動檢測已暫停', 'Paused')
        : localize(t, '设置自动检测', '設定自動檢測', 'Set up monitoring');
  const navThumb = useSlidingThumb<HTMLElement>('.opt.on', [
    section,
    lang,
    Boolean(activeJob || monitorRunning),
  ]);
  const scopeThumb = useSlidingThumb<HTMLDivElement>('button[aria-pressed="true"]', [
    allAccounts,
    sourceMode,
    lang,
    section,
  ]);
  return (
    <div className={`app-shell ${embedded ? 'embedded' : 'standalone'}`}>
      <div className="page-tools">
        <div className="lab-brand">
          <Fingerprint size={26} weight="duotone" />
          <div>
            {localize(t, '模型指纹', '模型指紋', 'Model Fingerprint')}
            <small>v{boot?.version ?? buildVersion}</small>
          </div>
        </div>
        <nav
          ref={navThumb.ref}
          className={'segs' + (navThumb.hasThumb ? ' has-thumb' : '')}
          aria-label={localize(t, '模型指纹视图', '模型指紋檢視', 'Model Fingerprint views')}
          role="tablist"
          onKeyDown={(e) => {
            if (
              ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)
            ) {
              e.preventDefault();
              const index = sections.indexOf(section);
              const next =
                e.key === 'Home'
                  ? sections[0]
                  : e.key === 'End'
                    ? sections[sections.length - 1]
                    : sections[
                        (index +
                          (['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : sections.length - 1)) %
                          sections.length
                      ];
              setSection(next);
              document.getElementById(`tab-${next}`)?.focus();
            }
          }}
        >
          {navThumb.style && <span className="seg-thumb" style={navThumb.style} aria-hidden="true" />}
          {sections.map((id) => (
            <button
              key={id}
              className={`opt ${section === id ? 'on' : ''}`}
              id={`tab-${id}`}
              role="tab"
              aria-selected={section === id}
              aria-controls="fingerprint-panel"
              tabIndex={section === id ? 0 : -1}
              onClick={() => setSection(id)}
            >
              {titles[id]}
              {id === 'monitor' && monitorRunning && (
                <span className="tab-live-dot" aria-hidden="true" />
              )}
            </button>
          ))}
        </nav>
        <div className="page-status">
          {(activeJob || monitorRunning) && (
            <button
              type="button"
              className={'progress-trigger is-live' + (progressOpen ? ' is-open' : '')}
              onClick={() => {
                if (activeJob) setProgressJobId(activeJob.id);
                setProgressOpen((v) => !v);
              }}
              title={localize(t, '查看实时检测进度', '查看即時檢測進度', 'View live progress')}
            >
              <span className="tab-live-dot" aria-hidden="true" />
              <span>
                {activeJob
                  ? `${localize(t, '检测中', '檢測中', 'Running')} ${activeJob.results.filter((r) => terminal(r.state)).length}/${activeJob.results.length}`
                  : localize(t, '巡检中', '巡檢中', 'Monitoring')}
              </span>
            </button>
          )}
          {boot && !boot.demo && (
            <button
              type="button"
              className={
                'bank-pill ' +
                (checkingBank
                  ? 'checking'
                  : boot.bankUpdate?.state === 'failed'
                    ? 'bad'
                    : boot.bank
                      ? 'ok'
                      : 'warn')
              }
              onClick={() => void checkBank(true)}
              disabled={checkingBank}
              title={
                boot.bank?.builtAt
                  ? `${localize(t, '点击检查参考库更新', '點擊檢查參考庫更新', 'Click to check reference bank updates')} · ${boot.bank.builtAt}`
                  : localize(t, '点击下载参考库', '點擊下載參考庫', 'Click to download reference bank')
              }
            >
              <i aria-hidden="true" />
              {boot.bank ? (
                <>
                  {localize(t, '参考库', '參考庫', 'Bank')} {formatBankDate(boot.bank.builtAt)}
                  {boot.bank.modelCount ? ` · ${boot.bank.modelCount}` : ''}
                  {checkingBank
                    ? ` · ${localize(t, '检查中…', '檢查中…', 'Checking…')}`
                    : boot.bankUpdate?.state === 'updated'
                      ? ` · ${localize(t, '已更新', '已更新', 'Updated')}`
                      : boot.bankUpdate?.state === 'current'
                        ? ` · ${localize(t, '最新', '最新', 'Latest')}`
                        : boot.bankUpdate?.state === 'failed'
                          ? ` · ${localize(t, '更新失败', '更新失敗', 'Failed')}`
                          : ''}
                </>
              ) : checkingBank ? (
                localize(t, '参考库下载中…', '參考庫下載中…', 'Downloading bank…')
              ) : (
                localize(t, '参考库未就绪', '參考庫未就緒', 'Bank missing')
              )}
            </button>
          )}
          <AlertCenter
            jobs={history}
            locale={t.locale}
            onRead={markRead}
            onReadAll={markAllRead}
            onSelect={(account, model) => {
              const matched = boot?.accounts.find((a) => a.id === account);
              const targetProvider = matched?.provider || model.split('/')[0];
              if (targetProvider) setStatusProvider(targetProvider);
              setSection('accounts');
              setFocusAccount({ account, model, seq: Date.now() });
            }}
          />
          {boot?.demo ? (
            <span className="badge">{t.demo}</span>
          ) : standaloneAuto && !boot?.gateway.reachable ? (
            <span
              className="service-dot"
              role="status"
              title={localize(
                t,
                '未检测到 Magpie 网关，已自动切至独立模式（可直接测外部中转 / API 接口）',
                '未偵測到 Magpie 閘道，已自動切換至獨立模式',
                'Magpie gateway not detected; running in standalone mode for external endpoints',
              )}
            >
              <i />
              {localize(t, '独立模式', '獨立模式', 'Standalone')}
            </span>
          ) : (
            <span className="service-dot" role="status">
              <i className={boot?.gateway.reachable ? '' : 'bad'} />
              {!boot
                ? error
                  ? t.offline
                  : localize(t, '正在连接…', '正在連線…', 'Connecting…')
                : boot.gateway.reachable
                  ? t.ready
                  : t.offline}
            </span>
          )}
          <button
            className="icon icon-button"
            onClick={load}
            aria-label={localize(
              t,
              '刷新模型与检测历史',
              '重新整理模型與檢測歷史',
              'Refresh models and history',
            )}
            title={localize(t, '刷新', '重新整理', 'Refresh')}
          >
            <ArrowClockwise size={15} />
          </button>
          <button
            type="button"
            className={'icon icon-button fb-entry-btn' + (feedbackOpen ? ' is-on' : '')}
            onClick={() => {
              dismissFeedbackToast();
              setFeedbackOpen(true);
            }}
            aria-label={
              feedbackSummary.totalUnread > 0
                ? localize(
                    t,
                    `反馈中心（${feedbackSummary.totalUnread} 条未读回复）`,
                    `回饋中心（${feedbackSummary.totalUnread} 則未讀回覆）`,
                    `Feedback center (${feedbackSummary.totalUnread} unread replies)`,
                  )
                : feedbackSummary.fixedUnseenCount > 0
                  ? localize(
                      t,
                      `反馈中心（${feedbackSummary.fixedUnseenCount} 条已修复进展）`,
                      `回饋中心（${feedbackSummary.fixedUnseenCount} 則已修復進展）`,
                      `Feedback center (${feedbackSummary.fixedUnseenCount} fixed updates)`,
                    )
                  : localize(t, '反馈中心', '回饋中心', 'Feedback center')
            }
            title={
              feedbackSummary.totalUnread > 0 || feedbackSummary.fixedUnseenCount > 0
                ? [
                    localize(t, '反馈中心', '回饋中心', 'Feedback center'),
                    feedbackSummary.totalUnread > 0
                      ? localize(
                          t,
                          `${feedbackSummary.totalUnread} 条未读回复`,
                          `${feedbackSummary.totalUnread} 則未讀回覆`,
                          `${feedbackSummary.totalUnread} unread`,
                        )
                      : '',
                    feedbackSummary.fixedUnseenCount > 0
                      ? localize(
                          t,
                          `${feedbackSummary.fixedUnseenCount} 条已修复`,
                          `${feedbackSummary.fixedUnseenCount} 則已修復`,
                          `${feedbackSummary.fixedUnseenCount} fixed`,
                        )
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : localize(t, '反馈中心 / 问题反馈与回复', '回饋中心 / 問題回饋與回覆', 'Feedback center & replies')
            }
          >
            <ChatCircleDots size={15} />
            {feedbackSummary.totalUnread > 0 && (
              <span className="fb-entry-badge" aria-hidden="true">
                {feedbackSummary.totalUnread > 99 ? '99+' : feedbackSummary.totalUnread}
              </span>
            )}
            {feedbackSummary.fixedUnseenCount > 0 && (
              <span
                className={
                  'fb-entry-dot-fixed' + (feedbackSummary.totalUnread > 0 ? ' is-dual' : '')
                }
                aria-hidden="true"
              />
            )}
          </button>
          <button
            type="button"
            className={'icon icon-button' + (aboutOpen ? ' is-on' : '')}
            onClick={() => setAboutOpen(true)}
            aria-label={titles.about}
            title={titles.about}
          >
            <Info size={15} />
          </button>
          {!embedded && (
            <>
              <button
                className="text"
                onClick={() =>
                  setLang(lang === 'en' ? 'zh-Hans' : lang === 'zh-Hans' ? 'zh-Hant' : 'en')
                }
              >
                {lang === 'en' ? '简体中文' : lang === 'zh-Hans' ? '繁體中文' : 'English'}
              </button>
              <button
                className="icon icon-button"
                aria-label={localize(t, `主题：${theme}`, `主題：${theme}`, `Theme: ${theme}`)}
                onClick={() =>
                  setTheme(theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light')
                }
              >
                {theme === 'system' ? (
                  <Monitor size={15} />
                ) : theme === 'dark' ? (
                  <Moon size={15} />
                ) : (
                  <Sun size={15} />
                )}
              </button>
            </>
          )}
        </div>
      </div>
      <main
        className="main"
        id="fingerprint-panel"
        role="tabpanel"
        aria-labelledby={`tab-${section}`}
      >
        {error && (
          <div className="notice error" role="alert">
            <WarningCircle size={18} />
            <span>{error}</span>
            <button onClick={load} aria-label={localize(t, '重新连接', '重新連線', 'Reconnect')}>
              <ArrowClockwise size={16} />
            </button>
          </div>
        )}
        {boot && (
          <div hidden={section !== 'monitor'}>
            <div className="monitor-workspace view-stage">
              <MonitorSettings
                requestsToday={boot.requestsToday}
                key={monitor?.savedAt ?? 0}
                initialDraft={boot.monitorDraft}
                onDraft={(draft) =>
                  api<void>('api/monitor-draft', {
                    method: 'POST',
                    body: JSON.stringify(draft),
                    keepalive: true,
                  })
                }
                accounts={boot.accounts}
                models={boot.models}
                monitor={monitor}
                running={monitorRunning}
                ready={boot.gateway.reachable}
                locale={t.locale}
                headerPresets={liveHeaderPresets}
                onSyncHeaderPresets={syncHeaderPresets}
                onAction={changeMonitor}
                onTestWebhook={async (url) => {
                  try {
                    return await api<{ ok: boolean; error?: string }>('api/notify-test', {
                      method: 'POST',
                      body: JSON.stringify({ url }),
                    });
                  } catch (e) {
                    return { ok: false, error: e instanceof Error ? e.message : String(e) };
                  }
                }}
                onTestDesktop={async () => {
                  try {
                    return await api<{ ok: boolean; error?: string }>('api/notify-test', {
                      method: 'POST',
                      body: JSON.stringify({ desktop: true }),
                    });
                  } catch (e) {
                    return { ok: false, error: e instanceof Error ? e.message : String(e) };
                  }
                }}
              />
            </div>
          </div>
        )}
        {section === 'history' ? (
          <div className="view-stage" key="history">
            <History
              onRestore={load}
              retentionDays={boot?.retentionDays ?? 0}
              getRerun={getRerunAction}
              bankModels={boot?.bank?.models}
              history={history}
              t={t}
              onCancel={cancel}
              onDownload={download}
              onProtect={toggleProtect}
              onRedraw={redrawSample}
              onDelete={deleteJob}
              onClear={clearHistory}
              clearingHistory={clearingHistory || starting || monitorRunning}
              onVerdict={changeVerdict}
              onFeedbackResult={openFeedbackFromResult}
            />
          </div>
        ) : section === 'accounts' ? (
          boot && (
            <div className="view-stage" key="accounts">
              {showComparison && <Comparison jobs={history} locale={t.locale} open />}
              <AccountVerdicts
                key={statusProvider}
                busy={quickBusy}
                onTest={quickTest}
                defaultModel={planModel?.id}
                onTestAll={(chosenQuickMethod) => {
                  if (readyPlan) {
                    const nextSettings = chosenQuickMethod
                      ? { ...readyPlan.settings, method: chosenQuickMethod }
                      : readyPlan.settings;
                    return void start({ ...readyPlan, settings: nextSettings });
                  }
                  const fallbackModel = planModel?.id ?? overviewProviderModels[0]?.id;
                  if (fallbackModel && overviewAccounts.length) {
                    const method = chosenQuickMethod ?? 'fingerprint';
                    return void quickTest(
                      overviewAccounts.map((a) => ({
                        model: fallbackModel,
                        account: a.id,
                        accountName: a.name,
                      })),
                      method,
                    );
                  }
                }}
                testAllCount={readyPlan?.count}
                testAllDisabled={!!readyPlan && quickBusy}
                testAllTitle={
                  readyPlan
                    ? planModel?.name +
                      ' · ' +
                      methodLabel(readyPlan.settings.method, t.locale) +
                      ' · ' +
                      requestRange(readyPlan.settings, readyPlan.count) +
                      ' ' +
                      localize(t, '次请求', '次請求', 'requests')
                    : undefined
                }
                onToggleCompare={() => setShowComparison(!showComparison)}
                compareActive={showComparison}
                compareDisabled={!history.length}
                liveMeters={boot.liveMeters}
                onSyncCodexOrder={async () => {
                  const res = await api<{ ok: boolean; changed: boolean }>('api/codex-sync', {
                    method: 'POST',
                  });
                  return res.changed;
                }}
                focusTarget={focusAccount}
                onToggleExclude={async (key, excluded) => {
                  const updated = await api<Preset>('api/monitor/exclude', {
                    method: 'POST',
                    body: JSON.stringify({ key, excluded }),
                  });
                  setMonitor(updated);
                }}
                onBatchExclude={async (keys, excluded) => {
                  const updated = await api<Preset>('api/monitor/exclude', {
                    method: 'POST',
                    body: JSON.stringify({ keys, excluded }),
                  });
                  setMonitor(updated);
                }}
                onSaveRemark={
                  boot.demo
                    ? undefined
                    : async (accountId, remark) => {
                        const res = await api<{ ok: boolean; alias?: string; error?: string }>(
                          'api/codex-remark',
                          {
                            method: 'POST',
                            body: JSON.stringify({ account: accountId, remark }),
                          },
                        );
                        if (res.ok) {
                          setBoot((cur) =>
                            cur
                              ? {
                                  ...cur,
                                  accounts: cur.accounts.map((a) =>
                                    a.provider === 'codex' && a.id === accountId
                                      ? { ...a, name: res.alias || a.id }
                                      : a,
                                  ),
                                }
                              : cur,
                          );
                        }
                        return res;
                      }
                }
                initialMethod={monitor?.config.method ?? 'fingerprint'}
                quickSettings={monitor?.config}
                policy={monitor?.policy}
                provider={statusProvider}
                onProviderChange={setStatusProvider}
                availableModels={boot.models}
                jobs={history}
                accounts={boot.accounts}
                monitoredModels={monitor?.monitorModels ?? []}
                locale={t.locale}
                onChange={changeVerdict}
                renderDetails={(result, demo, close) => (
                  <ResultRow r={result} demo={demo} t={t} expanded toggle={close} />
                )}
              />
            </div>
          )
        ) : section === 'manual' ? (
          <div className="pool-canvas studio-full view-stage" key="manual">
            <div className="lab-filters pool-toolbar">
              <div className="pool-toolbar-left">
                <div
                  ref={scopeThumb.ref}
                  className={'test-scope' + (scopeThumb.hasThumb ? ' has-thumb' : '')}
                  role="group"
                  aria-label={tr('检测范围', '檢測範圍', 'Test scope')}
                >
                  {scopeThumb.style && (
                    <span className="seg-thumb" style={scopeThumb.style} aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    aria-pressed={!isExternal && allAccounts}
                    disabled={!providerAccounts.length || provider === 'all'}
                    onClick={() => {
                      setSourceMode('magpie');
                      setScope('all');
                    }}
                  >
                    {tr('全部账号', '全部帳號', 'All accounts')}
                  </button>
                  <button
                    type="button"
                    aria-pressed={!isExternal && !allAccounts}
                    onClick={() => {
                      setSourceMode('magpie');
                      setScope('pairs');
                    }}
                  >
                    {tr('指定账号 / 路由组', '指定帳號 / 路由組', 'Selected / Routes')}
                  </button>
                  <button
                    type="button"
                    aria-pressed={isExternal}
                    onClick={() => setSourceMode('external')}
                  >
                    {tr('外部中转', '外部中轉', 'External Relay')}
                  </button>
                </div>
                <span className="lab-meta" role="status">
                  {isExternal
                    ? tr('API Key 仅留内存', 'API Key 僅留記憶體', 'Key stays in memory')
                    : allAccounts
                      ? `${provider} · ${providerAccounts.length} ${tr('个账号', '個帳號', 'accounts')}`
                      : localize(
                          t,
                          `已选 ${selected.length} / ${MAX_TARGETS}`,
                          `已選 ${selected.length} / ${MAX_TARGETS}`,
                          `${selected.length} / ${MAX_TARGETS}`,
                        )}
                </span>
                {!isExternal && !allAccounts && selected.length > 0 && (
                  <button className="ghost-button" type="button" onClick={() => setSelected([])}>
                    {t.clear}
                  </button>
                )}
              </div>
              <div className="toolbar-actions pool-toolbar-right">
                <span aria-live="polite" className="lab-meta">
                  {localize(
                    t,
                    `预计 ${isExternal ? requestRange(config, extValid ? extModelList.length : 0) : estimate} 次请求`,
                    `預計 ${isExternal ? requestRange(config, extValid ? extModelList.length : 0) : estimate} 次請求`,
                    `Est. ${isExternal ? requestRange(config, extValid ? extModelList.length : 0) : estimate} req`,
                  )}
                </span>
                <button
                  type="button"
                  className="secondary-button studio-adv-btn"
                  aria-expanded={showManualAdvanced}
                  onClick={() => setShowManualAdvanced((v) => !v)}
                >
                  {localize(t, '协议与参数', '協定與參數', 'Parameters')}
                  <CaretDown size={11} className={showManualAdvanced ? 'rotate' : ''} />
                </button>
                {job && job.preset?.id !== ACCOUNT_MONITOR_ID && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      setProgressJobId(job.id);
                      setProgressOpen(true);
                    }}
                  >
                    {terminal(job.state)
                      ? localize(t, '上次结果', '上次結果', 'Last result')
                      : localize(t, '查看进度', '查看進度', 'Progress')}
                  </button>
                )}
                {isExternal ? (
                  <button
                    className="primary-button"
                    type="button"
                    disabled={!extValid || !configValid || baseBusy}
                    onClick={() => void startExternal()}
                  >
                    {t.start}
                  </button>
                ) : (
                  <button
                    className="primary-button"
                    type="button"
                    disabled={!targetCount || !configValid || quickBusy}
                    onClick={() => void start()}
                  >
                    {allAccounts
                      ? tr('检测全部账号', '檢測全部帳號', 'Test all accounts')
                      : t.start}
                  </button>
                )}
              </div>
            </div>
            {rerunNotice && (
              <div className="notice demo" role="status">
                <Info size={16} />
                <span>{rerunNotice}</span>
                <button
                  type="button"
                  aria-label={localize(t, '关闭提示', '關閉提示', 'Dismiss notice')}
                  onClick={() => setRerunNotice('')}
                >
                  <X size={15} />
                </button>
              </div>
            )}
            <section className="list studio-card">
              <div className="studio-row">
                {isExternal ? (
                  <div className="external-panel">
                    {extPresets.length > 0 && (
                      <div className="ext-presets">
                        <small>{localize(t, '最近使用', '最近使用', 'Recent')}:</small>
                        {extPresets.map((p) => (
                          <span key={p.baseUrl} className="ext-preset-chip">
                            <button
                              type="button"
                              onClick={() => {
                                setExtUrl(p.baseUrl);
                                setExtModel(p.models);
                                setExtApi(p.api);
                              }}
                              title={`${p.baseUrl} · ${p.models}`}
                            >
                              {p.baseUrl.replace(/^https?:\/\//i, '').slice(0, 28)}
                            </button>
                            <button
                              type="button"
                              className="ext-preset-del"
                              aria-label={localize(t, '移除记录', '移除紀錄', 'Remove preset')}
                              onClick={() => {
                                const next = extPresets.filter((x) => x.baseUrl !== p.baseUrl);
                                setExtPresets(next);
                                saveExternalPresets(next);
                              }}
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                    <label className="catalog-field">
                      <span>Base URL</span>
                      <input
                        type="url"
                        placeholder="https://api.example.com/v1"
                        value={extUrl}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(e) => setExtUrl(e.target.value)}
                      />
                    </label>
                    <label className="catalog-field">
                      <span>API Key</span>
                      <input
                        type="password"
                        placeholder="sk-..."
                        value={extKey}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(e) => setExtKey(e.target.value)}
                      />
                    </label>
                    <label className="catalog-field">
                      <span>{localize(t, '模型 ID（支持逗号/空格多个）', '模型 ID（支援逗號/空白多個）', 'Model ID(s) (comma/space separated)')}</span>
                      <input
                        type="text"
                        placeholder="gpt-5, claude-sonnet-4.6"
                        value={extModel}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(e) => setExtModel(e.target.value)}
                      />
                    </label>
                    <div className="catalog-field">
                      <span>{localize(t, '协议', '協定', 'Protocol')}</span>
                      <AppMenu
                        label={localize(t, '协议', '協定', 'Protocol')}
                        value={extApi}
                        options={[
                          { value: 'auto', label: localize(t, '自动识别', '自動識別', 'Auto') },
                          { value: 'chat_completions', label: '/v1/chat/completions' },
                          { value: 'responses', label: '/v1/responses' },
                          { value: 'messages', label: '/v1/messages' },
                        ]}
                        onChange={(v) =>
                          setExtApi(v as 'auto' | 'chat_completions' | 'responses' | 'messages')
                        }
                      />
                    </div>
                    <HeaderPresetPicker
                      compact
                      locale={t.locale}
                      presets={liveHeaderPresets}
                      presetId={headerPresetId}
                      headerText={headerText}
                      error={headerConfig.error}
                      onSyncLatest={syncHeaderPresets}
                      onSelectPreset={(id, nextText) => {
                        setHeaderPresetId(id);
                        setHeaderText(nextText);
                      }}
                      onChangeText={(text) => {
                        setHeaderPresetId('');
                        setHeaderText(text);
                      }}
                    />
                    {extModelList.length > 0 && (() => {
                      const inList = extModelList.filter((m) => bankHasModel(boot?.bank?.models, m) === true);
                      const outList = extModelList.filter((m) => bankHasModel(boot?.bank?.models, m) === false);
                      if (!inList.length && !outList.length) return null;
                      return (
                        <span className={'in-bank-badge ' + (outList.length ? 'no' : 'yes')}>
                          {outList.length === 0
                            ? localize(t, `参考库已收录 (${inList.length})`, `參考庫已收錄 (${inList.length})`, `In reference bank (${inList.length})`)
                            : localize(
                                t,
                                `库内 ${inList.length} / 库外 ${outList.length}（仅供参考）`,
                                `庫內 ${inList.length} / 庫外 ${outList.length}（僅供參考）`,
                                `In bank ${inList.length} / Out ${outList.length}`,
                              )}
                        </span>
                      );
                    })()}
                  </div>
                ) : (
                <div
                  className={
                    allAccounts
                      ? 'monitor-models manual-models all-models'
                      : 'monitor-models manual-models'
                  }
                >
                  <ProviderPicker
                    accounts={boot?.accounts ?? []}
                    manualModels={models}
                    locale={t.locale}
                    value={provider}
                    onChange={(value) => {
                      setManualModel('');
                      if (value === 'all') setScope('pairs');
                      setProvider(value);
                      setAccountChoice('');
                      setManualAccount('');
                    }}
                  />
                  {provider && (
                    <>
                      <div className="catalog-field">
                        <span>{localize(t, '检测模型', '檢測模型', 'Model')}</span>
                        <AppMenu
                          label={localize(t, '检测模型', '檢測模型', 'Model')}
                          value={chosenModel}
                          placeholder={localize(t, '选择模型', '選擇模型', 'Choose model')}
                          options={providerModels.map((m) => ({
                            value: m.id,
                            label: m.name,
                            detail: m.id,
                          }))}
                          onChange={setManualModel}
                          search={{
                            placeholder: localize(t, '搜索模型', '搜尋模型', 'Search models'),
                            empty: localize(t, '无匹配模型', '無符合模型', 'No matches'),
                          }}
                        />
                      </div>
                      {allAccounts ? (
                        <EffortField
                          value={effort}
                          choices={effortChoices}
                          locale={t.locale}
                          onChange={(value) => setConfig((c) => ({ ...c, effort: value }))}
                        />
                      ) : (
                        <>
                          <div className="catalog-field">
                            <span>{t.account}</span>
                            <AppMenu
                              label={t.account}
                              value={accountChoice}
                              disabled={!chosenModel || provider === 'all'}
                              options={[
                                { value: '', label: defaultAccount },
                                ...providerAccounts.map((a) => ({
                                  value: `id:${a.id}`,
                                  label: targetAccountLabel(t, a.id, a.name),
                                })),
                                {
                                  value: 'manual',
                                  label: localize(
                                    t,
                                    '手动输入账号',
                                    '手動輸入帳號',
                                    'Enter account manually',
                                  ),
                                },
                              ]}
                              onChange={setAccountChoice}
                              search={
                                providerAccounts.length > 6
                                  ? {
                                      placeholder: localize(
                                        t,
                                        '搜索账号',
                                        '搜尋帳號',
                                        'Search accounts',
                                      ),
                                      empty: localize(
                                        t,
                                        '无匹配账号',
                                        '無符合帳號',
                                        'No matching accounts',
                                      ),
                                    }
                                  : undefined
                              }
                            />
                          </div>
                          {accountChoice === 'manual' && (
                            <label className="catalog-field">
                              <span>
                                {localize(
                                  t,
                                  '账号 ID 或名称',
                                  '帳號 ID 或名稱',
                                  'Account ID or name',
                                )}
                              </span>
                              <input
                                value={manualAccount}
                                maxLength={256}
                                onChange={(e) => setManualAccount(e.target.value)}
                              />
                            </label>
                          )}
                          <button
                            type="button"
                            className="secondary-button add-pair"
                            disabled={
                              !chosenModel ||
                              !accountReady ||
                              selected.length >= MAX_TARGETS ||
                              selectedKeys.has(targetKey({ model: chosenModel, account }))
                            }
                            onClick={() => addTarget(chosenModel)}
                          >
                            {selected.length >= MAX_TARGETS
                              ? localize(t, '本批已满', '本批已滿', 'Batch full')
                              : selectedKeys.has(targetKey({ model: chosenModel, account }))
                                ? localize(t, '已添加', '已加入', 'Added')
                                : localize(t, '＋ 添加组合', '＋ 加入組合', '＋ Add pair')}
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
                )}
                {!isExternal && provider && provider !== 'all' && !providerModels.length && (
                  <p className="studio-row-sub" role="status" style={{ marginTop: 8 }}>
                    {localize(
                      t,
                      'Magpie 网关暂未暴露该供应商的模型，请先在 Magpie「供应商」页为它勾选要启用的模型，然后点右上角刷新。',
                      'Magpie 閘道暫未暴露該供應商的模型，請先在 Magpie「供應商」頁為它勾選要啟用的模型，然後點右上角重新整理。',
                      'Magpie gateway has not exposed any models for this provider yet. Enable models in Magpie Providers and refresh.',
                    )}
                  </p>
                )}
                {!isExternal && chosenModel && bankHasModel(boot?.bank?.models, chosenModel) === false && (
                  <div className="model-bank-row">
                    <span className="in-bank-badge no">
                      {localize(t, '当前模型不在参考库内（仅供参考）', '目前模型不在參考庫內（僅供參考）', 'Model not in reference bank (advisory only)')}
                    </span>
                  </div>
                )}
                {!isExternal && !allAccounts && (boot?.groups?.length ?? 0) > 0 && (
                  <div className="route-group-bar">
                    <div className="catalog-field">
                      <span>{localize(t, '拆解 Magpie 路由组', '拆解 Magpie 路由組', 'Expand Magpie routing group')}</span>
                      <AppMenu
                        label={localize(t, '路由组', '路由組', 'Routing group')}
                        value={groupChoice}
                        placeholder={localize(t, '选择路由组批量导入成员…', '選擇路由組批次匯入成員…', 'Pick a routing group to unpack members…')}
                        options={(boot?.groups ?? []).map((g) => ({
                          value: g.id,
                          label: `${g.name} (${g.members.length})`,
                          detail: g.members.slice(0, 3).join(', '),
                        }))}
                        onChange={setGroupChoice}
                      />
                    </div>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={!groupChoice}
                      onClick={() => {
                        const group = boot?.groups?.find((g) => g.id === groupChoice);
                        if (!group) return;
                        const expandedTargets: Target[] = [];
                        for (const memberModel of group.members) {
                          const prov = memberModel.split('/')[0];
                          const accs = (boot?.accounts ?? []).filter((a) => a.provider === prov);
                          if (accs.length) {
                            for (const a of accs) {
                              expandedTargets.push({ model: memberModel, account: a.id, accountName: a.name });
                            }
                          } else {
                            expandedTargets.push({ model: memberModel });
                          }
                        }
                        setSelected((current) => {
                          const seen = new Set(current.map(targetKey));
                          const merged = [...current];
                          for (const item of expandedTargets) {
                            if (merged.length >= MAX_TARGETS) break;
                            const k = targetKey(item);
                            if (!seen.has(k)) {
                              seen.add(k);
                              merged.push(item);
                            }
                          }
                          return merged;
                        });
                      }}
                    >
                      {localize(t, '＋ 拆解加入本批', '＋ 拆解加入本批', '＋ Unpack members')}
                    </button>
                  </div>
                )}
                {!isExternal && !allAccounts && selected.length > 0 && (
                  <div
                    className="monitor-selected"
                    role="group"
                    aria-label={localize(t, '本批待测', '本批待測', 'Detection targets')}
                  >
                    {selected.map((target) => {
                      const key = targetKey(target);
                      const label = targetAccountLabel(t, target.account, target.accountName);
                      return (
                        <button
                          key={key}
                          type="button"
                          title={`${target.model} · ${label}`}
                          aria-label={`${localize(t, '移除', '移除', 'Remove')} ${target.model} · ${label}`}
                          onClick={() =>
                            setSelected((current) =>
                              current.filter((item) => targetKey(item) !== key),
                            )
                          }
                        >
                          <span>
                            {target.model.split('/')[0]} ·{' '}
                            {modelNames.get(target.model) ?? target.model} · {label}
                          </span>
                          <span aria-hidden="true">×</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="studio-row">
                <div className="studio-section-label">
                  {localize(t, '检测方式', '檢測方式', 'Test method')}
                </div>
                <MethodPicker
                  locale={t.locale}
                  method={config.method}
                  fingerprintRounds={config.fingerprintRounds}
                  onFingerprintRoundsChange={(rounds) =>
                    setConfig((c) => ({ ...c, fingerprintRounds: rounds }))
                  }
                  onChange={(method) =>
                    setConfig({
                      ...selectMethod(config, method),
                      sampleParallel: integerInRange(config.sampleParallel, 1, 3)
                        ? config.sampleParallel
                        : defaultSettings.sampleParallel,
                    })
                  }
                />
              </div>
              {showManualAdvanced && (
                <div className="studio-row studio-adv-drawer">
                  {!isExternal && !allAccounts && (
                    <div className="policy-grid">
                      <EffortField
                        value={effort}
                        choices={effortChoices}
                        locale={t.locale}
                        onChange={(value) => setConfig((c) => ({ ...c, effort: value }))}
                      />
                    </div>
                  )}
                  <SamplingOptions settings={config} locale={t.locale} onChange={setConfig} />
                  <div className="three-col">
                    <label>
                      {t.targetParallel}
                      <input
                        type="number"
                        min="1"
                        max="3"
                        aria-invalid={!integerInRange(config.targetParallel, 1, 3)}
                        value={Number.isNaN(config.targetParallel) ? '' : config.targetParallel}
                        onChange={(e) => setField('targetParallel', e.target.value)}
                      />
                    </label>
                    <label>
                      {localize(t, '账号间隔（秒）', '帳號間隔（秒）', 'Account pause (s)')}
                      <input
                        type="number"
                        min="0"
                        max="60"
                        aria-invalid={
                          !integerInRange(
                            config.paceSeconds ?? defaultSettings.paceSeconds ?? 3,
                            0,
                            60,
                          )
                        }
                        value={
                          Number.isNaN(config.paceSeconds)
                            ? ''
                            : (config.paceSeconds ?? defaultSettings.paceSeconds ?? 3)
                        }
                        onChange={(e) => setField('paceSeconds', e.target.value)}
                      />
                    </label>
                    <label>
                      {t.deadline}
                      <input
                        type="number"
                        min="10"
                        max={MAX_DEADLINE_SECONDS}
                        aria-invalid={!integerInRange(config.deadlineSeconds, 10, MAX_DEADLINE_SECONDS)}
                        value={Number.isNaN(config.deadlineSeconds) ? '' : config.deadlineSeconds}
                        onChange={(e) => setField('deadlineSeconds', e.target.value)}
                      />
                    </label>
                  </div>
                  {!isExternal && (
                    <HeaderPresetPicker
                      locale={t.locale}
                      presets={liveHeaderPresets}
                      presetId={headerPresetId}
                      headerText={headerText}
                      error={headerConfig.error}
                      onSyncLatest={syncHeaderPresets}
                      onSelectPreset={(id, nextText) => {
                        setHeaderPresetId(id);
                        setHeaderText(nextText);
                      }}
                      onChangeText={(text) => {
                        setHeaderPresetId('');
                        setHeaderText(text);
                      }}
                    />
                  )}
                </div>
              )}
            </section>
            {job && job.preset?.id !== ACCOUNT_MONITOR_ID && (() => {
              const rerun = getRerunAction(job);
              const unfinishedTargets =
                job.error === 'Job deadline exceeded'
                  ? job.results
                      .filter((r) => r.state === 'failed' || r.state === 'cancelled')
                      .map((r) => r.target)
                  : [];
              const hasCompleted = job.results.some((r) => r.state === 'completed');
              const retryUnfinished =
                hasCompleted && unfinishedTargets.length
                  ? getRerunAction(job, unfinishedTargets)
                  : undefined;
              return (
                <div id="current-results">
                  <JobView
                    job={job}
                    bankModels={boot?.bank?.models}
                    t={t}
                    expanded={expanded}
                    setExpanded={setExpanded}
                    onCancel={() => cancel(job.id)}
                    onDownload={(redact) => download(job.id, redact)}
                    onProtect={(next) => toggleProtect(job.id, next)}
                    onRerun={rerun.run}
                    rerunLabel={rerun.label}
                    rerunTitle={rerun.title}
                    onRetryUnfinished={retryUnfinished?.run}
                    unfinishedCount={unfinishedTargets.length}
                    onRedraw={(rid, idx) => redrawSample(job.id, rid, idx)}
                    onVerdict={(id, status) => changeVerdict(job.id, id, status)}
                    onFeedbackResult={(r) => openFeedbackFromResult(job, r)}
                  />
                </div>
              );
            })()}
          </div>
        ) : null}
      </main>
      {progressOpen && (
        <div
          className="fp-drawer-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setProgressOpen(false);
          }}
        >
          <aside
            className="fp-drawer-panel"
            role="dialog"
            aria-modal="true"
            aria-label={titles.progress}
          >
            <header className="fp-drawer-head">
              <div className="fp-drawer-title">
                {activeJob || monitorRunning ? (
                  <span className="tab-live-dot" aria-hidden="true" />
                ) : (
                  <Pulse size={16} weight="bold" aria-hidden="true" />
                )}
                <h2>{titles.progress}</h2>
              </div>
              <div className="fp-drawer-actions">
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => {
                    setProgressOpen(false);
                    setSection('history');
                  }}
                >
                  {localize(t, '检测历史', '檢測歷史', 'History')}
                </button>
                <button
                  type="button"
                  className="icon icon-button"
                  aria-label={localize(t, '关闭进度抽屉', '關閉進度抽屜', 'Close progress drawer')}
                  onClick={() => setProgressOpen(false)}
                >
                  <X size={15} />
                </button>
              </div>
            </header>
            <div className="fp-drawer-body">
              {(() => {
                const current =
                  (progressJobId ? history.find((j) => j.id === progressJobId) : undefined) ??
                  activeJob ??
                  job ??
                  history[0];
                const recent = history.slice(0, 6);
                return (
                  <div className="progress-page">
                    {recent.length > 1 && (
                      <div className="progress-switcher" role="tablist" aria-label={titles.progress}>
                        {recent.map((item) => {
                          const running = !terminal(item.state);
                          const doneCount = item.results.filter((r) => terminal(r.state)).length;
                          const selectedItem = current?.id === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              className={
                                'progress-pill' +
                                (selectedItem ? ' on' : '') +
                                (running ? ' is-live' : '')
                              }
                              onClick={() => {
                                setProgressJobId(item.id);
                                setExpanded(item.results[0]?.id || null);
                              }}
                            >
                              <span className={'progress-dot ' + item.state} aria-hidden="true" />
                              <span>{methodLabel(item.config.method, t.locale)}</span>
                              <small>
                                {doneCount}/{item.results.length}
                              </small>
                              <small>
                                {new Date(item.createdAt).toLocaleTimeString(t.locale, {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  hour12: false,
                                })}
                              </small>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {current ? (() => {
                      const rerun = getRerunAction(current);
                      const unfinishedTargets =
                        current.error === 'Job deadline exceeded'
                          ? current.results
                              .filter((r) => r.state === 'failed' || r.state === 'cancelled')
                              .map((r) => r.target)
                          : [];
                      const hasCompleted = current.results.some((r) => r.state === 'completed');
                      const retryUnfinished =
                        hasCompleted && unfinishedTargets.length
                          ? getRerunAction(current, unfinishedTargets)
                          : undefined;
                      return (
                        <div id="current-results">
                          <JobView
                            key={current.id}
                            job={current}
                            bankModels={boot?.bank?.models}
                            t={t}
                            expanded={expanded}
                            setExpanded={setExpanded}
                            onCancel={() => cancel(current.id)}
                            onDownload={(redact) => download(current.id, redact)}
                            onProtect={(next) => toggleProtect(current.id, next)}
                            onRerun={rerun.run}
                            rerunLabel={rerun.label}
                            rerunTitle={rerun.title}
                            onRetryUnfinished={retryUnfinished?.run}
                            unfinishedCount={unfinishedTargets.length}
                            onRedraw={(rid, idx) => redrawSample(current.id, rid, idx)}
                            onVerdict={(id, status) => changeVerdict(current.id, id, status)}
                            onFeedbackResult={(r) => openFeedbackFromResult(current, r)}
                          />
                        </div>
                      );
                    })() : (
                      <section className="panel progress-empty">
                        <h3>{localize(t, '暂无检测任务', '暫無檢測任務', 'No active runs')}</h3>
                        <p className="muted-line">
                          {localize(
                            t,
                            '从总览卡片点击「检测」或在单测页发起任务后，这里会实时展示流式采样进度与逐条结论。',
                            '從總覽卡片點擊「檢測」或在單測頁發起任務後，這裡會即時展示串流取樣進度與逐條結論。',
                            'Start a run from Overview cards or Test / Relay to watch live sampling progress here.',
                          )}
                        </p>
                        <div className="lab-flex">
                          <button
                            type="button"
                            className="primary-button"
                            onClick={() => {
                              setProgressOpen(false);
                              setSection('accounts');
                            }}
                          >
                            {localize(t, '返回总览', '返回總覽', 'Back to Overview')}
                          </button>
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={() => {
                              setProgressOpen(false);
                              setSection('manual');
                            }}
                          >
                            {localize(t, '去手动检测', '去手動檢測', 'Open Manual Test')}
                          </button>
                        </div>
                      </section>
                    )}
                  </div>
                );
              })()}
            </div>
          </aside>
        </div>
      )}
      {feedbackToast && !feedbackOpen && (
        <div
          className={'fb-toast' + (feedbackToast.kind === 'fixed' ? ' is-fixed' : '')}
          role="status"
          aria-live="polite"
        >
          <span
            className={'fb-toast-dot' + (feedbackToast.kind === 'fixed' ? ' fixed' : '')}
            aria-hidden="true"
          />
          <button
            type="button"
            className="fb-toast-body"
            onClick={() => {
              const code = feedbackToast.code;
              dismissFeedbackToast();
              setFeedbackPrefill({
                seq: ++feedbackPrefillSeq.current,
                initialTab: 'mine',
                openCode: code,
              });
              setFeedbackOpen(true);
            }}
          >
            <strong>{feedbackToast.title}</strong>
            <span>{feedbackToast.subtitle}</span>
          </button>
          <button
            type="button"
            className="icon icon-button"
            aria-label={localize(t, '关闭提醒', '關閉提醒', 'Dismiss')}
            onClick={dismissFeedbackToast}
          >
            <X size={13} />
          </button>
        </div>
      )}
      <FeedbackDialog
        open={feedbackOpen}
        onClose={() => setFeedbackOpen(false)}
        tr={tr}
        api={api}
        standalone={standaloneAuto || (!embedded && !boot?.gateway.reachable)}
        recentError={error || undefined}
        lastJobId={job?.id || history[0]?.id}
        prefill={feedbackPrefill}
        onSummaryChange={(nextSummary, nextTickets) =>
          applyFeedbackOverview(nextSummary, nextTickets, false)
        }
      />
      {aboutOpen && (
        <div
          className="fp-modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAboutOpen(false);
          }}
        >
          <section
            className="fp-modal-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={titles.about}
          >
            <header className="fp-modal-head">
              <h2>{titles.about}</h2>
              <button
                type="button"
                className="icon icon-button"
                aria-label={localize(t, '关闭', '關閉', 'Close')}
                onClick={() => setAboutOpen(false)}
              >
                <X size={15} />
              </button>
            </header>
            <div className="fp-modal-body">
              <About
                t={t}
                version={boot?.version ?? buildVersion}
                boot={boot}
                checkingBank={checkingBank}
                starting={starting}
                onCheckBank={() => void checkBank(true)}
              />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function JobView({
  job,
  bankModels,
  t,
  expanded,
  setExpanded,
  onCancel,
  onDownload,
  onProtect,
  onRerun,
  rerunLabel,
  rerunTitle,
  onRetryUnfinished,
  unfinishedCount,
  onRedraw,
  onVerdict,
  onFeedbackResult,
}: {
  job: Job;
  bankModels?: string[];
  t: Text;
  expanded: string | null;
  setExpanded: (x: string | null) => void;
  onCancel: () => void;
  onDownload: (redact?: boolean) => void;
  onProtect?: (next: boolean) => void;
  onRerun?: () => void;
  rerunLabel?: string;
  rerunTitle?: string;
  onRetryUnfinished?: () => void;
  unfinishedCount?: number;
  onRedraw?: (resultId: string, sampleIndex: number) => Promise<void>;
  onVerdict: (resultId: string, status: ManualVerdict | null) => Promise<void>;
  onFeedbackResult?: (result?: TargetResult) => void;
}) {
  const [showExport, setShowExport] = useState(false);
  const [redactExport, setRedactExport] = useState(true);
  const [copied, setCopied] = useState(false);
  const [tickNow, setTickNow] = useState(() => Date.now());
  useEffect(() => {
    if (terminal(job.state)) return;
    setTickNow(Date.now());
    const id = window.setInterval(() => setTickNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [job.id, job.state]);
  const exportArea = useRef<HTMLTextAreaElement>(null);
  const total = job.results.length || job.config.targets.length;
  const probe = requestsPerTarget(job.config.method) === 1;
  const etaSec = estimateRemainingSec(job, tickNow);
  const pacingRemain =
    !terminal(job.state) && job.pacingUntil && job.pacingUntil > tickNow
      ? Math.max(1, Math.ceil((job.pacingUntil - tickNow) / 1000))
      : 0;
  const sampleTotal = terminal(job.state)
    ? job.results.reduce((n, r) => n + r.samples.length, 0)
    : Math.max(
        total * requestsPerTarget(job.config.method),
        job.results.reduce((n, r) => n + r.samples.length, 0),
      );
  const done = job.results.filter((r) => r.state === 'completed').length;
  const finishedSamples = job.results
    .flatMap((r) => r.samples)
    .filter((s) => !['queued', 'waiting', 'streaming'].includes(s.state)).length;
  const exported = redactExport ? redactJobForExport(job) : job;
  const json = JSON.stringify({ schema: 'magpie-fingerprint/v1', ...exported }, null, 2);
  const copy = async () => {
    if (await copyText(json)) {
      setCopied(true);
      return;
    }
    exportArea.current?.focus();
    exportArea.current?.select();
    try {
      setCopied(document.execCommand('copy'));
    } catch {
      setCopied(false);
    }
  };
  return (
    <section className="results">
      <div className="results-head">
        <div>
          <h2>
            {terminal(job.state) ? t.results : t.live}{' '}
            {job.batch &&
              job.batch.total > 1 &&
              ' · ' +
                localize(t, '批次', '批次', 'Batch') +
                ' ' +
                job.batch.index +
                '/' +
                job.batch.total}
          </h2>
        </div>
        <div className="result-actions">
          <span className={`status ${job.state}`}>
            {job.state === 'running' && <CircleNotch className="spin" size={14} />}{' '}
            {stateLabel(t, job.state)}
          </span>
          {['queued', 'running'].includes(job.state) ? (
            <button className="danger-button" onClick={onCancel}>
              <Stop size={16} />
              {t.cancel}
            </button>
          ) : (
            <>
              {onProtect && (
                <button
                  type="button"
                  className={'ghost-button protect-btn ' + (job.protected ? 'on' : '')}
                  aria-pressed={Boolean(job.protected)}
                  onClick={() => onProtect(!job.protected)}
                  title={localize(
                    t,
                    '受保护的记录不会在自动清理时被删除',
                    '受保護的紀錄不會在自動清理時被刪除',
                    'Protected runs are skipped by auto-cleanup',
                  )}
                >
                  <ShieldCheck size={15} weight={job.protected ? 'fill' : 'regular'} />
                  {job.protected
                    ? localize(t, '已保护', '已保護', 'Protected')
                    : localize(t, '保护', '保護', 'Protect')}
                </button>
              )}
              {onRerun && (
                <button
                  type="button"
                  className="ghost-button"
                  onClick={onRerun}
                  title={rerunTitle}
                >
                  <ArrowClockwise size={15} />
                  {rerunLabel ?? localize(t, '原条件复测', '原條件複測', 'Re-run')}
                </button>
              )}
              <button className="ghost-button" onClick={() => setShowExport(true)}>
                <DownloadSimple size={16} />
                {t.export}
              </button>
            </>
          )}
        </div>
      </div>
      <div className="progress-track">
        <i
          style={{
            width: `${sampleTotal ? Math.round((finishedSamples / sampleTotal) * 100) : 0}%`,
          }}
        />
      </div>
      <div className="result-meta">
        <span>
          {finishedSamples}/{sampleTotal}{' '}
          {localize(t, '条采样已结束', '條取樣已結束', 'samples finished')} · {done}/{total}{' '}
          {localize(t, '个目标完成', '個目標完成', 'targets completed')}
          {pacingRemain > 0 && (
            <b className="pacing-chip">
              {localize(
                t,
                `等待防风控间隔 ${pacingRemain}s…`,
                `等待防風控間隔 ${pacingRemain}s…`,
                `Anti-risk pause ${pacingRemain}s…`,
              )}
            </b>
          )}
          {etaSec !== undefined && (
            <span className="eta-chip">
              {' '}
              · {localize(t, '预计剩余 ', '預計剩餘 ', 'ETA ')}
              {formatEta(etaSec, t)}
            </span>
          )}
        </span>
        <span>
          {job.demo && <b className="demo-chip">{t.demo}</b>}
          {new Date(job.createdAt).toLocaleString()}
        </span>
      </div>
      {!terminal(job.state) &&
        job.results
          .filter((r) => r.state === 'running')
          .map((r) => (
            <div className="lab-live" key={r.id}>
              <div className="lab-live-head">
                <strong>
                  {stripLegacyLabel(r.target.accountName || '') || r.target.account} ·{' '}
                  {r.target.model}
                </strong>
                {probe && (
                  <span>
                    {methodLabel(job.config.method, t.locale)} · {stateLabel(t, r.state)}
                  </span>
                )}
              </div>
              {!probe && (
                <div className="sample-grid">
                  {r.samples.map((sample, i) => (
                    <div key={i} className="sample-tile">
                      <header>
                        <b>
                          {localize(t, '采样', '取樣', 'Sample')} {i + 1}
                        </b>
                        <small>
                          {sample.count}/{sample.expected_count} · {stateLabel(t, sample.state)}
                        </small>
                      </header>
                      <SamplePlot sample={sample} locale={t.locale} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
      <div className="run-context">
        <span>
          {methodLabel(job.config.method, t.locale)}{' '}
          {job.questionVersion && ' · v' + job.questionVersion}
        </span>
        <span>
          {localize(t, '实际请求', '實際請求', 'Requests')} ·{' '}
          {job.results.reduce((a, r) => a + sent(r), 0)}
        </span>
        {job.external && (
          <span className="external-tag" title={job.external.baseUrl}>
            {localize(t, '外部接口', '外部介面', 'External API')} · {job.external.baseUrl}
          </span>
        )}
        {job.preset && (
          <span>
            {job.preset.id === ACCOUNT_MONITOR_ID
              ? localize(t, '自动检测', '自動檢測', 'Automatic tests')
              : job.preset.name}
          </span>
        )}
        {!probe && (
          <>
            <span title={job.bank.builtAt}>
              {localize(t, '参考库', '參考庫', 'Reference')}: {job.bank.builtAt.slice(0, 19)}
            </span>
            <span>SDK {job.bank.sdk}</span>
          </>
        )}
        <span>
          {job.config.effort || 'default'} · {job.config.serviceTier}
        </span>
      </div>
      {job.error && (
        <div className="notice error" role="alert" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <span>
            {job.error === 'Job deadline exceeded'
              ? localize(
                  t,
                  `批次任务超时（已达上限 ${job.config.deadlineSeconds}s），未完成目标已取消。${job.config.effort ? `当前思考强度为 ${job.config.effort}，单次采样耗时较长；` : ''}可调高「超时（秒）」或将思考强度改为默认后重试未完成账号。`,
                  `批次任務逾時（已達上限 ${job.config.deadlineSeconds}s），未完成目標已取消。${job.config.effort ? `目前思考強度為 ${job.config.effort}，單次取樣耗時較長；` : ''}可調高「逾時（秒）」或將思考強度改為預設後重試未完成帳號。`,
                  `Batch deadline exceeded (${job.config.deadlineSeconds}s). Unfinished targets were cancelled.${job.config.effort ? ` Reasoning effort "${job.config.effort}" increases sample time;` : ''} raise the deadline or lower effort and retry unfinished targets.`,
                )
              : job.error}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
            {onRetryUnfinished && unfinishedCount ? (
              <button
                type="button"
                className="ghost-button"
                onClick={onRetryUnfinished}
              >
                <ArrowClockwise size={13} />
                {localize(
                  t,
                  `仅重试未完成 (${unfinishedCount})`,
                  `僅重試未完成 (${unfinishedCount})`,
                  `Retry unfinished (${unfinishedCount})`,
                )}
              </button>
            ) : null}
            {onFeedbackResult && (
              <button
                type="button"
                className="ghost-button fb-result-trigger"
                onClick={() => onFeedbackResult(undefined)}
              >
                <ChatCircleDots size={13} />
                {localize(t, '反馈此报错', '回饋此報錯', 'Report error')}
              </button>
            )}
          </span>
        </div>
      )}
      <details className="challenge-details">
        <summary>
          {probe
            ? localize(t, '本轮提示词', '本輪提示詞', 'Test prompt')
            : localize(
                t,
                '本批次共享的 3 个挑战',
                '本批次共用的 3 個挑戰',
                'Three challenges shared across this batch',
              )}
        </summary>
        {job.challenges.map((c, i) => (
          <div key={c.id}>
            {!probe && (
              <b>
                {i + 1} · {c.expected_count} {localize(t, '个数字', '個數字', 'numbers')}
              </b>
            )}
            <p>{c.prompt}</p>
          </div>
        ))}
      </details>
      {job.results.map((r: TargetResult) => (
        <ResultRow
          key={r.id}
          r={r}
          job={job}
          bankModels={bankModels}
          demo={job.demo}
          challenges={job.challenges}
          t={t}
          expanded={expanded === r.id}
          toggle={() => setExpanded(expanded === r.id ? null : r.id)}
          onRedraw={
            terminal(job.state) && !job.external && onRedraw
              ? (idx) => onRedraw(r.id, idx)
              : undefined
          }
          onVerdict={terminal(job.state) ? (status) => onVerdict(r.id, status) : undefined}
          onFeedback={onFeedbackResult ? () => onFeedbackResult(r) : undefined}
        />
      ))}
      {showExport && (
        <div
          className="export-sheet"
          role="dialog"
          aria-modal="true"
          aria-label={t.export}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setShowExport(false);
          }}
        >
          <div className="export-head">
            <strong>{t.export}</strong>
            <button
              className="icon icon-button"
              aria-label={localize(t, '关闭导出', '關閉匯出', 'Close export')}
              onClick={() => setShowExport(false)}
            >
              ×
            </button>
          </div>
          <label className="export-redact-opt">
            <input
              type="checkbox"
              checked={redactExport}
              onChange={(e) => {
                setRedactExport(e.target.checked);
                setCopied(false);
              }}
            />
            {localize(
              t,
              '分享时脱敏（隐藏账号邮箱、名称、外部 URL 与会话 ID）',
              '分享時脫敏（隱藏帳號信箱、名稱、外部 URL 與工作階段 ID）',
              'Redact for sharing (hide emails, names, external URL & session IDs)',
            )}
          </label>
          <textarea ref={exportArea} aria-label="JSON" autoFocus readOnly value={json} />
          <div>
            <button className="text primary primary-button" onClick={copy}>
              <Clipboard size={16} />{' '}
              {copied
                ? localize(t, '已复制', '已複製', 'Copied')
                : localize(t, '复制 JSON', '複製 JSON', 'Copy JSON')}
            </button>
            {window.self === window.top && (
              <button className="ghost-button" onClick={() => onDownload(redactExport)}>
                <DownloadSimple size={16} />
                {localize(t, '下载文件', '下載檔案', 'Download file')}
              </button>
            )}
            <small>
              {localize(
                t,
                '也可选中文本后手动复制保存。',
                '也可選取文字後手動複製儲存。',
                'You can also select and copy the text manually.',
              )}
            </small>
          </div>
        </div>
      )}
    </section>
  );
}
function targetKey(target: Target) {
  return JSON.stringify([target.model, target.account || '']);
}

function targetAccountLabel(t: Text, account?: string, name?: string) {
  if (!account) return localize(t, '自动路由', '自動路由', 'Automatic routing');
  const clean = name ? stripLegacyLabel(name) : '';
  return clean && clean !== account ? `${clean} (${account})` : account;
}

function ResultRow({
  r,
  job,
  bankModels,
  demo,
  challenges,
  t,
  expanded,
  toggle,
  onRedraw,
  onVerdict,
  onFeedback,
}: {
  r: TargetResult;
  job?: Job;
  bankModels?: string[];
  demo?: boolean;
  challenges?: Job['challenges'];
  t: Text;
  expanded: boolean;
  toggle: () => void;
  onRedraw?: (sampleIndex: number) => Promise<void>;
  onVerdict?: (status: ManualVerdict | null) => Promise<void>;
  onFeedback?: () => void;
}) {
  const regionId = React.useId();
  const [summaryCopied, setSummaryCopied] = useState(false);
  const [redrawing, setRedrawing] = useState<number | null>(null);
  const analysis = r.analysis;
  const candidates = analysis?.results || [];
  const decision = analysis?.decision;
  const conclusion = !r.probeMethod && !r.steps && !r.skip
    ? buildFingerprintConclusion(r, bankModels)
    : null;
  return (
    <div className={`result-card ${r.state}`}>
      <button
        className="result-summary"
        aria-expanded={expanded}
        aria-controls={regionId}
        onClick={toggle}
      >
        <span className="result-icon">
          {r.state === 'completed' || r.skip ? (
            <CheckCircle size={20} />
          ) : r.state === 'failed' ? (
            <WarningCircle size={20} />
          ) : (
            <CircleNotch size={20} className={r.state === 'running' ? 'spin' : ''} />
          )}
        </span>
        <span className="result-model">
          <strong>{r.target.model}</strong>
          <small>
            {targetAccountLabel(t, r.target.account, r.target.accountName)} · {r.api} ·{' '}
            {r.skip ? localize(t, '已跳过', '已略過', 'Skipped') : stateLabel(t, r.state)}
          </small>
        </span>
        <span className="result-label">
          {r.skip
            ? skipText(r.skip, t.locale)
            : r.steps
              ? methodLabel(r.strategy, t.locale)
              : r.probeMethod
                ? methodLabel(r.probeMethod, t.locale)
                : analysis?.prediction_name || (decision ? stateLabel(t, decision) : '—')}
          <small>
            {demo
              ? t.demo
              : r.grade
                ? r.grade.score + '/100'
                : r.steps
                  ? sent(r) + ' ' + localize(t, '次请求', '次請求', 'requests')
                  : decision
                    ? stateLabel(t, decision)
                    : ''}
          </small>
        </span>
        <span className="evidence-caveat">
          {r.skip && !r.verdict?.override ? (
            localize(t, '已跳过', '已略過', 'Skipped')
          ) : r.verdict ? (
            <VerdictBadge verdict={r.verdict} locale={t.locale} method={r.strategy ?? r.probeMethod} />
          ) : (
            localize(t, '证据，不是证明', '證據，不是證明', 'Evidence, not proof')
          )}
        </span>
        <CaretDown size={17} className={expanded ? 'rotate' : ''} />
      </button>
      {expanded && (
        <div className="result-body" id={regionId}>
          {r.verdict && (
            <div className="result-verdict">
              <VerdictEvidence verdict={r.verdict} locale={t.locale} method={r.strategy ?? r.probeMethod} />
              {onVerdict && (
                <VerdictEditor verdict={r.verdict} locale={t.locale} onChange={onVerdict} />
              )}
            </div>
          )}
          <Evidence r={r} locale={t.locale} />
          {conclusion && (
            <div className={'fp-conclusion ' + conclusion.kind}>
              <div className="fp-conclusion-main">
                <div className="fp-conclusion-title">
                  <i aria-hidden="true" />
                  <strong>{conclusionLabel(conclusion.kind, t.locale, conclusion.dateDetail)}</strong>
                  {r.escalatedFrom && (
                    <span className="proto-pill">
                      {localize(t, '已自升级 1→3 轮', '已自升級 1→3 輪', 'Escalated 1→3')}
                    </span>
                  )}
                  {conclusion.margin != null && (
                    <span className="margin-pill">
                      {conclusion.marginUnit === 'pct'
                        ? localize(
                            t,
                            `领先第 2 名 +${conclusion.margin.toFixed(1)}%`,
                            `領先第 2 名 +${conclusion.margin.toFixed(1)}%`,
                            `Margin +${conclusion.margin.toFixed(1)}%`,
                          )
                        : localize(
                            t,
                            `分差 +${conclusion.margin.toFixed(3)}`,
                            `分差 +${conclusion.margin.toFixed(3)}`,
                            `Gap +${conclusion.margin.toFixed(3)}`,
                          )}
                    </span>
                  )}
                  <span
                    className={'proto-pill ' + (conclusion.protocol.hasWarning ? 'warn' : 'ok')}
                    title={conclusion.protocol.checks
                      .filter((c) => !c.passed)
                      .map((c) => c.warning)
                      .join('；')}
                  >
                    {localize(t, '协议审计', '協定稽核', 'Protocol')} {conclusion.protocol.score}/100
                    {conclusion.cross === 'both-clean'
                      ? ' · ' + localize(t, '双证据一致', '雙證據一致', 'Both clean')
                      : conclusion.cross === 'match-protocol-warn'
                        ? ' · ' + localize(t, '链路有疑点', '鏈路有疑點', 'Link warning')
                        : ''}
                  </span>
                </div>
                {conclusion.protocol.hasWarning && (
                  <small className="fp-conclusion-warn">
                    {conclusion.protocol.checks
                      .filter((c) => !c.passed)
                      .map((c) => c.warning)
                      .join(' · ')}
                  </small>
                )}
              </div>
              {job && (
                <button
                  type="button"
                  className="ghost-button copy-summary-btn"
                  onClick={async () => {
                    const text = buildSummaryText(job, r, conclusion, t.locale);
                    if (await copyText(text)) {
                      setSummaryCopied(true);
                      setTimeout(() => setSummaryCopied(false), 1800);
                    }
                  }}
                >
                  {summaryCopied ? <Check size={14} /> : <Clipboard size={14} />}
                  {summaryCopied
                    ? localize(t, '已复制', '已複製', 'Copied')
                    : localize(t, '复制摘要', '複製摘要', 'Copy summary')}
                </button>
              )}
            </div>
          )}
          {r.steps || r.skip ? null : r.probeMethod ? (
            <ProbeReply result={r} locale={t.locale} />
          ) : (
            <>
              <div className="candidate-head">
                <h3>{t.candidates}</h3>
                <span>
                  {analysis?.probability_status === 'reference_calibrated'
                    ? localize(t, '参考库内概率', '參考庫內機率', 'Within-bank probability')
                    : localize(
                        t,
                        '排名分数（非概率）',
                        '排名分數（非機率）',
                        'Ranking score (not probability)',
                      )}
                </span>
              </div>
              {candidates.length ? (
                candidates.slice(0, 10).map((c, i) => (
                  <div className="candidate" key={i}>
                    <span>{i + 1}</span>
                    <div>
                      <div className="candidate-label">
                        <strong>
                          {c.display_name || c.model || 'Unknown'}
                          {c.family_name && <small className="candidate-family">{c.family_name}</small>}
                        </strong>
                        <em>
                          {c.probability == null
                            ? c.score.toFixed(3)
                            : `${(c.probability * 100).toFixed(1)}% · ${c.score.toFixed(3)}`}
                        </em>
                      </div>
                      <div className="bar">
                        <i
                          style={{
                            width: `${c.probability == null ? Math.max(6, 100 - i * 9) : Math.max(1, Math.min(100, c.probability * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="muted-line">
                  {r.error ||
                    (decision === 'partial'
                      ? 'Partial result'
                      : decision === 'unscorable'
                        ? 'Unscorable'
                        : decision === 'not_model'
                          ? 'Not a model reply'
                          : localize(
                              t,
                              '暂未产生可评分候选。',
                              '暫未產生可評分候選。',
                              'No scored candidates yet.',
                            ))}
                </div>
              )}
              {analysis && (
                <p className="evidence-note">
                  {localize(
                    t,
                    `有效样本 ${analysis.used_outputs}/${r.samples.length} · 家族 ${analysis.family_prediction_name || '—'}。概率仅在参考库候选之间分配，库外模型也可能得到相近候选。`,
                    `有效樣本 ${analysis.used_outputs}/${r.samples.length} · 家族 ${analysis.family_prediction_name || '—'}。機率僅在參考庫候選之間分配，庫外模型也可能得到相近候選。`,
                    `${analysis.used_outputs}/${r.samples.length} usable samples · Family ${analysis.family_prediction_name || '—'}. Probabilities cover reference-bank candidates only; an unseen model can still rank close.`,
                  )}
                </p>
              )}
            </>
          )}
          {r.error && <p className="notice error">{r.error}</p>}
          {(r.provenance.some((p) => p.httpStatus === 403) || /\b403\b/.test(r.error || '')) && (
            <p className="evidence-note">
              {localize(
                t,
                '提示：中转返回 403 通常是校验了客户端版本，请在「客户端请求头伪装」中选择最新 Codex CLI 预设（或点击「同步最新版」）后重试。',
                '提示：中轉回傳 403 通常是校驗了用戶端版本，請在「用戶端請求標頭偽裝」中選擇最新 Codex CLI 預設（或點擊「同步最新版」）後重試。',
                'Tip: HTTP 403 on relays usually means a client User-Agent version check. Select the latest Codex CLI preset (or click Sync latest) in Client headers and retry.',
              )}
            </p>
          )}
          {!r.probeMethod && !r.steps && !r.skip && (
            <div className="sample-grid">
              {r.samples.map((sample, i) => {
                const prov = r.provenance[i];
                const langTag = detectChallengeLang(challenges?.[i]?.prompt, t);
                const usage = prov?.usage;
                const durMs =
                  prov?.sentAt && prov?.finishedAt && prov.finishedAt >= prov.sentAt
                    ? prov.finishedAt - prov.sentAt
                    : undefined;
                const tokPerSec =
                  usage?.output && durMs && durMs >= 200
                    ? (usage.output * 1000) / Math.max(1, durMs - (sample.first_byte_ms ?? 0))
                    : undefined;
                return (
                  <div className="sample-tile" key={i}>
                    <header>
                      <b>
                        #{i + 1}
                      </b>
                      <span className="sample-head-tags">
                        {langTag && <span className="lang-chip">{langTag}</span>}
                        <span className={`status ${sample.state}`}>{stateLabel(t, sample.state)}</span>
                      </span>
                    </header>
                    <strong>
                      {sample.count}
                      <small> / {sample.expected_count}</small>
                      {(sample.first_byte_ms != null || durMs != null) && (
                        <small className="sample-timing">
                          {sample.first_byte_ms != null ? ` · ${sample.first_byte_ms}ms` : ''}
                          {durMs != null ? ` · ${(durMs / 1000).toFixed(1)}s` : ''}
                        </small>
                      )}
                    </strong>
                    <SamplePlot sample={sample} locale={t.locale} />
                    {(usage?.input != null || usage?.output != null || tokPerSec != null || prov?.numbersPerSecond != null) && (
                      <div className="sample-meta">
                        {(usage?.input != null || usage?.output != null) && (
                          <span>
                            {usage?.input != null ? `↑ ${usage.input}` : ''}
                            {usage?.input != null && usage?.output != null ? ' · ' : ''}
                            {usage?.output != null ? `↓ ${usage.output} tok` : ''}
                          </span>
                        )}
                        {tokPerSec != null && Number.isFinite(tokPerSec) ? (
                          <span>{tokPerSec.toFixed(1)} tok/s</span>
                        ) : prov?.numbersPerSecond != null ? (
                          <span>{prov.numbersPerSecond.toFixed(1)} num/s</span>
                        ) : null}
                      </div>
                    )}
                    <code>
                      resp: {sample.response_model || prov?.model ||
                        localize(t, '路由待确认', '路由待確認', 'Route unverified')}
                    </code>
                    {prov?.mismatch && (
                      <em>{localize(t, '实际路由已变化', '實際路由已變更', 'Route changed')}</em>
                    )}
                    {sample.error && <small>{sample.error}</small>}
                    {onRedraw && (
                      <button
                        type="button"
                        className="redraw-btn"
                        disabled={redrawing !== null}
                        onClick={async () => {
                          setRedrawing(i);
                          try {
                            await onRedraw(i);
                          } finally {
                            setRedrawing(null);
                          }
                        }}
                      >
                        <ArrowClockwise size={12} className={redrawing === i ? 'spin' : ''} />
                        {redrawing === i
                          ? localize(t, '重抽中…', '重抽中…', 'Redrawing…')
                          : localize(t, '重抽此样本', '重抽此樣本', 'Redraw')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <details>
            <summary>{t.details}</summary>
            <pre>{JSON.stringify({ samples: r.samples, provenance: r.provenance }, null, 2)}</pre>
          </details>
          {onFeedback && (() => {
            const vStatus = r.verdict?.override?.status ?? r.verdict?.automatic;
            const isErr = r.state === 'failed' || Boolean(r.error) || vStatus === 'failed' || r.service === 'error';
            const isAnomaly =
              isErr ||
              vStatus === 'degraded' ||
              Boolean(r.verdict?.failure) ||
              (conclusion != null &&
                ['version-mismatch', 'family-downgrade', 'cross-family', 'not-model'].includes(
                  conclusion.kind,
                ));
            return (
              <div className="fb-result-footer">
                <span className="fb-result-footer-hint">
                  {isErr
                    ? localize(
                        t,
                        '遇到报错或异常？可一键带入脱敏诊断并发起反馈',
                        '遇到報錯或異常？可一鍵帶入脫敏診斷並發起回饋',
                        'Hit an error? Start a feedback ticket with redacted diagnostics.',
                      )
                    : localize(
                        t,
                        '怀疑误判或结果异常？可带入本条结果的脱敏摘要向作者反馈',
                        '懷疑誤判或結果異常？可帶入本條結果的脫敏摘要向作者回饋',
                        'Suspect a mismatch? Report this result with a redacted summary.',
                      )}
                </span>
                <button
                  type="button"
                  className={'ghost-button fb-result-trigger' + (isAnomaly ? ' is-anomaly' : '')}
                  onClick={onFeedback}
                >
                  <ChatCircleDots size={14} />
                  {isErr
                    ? localize(t, '反馈此报错', '回饋此報錯', 'Report error')
                    : localize(t, '反馈此结果', '回饋此結果', 'Report result')}
                </button>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
function History({
  onRestore,
  retentionDays,
  getRerun,
  bankModels,
  history,
  t,
  onCancel,
  onDownload,
  onProtect,
  onRedraw,
  onDelete,
  onClear,
  clearingHistory,
  onVerdict,
  onFeedbackResult,
}: {
  history: Job[];
  bankModels?: string[];
  t: Text;
  onCancel: (id: string) => void;
  onDownload: (id: string, redact?: boolean) => void;
  onProtect?: (id: string, next: boolean) => void;
  onRedraw?: (jobId: string, resultId: string, sampleIndex: number) => Promise<void>;
  onDelete: (id: string) => void;
  onClear: () => void;
  onRestore: () => Promise<void>;
  retentionDays: number;
  getRerun: (
    j: Job,
    targets?: Target[],
  ) => { direct: boolean; label: string; title?: string; run: () => void };
  clearingHistory: boolean;
  onVerdict: (jobId: string, resultId: string, status: ManualVerdict | null) => Promise<void>;
  onFeedbackResult?: (job: Job, result?: TargetResult) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [pending, setPending] = useState<'backup' | 'restore'>();
  const [confirmRetention, setConfirmRetention] = useState(false);
  const [more, setMore] = useState(false);
  const [days, setDays] = useState(retentionDays);
  const [date, setDate] = useState(''),
    [source, setSource] = useState(''),
    [testMethod, setTestMethod] = useState(''),
    [query, setQuery] = useState(''),
    [outcome, setOutcome] = useState('');
  const tr = (a: string, b: string, c: string) => localize(t, a, b, c);
  const sources = [
    ...new Set(history.flatMap((j) => j.results.map((r) => r.target.model.split('/')[0]))),
  ].sort();
  const matchesTarget = ({ target: t, verdict: v, state }: TargetResult) =>
    (!source || t.model.split('/')[0] === source) &&
    (!outcome ||
      (v?.override?.status ?? v?.probe ?? v?.automatic ?? state) === outcome ||
      (!v?.override && v?.failure === outcome)) &&
    [t.model, t.account, t.accountName]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  const filtered = history.filter((j) => {
    if (testMethod && (j.config.method ?? 'fingerprint') !== testMethod) return false;
    const d = new Date(j.createdAt);
    if (date && new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10) !== date)
      return false;
    return (!query.trim() && !source && !outcome) || j.results.some(matchesTarget);
  });

  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const manage = async () => {
    if (!pending || saving) return;
    setSaving(true);
    try {
      const result = await api<{ count: number; at: number; paused?: boolean }>('api/' + pending, {
        method: 'POST',
      });
      if (pending === 'restore') await onRestore();
      setMessage(
        (pending === 'backup'
          ? localize(t, '已备份', '已備份', 'Backed up')
          : localize(t, '已补回', '已補回', 'Restored')) +
          ' ' +
          result.count +
          ' · ' +
          new Date(result.at).toLocaleString(t.locale) +
          (result.paused
            ? localize(t, ' · 计划已暂停', ' · 計畫已暫停', ' · Schedule paused')
            : ''),
      );
    } catch (e) {
      setMessage(String(e));
    } finally {
      setPending(undefined);
      setSaving(false);
    }
  };
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <div className="history-page pool-canvas">
      <div className="lab-filters pool-toolbar">
        <div className="pool-toolbar-left">
          <label className="pool-search">
            <MagnifyingGlass size={13} />
            <input
              type="search"
              placeholder={tr('搜索账号或模型…', '搜尋帳號或模型…', 'Search accounts or models…')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="history-pills" role="group" aria-label={tr('状态筛选', '狀態篩選', 'Filter')}>
            {(
              [
                ['', tr('全部', '全部', 'All')],
                ['normal', tr('正常', '正常', 'Normal')],
                ['degraded', tr('降智', '降智', 'Degraded')],
                ['failed', tr('失败', '失敗', 'Failed')],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val || 'all'}
                type="button"
                aria-pressed={outcome === val}
                onClick={() => setOutcome(val)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="toolbar-actions pool-toolbar-right">
          <span className="lab-meta">
            {filtered.length === history.length
              ? tr(`共 ${history.length} 条`, `共 ${history.length} 條`, `${history.length} runs`)
              : `${filtered.length} / ${history.length}`}
          </span>
          <button
            type="button"
            className={'secondary-button' + (more ? ' is-on' : '')}
            aria-expanded={more}
            onClick={() => {
              setMore(!more);
              setPending(undefined);
              setConfirmRetention(false);
            }}
          >
            {tr('管理', '管理', 'Manage')} ⋯
          </button>
        </div>
      </div>
      {more && (
        <div className="local-backup list">
          <div className="retention-actions lab-flex">
            <label>
              {tr('保留天数（0 不清理）', '保留天數（0 不清理）', 'Keep days (0 off)')}
              <input
                type="number"
                min="0"
                max="3650"
                value={days}
                onChange={(e) => {
                  setDays(Number(e.target.value));
                  setConfirmRetention(false);
                }}
              />
            </label>
            {confirmRetention ? (
              <>
                <span className="lab-meta">
                  {tr('将清理超期历史？', '將清理超期歷史？', 'Prune expired runs?')}
                </span>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={saving}
                  onClick={() => setConfirmRetention(false)}
                >
                  {tr('取消', '取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={saving || clearingHistory}
                  onClick={async () => {
                    setSaving(true);
                    try {
                      await api('api/retention', { method: 'POST', body: JSON.stringify({ days }) });
                      await onRestore();
                      setMessage(tr('已保存', '已儲存', 'Saved'));
                      setConfirmRetention(false);
                    } catch (e) {
                      setMessage(String(e));
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  {tr('确认保存', '確認儲存', 'Confirm')}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="secondary-button"
                disabled={
                  days === retentionDays ||
                  saving ||
                  clearingHistory ||
                  !Number.isInteger(days) ||
                  days < 0 ||
                  days > 3650
                }
                onClick={async () => {
                  if (days > 0) {
                    setConfirmRetention(true);
                    return;
                  }
                  setSaving(true);
                  try {
                    await api('api/retention', { method: 'POST', body: JSON.stringify({ days }) });
                    await onRestore();
                    setMessage(tr('已保存', '已儲存', 'Saved'));
                  } catch (e) {
                    setMessage(String(e));
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {tr('保存', '儲存', 'Save')}
              </button>
            )}
          </div>
          <div className="monitor-actions">
            {pending ? (
              <>
                <button
                  className="secondary-button"
                  disabled={saving}
                  onClick={() => setPending(undefined)}
                >
                  {localize(t, '取消', '取消', 'Cancel')}
                </button>
                <button
                  className="primary-button"
                  disabled={saving || clearingHistory || history.some((j) => !terminal(j.state))}
                  onClick={manage}
                >
                  {pending === 'backup'
                    ? localize(t, '确认备份', '確認備份', 'Confirm backup')
                    : localize(t, '确认恢复', '確認還原', 'Confirm restore')}
                </button>
              </>
            ) : (
              <>
                <button className="secondary-button" onClick={() => setPending('backup')}>
                  {localize(t, '备份到本地', '備份到本機', 'Backup')}
                </button>
                <button className="secondary-button" onClick={() => setPending('restore')}>
                  {localize(t, '恢复备份', '還原備份', 'Restore')}
                </button>
              </>
            )}
            {!pending && (
              <button
                className="danger-button"
                disabled={
                  clearingHistory ||
                  !!query ||
                  !!outcome ||
                  !history.length ||
                  history.some((job) => !terminal(job.state))
                }
                onClick={() => {
                  setOpen(null);
                  setMessage('');
                  onClear();
                }}
              >
                <Trash size={15} />
                {localize(t, '清空记录', '清空紀錄', 'Clear history')}
              </button>
            )}
            <span role="status" className="lab-meta">
              {message}
            </span>
          </div>
        </div>
      )}
      <div className="list history-list">
        {filtered.length ? (
          filtered.map((j) => {
            const issueCount = j.results.filter((r) =>
              ['failed', 'degraded', 'missed'].includes(
                r.verdict?.override?.status ??
                  r.verdict?.probe ??
                  r.verdict?.automatic ??
                  r.state,
              ),
            ).length;
            const dotTone =
              j.state === 'completed' && issueCount > 0 ? 'warn' : j.state;
            const toggleRow = () => {
              setOpen(open === j.id ? null : j.id);
              setExpanded(j.results.find(matchesTarget)?.id ?? null);
            };
            return (
              <div className="history-item" key={j.id}>
                <div className="history-row">
                  <button
                    aria-expanded={open === j.id}
                    aria-controls={`history-${j.id}`}
                    onClick={toggleRow}
                  >
                    <span className={`history-state ${dotTone}`} />
                    <span className="history-main">
                      <strong>
                        {j.batch
                          ? tr('全部账号', '全部帳號', 'All accounts') +
                            (j.batch.total > 1 ? ' · ' + j.batch.index + '/' + j.batch.total : '')
                          : j.targeted
                            ? tr('复测', '複測', 'Retest')
                            : j.preset
                              ? tr('自动检测', '自動檢測', 'Automatic')
                              : tr('手动检测', '手動檢測', 'Manual')}{' '}
                        · {methodLabel(j.config.method, t.locale)} ·{' '}
                        {new Date(j.createdAt).toLocaleString(t.locale)}
                      </strong>
                      <small>{[...new Set(j.results.map((r) => r.target.model))].join(' / ')}</small>
                      <small>
                        {
                          new Set(
                            j.results
                              .filter((r) => r.target.account)
                              .map((r) =>
                                JSON.stringify([r.target.model.split('/')[0], r.target.account]),
                              ),
                          ).size
                        }{' '}
                        {tr('个账号', '個帳號', 'accounts')} · {tr('实际', '實際', 'Actual')}{' '}
                        {j.results.reduce((sum, r) => sum + sent(r), 0)}{' '}
                        {tr('次请求', '次請求', 'requests')} · {tr('异常', '異常', 'Issues')}{' '}
                        {issueCount}
                        {(j.changes?.length ?? 0) > 0
                          ? ` · ${tr('状态变化', '狀態變化', 'Changes')} ${j.changes!.length}`
                          : ''}
                      </small>
                    </span>
                    <span
                      className={
                        'status history-badge ' +
                        (j.demo ? 'demo' : j.state === 'completed' && issueCount > 0 ? 'warn' : j.state)
                      }
                    >
                      {j.demo ? t.demo : stateLabel(t, j.state)}
                    </span>
                  </button>
                  <button
                    className="icon icon-button danger-icon"
                    title={localize(t, '删除', '刪除', 'Delete')}
                    aria-label={`${localize(t, '删除检测记录', '刪除檢測紀錄', 'Delete run')} ${j.id.slice(0, 8)}`}
                    onClick={() => {
                      if (open === j.id) setOpen(null);
                      onDelete(j.id);
                    }}
                  >
                    <Trash size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon icon-button history-toggle-btn"
                    aria-label={open === j.id ? tr('收起详情', '收合詳情', 'Collapse') : tr('展开详情', '展開詳情', 'Expand')}
                    onClick={toggleRow}
                  >
                    <CaretDown
                      className={open === j.id ? 'history-caret open' : 'history-caret'}
                      size={14}
                    />
                  </button>
                </div>
                {open === j.id && (() => {
                  const deadlineTimeout = j.error === 'Job deadline exceeded';
                  const failedTargets = j.results
                    .filter((r) => r.state === 'failed' || (deadlineTimeout && r.state === 'cancelled'))
                    .map((r) => r.target);
                  const rerunAll = getRerun(j, j.config.targets);
                  const rerunFailed = failedTargets.length
                    ? getRerun(j, failedTargets)
                    : undefined;
                  return (
                    <div className="history-detail" id={`history-${j.id}`}>
                      {rerunFailed && (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={
                            clearingHistory ||
                            (rerunFailed.direct && history.some((h) => !terminal(h.state)))
                          }
                          title={rerunFailed.title}
                          onClick={rerunFailed.run}
                        >
                          {rerunFailed.direct
                            ? deadlineTimeout
                              ? tr('仅重试未完成/失败账号', '僅重試未完成/失敗帳號', 'Retry unfinished / failed')
                              : tr('仅重试失败账号', '僅重試失敗帳號', 'Retry failed only')
                            : tr(
                                '载入失败项（确认请求头/密钥）',
                                '載入失敗項（確認請求標頭/金鑰）',
                                'Load failed (confirm headers/key)',
                              )}{' '}
                          · {failedTargets.length}
                        </button>
                      )}
                      <JobView
                        job={j}
                        bankModels={bankModels}
                        t={t}
                        expanded={expanded}
                        setExpanded={setExpanded}
                        onCancel={() => onCancel(j.id)}
                        onDownload={(redact) => onDownload(j.id, redact)}
                        onProtect={onProtect ? (next) => onProtect(j.id, next) : undefined}
                        onRerun={rerunAll.run}
                        rerunLabel={rerunAll.label}
                        rerunTitle={rerunAll.title}
                        onRedraw={onRedraw ? (rid, idx) => onRedraw(j.id, rid, idx) : undefined}
                        onVerdict={(id, status) => onVerdict(j.id, id, status)}
                        onFeedbackResult={onFeedbackResult ? (r) => onFeedbackResult(j, r) : undefined}
                      />
                    </div>
                  );
                })()}
              </div>
            );
          })
        ) : (
          <div className="empty-history">
            <ClockCounterClockwise size={32} />
            <p>
              {history.length
                ? tr('没有符合条件的记录', '沒有符合條件的紀錄', 'No matching records')
                : localize(t, '还没有检测记录', '還沒有檢測紀錄', 'No detection history yet')}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function About({
  t,
  version,
  boot,
  checkingBank,
  starting,
  onCheckBank,
}: {
  t: Text;
  version: string;
  boot: Bootstrap | null;
  checkingBank: boolean;
  starting: boolean;
  onCheckBank: () => void;
}) {
  const [copied, setCopied] = useState('');
  const [copyFailed, setCopyFailed] = useState('');
  const [checkingVer, setCheckingVer] = useState(false);
  const [verMsg, setVerMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const checkUpdate = async () => {
    setCheckingVer(true);
    setVerMsg(null);
    try {
      const res = await api<{
        current: string;
        latest?: string;
        hasUpdate: boolean;
        error?: string;
      }>('api/version-check');
      if (res.error) {
        setVerMsg({
          ok: false,
          text: localize(t, `检查失败：${res.error}`, `檢查失敗：${res.error}`, `Check failed: ${res.error}`),
        });
      } else if (res.hasUpdate && res.latest) {
        setVerMsg({
          ok: true,
          text: localize(
            t,
            `发现新版本 v${res.latest}`,
            `發現新版本 v${res.latest}`,
            `Update available: v${res.latest}`,
          ),
        });
      } else {
        setVerMsg({
          ok: true,
          text: localize(t, '已是最新版本', '已是最新版本', 'Up to date'),
        });
      }
    } catch (e) {
      setVerMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setCheckingVer(false);
    }
  };
  const links = [
    {
      label: localize(t, '版本与更新记录', '版本與更新記錄', 'Releases'),
      url: homepage.split('#')[0] + '/releases',
    },
    {
      label: localize(t, '本项目仓库', '本專案儲存庫', 'Project repository'),
      url: homepage.split('#')[0],
    },
    {
      label: localize(t, 'npm 包主页', 'npm 套件主頁', 'npm package'),
      url: 'https://www.npmjs.com/package/magpie-model-fingerprint',
    },
    {
      label: localize(t, '指纹检测引擎', '指紋檢測引擎', 'Fingerprint engine'),
      url: 'https://github.com/Ikaleio/lm-detector',
    },
  ];
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async (url: string, index: number) => {
    setCopyFailed('');
    if (await copyText(url)) {
      setCopied(url);
      return;
    }
    const address = document.getElementById(`about-address-${index}`);
    const selection = window.getSelection();
    if (address && selection) {
      const range = document.createRange();
      range.selectNodeContents(address);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    setCopied('');
    setCopyFailed(url);
  };
  const ready = !!boot?.gateway.reachable;
  const rules = [
    {
      dot: 'warn',
      title: localize(t, '异常自动标记', '異常自動標記', 'Automatic flags'),
      desc: localize(
        t,
        '任意模式正常/通过均自动标为正常并清除前缀；异常/未通过标为 🟠降智；不回复或失败标为 🔴限流降智（无额度除外）。',
        '任意模式正常/通過均自動標為正常並清除前綴；異常/未通過標為 🟠降智；不回覆或失敗標為 🔴限流降智（無額度除外）。',
        'Any test mode updates badges directly: pass/normal clears abnormal tags, mismatches/misses flag 🟠降智, and failures flag 🔴限流降智.',
      ),
    },
    {
      dot: 'ok',
      title: localize(t, '复测自动恢复', '複測自動恢復', 'Auto recovery'),
      desc: localize(
        t,
        '异常账号复测直奔 3 条指纹样本，全部匹配后自动恢复正常并清除异常前缀，保留手写备注。',
        '異常帳號複測直奔 3 條指紋樣本，全部符合後自動恢復正常並清除異常前綴，保留手寫備註。',
        'Flagged accounts run 3 fingerprint samples; 3/3 matches recover cleanly while preserving custom notes.',
      ),
    },
    {
      dot: 'accent',
      title: localize(t, '账号自动排序', '帳號自動排序', 'Priority sorting'),
      desc: localize(
        t,
        '检测完成后自动将未降智账号排在 Magpie 列表上方、降智与限流账号沉底，不改动勾选状态。',
        '檢測完成後自動將未降智帳號排在 Magpie 清單上方、降智與限流帳號沉底，不改動勾選狀態。',
        'Automatically places healthy Codex accounts above degraded and rate-limited ones in Magpie.',
      ),
    },
  ];
  return (
    <div className="about-workspace">
      <section className="about-hero-card">
        <div className="about-hero-top">
          <div className="about-brand-icon" aria-hidden="true">
            <Fingerprint size={20} weight="duotone" />
          </div>
          <div className="about-brand-meta">
            <div className="about-brand-title">
              <h2>{localize(t, '模型指纹', '模型指紋', 'Model Fingerprint')}</h2>
              <span className="about-pkg">magpie-model-fingerprint</span>
            </div>
            <p>
              {localize(
                t,
                '通过模型指纹（支持日期版本细分）、Ciallo / 叮咚鸡快测与防阉割专项评测识别降智与限流，支持系统桌面弹窗与 Webhook 独立提醒、全链路脱敏及本机 Codex 备注、排序与隔离。',
                '透過模型指紋（支援日期版本細分）、Ciallo / 叮咚雞快測與防閹割專項評測識別降智與限流，支援系統桌面彈窗與 Webhook 獨立提醒、全鏈路脫敏及本機 Codex 備註、排序與隔離。',
                'Detect degradation and rate-limits via model fingerprints (with date-snapshot precision), Ciallo / Dingdong quick probes, and capability checks, with desktop/Webhook alerts, secret scrubbing, and Codex sync.',
              )}
            </p>
          </div>
          <div className="about-hero-badges">
            <span className={'about-state-pill ' + (ready ? 'ok' : 'bad')}>
              <i />
              {boot?.demo ? t.demo : ready ? t.ready : t.offline}
            </span>
            <code className="about-ver-pill">v{version}</code>
            <button
              type="button"
              className="ghost-button"
              disabled={checkingVer}
              onClick={() => void checkUpdate()}
            >
              {checkingVer
                ? localize(t, '检查中…', '檢查中…', 'Checking…')
                : localize(t, '检查更新', '檢查更新', 'Check updates')}
            </button>
            {verMsg && (
              <span className={'about-bank-status' + (verMsg.ok ? ' ok' : ' bad')} role="status">
                {verMsg.text}
              </span>
            )}
          </div>
        </div>
        <div className="about-bank-strip">
          <div className="about-bank-info">
            <Database size={15} aria-hidden="true" />
            {boot?.bank ? (
              <span className="about-bank-count" title={boot.bank.builtAt}>
                {localize(t, '参考库', '參考庫', 'Reference bank')} ·{' '}
                <strong>{boot.bank.modelCount ?? '—'}</strong>{' '}
                {localize(t, '个模型', '個模型', 'models')}
              </span>
            ) : (
              <span className="about-bank-count">
                {boot?.bankStatus.state === 'cached'
                  ? localize(t, '参考库已缓存', '參考庫已快取', 'Reference data cached')
                  : localize(t, '参考库未加载', '參考庫尚未載入', 'Reference data not loaded')}
              </span>
            )}
            {!checkingBank && boot?.bankUpdate?.state === 'updated' && (
              <span className="about-bank-status ok" role="status">
                {localize(t, '参考库已更新', '參考庫已更新', 'Updated')}
              </span>
            )}
            {!checkingBank && boot?.bankUpdate?.state === 'current' && (
              <span className="about-bank-status" role="status">
                {localize(t, '已是最新', '已是最新', 'Up to date')}
              </span>
            )}
            {!checkingBank && boot?.bankUpdate?.state === 'failed' && (
              <span className="bank-error" role="status" title={boot.bankUpdate.error}>
                {localize(
                  t,
                  boot.bank ? '检查失败，沿用当前快照' : '下载失败，请重试',
                  boot.bank ? '檢查失敗，沿用目前快照' : '下載失敗，請重試',
                  boot.bank ? 'Check failed; using cached snapshot' : 'Download failed; retry',
                )}
              </span>
            )}
            {boot?.bankError && (
              <span className="bank-error" role="alert">
                {boot.bankError}
              </span>
            )}
          </div>
          {boot && !boot.demo && (
            <button
              className="secondary-button about-bank-btn"
              type="button"
              onClick={onCheckBank}
              disabled={checkingBank || starting}
            >
              {checkingBank ? (
                <CircleNotch size={13} className="spin" />
              ) : (
                <ArrowClockwise size={13} />
              )}
              {boot.localBank
                ? checkingBank
                  ? localize(t, '正在读取…', '正在讀取…', 'Loading…')
                  : localize(t, '重新读取', '重新讀取', 'Reload')
                : checkingBank
                  ? localize(t, '检查中…', '檢查中…', 'Checking…')
                  : localize(t, '检查更新', '檢查更新', 'Check updates')}
            </button>
          )}
        </div>
      </section>

      <section className="about-rules-grid" aria-label={localize(t, '核心机制', '核心機制', 'Core rules')}>
        {rules.map((item) => (
          <div className="about-rule-card" key={item.title}>
            <div className="about-rule-head">
              <i className={'about-rule-dot ' + item.dot} aria-hidden="true" />
              <strong>{item.title}</strong>
            </div>
            <p>{item.desc}</p>
          </div>
        ))}
      </section>

      <section className="about-links-card">
        <div className="about-section-label">
          {localize(t, '项目与致谢', '專案與致謝', 'Project & credits')}
        </div>
        <ul className="about-links">
          {links.map((link, index) => (
            <li className="about-link" key={link.url}>
              <GithubLogo className="about-github" size={16} aria-hidden="true" />
              <strong className="about-link-title">{link.label}</strong>
              {embedded ? (
                <span className="about-url" id={`about-address-${index}`} title={link.url}>
                  {link.url.replace(/^https?:\/\//, '')}
                </span>
              ) : (
                <a className="about-url" href={link.url} target="_blank" rel="noopener noreferrer">
                  {link.url.replace(/^https?:\/\//, '')}
                  <ArrowSquareOut size={13} aria-hidden="true" />
                </a>
              )}
              {embedded && (
                <div className="about-copy">
                  {copied === link.url && (
                    <span className="about-copy-status" role="status">
                      {localize(t, '已复制', '已複製', 'Copied')}
                    </span>
                  )}
                  {copyFailed === link.url && (
                    <span className="about-copy-error" role="status">
                      {localize(t, '请手动复制', '請手動複製', 'Copy manually')}
                    </span>
                  )}
                  <button
                    className="icon icon-button"
                    onClick={() => void copy(link.url, index)}
                    aria-label={localize(
                      t,
                      `复制${link.label}地址`,
                      `複製${link.label}網址`,
                      `Copy ${link.label} URL`,
                    )}
                    title={
                      copied === link.url
                        ? localize(t, '已复制', '已複製', 'Copied')
                        : localize(t, '复制地址', '複製網址', 'Copy URL')
                    }
                  >
                    {copied === link.url ? <Check size={14} /> : <Clipboard size={14} />}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
        <footer className="about-credits-footer">
          <p>
            {localize(
              t,
              '感谢 KaranocaVe 开源原版 Magpie Fingerprint，以及 lm-detector 贡献者提供指纹检测引擎。',
              '感謝 KaranocaVe 開源原版 Magpie Fingerprint，以及 lm-detector 貢獻者提供指紋檢測引擎。',
              'Thanks to KaranocaVe for the original Magpie Fingerprint plugin and lm-detector contributors for the fingerprinting engine.',
            )}
          </p>
          {boot && !boot.demo && !boot.localBank && (
            <p>
              {localize(
                t,
                '参考库默认源为 lm.ikale.io（备用 cdn.jsdmirror.com），打开插件时自动检查快照更新；仅暴露访问 IP，不上传凭证、提示词或模型回答。',
                '參考庫預設來源為 lm.ikale.io（備用 cdn.jsdmirror.com），開啟外掛時自動檢查快照更新；僅暴露存取 IP，不上傳憑證、提示詞或模型回覆。',
                'Reference snapshots update automatically from lm.ikale.io (fallback: cdn.jsdmirror.com). No credentials, prompts, or replies are ever sent.',
              )}
            </p>
          )}
        </footer>
      </section>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
