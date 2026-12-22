import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { homepage, version as buildVersion } from '../package.json';
import {
  Timer,
  Fingerprint,
  ArrowClockwise,
  ArrowSquareOut,
  CaretDown,
  Check,
  CheckCircle,
  CircleNotch,
  Clipboard,
  ClockCounterClockwise,
  Database,
  DownloadSimple,
  GithubLogo,
  Lightning,
  Moon,
  Monitor,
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
  Target,
  TargetResult,
  Updates,
} from '../src/types';
import { MAX_TARGETS, failureKinds, type RunSettings } from '../src/types';
import { failureLabels } from './monitor-evidence';
import { defaultSettings, commonEfforts } from '../src/run-settings';
import { EffortField, SamplingOptions, ConvertPlan } from './run-options';
import { resolveAccount } from '../src/accounts';
import { parseRequestHeaders } from '../src/request-headers';
import { headerPresets, presetHeaderText } from '../src/header-presets';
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
import { AccountVerdicts, VerdictBadge, VerdictEditor, VerdictEvidence } from './account-verdict';
import { localeFor, type Locale } from './locale';
import './vendor/magpie-ui.css';
import './style.css';
import './lab.css';
import './strategy.css';
import './redesign.css';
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
const sections = ['accounts', 'manual', 'detect', 'progress', 'history', 'about'] as const;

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
  const [groupChoice, setGroupChoice] = useState('');
  const [extUrl, setExtUrl] = useState('');
  const [extKey, setExtKey] = useState('');
  const [extModel, setExtModel] = useState('');
  const [extApi, setExtApi] = useState<'auto' | 'chat_completions' | 'responses' | 'messages'>('auto');
  const [extPresets, setExtPresets] = useState<ExternalPreset[]>(() => readExternalPresets());
  const [converting, setConverting] = useState(false);
  const tr = (cn: string, tw: string, en: string) => localize(t, cn, tw, en);
  const [manualModel, setManualModel] = useState('');
  const [manualProvider, setProvider] = useState('');
  const [selected, setSelected] = useState<Target[]>([]);
  const [accountChoice, setAccountChoice] = useState('');
  const [manualAccount, setManualAccount] = useState('');
  const [headerText, setHeaderText] = useState('');
  const [headerPresetId, setHeaderPresetId] = useState('');
  const headerPreset = headerPresets.find((preset) => preset.id === headerPresetId);
  const headerConfig = useMemo(() => {
    try {
      return { headers: parseRequestHeaders(headerText), error: '' };
    } catch (error) {
      return { headers: {}, error: error instanceof Error ? error.message : String(error) };
    }
  }, [headerText]);
  const [config, setConfig] = useState<RunSettings>({
    ...defaultSettings,
    method: 'smart',
    auditPercent: 0,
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
    integerInRange(config.deadlineSeconds, 10, 900);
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
        setProvider(m.data.provider.id);
        setAccountChoice('');
        setManualAccount('');
        setSection('manual');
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
        setSection('manual');
        setProvider(window.__FINGERPRINT__.initialProvider);
        setAccountChoice('');
        setManualAccount('');
      }
      setError(b.gateway.error || '');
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
  const chosenModel = providerModels.some((m) => m.id === manualModel) ? manualModel : '';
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
      : (savedOverviewModel ?? recentOverviewModel ?? overviewProviderModels[0]);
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
            : ({ ...defaultSettings, method: 'smart', auditPercent: 0 } as RunSettings),
          count: overviewAccounts.length,
        }
      : undefined;
  const extModelList = parseExternalModels(extModel);
  const extValid =
    /^https?:\/\/\S+$/i.test(extUrl.trim()) &&
    extKey.trim().length > 0 &&
    !/[\r\n\s]/.test(extKey.trim()) &&
    extModelList.length > 0;
  const startExternal = async (override?: { baseUrl: string; model: string; api?: RunSettings['api'] }) => {
    const baseUrl = (override?.baseUrl ?? extUrl).trim();
    const modelsToRun = override ? [override.model] : extModelList;
    const apiMode = (override?.api ?? extApi) as ExternalPreset['api'];
    const key = extKey.trim();
    if (
      baseBusy ||
      !baseUrl ||
      !key ||
      !modelsToRun.length ||
      !configValid ||
      headerConfig.error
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
    stopQueue.current = false;
    try {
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
          ...settings,
          api: apiMode,
          effort: '',
          targets: [{ model: `external/${modelId}` }],
          external,
          ...(Object.keys(headerConfig.headers).length ? { headers: headerConfig.headers } : {}),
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
        if (i === 0) setSection('progress');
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
    updatesEpoch.current++;
    const cfg = plan ?? {
      ...(allAccounts
        ? { model: chosenModel, settings, count: targetCount }
        : { ...settings, targets: selected }),
      ...(Object.keys(headerConfig.headers).length ? { headers: headerConfig.headers } : {}),
    };
    try {
      const j = await api<Job>(plan || allAccounts ? 'api/jobs?scope=all' : 'api/jobs', {
        method: 'POST',
        body: JSON.stringify(cfg),
      });
      if (!plan) {
        setConverting(false);
        setHeaderText('');
        setHeaderPresetId('');
      }
      setJob(j);
      setProgressJobId(j.id);
      setHistory((h) => [j, ...h.filter((x) => x.id !== j.id)]);
      setExpanded(j.results[0]?.id || null);
      if (!plan) setSection('progress');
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
    original?: RunSettings,
  ) => {
    if (quickBusy || !targets.length) return;
    if (targets[0]?.model) saveLastModel(targets[0].model);
    setStarting(true);
    setError('');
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
      for (let i = 0; i < count && !stopQueue.current && pageMounted.current; i++) {
        const batch = targets.slice(i * MAX_TARGETS, (i + 1) * MAX_TARGETS);
        if (count > 1)
          setBatchProgress(localize(t, '批次', '批次', 'Batch') + ' ' + (i + 1) + '/' + count);
        const config: RunConfig = {
          ...defaultSettings,
          ...(original ?? monitor?.config),
          account: undefined,
          accountName: undefined,
          targets: batch,
          method,
          deadlineSeconds:
            original?.deadlineSeconds ??
            Math.min(900, Math.max(300, Math.ceil(batch.length / 2) * 75)),
        };
        if (
          !original &&
          !commonEfforts(models.filter((m) => batch.some((t) => t.model === m.id))).includes(
            config.effort,
          )
        )
          config.effort = '';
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
        setSection('detect');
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
    detect: localize(t, '自动检测', '自動檢測', 'Automatic tests'),
    manual: localize(t, '手动检测', '手動檢測', 'Manual test'),
    progress: localize(t, '检测进度', '檢測進度', 'Progress'),
    accounts: localize(t, '总览', '總覽', 'Overview'),
    history: t.history,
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
              {id === 'progress' && (activeJob || monitorRunning) && (
                <span className="tab-live-dot" aria-hidden="true" />
              )}
            </button>
          ))}
        </nav>
        <div className="page-status">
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
          {section === 'accounts' && (monitorRunning || monitor?.nextRunAt != null) && (
            <button type="button" className="plan-link-inline" onClick={() => setSection('detect')}>
              {monitorStatusLabel}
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
        {(section === 'detect' || section === 'manual') && (
          <header className="lab-flex lab-heading compact-bar">
            <h1>{titles[section]}</h1>
            <small>
              {boot?.bank?.modelCount != null
                ? localize(t, '参考库', '參考庫', 'Reference') +
                  ' · ' +
                  boot.bank.modelCount +
                  ' ' +
                  localize(t, '个模型', '個模型', 'models')
                : ''}
            </small>
          </header>
        )}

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
          <div hidden={section !== 'detect'}>
            <div className="monitor-workspace">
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
              />
              {section === 'detect' &&
                job &&
                job.preset?.id === ACCOUNT_MONITOR_ID &&
                !terminal(job.state) && (
                  <JobView
                    key={job.id}
                    job={job}
                    t={t}
                    expanded={expanded}
                    setExpanded={setExpanded}
                    onCancel={() => cancel(job.id)}
                    onDownload={() => download(job.id)}
                    onVerdict={(id, status) => changeVerdict(job.id, id, status)}
                  />
                )}
            </div>
          </div>
        )}
        {section === 'progress' ? (
          (() => {
            const current =
              (progressJobId ? history.find((j) => j.id === progressJobId) : undefined) ??
              activeJob ??
              job ??
              history[0];
            const recent = history.slice(0, 6);
            return (
              <div className="progress-page view-stage" key="progress">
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
                          className={'progress-pill' + (selectedItem ? ' on' : '') + (running ? ' is-live' : '')}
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
                {current ? (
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
                      onRerun={
                        !current.config.headerNames?.length
                          ? current.external
                            ? extKey.trim()
                              ? () =>
                                  void startExternal({
                                    baseUrl: current.external!.baseUrl,
                                    model: current.external!.model,
                                    api: current.config.api,
                                  })
                              : undefined
                            : () =>
                                void quickTest(
                                  current.config.targets,
                                  current.config.method ?? 'fingerprint',
                                  current.config,
                                )
                          : undefined
                      }
                      onRedraw={(rid, idx) => redrawSample(current.id, rid, idx)}
                      onVerdict={(id, status) => changeVerdict(current.id, id, status)}
                    />
                  </div>
                ) : (
                  <section className="panel progress-empty">
                    <h2>{titles.progress}</h2>
                    <p className="muted-line">
                      {localize(
                        t,
                        '当前暂无进行中或近期的检测任务。发起一次检测后，这里会实时展示采样进度、提示词与逐条结果。',
                        '目前暫無進行中或近期的檢測任務。發起一次檢測後，這裡會即時展示取樣進度、提示詞與逐條結果。',
                        'No active or recent detection runs yet. Start a run from Overview or Manual test to follow live sampling progress here.',
                      )}
                    </p>
                    <div className="lab-flex">
                      <button
                        type="button"
                        className="primary-button"
                        onClick={() => setSection('accounts')}
                      >
                        {localize(t, '前往总览', '前往總覽', 'Go to Overview')}
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => setSection('manual')}
                      >
                        {localize(t, '去手动检测', '去手動檢測', 'Open Manual test')}
                      </button>
                    </div>
                  </section>
                )}
              </div>
            );
          })()
        ) : section === 'history' ? (
          <div className="view-stage" key="history">
            <History
              onRestore={load}
              retentionDays={boot?.retentionDays ?? 0}
              onRetry={(j, targets) => quickTest(targets, j.config.method ?? 'fingerprint', j.config)}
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
            />
          </div>
        ) : section === 'about' ? (
          <div className="view-stage" key="about">
            <About
              t={t}
              version={boot?.version ?? buildVersion}
              boot={boot}
              checkingBank={checkingBank}
              starting={starting}
              onCheckBank={() => void checkBank(true)}
            />
          </div>
        ) : section === 'accounts' ? (
          boot && (
            <div className="view-stage" key="accounts">
              {(() => {
                const byProv = new Map<string, { degraded: number; limited: number }>();
                for (const a of boot.accounts) {
                  if (a.badge !== 'degraded' && a.badge !== 'limited') continue;
                  const entry = byProv.get(a.provider) ?? { degraded: 0, limited: 0 };
                  if (a.badge === 'degraded') entry.degraded++;
                  else entry.limited++;
                  byProv.set(a.provider, entry);
                }
                const allProviders = new Set(boot.accounts.map((a) => a.provider));
                if (allProviders.size < 2 || byProv.size === 0) return null;
                return (
                  <div className="global-anomaly-bar" role="status">
                    <strong>
                      {localize(t, '全供应商异常汇总', '全供應商異常彙總', 'All-provider issues')}
                    </strong>
                    <div className="global-anomaly-chips">
                      {[...byProv.entries()].map(([prov, counts]) => (
                        <button
                          key={prov}
                          type="button"
                          className={'global-anomaly-chip' + (prov === overviewSource ? ' active' : '')}
                          onClick={() => setStatusProvider(prov)}
                        >
                          <span>{prov}</span>
                          {counts.degraded > 0 && (
                            <em className="anom-deg">🟠 {counts.degraded}</em>
                          )}
                          {counts.limited > 0 && (
                            <em className="anom-lim">🔴 {counts.limited}</em>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })()}
              {activeJob && (
                <div className="lab-flex quick-progress" role="status">
                  <span>
                    {batchProgress} {t.running} ·{' '}
                    {activeJob.results.filter((r) => terminal(r.state)).length} /{' '}
                    {activeJob.results.length}
                    {(() => {
                      if (activeJob.pacingUntil && activeJob.pacingUntil > liveNow) {
                        const waitSec = Math.max(
                          1,
                          Math.ceil((activeJob.pacingUntil - liveNow) / 1000),
                        );
                        return (
                          ' · ' +
                          localize(
                            t,
                            `等待防风控间隔 ${waitSec}s…`,
                            `等待防風控間隔 ${waitSec}s…`,
                            `Anti-risk pause ${waitSec}s…`,
                          )
                        );
                      }
                      const rt = activeJob.results.find((r) => r.state === 'running')?.target;
                      const label = rt
                        ? stripLegacyLabel(rt.accountName || '') || rt.account
                        : '';
                      return label ? ' · ' + label : '';
                    })()}
                    {(() => {
                      const eta = estimateRemainingSec(activeJob, liveNow);
                      return eta
                        ? ' · ' +
                            localize(t, '预计剩余 ', '預計剩餘 ', 'ETA ') +
                            formatEta(eta, t)
                        : '';
                    })()}
                  </span>
                  <div className="lab-flex">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        setProgressJobId(activeJob.id);
                        setSection('progress');
                      }}
                    >
                      {localize(t, '查看进度', '查看進度', 'View progress')}
                    </button>
                    <button className="secondary-button" onClick={() => void cancel(activeJob.id)}>
                      {localize(t, '停止检测', '停止檢測', 'Stop')}
                    </button>
                  </div>
                </div>
              )}
              {showComparison && <Comparison jobs={history} locale={t.locale} open />}
              <AccountVerdicts
                key={statusProvider}
                busy={quickBusy}
                onTest={quickTest}
                defaultModel={planModel?.id}
                onTestAll={(chosenQuickMethod) => {
                  if (readyPlan) {
                    const nextSettings =
                      chosenQuickMethod && !monitor
                        ? { ...readyPlan.settings, method: chosenQuickMethod }
                        : readyPlan.settings;
                    return void start({ ...readyPlan, settings: nextSettings });
                  }
                  setScope('all');
                  setSection('manual');
                  if (overviewSource) setProvider(overviewSource);
                  setManualModel(planModel?.id ?? '');
                  if (monitor && overviewModels.length)
                    setConfig({ ...defaultSettings, ...monitor.config });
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
                initialMethod={monitor?.config.method ?? (monitor ? 'fingerprint' : 'smart')}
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
          <div className="manual-workspace view-stage" key="manual">
            <section className="list monitor-settings">
              <header className="monitor-header">
                <div>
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
                      aria-pressed={sourceMode === 'magpie' && allAccounts}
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
                      aria-pressed={sourceMode === 'magpie' && !allAccounts}
                      onClick={() => {
                        setSourceMode('magpie');
                        setScope('pairs');
                      }}
                    >
                      {tr('指定账号', '指定帳號', 'Selected accounts')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={sourceMode === 'external'}
                      onClick={() => setSourceMode('external')}
                    >
                      {tr('外部接口', '外部介面', 'External API')}
                    </button>
                  </div>
                  <p role="status">
                    {sourceMode === 'external'
                      ? tr(
                          '直连任意 OpenAI / Anthropic 兼容接口，API Key 仅保留在内存中',
                          '直連任意 OpenAI / Anthropic 相容介面，API Key 僅保留於記憶體中',
                          'Direct OpenAI / Anthropic-compatible endpoint; API key stays in memory only',
                        )
                      : allAccounts
                      ? provider +
                        ' · ' +
                        providerAccounts.length +
                        ' ' +
                        tr('个账号', '個帳號', 'accounts') +
                        (targetCount > MAX_TARGETS
                          ? ' · ' +
                            Math.ceil(targetCount / MAX_TARGETS) +
                            tr(' 批', ' 批', ' batches')
                          : '')
                      : localize(
                          t,
                          `已选 ${selected.length} / ${MAX_TARGETS} 个组合`,
                          `已選 ${selected.length} / ${MAX_TARGETS} 個組合`,
                          `${selected.length} / ${MAX_TARGETS} targets selected`,
                        )}
                  </p>
                </div>
                <div className="monitor-actions">
                  {job && job.preset?.id !== ACCOUNT_MONITOR_ID && (
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() =>
                        document
                          .getElementById('current-results')
                          ?.scrollIntoView({ block: 'start' })
                      }
                    >
                      {terminal(job.state)
                        ? localize(t, '查看本次结果', '查看本次結果', 'View results')
                        : localize(t, '查看检测进度', '查看檢測進度', 'View progress')}
                      <CaretDown size={14} aria-hidden="true" />
                    </button>
                  )}
                  <StrategyOptions settings={config} change={setConfig} locale={t.locale} />
                  {!allAccounts && selected.length > 0 && (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => setSelected([])}
                    >
                      {t.clear}
                    </button>
                  )}
                </div>
              </header>
              <div className="monitor-setup manual-setup">
                {sourceMode === 'external' ? (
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
                {sourceMode === 'magpie' && chosenModel && (() => {
                  const hit = bankHasModel(boot?.bank?.models, chosenModel);
                  if (hit === undefined) return null;
                  return (
                    <div className="model-bank-row">
                      <span className={'in-bank-badge ' + (hit ? 'yes' : 'no')}>
                        {hit
                          ? localize(t, '参考库已收录', '參考庫已收錄', 'In reference bank')
                          : localize(t, '库外模型（仅供参考）', '庫外模型（僅供參考）', 'Not in bank')}
                      </span>
                    </div>
                  );
                })()}
                {sourceMode === 'magpie' && !allAccounts && (boot?.groups?.length ?? 0) > 0 && (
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
                <MethodPicker
                  locale={t.locale}
                  method={config.method}
                  onChange={(method) =>
                    setConfig({
                      ...selectMethod(config, method),
                      sampleParallel: integerInRange(config.sampleParallel, 1, 3)
                        ? config.sampleParallel
                        : defaultSettings.sampleParallel,
                    })
                  }
                />
                <StrategyOptions settings={config} change={setConfig} locale={t.locale} />
                {!allAccounts && selected.length > 0 && (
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
                <details className="config-panel">
                  <summary>
                    {localize(t, '高级设置', '進階設定', 'Advanced settings')}
                    {!configValid || headerConfig.error ? (
                      <span className="settings-error">
                        {' '}
                        · {localize(t, '设置有误', '設定有誤', 'Invalid settings')}
                      </span>
                    ) : null}
                  </summary>
                  {!allAccounts && (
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
                  <div className="advanced" id="run-advanced">
                    <label>
                      {localize(t, '客户端标识预设', '用戶端識別預設', 'Client identity preset')}
                      <AppMenu
                        label={localize(t, '请求头预设', '請求標頭預設', 'Request header preset')}
                        value={headerPresetId}
                        disabled={starting}
                        options={[
                          { value: '', label: localize(t, '自定义', '自訂', 'Custom') },
                          ...headerPresets.map((preset) => ({
                            value: preset.id,
                            label: preset.name,
                          })),
                        ]}
                        onChange={(id) => {
                          setHeaderPresetId(id);
                          const preset = headerPresets.find((candidate) => candidate.id === id);
                          if (preset) setHeaderText(presetHeaderText(preset));
                        }}
                      />
                    </label>
                    <p className="muted-line">
                      {headerPreset && `${headerPreset.name} ${headerPreset.version} · `}
                      {localize(
                        t,
                        '选择预设会替换下方内容，填入后仍可编辑。预设只设置客户端标识，不改变 API 协议。',
                        '選擇預設會取代下方內容，填入後仍可編輯。預設只設定用戶端識別，不變更 API 協定。',
                        'Selecting a preset replaces the text below; you can then edit it. Presets set client identity, not the API protocol.',
                      )}
                    </p>
                    {headerPreset?.scope === 'openai' && (
                      <p className="muted-line">
                        {localize(
                          t,
                          '此预设来自 OpenCode 的 OpenAI 连接；User-Agent 使用产品与版本前缀。',
                          '此預設來自 OpenCode 的 OpenAI 連線；User-Agent 使用產品與版本前綴。',
                          'This preset is from OpenCode’s OpenAI integration; its User-Agent uses the product/version prefix.',
                        )}
                      </p>
                    )}
                    {headerPreset?.scope === 'openrouter' && (
                      <p className="muted-line">
                        {localize(
                          t,
                          '此预设来自该客户端的 OpenRouter 连接。',
                          '此預設來自該用戶端的 OpenRouter 連線。',
                          'This preset comes from the client’s OpenRouter integration.',
                        )}
                      </p>
                    )}
                    {headerPreset?.scope === 'cline' && (
                      <p className="muted-line">
                        {localize(
                          t,
                          '此预设来自 Cline 自营 API 连接，不是其直连 OpenRouter 的默认请求头。',
                          '此預設來自 Cline 自營 API 連線，不是其直連 OpenRouter 的預設標頭。',
                          'This preset is from Cline’s first-party API, not its direct OpenRouter connection.',
                        )}
                      </p>
                    )}
                    <label htmlFor="request-headers">
                      {localize(t, '自定义请求头', '自訂請求標頭', 'Custom request headers')}
                      <textarea
                        id="request-headers"
                        rows={3}
                        disabled={starting}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={'User-Agent: my-client/1.0\nX-Client-Name: fingerprint'}
                        value={headerText}
                        aria-invalid={!!headerConfig.error}
                        aria-describedby="request-headers-help request-headers-error"
                        onChange={(event) => {
                          setHeaderText(event.target.value);
                          setHeaderPresetId('');
                        }}
                      />
                    </label>
                    <p className="muted-line" id="request-headers-help">
                      {localize(
                        t,
                        '每行一个 Name: value，仅用于本批采样。请求头的值不写入历史或导出；认证与路由沿用 Magpie 配置。',
                        '每行一個 Name: value，僅用於本批取樣。標頭值不寫入歷史或匯出；驗證與路由沿用 Magpie 設定。',
                        'One Name: value per line, for this batch only. Values are not saved in history or exports; Magpie manages authentication and routing.',
                      )}
                    </p>
                    <p className="muted-line">
                      {localize(
                        t,
                        '普通 API 供应商通常会转发 User-Agent；其他头名需加入该供应商的 passHeaders 列表。订阅账号可能使用固定请求头。',
                        '一般 API 供應商通常會轉送 User-Agent；其他標頭名稱需加入該供應商的 passHeaders 清單。訂閱帳號可能使用固定標頭。',
                        'API providers normally forward User-Agent. Add other header names to the provider’s passHeaders list. Subscription accounts may use fixed headers.',
                      )}
                      {!headerConfig.error && Object.keys(headerConfig.headers).length > 0 && (
                        <code className="header-forwarding-names">
                          passHeaders: {Object.keys(headerConfig.headers).join(', ')}
                        </code>
                      )}
                    </p>
                    {headerConfig.error && (
                      <p className="muted-line" id="request-headers-error" role="alert">
                        {headerConfig.error}
                      </p>
                    )}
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
                      {requestsPerTarget(config.method) > 1 && (
                        <label>
                          {t.sampleParallel}
                          <input
                            type="number"
                            min="1"
                            max="3"
                            aria-invalid={!integerInRange(config.sampleParallel, 1, 3)}
                            value={Number.isNaN(config.sampleParallel) ? '' : config.sampleParallel}
                            onChange={(e) => setField('sampleParallel', e.target.value)}
                          />
                        </label>
                      )}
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
                          max="900"
                          aria-invalid={!integerInRange(config.deadlineSeconds, 10, 900)}
                          value={Number.isNaN(config.deadlineSeconds) ? '' : config.deadlineSeconds}
                          onChange={(e) => setField('deadlineSeconds', e.target.value)}
                        />
                      </label>
                    </div>
                    {!configValid && (
                      <p className="muted-line" role="alert">
                        {localize(
                          t,
                          '并行数须为 1–3 的整数，账号间隔须为 0–60 秒，超时须为 10–900 的整数秒。',
                          '並行數須為 1–3 的整數，帳號間隔須為 0–60 秒，逾時須為 10–900 的整數秒。',
                          'Parallelism must be 1–3, pause 0–60s, deadline 10–900s.',
                        )}
                      </p>
                    )}
                  </div>
                </details>
                {headerText.trim() && (
                  <small className="muted-line">
                    {localize(
                      t,
                      '临时请求头仅用于手动检测。',
                      '臨時請求標頭僅用於手動檢測。',
                      'Temporary headers apply to manual tests only.',
                    )}
                  </small>
                )}
                <div className="monitor-submit">
                  <span aria-live="polite">
                    {localize(
                      t,
                      `预计发送 ${sourceMode === 'external' ? requestRange(config, extValid ? extModelList.length : 0) : estimate} 次请求`,
                      `預計傳送 ${sourceMode === 'external' ? requestRange(config, extValid ? extModelList.length : 0) : estimate} 次請求`,
                      `${sourceMode === 'external' ? requestRange(config, extValid ? extModelList.length : 0) : estimate} estimated requests`,
                    )}
                  </span>
                  <div className="monitor-actions">
                    {sourceMode === 'magpie' && allAccounts && (
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={!targetCount || !configValid || monitorRunning || starting}
                        aria-expanded={converting}
                        onClick={() => setConverting((v) => !v)}
                      >
                        <Timer size={16} />
                        {tr('转为定时计划', '轉為定時計畫', 'Schedule')}
                      </button>
                    )}
                    {sourceMode === 'external' ? (
                      <button
                        className="primary-button"
                        type="button"
                        disabled={!extValid || !configValid || !!headerConfig.error || baseBusy}
                        onClick={() => void startExternal()}
                      >
                        {t.start}
                      </button>
                    ) : (
                      <button
                        className="primary-button"
                        type="button"
                        disabled={!targetCount || !configValid || !!headerConfig.error || quickBusy}
                        onClick={() => void start()}
                      >
                        {allAccounts
                          ? tr('一键检测全部账号', '一鍵檢測全部帳號', 'Test all accounts')
                          : t.start}
                      </button>
                    )}
                  </div>
                </div>
                {allAccounts && converting && chosenModel && (
                  <ConvertPlan
                    key={chosenModel}
                    locale={t.locale}
                    monitor={monitor}
                    model={modelNames.get(chosenModel) ?? chosenModel}
                    provider={provider}
                    accounts={targetCount}
                    settings={settings}
                    disabled={monitorRunning || starting || !configValid || !targetCount}
                    onCancel={() => setConverting(false)}
                    onSave={async (minutes) => {
                      await changeMonitor({
                        action: 'convert',
                        models: [chosenModel],
                        intervalMinutes: minutes,
                        settings,
                        base: monitor?.savedAt ?? 0,
                      });
                    }}
                  />
                )}
              </div>
            </section>
            {job && job.preset?.id !== ACCOUNT_MONITOR_ID && (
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
                  onRerun={
                    !job.config.headerNames?.length
                      ? job.external
                        ? extKey.trim()
                          ? () =>
                              void startExternal({
                                baseUrl: job.external!.baseUrl,
                                model: job.external!.model,
                                api: job.config.api,
                              })
                          : undefined
                        : () =>
                            void quickTest(
                              job.config.targets,
                              job.config.method ?? 'fingerprint',
                              job.config,
                            )
                      : undefined
                  }
                  onRedraw={(rid, idx) => redrawSample(job.id, rid, idx)}
                  onVerdict={(id, status) => changeVerdict(job.id, id, status)}
                />
              </div>
            )}
          </div>
        ) : null}
      </main>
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
  onRedraw,
  onVerdict,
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
  onRedraw?: (resultId: string, sampleIndex: number) => Promise<void>;
  onVerdict: (resultId: string, status: ManualVerdict | null) => Promise<void>;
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
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(json);
      setCopied(true);
    } catch {
      exportArea.current?.focus();
      exportArea.current?.select();
      setCopied(document.execCommand('copy'));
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
                <button type="button" className="ghost-button" onClick={onRerun}>
                  <ArrowClockwise size={15} />
                  {localize(t, '原条件复测', '原條件複測', 'Re-run')}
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
        <div className="notice error" role="alert">
          {job.error}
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
            <VerdictBadge verdict={r.verdict} locale={t.locale} method={r.probeMethod} />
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
              <VerdictEvidence verdict={r.verdict} locale={t.locale} />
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
                  <strong>{conclusionLabel(conclusion.kind, t.locale)}</strong>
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
                    try {
                      await navigator.clipboard.writeText(text);
                      setSummaryCopied(true);
                      setTimeout(() => setSummaryCopied(false), 1800);
                    } catch {}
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
        </div>
      )}
    </div>
  );
}
function History({
  onRestore,
  retentionDays,
  onRetry,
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
  onRetry: (j: Job, t: Target[]) => void;
  clearingHistory: boolean;
  onVerdict: (jobId: string, resultId: string, status: ManualVerdict | null) => Promise<void>;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [pending, setPending] = useState<'backup' | 'restore'>();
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
    <div className="history-page">
      <div className="history-tools">
        <div className="view-heading">
          <h2>{localize(t, '检测记录', '檢測紀錄', 'Detection records')}</h2>
          <p>
            {localize(
              t,
              `本地保存了 ${history.length} 次检测`,
              `本機儲存了 ${history.length} 次檢測`,
              `${history.length} runs saved locally`,
            )}
          </p>
        </div>
        <button
          className="secondary-button"
          aria-expanded={more}
          onClick={() => {
            setMore(!more);
            setPending(undefined);
          }}
        >
          {tr('更多操作', '更多操作', 'More actions')} ⋯
        </button>
      </div>
      {more && (
        <div className="local-backup list">
          <div className="retention-actions lab-flex">
            <label>
              {tr(
                '历史保留天数（0 不清理）',
                '歷史保留天數（0 不清理）',
                'Keep days (0 disables cleanup)',
              )}
              <input
                type="number"
                min="0"
                max="3650"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              />
            </label>
            <button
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
                if (
                  days &&
                  !window.confirm(
                    tr(
                      '保存后会清理超过保留天数的历史记录，建议先备份。确认启用？',
                      '儲存後會清理超期歷史，建議先備份。確認啟用？',
                      'Remove expired history on save and future runs? Back up first.',
                    ),
                  )
                )
                  return;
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
              {tr('保存保留策略', '保存保留策略', 'Save retention')}
            </button>
          </div>
          <strong>{tr('本地备份与恢复', '本機備份與還原', 'Backup & restore')}</strong>{' '}
          <p className="muted-line">
            {localize(
              t,
              '备份含账号信息、检测记录、人工标记和已保存计划。新备份会覆盖上一份，清空记录不删除备份。恢复时只补回缺失的记录，备份中的计划将替换当前计划并暂停。',
              '備份含帳號資訊、檢測紀錄、人工標記和已儲存計畫。新備份會覆蓋上一份，清空紀錄不刪除備份。還原時只補回缺失的紀錄，備份中的計畫將取代目前計畫並暫停。',
              'Includes account details, history, labels and saved schedule. Replaces the previous backup. Clearing history keeps this copy. Restore adds missing records and replaces the schedule with a paused copy if present.',
            )}
          </p>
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
                  {localize(t, '备份到本机', '備份到本機', 'Back up locally')}
                </button>
                <button className="secondary-button" onClick={() => setPending('restore')}>
                  {localize(t, '恢复上次备份', '還原上次備份', 'Restore last backup')}
                </button>
              </>
            )}
            {!pending && (
              <button
                className="danger-button"
                disabled={
                  clearingHistory ||
                  !!date ||
                  !!query ||
                  !!source ||
                  !!outcome ||
                  !!testMethod ||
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
                {date || query || source || outcome || testMethod
                  ? tr('重置筛选后可清空', '重設篩選後可清空', 'Reset filters to clear')
                  : localize(t, '清空记录', '清空紀錄', 'Clear history')}
              </button>
            )}
            <span role="status" className="lab-meta">
              {message}
            </span>
          </div>
        </div>
      )}
      <div className="history-filters">
        <input
          type="date"
          aria-label={tr('检测日期', '檢測日期', 'Date')}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <AppMenu
          label={tr('供应商', '供應商', 'Provider')}
          value={source}
          onChange={setSource}
          options={[
            { value: '', label: tr('全部供应商', '全部供應商', 'All providers') },
            ...sources.map((value) => ({ value, label: value })),
          ]}
        />
        <AppMenu
          label={tr('检测方式', '檢測方式', 'Test method')}
          value={testMethod}
          onChange={setTestMethod}
          options={[
            { value: '', label: tr('全部方式', '全部方式', 'All methods') },
            ...[...new Set(history.map((j) => j.config.method ?? 'fingerprint'))].map((value) => ({
              value,
              label: methodLabel(value, t.locale),
            })),
          ]}
        />
        <input
          type="search"
          placeholder={tr('搜索账号或模型', '搜尋帳號或模型', 'Account or model')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <AppMenu
          label={tr('单轮状态', '單輪狀態', 'Verdict')}
          value={outcome}
          onChange={setOutcome}
          options={[
            { value: '', label: tr('全部状态', '全部狀態', 'All states') },
            { value: 'normal', label: tr('正常', '正常', 'Normal') },
            { value: 'degraded', label: tr('疑似降智', '疑似降智', 'Suspected') },
            { value: 'failed', label: tr('检测失败', '檢測失敗', 'Failed') },
            ...(['passed', 'missed', 'visual'] as const)
              .filter((kind) =>
                history.some((j) => j.results.some((r) => r.verdict?.probe === kind)),
              )
              .map((value) => ({ value, label: signals(t.locale)[value] })),
            ...failureKinds
              .filter((kind) =>
                history.some((job) =>
                  job.results.some((r) => r.verdict?.failure === kind && !r.verdict.override),
                ),
              )
              .map((value) => ({ value, label: failureLabels(t.locale)[value] })),
            { value: 'pending', label: tr('待确认', '待確認', 'Inconclusive') },
          ]}
        />
        {(date || source || query || outcome || testMethod) && (
          <button
            className="text"
            onClick={() => {
              setDate('');
              setSource('');
              setQuery('');
              setOutcome('');
              setTestMethod('');
            }}
          >
            {tr('重置', '重設', 'Reset')}
          </button>
        )}
      </div>
      {!!filtered.length && (
        <>
          <Comparison jobs={filtered} locale={t.locale} />
          <UsageReport jobs={filtered} locale={t.locale} />
        </>
      )}
      <div className="list history-list">
        {filtered.length ? (
          filtered.map((j) => (
            <div className="history-item" key={j.id}>
              <div className="history-row">
                <button
                  aria-expanded={open === j.id}
                  aria-controls={`history-${j.id}`}
                  onClick={() => {
                    setOpen(open === j.id ? null : j.id);
                    setExpanded(j.results.find(matchesTarget)?.id ?? null);
                  }}
                >
                  <span className={`history-state ${j.state}`} />
                  <span>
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
                      {
                        j.results.filter((r) =>
                          ['failed', 'degraded', 'missed'].includes(
                            r.verdict?.override?.status ??
                              r.verdict?.probe ??
                              r.verdict?.automatic ??
                              r.state,
                          ),
                        ).length
                      }{' '}
                      · {tr('状态变化', '狀態變化', 'Changes')} {j.changes?.length ?? '—'}
                    </small>
                  </span>
                  <CaretDown
                    className={open === j.id ? 'history-caret open' : 'history-caret'}
                    size={15}
                  />
                </button>
                <span className={`status ${j.state}`}>
                  {j.demo ? t.demo : stateLabel(t, j.state)}
                </span>
                <button
                  className="icon icon-button danger-icon"
                  title={localize(t, '删除', '刪除', 'Delete')}
                  aria-label={`${localize(t, '删除检测记录', '刪除檢測紀錄', 'Delete run')} ${j.id.slice(0, 8)}`}
                  onClick={() => {
                    if (open === j.id) setOpen(null);
                    onDelete(j.id);
                  }}
                >
                  <Trash size={17} />
                </button>
              </div>
              {open === j.id && (
                <div className="history-detail" id={`history-${j.id}`}>
                  {j.results.some((r) => r.state === 'failed') && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={
                        clearingHistory ||
                        !!j.config.headerNames?.length ||
                        history.some((h) => !terminal(h.state))
                      }
                      onClick={() =>
                        onRetry(
                          j,
                          j.results.filter((r) => r.state === 'failed').map((r) => r.target),
                        )
                      }
                    >
                      {j.config.headerNames?.length
                        ? tr(
                            '需重新填写临时请求头',
                            '需重新填寫臨時請求標頭',
                            'Re-enter temporary headers',
                          )
                        : tr('仅重试失败账号', '僅重試失敗帳號', 'Retry failed only')}{' '}
                      · {j.results.filter((r) => r.state === 'failed').length}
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
                    onRerun={
                      !j.external && !j.config.headerNames?.length
                        ? () => onRetry(j, j.config.targets)
                        : undefined
                    }
                    onRedraw={onRedraw ? (rid, idx) => onRedraw(j.id, rid, idx) : undefined}
                    onVerdict={(id, status) => onVerdict(j.id, id, status)}
                  />
                </div>
              )}
            </div>
          ))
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
      label: localize(t, '上游插件仓库', '上游外掛儲存庫', 'Upstream plugin'),
      url: 'https://github.com/KaranocaVe/magpie-fingerprint',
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
    try {
      await navigator.clipboard.writeText(url);
      setCopied(url);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let success = false;
      try {
        success = document.execCommand('copy');
      } catch {
        // Leave fallback selection below if execCommand fails.
      }
      document.body.removeChild(ta);
      if (success) {
        setCopied(url);
      } else {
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
      }
    }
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
                '通过模型指纹、Ciallo 快测与推理测试识别账号降智，并自动维护本机 Codex 备注与排序。',
                '透過模型指紋、Ciallo 快測與推理測試識別帳號降智，並自動維護本機 Codex 備註與排序。',
                'Detect account degradation via model fingerprints, Ciallo probes, and reasoning checks with automatic Codex sync.',
              )}
            </p>
          </div>
          <div className="about-hero-badges">
            <span className={'about-state-pill ' + (ready ? 'ok' : 'bad')}>
              <i />
              {boot?.demo ? t.demo : ready ? t.ready : t.offline}
            </span>
            <code className="about-ver-pill">v{version}</code>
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
