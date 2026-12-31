import type { Analysis, Challenge, Sample, Api } from '../vendor/lmfpd-sdk/index.js';
export type { Analysis, Challenge, Sample, Api };
export const MAX_TARGETS = 24;
export const DEFAULT_INTERVAL_MINUTES = 5 * 60;
export const MAX_INTERVAL_MINUTES = 10_080;
export const ACCOUNT_MONITOR_ID = 'account-monitor';
export interface Model {
  id: string;
  name: string;
  provider: string;
  efforts: string[];
  nativeEndpoints: string[];
}
export interface RouteGroup {
  id: string;
  name: string;
  members: string[];
}
export type Badge = 'normal' | 'degraded' | 'limited';
export interface Account {
  badge?: Badge;
  quota?: QuotaSnapshot;
  id: string;
  name: string;
  provider: string;
}
export interface QuotaSnapshot {
  state: 'available' | 'empty';
  readAt: number;
  validUntil: number;
}
export interface QuotaMeter {
  label: string;
  remaining: number;
  resetsAt?: string;
}
export interface Target {
  model: string;
  /** The account the samples are pinned to: Magpie's own name for it (its user, an email or a login), which routing rests and matches it by. */
  account?: string;
  /** Its name as the page listed it, when the catalog had it. */
  accountName?: string;
}
export interface RunConfig {
  method?: TestMethod;
  selectedTests?: SingleMethod[];
  question?: CustomQuestion;
  auditPercent?: number;
  accountLimit?: number;
  targets: Target[];
  /** The account every target is pinned to, and its name; absent in jobs saved before 0.2.2 and when the targets differ. */
  account?: string;
  accountName?: string;
  api: Api | 'auto';
  effort: string;
  serviceTier: 'default' | 'flex' | 'fast' | 'ultrafast';
  strict: boolean;
  targetParallel: number;
  sampleParallel: number;
  paceSeconds?: number;
  /** Fingerprint sample count: 3 (standard), 1 (quick), or 'auto' (1 round, escalate to 3 if suspicious). */
  fingerprintRounds?: 1 | 3 | 'auto';
  deadlineSeconds: number;
  /** History records names only; header values stay in the active run. */
  headerNames?: string[];
  /** Built-in non-secret client header preset ID used for this run, persisted for one-click re-run. */
  headerPreset?: string;
}
export type RunRequest = RunConfig & {
  headers?: Record<string, string>;
  /** Test a direct endpoint instead of a Magpie route; the key stays in memory only. */
  external?: import('./external').ExternalTarget;
};
export type RunSettings = Omit<
  RunConfig,
  'targets' | 'account' | 'accountName' | 'headerNames' | 'headerPreset'
>;
export interface PresetInput {
  name: string;
  intervalMinutes: number;
  config: RunConfig;
}
export interface Preset extends PresetInput {
  savedAt?: number;
  id: string;
  nextRunAt: number | null;
  lastAttemptAt?: number;
  error?: string;
  monitorModels?: string[];
  recheck?: {
    at: number;
    targets: (Target & { resultId: string; kind?: 'degraded' | 'quota'; readyAt?: number })[];
  };
  policy?: import('./monitor-policy').MonitorPolicy;
  usage?: { day: string; rounds: number };
}
export interface Provenance {
  sentAt?: number;
  /** When the reply finished streaming (or failed), for duration and tok/s. */
  finishedAt?: number;
  usage?: TokenUsage;
  retryAt?: number;
  httpStatus?: number;
  numbersPerSecond?: number;
  failure?: FailureKind;
  session: string;
  requestedModel: string;
  provider?: string;
  model?: string;
  route?: unknown;
  routeError?: string;
  mismatch?: boolean;
  streamNormalization?: 'chat-done-after-stop';
  turnStateBytes?: number;
  safetyBuffering?: string;
  /** Usage keys belonging to a different API protocol (e.g. Anthropic cache fields on OpenAI). */
  foreignUsageKeys?: string[];
  /** Number of SSE text delta chunks observed and elapsed ms between first and last text chunk. */
  streamChunks?: number;
  streamSpanMs?: number;
}
export type VerdictStatus = 'normal' | 'degraded' | 'pending' | 'failed';
export const singles = [
  'fingerprint',
  'ciallo',
  'dingdong',
  'carwash',
  'ice',
  'liars',
  'format',
  'candy',
  'math',
  'trace',
  'zebra',
  'ledger',
  'schedule',
  'pelican',
  'animation',
  'toolcall',
  'vision',
  'custom',
] as const;
export const methods = ['smart', 'quick', ...singles, 'combo'] as const;
export type SingleMethod = (typeof singles)[number];
export interface CustomQuestion {
  prompt: string;
  rule: 'exact' | 'contains' | 'json' | 'manual';
  answer: string;
}
export interface TokenUsage {
  input?: number;
  output?: number;
  reasoning?: number;
  total?: number;
}
export interface Grade {
  score: number;
  checks: { field: string; expected: string; actual: string; passed: boolean }[];
  format: boolean;
  answer: 'pass' | 'partial' | 'fail' | 'unknown';
}
export interface Step {
  method: SingleMethod;
  start: number;
  count: number;
  state: TargetResult['state'];
  grade?: Grade;
  verdict?: AccountVerdict;
  visionCode?: string;
  error?: string;
}
export type Skip = 'quota' | 'budget' | 'cooldown' | 'bank';
export const questionVersion = '13.1';
export type TestMethod = (typeof methods)[number];
export type ProbeMethod = Exclude<SingleMethod, 'fingerprint'>;
export const requestsPerTarget = (method?: TestMethod) =>
  !method || method === 'fingerprint' ? 3 : method === 'quick' ? 2 : 1;
