import { defaults, readPolicy, usedToday, permittedTime, type MonitorPolicy } from '../src/monitor-policy';
import { useRef, useState } from 'react';
import { AppMenu } from './AppMenu';
import { commonEfforts, defaultSettings, readSettings } from '../src/run-settings';
import { EffortField, SamplingOptions, intervalText } from './run-options';
import { MethodPicker, methodLabel } from './method';
import { StrategyOptions, selectMethod, strategyError } from './strategy-options';
import { requestsPerTarget, requestRange } from '../src/types';
import {
  DEFAULT_INTERVAL_MINUTES,
  type RunSettings,
  MAX_INTERVAL_MINUTES,
  type Account,
  type Model,
  type Preset,
} from '../src/types';
import { monitorTargets, accountKey } from '../src/account-monitor';
import type { MonitorDraft } from '../src/types';
import type { Locale } from './locale';
import { ModelPicker, ProviderPicker, resolveProvider } from './provider-picker';
import {
  headerPresets as defaultHeaderPresets,
  presetHeaderText,
  type HeaderPreset,
} from '../src/header-presets';
import { parseRequestHeaders } from '../src/request-headers';
import { HeaderPresetPicker } from './HeaderPresetPicker';

export type MonitorAction =
  | {
      action: 'save';
      models: string[];
      intervalMinutes: number;
      policy: MonitorPolicy;
      settings: RunSettings;
    }
  | {
      action: 'convert';
      models: string[];
      intervalMinutes: number;
      settings: RunSettings;
      base: number;
    }
  | { action: 'pause' | 'resume' | 'run' };

