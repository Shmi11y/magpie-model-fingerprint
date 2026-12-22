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
  requestsToday,
}: {
  accounts: Account[];
  models: Model[];
  monitor?: Preset;
  running: boolean;
  ready: boolean;
  locale: Locale;
  onAction: (action: MonitorAction) => Promise<boolean>;
  onTestWebhook?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  requestsToday?: number;
  initialDraft?: MonitorDraft;
  onDraft?: (draft: MonitorDraft) => Promise<void>;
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
  const formRef = useRef<HTMLFormElement>(null);
  const [testingHook, setTestingHook] = useState(false);
  const [hookStatus, setHookStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [selectedProvider, setProvider] = useState('');
  const provider = resolveProvider(accounts, selectedProvider);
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
      method: 'smart' as const,
      auditPercent: 0,
      accountLimit: 6,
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
    savedTargets.map((t) => JSON.stringify([t.model.split('/')[0], t.account])),
  ).size;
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
    targets.map(({ model, account }) => JSON.stringify([model.split('/')[0], account])),
  );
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

  return (
    <section className="list monitor-settings schedule-card">
      {(monitor || !ready) && (
        <header className="monitor-header">
          <div>
            <h2>
              <i className={enabled ? 'active' : ''} />
              {running
                ? tr('正在检测', '正在檢測', 'Running')
                : enabled
                  ? tr('自动监测中', '自動監測中', 'Monitoring')
                  : monitor
                    ? tr('计划已暂停', '計畫已暫停', 'Schedule paused')
                    : tr('创建检测计划', '建立檢測計畫', 'Create a schedule')}
            </h2>
            {monitor && (
              <div className="saved-plan">
                <strong>
                  {monitor.monitorModels
                    ?.map((id) => {
                      const m = models.find((m) => m.id === id);
                      return m ? m.provider + ' · ' + m.name : id;
                    })
                    .join('  /  ')}
                </strong>
                <span>
                  {tr('思考强度', '思考強度', 'Effort')}{' '}
                  {monitor.config.effort || tr('默认', '預設', 'Default')} · {monitor.config.api} ·{' '}
                  {monitor.config.serviceTier} · {savedAccounts}{' '}
                  {tr('个账号', '個帳號', 'accounts')} · {tr('每轮约', '每輪約', 'About')}{' '}
                  {requestRange(monitor.config, savedTargets.length)}{' '}
                  {tr('次请求', '次請求', 'requests per round')} ·{' '}
                  {methodLabel(monitor.config.method, locale)}
                </span>
              </div>
            )}
            <p role="status">
              {requestsToday != null && (
                <>
                  {tr('今日请求', '今日請求', 'Requests today')} · {requestsToday}　
                </>
              )}
              {monitor?.lastAttemptAt ? (
                <>
                  {tr('上次检测', '上次檢測', 'Last run')} ·{' '}
                  {new Date(monitor.lastAttemptAt).toLocaleString(locale)}　
                </>
              ) : null}
              {running
                ? tr('正在检测', '正在檢測', 'Running')
                : enabled
                  ? `${tr('下次检测', '下次檢測', 'Next run')} · ${new Date(monitor!.nextRunAt!).toLocaleString(locale)}`
                  : monitor
                    ? tr('已暂停', '已暫停', 'Paused')
                    : tr('尚未开启', '尚未開啟', 'Not enabled')}
            </p>
            {monitor?.recheck && (
              <p>
                {tr('异常复核', '異常複核', 'Recheck')} ·{' '}
                {new Date(monitor.recheck.at).toLocaleString(locale)} ·{' '}
                {monitor.recheck.targets.length} {tr('个组合', '個組合', 'pairs')}
              </p>
            )}
            {monitor && (
              <small className="lab-meta">
                {intervalText(monitor.intervalMinutes, locale)} ·{' '}
                {saved.start === saved.end
                  ? tr('全天', '全天', 'All day')
                  : saved.start + ' – ' + saved.end}{' '}
                · {tr('今日', '今日', 'Today')} {used}/{saved.dailyLimit || '∞'}{' '}
                {tr('轮', '輪', 'rounds')}
                {blocked
                  ? ' · ' + tr('已达上限', '已達上限', 'Limit reached')
                  : outside
                    ? ' · ' + tr('非活动时段', '非活動時段', 'Outside window')
                    : ''}
              </small>
            )}
          </div>
          {monitor && (
            <div className="monitor-actions">
              {enabled && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy || running || blocked || outside}
                  onClick={() => void perform({ action: 'run' })}
                >
                  {tr('立即检测', '立即檢測', 'Run now')}
                </button>
              )}
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => void perform({ action: enabled ? 'pause' : 'resume' })}
              >
                {enabled ? tr('暂停', '暫停', 'Pause') : tr('继续监测', '繼續監測', 'Resume')}
              </button>
            </div>
          )}
        </header>
      )}
      {monitor?.error && (
        <p className="preset-error" role="alert">
          {monitor.error}
        </p>
      )}
      {ready && (
        <details className="monitor-setup" open={!monitor || undefined}>
          <summary>
            {monitor
              ? tr('修改计划', '修改計畫', 'Edit schedule')
              : tr('创建检测计划', '建立檢測計畫', 'Create a schedule')}
            {draft && (
              <span className="lab-meta">
                {' '}
                ·{' '}
                {draftError
                  ? tr('草稿保存失败', '草稿儲存失敗', 'Draft save failed')
                  : tr('草稿未生效', '草稿未生效', 'Draft not applied')}
              </span>
            )}
          </summary>
          <form
            ref={formRef}
            onInvalidCapture={(e) => {
              if (e.target instanceof HTMLInputElement) {
                const group = e.target.closest('details');
                if (group) group.open = true;
              }
            }}
            onSubmit={(event) => {
              event.preventDefault();
              void submitMonitor();
            }}
          >
            <details className="plan-group" open={!monitor || undefined}>
              <summary>
                {tr('监测对象', '監測對象', 'Targets')}{' '}
                <span className="lab-meta">
                  {' '}
                  · {selectedIds.length} {tr('个模型', '個模型', 'models')} · {covered.size}{' '}
                  {tr('个账号', '個帳號', 'accounts')}
                </span>
              </summary>
              <div className="plan-fields">
                <p className="muted-line">
                  {tr(
                    '新账号下轮自动加入，可单独排除。选择会记为草稿，保存后生效。',
                    '新帳號下輪自動加入，可單獨排除。選擇會記為草稿，儲存後生效。',
                    'New accounts join next round unless excluded. Draft changes take effect only after saving.',
                  )}
                </p>
                <div className="monitor-models">
                  <ProviderPicker
                    accounts={accounts}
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
                <MethodPicker
                  locale={locale}
                  method={settings.method}
                  onChange={(method) => setOptions(selectMethod(settings, method))}
                />
                <StrategyOptions settings={settings} change={setOptions} locale={locale} />
                {currentSettings.effort && !settings.effort && (
                  <small className="replace-note">
                    {tr(
                      '所选模型不再支持原思考强度，保存后将使用默认值。',
                      '所選模型不再支援原思考強度，儲存後將使用預設值。',
                      'Selected models do not share that effort. Saving will use the default.',
                    )}
                  </small>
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
                {eligible.length > 0 && (
                  <details className="exclude-list">
                    <summary>
                      {tr('排除账号', '排除帳號', 'Exclude accounts')} ·{' '}
                      {eligible.filter((a) => excluded.includes(accountKey(a))).length} /{' '}
                      {eligible.length}
                    </summary>
                    <div>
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
                  </details>
                )}
              </div>
            </details>
            <details className="monitor-advanced plan-group">
              <summary>
                {tr('检测策略', '檢測策略', 'Schedule settings')}{' '}
                <span className="lab-meta">
                  · {intervalText(Number(minutes), locale)} ·{' '}
                  {policy.start === policy.end
                    ? tr('全天', '全天', 'All day')
                    : policy.start + ' – ' + policy.end}{' '}
                  ·{' '}
                  {policy.dailyLimit
                    ? policy.dailyLimit + tr(' 轮/天', ' 輪/天', ' rounds/day')
                    : tr('不限轮数', '不限輪數', 'Unlimited rounds')}
                  {policy.recheck && requestsPerTarget(settings.method) > 1
                    ? ' · ' + tr('自动复核已开启', '自動複核已開啟', 'Rechecks on')
                    : ''}
                </span>
              </summary>
              <SamplingOptions locale={locale} settings={settings} onChange={setOptions} />
              <div className="policy-grid">
                {(
                  [
                    ['targetParallel', tr('账号并行', '帳號並行', 'Parallel accounts'), 1, 3],
                    ['sampleParallel', tr('样本并行', '樣本並行', 'Parallel samples'), 1, 3],
                    ['paceSeconds', tr('账号间隔（秒）', '帳號間隔（秒）', 'Account pause (s)'), 0, 60],
                    ['deadlineSeconds', tr('超时（秒）', '逾時（秒）', 'Deadline (sec)'), 10, 900],
                  ] as const
                )
                  .filter(
                    ([key]) => key !== 'sampleParallel' || requestsPerTarget(settings.method) > 1,
                  )
                  .map(([key, label, min, max]) => (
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
              </div>
              <div className="policy-grid">
                <label>
                  {tr('间隔（分钟）', '間隔（分鐘）', 'Interval (minutes)')}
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
                </label>
                <label>
                  {tr('结果有效期（小时）', '結果有效期（小時）', 'Validity (hours)')}
                  <input
                    type="number"
                    required
                    min={0}
                    max={8760}
                    value={policy.maxAgeHours ?? 0}
                    onChange={(e) => setLimits({ ...policy, maxAgeHours: Number(e.target.value) })}
                  />
                </label>
                <label>
                  {tr('每日上限（轮）', '每日上限（輪）', 'Rounds per day')}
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
                  {tr('随机延迟（%）', '隨機延遲（%）', 'Random delay (%)')}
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
                  {tr('开始时间', '開始時間', 'Start time')}
                  <input
                    type="time"
                    required
                    value={policy.start}
                    onChange={(e) => setLimits({ ...policy, start: e.target.value })}
                  />
                </label>
                <label>
                  {tr('结束时间', '結束時間', 'End time')}
                  <input
                    type="time"
                    required
                    value={policy.end}
                    onChange={(e) => setLimits({ ...policy, end: e.target.value })}
                  />
                </label>
              </div>
              <div className="lab-meta">
                {tr(
                  '按本机时间，可跨夜，起止相同表示全天。有效期和每日上限填 0 表示不限。立即复测计入轮数，随机延迟按间隔比例追加。',
                  '按本機時間，可跨夜，起止相同表示全天。有效期和每日上限填 0 表示不限。立即複測計入輪數，隨機延遲按間隔比例追加。',
                  'Local time. Equal times mean all day. Overnight windows allowed. Zero means no expiry or limit. Run now counts as one round. Delay adds up to the selected percentage.',
                )}
              </div>
              {requestsPerTarget(settings.method) > 1 && (
                <label className="policy-alert">
                  <input
                    type="checkbox"
                    checked={!!policy.recheck}
                    onChange={(e) => setLimits({ ...policy, recheck: e.target.checked })}
                  />
                  {tr(
                    '首次疑似降智或明显偏离基线，5 分钟后复核一次（计入上限，常规检测更早时跳过）',
                    '首次疑似降智或明顯偏離基線，5 分鐘後複核一次（計入上限，常規檢測更早時跳過）',
                    'Recheck new suspected degradation or baseline drops once after 5 min. Counts toward the cap. Skipped if a regular run is due sooner.',
                  )}
                </label>
              )}
              <div className="quarantine-row">
                <div className="catalog-field">
                  <span>{tr('Codex 异常自动隔离', 'Codex 異常自動隔離', 'Codex auto-quarantine')}</span>
                  <AppMenu
                    label={tr('Codex 异常自动隔离', 'Codex 異常自動隔離', 'Codex auto-quarantine')}
                    value={policy.quarantine ?? 'off'}
                    options={[
                      { value: 'off', label: tr('关闭（仅排序置底）', '關閉（僅排序置底）', 'Off (sort only)') },
                      {
                        value: 'limited',
                        label: tr('仅临时停用限流降智号', '僅暫時停用限流降智號', 'Pause rate-limited only'),
                      },
                      {
                        value: 'abnormal',
                        label: tr('临时停用降智与限流号', '暫時停用降智與限流號', 'Pause degraded & limited'),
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
                {(policy.quarantine ?? 'off') !== 'off' && (
                  <label className="quarantine-hours">
                    {tr('隔离时长（小时）', '隔離時長（小時）', 'Pause duration (hours)')}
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
                  </label>
                )}
              </div>
              <div className="lab-meta">
                {tr(
                  '开启自动隔离后，异常账号会通过 Magpie 临时停用并在到期或复测恢复正常后自动放回；始终至少保留 1 个可用账号。',
                  '開啟自動隔離後，異常帳號會透過 Magpie 暫時停用並在到期或複測恢復正常後自動放回；始終至少保留 1 個可用帳號。',
                  'Quarantined Codex accounts pause temporarily via Magpie and auto-resume upon recovery or expiry. Always keeps at least 1 active account.',
                )}
              </div>
              <label className="policy-alert">
                <input
                  type="checkbox"
                  checked={Boolean(policy.quotaRecheck)}
                  onChange={(e) => setLimits({ ...policy, quotaRecheck: e.target.checked })}
                />
                {tr(
                  '额度恢复或隔离到期后自动补测一次（在允许时段和每日轮数内自动复测因无额度跳过或刚解除隔离的账号）',
                  '額度恢復或隔離到期後自動補測一次（在允許時段和每日輪數內自動複測因無額度略過或剛解除隔離的帳號）',
                  'Auto-recheck once after quota reset or quarantine expiry (within active window and daily cap)',
                )}
              </label>
            </details>
            <details className="monitor-advanced plan-group">
              <summary>
                {tr('提醒规则', '提醒規則', 'Notifications')}{' '}
                <span className="lab-meta">
                  {' '}
                  ·{' '}
                  {policy.alerts
                    ? tr('插件内提醒', '外掛內提醒', 'In-app alerts')
                    : tr('已关闭', '已關閉', 'Off')}
                  {policy.webhookUrl ? ' · Webhook' : ''}
                </span>
              </summary>
              <label className="policy-alert">
                <input
                  type="checkbox"
                  checked={policy.alerts}
                  onChange={(e) => setLimits({ ...policy, alerts: e.target.checked })}
                />
                {tr(
                  '状态变化时在插件内提醒（疑似降智、检测失败、恢复正常）',
                  '狀態變化時在外掛內提醒（疑似降智、檢測失敗、恢復正常）',
                  'Show in-app alerts for new issues, failures and recoveries',
                )}
              </label>
              <div className="webhook-box">
                <label className="catalog-field">
                  <span>
                    {tr(
                      '外部推送地址（Bark / ntfy / 飞书 / 企微 / 钉钉 / Discord / 通用 Webhook）',
                      '外部推送網址（Bark / ntfy / 飛書 / 企微 / 釘釘 / Discord / 通用 Webhook）',
                      'External push URL (Bark / ntfy / Feishu / WeCom / DingTalk / Discord / Webhook)',
                    )}
                  </span>
                  <div className="webhook-row">
                    <input
                      type="url"
                      placeholder="https://api.day.app/<key> 或 https://ntfy.sh/<topic>"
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
                          : tr('测试推送', '測試推送', 'Test push')}
                      </button>
                    )}
                  </div>
                </label>
                {hookStatus && (
                  <small className={hookStatus.ok ? 'hook-ok' : 'bank-error'} role="status">
                    {hookStatus.text}
                  </small>
                )}
                <div className="webhook-opts">
                  <label className="policy-alert">
                    <input
                      type="checkbox"
                      checked={Boolean(policy.webhookOnlyDegrade)}
                      onChange={(e) =>
                        setLimits({ ...policy, webhookOnlyDegrade: e.target.checked })
                      }
                    />
                    {tr(
                      '仅在降智、限流或失败时推送（忽略恢复正常通知）',
                      '僅在降智、限流或失敗時推送（忽略恢復正常通知）',
                      'Push degradation, throttling or failures only (skip recoveries)',
                    )}
                  </label>
                  <div className="quiet-row">
                    <span>{tr('免打扰时段', '免打擾時段', 'Quiet hours')}</span>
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
                <small className="lab-meta">
                  {tr(
                    '仅在账号状态变化时推送邮箱与状态变更，绝不发送凭证、提示词或模型回复。',
                    '僅在帳號狀態變化時推送信箱與狀態變更，絕不發送憑證、提示詞或模型回覆。',
                    'Sends only account name and status transitions; never sends credentials, prompts, or replies.',
                  )}
                </small>
              </div>
            </details>
            <div className="monitor-submit">
              <span>
                {tr(
                  `覆盖 ${covered.size}/${accounts.length} 个账号 · 每轮 ${requestRange(settings, targets.length)} 次请求`,
                  `涵蓋 ${covered.size}/${accounts.length} 個帳號 · 每輪 ${requestRange(settings, targets.length)} 次請求`,
                  `${covered.size}/${accounts.length} accounts covered · ${requestRange(settings, targets.length)} requests per round`,
                )}
              </span>
              <button
                className="primary-button"
                type="button"
                disabled={busy || running || !targets.length || !!strategyError(settings)}
                onClick={() => void submitMonitor()}
              >
                {busy
                  ? tr('保存中…', '儲存中…', 'Saving…')
                  : enabled
                    ? tr('保存设置', '儲存設定', 'Save settings')
                    : blocked || outside || policy.start !== policy.end
                      ? tr('保存并按计划运行', '儲存並按計畫執行', 'Save and schedule')
                      : tr('保存并开始首轮', '儲存並開始首輪', 'Save and start first round')}
              </button>
            </div>
            {submitError && (
              <p className="preset-error" role="alert">
                {submitError}
              </p>
            )}
          </form>
        </details>
      )}
    </section>
  );
}