export type ProbeOutcome = 'passed' | 'missed' | 'visual';
export function requestRange(settings: RunSettings, n = 1) {
  if (!settings.method || settings.method === 'fingerprint') {
    if (settings.fingerprintRounds === 1) return String(n);
    if (settings.fingerprintRounds === 'auto') return n > 0 ? n + '–' + n * 3 : '0';
  }
  const count =
    settings.method === 'combo'
      ? (settings.selectedTests ?? []).reduce((v, m) => v + requestsPerTarget(m), 0)
      : requestsPerTarget(settings.method);
  return settings.method === 'smart' && n > 0 ? n + '–' + n * 6 : String(n * count);
}
export const failureKinds = [
  'quota',
  'available429',
  'rate',
  'overload',
  'unavailable503',
  'timeout',
  'blocked',
  'limited',
  'mixed',
] as const;
export type FailureKind = (typeof failureKinds)[number];
export type MonitorStatus =
  VerdictStatus | 'high' | 'volatile' | 'recovering' | 'drift' | FailureKind | ProbeOutcome;
export type ManualVerdict = Exclude<VerdictStatus, 'failed'>;
export type VerdictReason =
  | 'combined'
  | 'skipped'
  | 'probe'
  | 'match'
  | 'different'
  | 'uncertain'
  | 'missing-reference'
  | 'insufficient'
  | 'route-mismatch'
  | 'run-failed'
  | 'cancelled';
export interface AccountVerdict {
  sampleLeaders?: (string | null)[];
  aliasLabel?: '降智' | '限流降智' | '恢复';
  aliasSync?: 'ok' | 'error' | 'ambiguous';
  probe?: ProbeOutcome;
  failure?: FailureKind;
  automatic: VerdictStatus;
  reason: VerdictReason;
  expected?: { model: string; probability: number };
  best?: { model: string; probability: number };
  override?: { status: ManualVerdict; updatedAt: string };
}
export interface TargetResult {
  sampleLeaders?: (string | null)[];
  referenceFound?: boolean;
  strategy?: 'smart' | 'quick' | 'combo';
  steps?: Step[];
  grade?: Grade;
  skip?: Skip;
  audit?: boolean;
  recheck?: boolean;
  /** True when an 'auto' 1-round fingerprint escalated to 3 rounds. */
  escalatedFrom?: number;
  retryAt?: number;
  service?: FailureKind | 'error';
  quotaChange?: { name: string; points: number }[];
  probeMethod?: ProbeMethod;
  /** Expected 4-digit code for a dynamically rendered vision anti-drop probe. */
  visionCode?: string;
  quota?: QuotaSnapshot;
  id: string;
  target: Target;
  api: Api;
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  samples: Sample[];
  provenance: Provenance[];
  analysis: Analysis | null;
  error: string | null;
  verdict?: AccountVerdict;
}
export interface Job {
  id: string;
  createdAt: string;
  finishedAt?: string;
  alert?: 'unread' | 'read';
  changes?: { resultId: string; from?: MonitorStatus; to: MonitorStatus }[];
  roundId?: string;
  batch?: { index: number; total: number; accounts: number };
  targeted?: boolean;
  pacingUntil?: number;
  state: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
  config: RunConfig;
  questionVersion?: string;
  challenges: Challenge[];
  results: TargetResult[];
  bank: { builtAt: string; sdk: string };
  /** Set for direct endpoint tests; never contains the API key. */
  external?: { baseUrl: string; model: string };
  /** Skip automatic history retention cleanup when true. */
  protected?: boolean;
  error?: string;
  demo?: boolean;
  preset?: { id: string; name: string };
}
export type BankUpdate =
  { state: 'idle' | 'local' | 'current' | 'updated' } | { state: 'failed'; error: string };
export interface MonitorDraft {
  settings?: RunSettings;
  base: number;
  ids: string[];
  minutes: string;
  policy: import('./monitor-policy').MonitorPolicy;
}
export interface Bootstrap {
  requestsToday?: number;
  retentionDays?: number;
  monitorDraft?: MonitorDraft;
  liveMeters?: Record<string, QuotaMeter[]>;
  version: string;
  demo: boolean;
  models: Model[];
  accounts: Account[];
  groups?: RouteGroup[];
  jobs: Job[];
  presets: Preset[];
  historyRevision: number;
  monitorRunning: boolean;
  bank: { builtAt: string; modelCount?: number; models?: string[] } | null;
  bankStatus: { state: 'missing' | 'cached' | 'ready' };
  bankUpdate: BankUpdate;
  localBank: boolean;
  gateway: { url: string; reachable: boolean; error?: string };
  headerPresets?: import('./header-presets').HeaderPreset[];
  bankError?: string;
}
export type Updates = Pick<Bootstrap, 'presets' | 'historyRevision' | 'monitorRunning'> & {
  requestsToday?: number;
  liveMeters?: Record<string, QuotaMeter[]>;
  jobs?: Job[];
  catalog?: Pick<Bootstrap, 'models' | 'accounts' | 'groups'>;
};
export type BankCheckResponse = Pick<Bootstrap, 'bank' | 'bankStatus' | 'bankUpdate'> & {
  checkAgainInMs: number | null;
};