export function MonitorSettings({
  initialDraft,
  onDraft,
  accounts,
  models,
  monitor,
  running,
  ready,
  locale,
  onAction,
  onTestWebhook,
  onTestDesktop,
  requestsToday,
  headerPresets = defaultHeaderPresets,
  onSyncHeaderPresets,
}: {
  accounts: Account[];
  models: Model[];
  monitor?: Preset;
  running: boolean;
  ready: boolean;
  locale: Locale;
  onAction: (action: MonitorAction) => Promise<boolean>;
  onTestWebhook?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  onTestDesktop?: () => Promise<{ ok: boolean; error?: string }>;
  requestsToday?: number;
  initialDraft?: MonitorDraft;
  onDraft?: (draft: MonitorDraft) => Promise<void>;
  headerPresets?: readonly HeaderPreset[];
  onSyncHeaderPresets?: () => Promise<HeaderPreset[] | null>;
}) {
  const tr = (hans: string, hant: string, en: string) =>
    locale === 'en' ? en : locale === 'zh-Hant' ? hant : hans;
  const base = monitor?.savedAt ?? 0;
  const [draft, updateDraft] = useState<MonitorDraft | undefined>(
    initialDraft?.base === base ? initialDraft : undefined,
  );
  const [draftError, setDraftError] = useState(false);
  const safePolicy = { ...defaults, jitter: 25 };
  const policy = draft?.policy ?? monitor?.policy ?? safePolicy;
  const saved = monitor?.policy ?? defaults;
  const used = monitor ? usedToday(monitor, Date.now()) : 0;
  const blocked = monitor && saved.dailyLimit > 0 && used >= saved.dailyLimit;
  const next = monitor ? permittedTime(monitor, Date.now()) : 0;
  const outside = next > Date.now();
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const formRef = useRef<HTMLDivElement>(null);
  const [testingHook, setTestingHook] = useState(false);
  const [hookStatus, setHookStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [showExclude, setShowExclude] = useState(false);
  const [showAdv, setShowAdv] = useState(false);
  const [selectedProvider, setProvider] = useState('');
  const [monHeaderText, setMonHeaderText] = useState(() => {
    if (policy.customHeaders && Object.keys(policy.customHeaders).length) {
      return Object.entries(policy.customHeaders)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n');
    }
    const preset = headerPresets.find((p) => p.id === policy.headerPreset);
    return preset ? presetHeaderText(preset) : '';
  });
  const [monHeaderErr, setMonHeaderErr] = useState('');
  const provider = resolveProvider(accounts, selectedProvider, models);
  const selected = (draft?.ids ?? monitor?.monitorModels ?? []).flatMap(
    (id) => models.find((m) => m.id === id) ?? [],
  );
  const selectedIds = selected.map((m) => m.id);
  const providerModels = models.filter((m) => m.provider === provider);
  const minutes = draft?.minutes ?? String(monitor?.intervalMinutes ?? DEFAULT_INTERVAL_MINUTES);
  const choices = commonEfforts(selected);
  const currentSettings = draft?.settings ??
    monitor?.config ?? {
      ...defaultSettings,
      method: 'fingerprint' as const,
      fingerprintRounds: 3 as const,
      accountLimit: 0,
    };
  const settings: RunSettings = {
    ...(draft?.settings ?? readSettings(currentSettings)),
    effort: choices.includes(currentSettings.effort) ? currentSettings.effort : '',
  };
  const targets = monitorTargets(selectedIds, models, accounts, policy.excluded);
  const savedTargets = monitorTargets(
    monitor?.monitorModels ?? [],
    models,
    accounts,
    saved.excluded,
  );
  const savedAccounts = new Set(
    savedTargets
      .filter((t) => Boolean(t.account))
      .map((t) => JSON.stringify([t.model.split('/')[0], t.account])),
  ).size;
  const savedApiTargets = savedTargets.filter((t) => !t.account).length;
  const setDraft = (d: { ids: string[]; minutes: string }, limits = policy, options = settings) => {
    const next = { ...d, base, policy: limits, settings: options };
    updateDraft(next);
    if (strategyError(options)) return;
    void onDraft?.(next).then(
      () => setDraftError(false),
      () => setDraftError(true),
    );
  };
  const setOptions = (options: RunSettings) =>
    setDraft({ ids: selectedIds, minutes }, policy, options);
  const setLimits = (limits: MonitorPolicy) => setDraft({ ids: selectedIds, minutes }, limits);
  const excluded = policy.excluded ?? [];
  const eligible = accounts.filter((a) => selected.some((m) => m.provider === a.provider));
  const covered = new Set(
    targets
      .filter((t) => Boolean(t.account))
      .map(({ model, account }) => JSON.stringify([model.split('/')[0], account])),
  );
  const apiTargetCount = targets.filter((t) => !t.account).length;
  const enabled = monitor?.nextRunAt != null;
  const perform = async (action: MonitorAction) => {
    setBusy(true);
    setSubmitError('');
    try {
      const ok = await onAction(action);
      if (ok && action.action === 'save') {
        updateDraft(undefined);
      } else if (!ok && action.action === 'save') {
        setSubmitError(
          tr(
            '保存失败，请查看页面顶部错误提示或检查参数。',
            '儲存失敗，請查看頁面頂部錯誤提示或檢查參數。',
            'Save failed. Check the error banner at the top or review settings.',
          ),
        );
      }
    } finally {
      setBusy(false);
    }
  };
  const submitMonitor = async () => {
    if (busy || running || !targets.length || strategyError(settings)) return;
    setSubmitError('');
    const form = formRef.current;
    if (form) {
      const inputs = Array.from(form.querySelectorAll('input'));
      for (const input of inputs) {
        if (!input.checkValidity()) {
          const group = input.closest('details');
          if (group) group.open = true;
          input.reportValidity();
          setSubmitError(
            input.validationMessage ||
              tr('请检查表单中的无效输入项。', '請檢查表單中的無效輸入項。', 'Please fix invalid form fields.'),
          );
          return;
        }
      }
    }
    const mins = Number(minutes);
    if (!Number.isInteger(mins) || mins < 1 || mins > MAX_INTERVAL_MINUTES) {
      setSubmitError(
        tr(
          `间隔须为 1–${MAX_INTERVAL_MINUTES} 分钟的整数。`,
          `間隔須為 1–${MAX_INTERVAL_MINUTES} 分鐘的整數。`,
          `Interval must be an integer between 1 and ${MAX_INTERVAL_MINUTES} minutes.`,
        ),
      );
      return;
    }
    try {
      readPolicy(policy);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
      return;
    }
    await perform({
      action: 'save',
      models: selectedIds,
      intervalMinutes: mins,
      settings,
      policy,
    });
  };

  const excludedCount = eligible.filter((a) => excluded.includes(accountKey(a))).length;
  const saveLabel = busy
    ? tr('保存中…', '儲存中…', 'Saving…')
    : enabled
      ? tr('保存设置', '儲存設定', 'Save')
      : blocked || outside || policy.start !== policy.end
        ? tr('保存并按计划运行', '儲存並按計畫執行', 'Save & schedule')
        : tr('保存并开始首轮', '儲存並開始首輪', 'Save & start');
  const coverageSummary =
    apiTargetCount > 0 && covered.size > 0
      ? tr(
          `覆盖 ${covered.size} 个账号 + ${apiTargetCount} 个 API 模型 · 每轮 ${requestRange(settings, targets.length)} 次请求`,
          `涵蓋 ${covered.size} 個帳號 + ${apiTargetCount} 個 API 模型 · 每輪 ${requestRange(settings, targets.length)} 次請求`,
          `${covered.size} accounts + ${apiTargetCount} API models · ${requestRange(settings, targets.length)} req/round`,
        )
      : apiTargetCount > 0
        ? tr(
            `覆盖 ${apiTargetCount} 个 API 模型 · 每轮 ${requestRange(settings, targets.length)} 次请求`,
            `涵蓋 ${apiTargetCount} 個 API 模型 · 每輪 ${requestRange(settings, targets.length)} 次請求`,
            `${apiTargetCount} API ${apiTargetCount === 1 ? 'model' : 'models'} · ${requestRange(settings, targets.length)} req/round`,
          )
        : tr(
            `覆盖 ${covered.size}/${accounts.length} 个账号 · 每轮 ${requestRange(settings, targets.length)} 次请求`,
            `涵蓋 ${covered.size}/${accounts.length} 個帳號 · 每輪 ${requestRange(settings, targets.length)} 次請求`,
            `${covered.size}/${accounts.length} accounts · ${requestRange(settings, targets.length)} req/round`,
          );
  return (
    <div className="pool-canvas studio-full">
      <div className="lab-filters pool-toolbar">
        <div className="pool-toolbar-left mon-bar-left">
          <div className="mon-hero-title">
            <i
              className={'mon-dot' + (running ? ' live' : enabled ? ' active' : '')}
              aria-hidden="true"
            />
            <strong>
              {running
                ? tr('自动巡检进行中', '自動巡檢進行中', 'Monitoring now')
                : enabled
                  ? tr('自动巡检运行中', '自動巡檢執行中', 'Auto monitor active')
                  : monitor
                    ? tr('自动巡检已暂停', '自動巡檢已暫停', 'Auto monitor paused')
                    : tr('自动巡检未开启', '自動巡檢未開啟', 'Auto monitor off')}
            </strong>
            {draft && (
              <span className="mon-draft-tag">
                {draftError
                  ? tr('草稿保存失败', '草稿儲存失敗', 'Draft error')
                  : tr('有未保存修改', '有未儲存修改', 'Unsaved')}
              </span>
            )}
          </div>
          <span className="lab-meta mon-bar-sub" role="status">
            {monitor
              ? [
                  monitor.monitorModels
                    ?.map((id) => models.find((m) => m.id === id)?.name ?? id.split('/').slice(1).join('/'))
                    .join(' / '),
                  intervalText(monitor.intervalMinutes, locale),
                  savedAccounts > 0
                    ? `${savedAccounts} ${tr('账号', '帳號', 'accounts')}`
                    : null,
                  savedApiTargets > 0
                    ? `${savedApiTargets} ${tr('API 模型', 'API 模型', 'API models')}`
                    : null,
                  enabled && monitor.nextRunAt
                    ? `${tr('下次', '下次', 'Next')} ${new Date(monitor.nextRunAt).toLocaleString(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}`
                    : null,
                  requestsToday != null ? `${tr('今日请求', '今日請求', 'Today')} ${requestsToday}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : coverageSummary}
          </span>
        </div>
        <div className="toolbar-actions pool-toolbar-right">
          {monitor && <span className="lab-meta">{coverageSummary}</span>}
          {monitor && enabled && (
            <button
              type="button"
              className="secondary-button"
              disabled={busy || running || blocked || outside}
              onClick={() => void perform({ action: 'run' })}
            >
              {tr('立即巡检', '立即巡檢', 'Run now')}
            </button>
          )}
          {monitor && (
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={() => void perform({ action: enabled ? 'pause' : 'resume' })}
            >
              {enabled ? tr('暂停', '暫停', 'Pause') : tr('恢复运行', '恢復執行', 'Resume')}
            </button>
          )}
          <button
            className="primary-button"
            type="button"
            disabled={busy || running || !targets.length || !!strategyError(settings)}
            onClick={() => void submitMonitor()}
          >
            {saveLabel}
          </button>
        </div>
      </div>

      {monitor?.error && (
        <p className="preset-error" role="alert">
          {monitor.error}
        </p>
      )}

      {ready && (
        <div
          ref={formRef}
          className="monitor-form"
          onInvalidCapture={(e) => {
            if (e.target instanceof HTMLInputElement) setShowAdv(true);
          }}
        >
          <section className="list studio-card">
            {/* Row 1: Targets */}
            <div className="studio-row">
              <div className="studio-row-head">
                <div>
                  <strong>{tr('监测对象', '監測對象', 'Targets')}</strong>
                  <p className="studio-row-sub">
                    {tr(
                      '支持订阅账号供应商与 API 供应商；新加入的订阅账号下轮自动纳入，可按需排除特定账号。',
                      '支援訂閱帳號供應商與 API 供應商；新加入的訂閱帳號下輪自動納入，可按需排除特定帳號。',
                      'Supports subscription accounts and API providers; new accounts join automatically next round.',
                    )}
                  </p>
                </div>
                {eligible.length > 0 && (
                  <button
                    type="button"
                    className="ghost-button"
                    aria-expanded={showExclude}
                    onClick={() => setShowExclude((v) => !v)}
                  >
                    {tr('排除账号', '排除帳號', 'Exclude')}
                    {excludedCount > 0 ? ` (${excludedCount})` : ''}
                  </button>
                )}
              </div>
              <div className="monitor-models">
                <ProviderPicker
                  accounts={accounts}
                  apiModels={models}
                  locale={locale}
                  value={provider}
                  onChange={setProvider}
                />
                {provider && (
                  <ModelPicker
                    models={providerModels}
                    locale={locale}
                    label={tr('监测模型', '監測模型', 'Models')}
                    selected={(id) => selectedIds.includes(id)}
                    onAdd={(id) => setDraft({ ids: [...selectedIds, id], minutes })}
                  />
                )}
                {!!selected.length && (
                  <EffortField
                    locale={locale}
                    choices={choices}
                    value={settings.effort}
                    onChange={(effort) => setOptions({ ...settings, effort })}
                  />
                )}
              </div>
              {provider && !providerModels.length && (
                <p className="studio-row-sub" role="status">
                  {tr(
                    'Magpie 网关暂未暴露该供应商的模型，请先在 Magpie「供应商」页为它勾选要启用的模型，然后点右上角刷新。',
                    'Magpie 閘道暫未暴露該供應商的模型，請先在 Magpie「供應商」頁為它勾選要啟用的模型，然後點右上角重新整理。',
                    'Magpie gateway has not exposed any models for this provider yet. Enable models in Magpie Providers and refresh.',
                  )}
                </p>
              )}
              {selected.length > 0 && (
                <div
                  className="monitor-selected"
                  aria-label={tr('已选模型', '已選模型', 'Selected models')}
                  role="group"
                >
                  {selected.map((model) => (
                    <button
                      key={model.id}
                      type="button"
                      title={model.id}
                      aria-label={
                        tr('移除', '移除', 'Remove') + ' ' + model.provider + ' · ' + model.name
                      }
                      onClick={() =>
                        setDraft({ ids: selectedIds.filter((id) => id !== model.id), minutes })
                      }
                    >
                      <span>
                        {model.provider} · {model.name}
                      </span>
                      <span aria-hidden="true">×</span>
                    </button>
                  ))}
                </div>
              )}
              {showExclude && eligible.length > 0 && (
                <div className="exclude-grid">
                  {eligible.map((a) => {
                    const key = accountKey(a);
                    return (
                      <label key={key} className="policy-alert">
                        <input
                          type="checkbox"
                          checked={excluded.includes(key)}
                          onChange={(e) =>
                            setLimits({
                              ...policy,
                              excluded: e.target.checked
                                ? [...excluded, key]
                                : excluded.filter((id) => id !== key),
                            })
                          }
                        />
                        {a.provider} · {a.name || a.id}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Row 2: Method */}
            <div className="studio-row">
              <div className="studio-row-head">
                <div>
                  <strong>{tr('检测方式', '檢測方式', 'Test method')}</strong>
                  <p className="studio-row-sub">
                    {tr(
                      '推荐使用模型指纹（标准 3 轮），精准识别具体降智型号。',
                      '推薦使用模型指紋（標準 3 輪），精準識別具體降智型號。',
                      'Fingerprint (standard 3 rounds) identifies the exact underlying model.',
                    )}
                  </p>
                </div>
              </div>
              <MethodPicker
                locale={locale}
                method={settings.method}
                fingerprintRounds={settings.fingerprintRounds}
                onFingerprintRoundsChange={(rounds) =>
                  setOptions({ ...settings, fingerprintRounds: rounds })
                }
                onChange={(method) => setOptions(selectMethod(settings, method))}
              />
            </div>

            {/* Row 3: Cadence & Presets */}
            <div className="studio-row">
              <div className="studio-row-head">
                <div>
                  <strong>
                    {tr('巡检频率', '巡檢頻率', 'Cadence')}
                    <span className="lab-meta" style={{ fontWeight: 400, marginLeft: 8 }}>
                      {intervalText(Number(minutes), locale)}
                    </span>
                  </strong>
                  <p className="studio-row-sub">
                    {tr(
                      '默认 1×1 串行 + 随机停顿，无额度账号自动跳过不白耗请求。',
                      '預設 1×1 串行 + 隨機停頓，無額度帳號自動略過不白耗請求。',
                      'Serial 1×1 execution with jitter; zero-quota accounts skip automatically.',
                    )}
                  </p>
                </div>
                <div className="mon-inline-input">
                  <label>
                    <span>{tr('每', '每', 'Every')}</span>
                    <input
                      type="number"
                      required
                      min={1}
                      max={MAX_INTERVAL_MINUTES}
                      step={1}
                      value={minutes}
                      onChange={(event) =>
                        setDraft({ ids: selectedIds, minutes: event.target.value })
                      }
                    />
                    <span>{tr('分钟', '分鐘', 'min')}</span>
                  </label>
                </div>
              </div>
              <div className="preset-strip" role="group" aria-label={tr('快捷防风控预设', '快捷防風控預設', 'Quick presets')}>
                <button
                  type="button"
                  className={
                    'preset-chip' +
                    (Number(minutes) === 300 && settings.targetParallel === 1 && policy.start === policy.end ? ' on' : '')
                  }
                  onClick={() =>
                    setDraft(
                      { ids: selectedIds, minutes: '300' },
                      { ...policy, start: '00:00', end: '00:00', jitter: 25, dailyLimit: 0 },
                      { ...settings, targetParallel: 1, sampleParallel: 1, paceSeconds: 3 },
                    )
                  }
                >
                  {tr('稳妥防风控（推荐 · 5h）', '穩妥防風控（推薦 · 5h）', 'Safe anti-risk (5h)')}
                </button>
                <button
                  type="button"
                  className={'preset-chip' + (Number(minutes) === 120 && settings.targetParallel === 1 ? ' on' : '')}
                  onClick={() =>
                    setDraft(
                      { ids: selectedIds, minutes: '120' },
                      { ...policy, start: '00:00', end: '00:00', jitter: 20, dailyLimit: 0 },
                      { ...settings, targetParallel: 1, sampleParallel: 1, paceSeconds: 3 },
                    )
                  }
                >
                  {tr('标准巡检（2h）', '標準巡檢（2h）', 'Standard (2h)')}
                </button>
                <button
                  type="button"
                  className={
                    'preset-chip' +
                    (policy.start === '00:00' && policy.end === '08:00' ? ' on' : '')
                  }
                  onClick={() =>
                    setDraft(
                      { ids: selectedIds, minutes: '360' },
                      { ...policy, start: '00:00', end: '08:00', jitter: 25, dailyLimit: 2 },
                      { ...settings, targetParallel: 1, sampleParallel: 1, paceSeconds: 5 },
                    )
                  }
                >
                  {tr('夜间省流（00–08 点）', '夜間省流（00–08 點）', 'Night saver (00–08)')}
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  style={{ marginLeft: 'auto' }}
                  aria-expanded={showAdv}
                  onClick={() => setShowAdv((v) => !v)}
                >
                  {tr('更多参数', '更多參數', 'More')}
                </button>
              </div>
              {showAdv && (
                <div className="studio-adv-drawer">
                  <SamplingOptions locale={locale} settings={settings} onChange={setOptions} />
                  <div className="policy-grid">
                    {(
                      [
                        ['targetParallel', tr('账号并行', '帳號並行', 'Parallel accounts'), 1, 3],
                        ['paceSeconds', tr('账号间隔（秒）', '帳號間隔（秒）', 'Pause (s)'), 0, 60],
                        ['deadlineSeconds', tr('超时（秒）', '逾時（秒）', 'Timeout (s)'), 10, 900],
                      ] as const
                    ).map(([key, label, min, max]) => (
                      <label key={key}>
                        {label}
                        <input
                          type="number"
                          required
                          min={min}
                          max={max}
                          step={1}
                          defaultValue={
                            settings[key] ??
                            (key === 'paceSeconds' ? (defaultSettings.paceSeconds ?? 3) : 1)
                          }
                          onChange={(e) => {
                            if (e.target.validity.valid)
                              setOptions({ ...settings, [key]: Number(e.target.value) });
                          }}
                        />
                      </label>
                    ))}
                    <label>
                      {tr('单号日上限（0 不限）', '單號日上限（0 不限）', 'Daily cap/account')}
                      <input
                        type="number"
                        min={0}
                        max={10000}
                        value={settings.accountLimit ?? 0}
                        onChange={(e) =>
                          setOptions({ ...settings, accountLimit: Number(e.target.value) })
                        }
                      />
                    </label>
                    <label>
                      {tr('随机延迟（%）', '隨機延遲（%）', 'Jitter (%)')}
                      <input
                        type="number"
                        required
                        min={0}
                        max={50}
                        value={policy.jitter}
                        onChange={(e) => setLimits({ ...policy, jitter: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      {tr('每日轮数上限', '每日輪數上限', 'Max rounds/day')}
                      <input
                        type="number"
                        required
                        min={0}
                        max={1440}
                        value={policy.dailyLimit}
                        onChange={(e) => setLimits({ ...policy, dailyLimit: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      {tr('开始时间', '開始時間', 'Start')}
                      <input
                        type="time"
                        required
                        value={policy.start}
                        onChange={(e) => setLimits({ ...policy, start: e.target.value })}
                      />
                    </label>
                    <label>
                      {tr('结束时间', '結束時間', 'End')}
                      <input
                        type="time"
                        required
                        value={policy.end}
                        onChange={(e) => setLimits({ ...policy, end: e.target.value })}
                      />
                    </label>
                  </div>
                  <HeaderPresetPicker
                    locale={locale}
                    presets={headerPresets}
                    presetId={policy.headerPreset ?? ''}
                    headerText={monHeaderText}
                    error={monHeaderErr}
                    onSyncLatest={onSyncHeaderPresets}
                    onSelectPreset={(id, nextText) => {
                      setMonHeaderText(nextText);
                      setMonHeaderErr('');
                      setLimits({ ...policy, headerPreset: id, customHeaders: undefined });
                    }}
                    onChangeText={(text) => {
                      setMonHeaderText(text);
                      try {
                        const parsed = parseRequestHeaders(text);
                        setMonHeaderErr('');
                        setLimits({
                          ...policy,
                          headerPreset: '',
                          customHeaders: Object.keys(parsed).length ? parsed : undefined,
                        });
                      } catch (err) {
                        setMonHeaderErr(err instanceof Error ? err.message : String(err));
                      }
                    }}
                  />
                </div>
              )}
            </div>

            {/* Row 4: Codex Auto-Quarantine */}
            <div className="studio-row">
              <div className="studio-row-head">
                <div>
                  <strong>{tr('Codex 异常自动隔离', 'Codex 異常自動隔離', 'Codex auto-quarantine')}</strong>
                  <p className="studio-row-sub">
                    {tr(
                      '异常号临时停用并在到期或恢复后自动放回，始终保底留至少 1 个可用号。',
                      '異常號臨時停用並在到期或恢復後自動放回，始終保底留至少 1 個可用號。',
                      'Temporarily pauses degraded/limited Codex accounts while keeping at least 1 active.',
                    )}
                  </p>
                </div>
                <div className="mon-control-select">
                  <AppMenu
                    label={tr('Codex 异常自动隔离', 'Codex 異常自動隔離', 'Codex auto-quarantine')}
                    value={policy.quarantine ?? 'off'}
                    options={[
                      { value: 'off', label: tr('关闭（仅排序置底）', '關閉（僅排序置底）', 'Off (sort only)') },
                      {
                        value: 'limited',
                        label: tr('仅停用限流降智号', '僅停用限流降智號', 'Pause limited only'),
                      },
                      {
                        value: 'abnormal',
                        label: tr('停用降智与限流号', '停用降智與限流號', 'Pause degraded & limited'),
                      },
                    ]}
                    onChange={(v) =>
                      setLimits({
                        ...policy,
                        quarantine: v as 'off' | 'limited' | 'abnormal',
                      })
                    }
                  />
                </div>
              </div>
              <div className="mon-inline-checks">
                {(policy.quarantine ?? 'off') !== 'off' && (
                  <label className="mon-inline-hours">
                    <span>{tr('隔离时长', '隔離時長', 'Duration')}</span>
                    <input
                      type="number"
                      min={1}
                      max={168}
                      step={1}
                      value={policy.quarantineHours ?? 6}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        if (Number.isInteger(n) && n >= 1 && n <= 168)
                          setLimits({ ...policy, quarantineHours: n });
                      }}
                    />
                    <span>{tr('小时', '小時', 'h')}</span>
                  </label>
                )}
                <label className="policy-alert">
                  <input
                    type="checkbox"
                    checked={Boolean(policy.quotaRecheck)}
                    onChange={(e) => setLimits({ ...policy, quotaRecheck: e.target.checked })}
                  />
                  {tr(
                    '额度恢复或隔离到期后自动补测一次',
                    '額度恢復或隔離到期後自動補測一次',
                    'Auto-recheck once after quota reset or quarantine expiry',
                  )}
                </label>
              </div>
            </div>

            {/* Row 5: Notifications & Webhook */}
            <div className="studio-row">
              <div className="studio-row-head">
                <div>
                  <strong>{tr('推送提醒', '推送提醒', 'Notifications')}</strong>
                  <p className="studio-row-sub">
                    {tr(
                      '支持 Bark / ntfy / 飞书 / 企微 / 钉钉 / Discord，仅推送账号名与状态变更。',
                      '支援 Bark / ntfy / 飛書 / 企微 / 釘釘 / Discord，僅推送帳號名與狀態變更。',
                      'Supports Bark / ntfy / Feishu / WeCom / DingTalk / Discord. Never sends credentials.',
                    )}
                  </p>
                </div>
                <div className="mon-inline-checks">
                  <label className="policy-alert">
                    <input
                      type="checkbox"
                      checked={policy.alerts}
                      onChange={(e) => setLimits({ ...policy, alerts: e.target.checked })}
                    />
                    {tr('插件内提醒', '外掛內提醒', 'In-app alerts')}
                  </label>
                  <label className="policy-alert">
                    <input
                      type="checkbox"
                      checked={Boolean(policy.desktopNotify)}
                      onChange={(e) => setLimits({ ...policy, desktopNotify: e.target.checked })}
                    />
                    {tr('系统桌面弹窗', '系統桌面彈窗', 'Desktop alerts')}
                  </label>
                  {onTestDesktop && policy.desktopNotify && (
                    <button
                      type="button"
                      className="ghost-button"
                      disabled={testingHook}
                      onClick={async () => {
                        setTestingHook(true);
                        setHookStatus(null);
                        try {
                          const res = await onTestDesktop();
                          setHookStatus({
                            ok: res.ok,
                            text: res.ok
                              ? tr('桌面弹窗已发送', '桌面彈窗已發送', 'Desktop alert sent')
                              : res.error || tr('弹窗失败', '彈窗失敗', 'Failed'),
                          });
                        } catch (e) {
                          setHookStatus({ ok: false, text: String(e) });
                        } finally {
                          setTestingHook(false);
                        }
                      }}
                    >
                      {tr('测试弹窗', '測試彈窗', 'Test popup')}
                    </button>
                  )}
                </div>
              </div>
              <div className="webhook-row">
                <input
                  type="url"
                  placeholder="Webhook URL（选填，如 https://api.day.app/<key>）"
                  value={policy.webhookUrl ?? ''}
                  onChange={(e) => {
                    setHookStatus(null);
                    setLimits({ ...policy, webhookUrl: e.target.value });
                  }}
                />
                {onTestWebhook && (
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={testingHook || !(policy.webhookUrl ?? '').trim()}
                    onClick={async () => {
                      setTestingHook(true);
                      setHookStatus(null);
                      try {
                        const res = await onTestWebhook((policy.webhookUrl ?? '').trim());
                        setHookStatus({
                          ok: res.ok,
                          text: res.ok
                            ? tr('测试推送已发送', '測試推送已發送', 'Test sent')
                            : res.error || tr('推送失败', '推送失敗', 'Failed'),
                        });
                      } catch (e) {
                        setHookStatus({ ok: false, text: String(e) });
                      } finally {
                        setTestingHook(false);
                      }
                    }}
                  >
                    {testingHook
                      ? tr('发送中…', '發送中…', 'Sending…')
                      : tr('测试推送', '測試推送', 'Test')}
                  </button>
                )}
              </div>
              {hookStatus && (
                <small className={hookStatus.ok ? 'hook-ok' : 'bank-error'} role="status">
                  {hookStatus.text}
                </small>
              )}
              {(policy.webhookUrl ?? '').trim().length > 0 && (
                <div className="webhook-opts">
                  <label className="policy-alert">
                    <input
                      type="checkbox"
                      checked={Boolean(policy.webhookOnlyDegrade)}
                      onChange={(e) =>
                        setLimits({ ...policy, webhookOnlyDegrade: e.target.checked })
                      }
                    />
                    {tr('仅降智 / 限流 / 失败时推送', '僅降智 / 限流 / 失敗時推送', 'Push issues only')}
                  </label>
                  <div className="quiet-row">
                    <span>{tr('免打扰', '免打擾', 'Quiet')}</span>
                    <input
                      type="time"
                      aria-label={tr('免打扰开始时间', '免打擾開始時間', 'Quiet start')}
                      value={policy.webhookQuietStart ?? ''}
                      onChange={(e) =>
                        setLimits({ ...policy, webhookQuietStart: e.target.value })
                      }
                    />
                    <span>–</span>
                    <input
                      type="time"
                      aria-label={tr('免打扰结束时间', '免打擾結束時間', 'Quiet end')}
                      value={policy.webhookQuietEnd ?? ''}
                      onChange={(e) => setLimits({ ...policy, webhookQuietEnd: e.target.value })}
                    />
                    {(policy.webhookQuietStart || policy.webhookQuietEnd) && (
                      <button
                        type="button"
                        className="ghost-button"
                        onClick={() =>
                          setLimits({ ...policy, webhookQuietStart: '', webhookQuietEnd: '' })
                        }
                      >
                        {tr('清除', '清除', 'Clear')}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>
          {submitError && (
            <p className="preset-error" role="alert">
              {submitError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
