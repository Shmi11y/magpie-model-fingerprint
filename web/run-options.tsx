import { AppMenu } from './AppMenu';
import { requestsPerTarget, requestRange } from '../src/types';
import { methodLabel } from './method';
import type { Locale } from './locale';
import type { RunSettings } from '../src/types';
import { DEFAULT_INTERVAL_MINUTES, MAX_INTERVAL_MINUTES, type Preset } from '../src/types';
import { useState } from 'react';

const translate = (locale: Locale) => (cn: string, tw: string, en: string) =>
  locale === 'en' ? en : locale === 'zh-Hant' ? tw : cn;
export function intervalText(minutes: number, locale: Locale) {
  const tr = translate(locale);
  return minutes && minutes % 60 === 0
    ? minutes / 60 + tr(' 小时', ' 小時', ' h')
    : minutes + tr(' 分钟', ' 分鐘', ' min');
}

export function EffortField({
  choices,
  value,
  locale,
  onChange,
}: {
  choices: string[];
  value: string;
  locale: Locale;
  onChange: (value: string) => void;
}) {
  const tr = translate(locale);
  const label = tr('思考强度', '思考強度', 'Reasoning effort');
  return (
    <div className="catalog-field">
      <span>{label}</span>
      <AppMenu
        label={label}
        value={value}
        disabled={!choices.length}
        options={[
          { value: '', label: tr('默认', '預設', 'Default') },
          ...choices.map((value) => ({ value, label: value })),
        ]}
        onChange={onChange}
      />
    </div>
  );
}

export function SamplingOptions({
  settings,
  locale,
  onChange,
}: {
  settings: RunSettings;
  locale: Locale;
  onChange: (s: RunSettings) => void;
}) {
  const tr = translate(locale);
  const protocol = tr('协议', '協定', 'Protocol'),
    tier = tr('服务等级', '服務等級', 'Service tier');
  return (
    <>
      <div className="policy-grid">
        <div className="catalog-field">
          <span>{protocol}</span>
          <AppMenu
            label={protocol}
            value={settings.api}
            options={['auto', 'chat_completions', 'responses', 'messages'].map((value) => ({
              value,
              label: value === 'auto' ? 'Auto' : value,
            }))}
            onChange={(api) => onChange({ ...settings, api: api as RunSettings['api'] })}
          />
        </div>
        <div className="catalog-field">
          <span>{tier}</span>
          <AppMenu
            label={tier}
            value={settings.serviceTier}
            options={[
              { value: 'default', label: 'Default' },
              { value: 'flex', label: 'Flex' },
              { value: 'fast', label: 'Fast' },
              { value: 'ultrafast', label: 'Ultra-fast' },
            ]}
            onChange={(serviceTier) =>
              onChange({ ...settings, serviceTier: serviceTier as RunSettings['serviceTier'] })
            }
          />
        </div>
      </div>
      {(!settings.method || settings.method === 'fingerprint') && (
        <div className="catalog-field">
          <span>{tr('指纹采样轮次', '指紋取樣輪次', 'Fingerprint rounds')}</span>
          <AppMenu
            label={tr('指纹采样轮次', '指紋取樣輪次', 'Fingerprint rounds')}
            value={String(settings.fingerprintRounds ?? 3)}
            options={[
              { value: '3', label: tr('标准 3 轮', '標準 3 輪', 'Standard (3 rounds)') },
              {
                value: 'auto',
                label: tr('省额度自升级（1→3）', '省額度自升級（1→3）', 'Auto-escalate (1→3)'),
              },
              { value: '1', label: tr('快速 1 轮', '快速 1 輪', 'Quick (1 round)') },
            ]}
            onChange={(val) =>
              onChange({
                ...settings,
                fingerprintRounds:
                  val === 'auto' ? 'auto' : val === '1' ? 1 : 3,
              })
            }
          />
        </div>
      )}
      {requestsPerTarget(settings.method) > 1 && (
        <label className="policy-alert">
          <input
            type="checkbox"
            checked={settings.strict}
            onChange={(e) => onChange({ ...settings, strict: e.target.checked })}
          />
          {tr('仅接受完整的 3 条采样', '僅接受完整的 3 條取樣', 'Require all three samples')}
        </label>
      )}
    </>
  );
}

export function ConvertPlan({
  locale,
  monitor,
  model,
  provider,
  accounts,
  settings,
  disabled,
  onSave,
  onCancel,
}: {
  locale: Locale;
  monitor?: Preset;
  model: string;
  provider: string;
  accounts: number;
  settings: RunSettings;
  disabled: boolean;
  onSave: (minutes: number) => Promise<void>;
  onCancel: () => void;
}) {
  const tr = translate(locale);
  const [unit, setUnit] = useState(60);
  const [value, setValue] = useState(String(DEFAULT_INTERVAL_MINUTES / 60));
  const minutes = Number(value) * unit;
  const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_INTERVAL_MINUTES;
  const [saving, setSaving] = useState(false);
  const submitConvert = async () => {
    if (saving || disabled || !valid) return;
    setSaving(true);
    try {
      await onSave(minutes);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="convert-plan"
      onSubmit={(e) => {
        e.preventDefault();
        void submitConvert();
      }}
    >
      <strong>
        {tr('定时检测', '定時檢測', 'Recurring test')} · {provider} · {model} ·{' '}
        {methodLabel(settings.method, locale)} · {tr('思考强度', '思考強度', 'Effort')}{' '}
        {settings.effort || tr('默认', '預設', 'Default')}
      </strong>
      <div className="interval-row">
        <label>
          {tr('每隔', '每隔', 'Every')}{' '}
          <input
            required
            type="number"
            min={1}
            max={MAX_INTERVAL_MINUTES / unit}
            step={1}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        <AppMenu
          label={tr('间隔单位', '間隔單位', 'Interval unit')}
          value={String(unit)}
          options={[
            { value: '60', label: tr('小时', '小時', 'Hours') },
            { value: '1', label: tr('分钟', '分鐘', 'Minutes') },
          ]}
          onChange={(v) => setUnit(Number(v))}
        />
        <span>
          {tr('检测全部账号', '檢測全部帳號', 'Test all accounts')} · {accounts}{' '}
          {tr('个账号', '個帳號', 'accounts')} · {requestRange(settings, accounts)}{' '}
          {tr('次请求/轮', '次請求/輪', 'requests/round')}
        </span>
      </div>
      <small>
        {tr(
          '首轮在一个间隔后按允许时段运行。每轮自动加入新账号，沿用检测参数，不保存临时请求头。',
          '首輪在一個間隔後按允許時段執行。每輪自動加入新帳號，沿用檢測參數，不儲存臨時請求標頭。',
          'First run after one interval within allowed hours. Includes new accounts and test settings. Temporary headers are excluded.',
        )}
      </small>
      <small className={monitor ? 'replace-note' : ''}>
        {monitor
          ? tr(
              '将替换当前计划和草稿，保留时段、每日上限、随机延迟、复核和提醒，取消该供应商的账号排除。',
              '將取代目前計畫和草稿，保留時段、每日上限、隨機延遲、複核和提醒，取消該供應商的帳號排除。',
              'Replaces the existing schedule and draft. Keeps time windows, caps, jitter, rechecks and alerts. Clears this provider’s exclusions.',
            ) +
            ' ' +
            (monitor.monitorModels ?? []).join(' / ') +
            ' · ' +
            intervalText(monitor.intervalMinutes, locale)
          : tr(
              '确认后将覆盖自动检测页未保存的草稿。',
              '確認後將覆蓋自動檢測頁未儲存的草稿。',
              'Replaces any unsaved automatic test draft.',
            )}
      </small>
      <div className="monitor-actions">
        <button type="button" className="secondary-button" disabled={saving} onClick={onCancel}>
          {tr('取消', '取消', 'Cancel')}
        </button>
        <button
          className="primary-button"
          type="button"
          disabled={disabled || saving || !valid}
          onClick={() => void submitConvert()}
        >
          {monitor
            ? tr('替换并启用计划', '取代並啟用計畫', 'Replace and enable')
            : tr('启用定时计划', '啟用定時計畫', 'Enable schedule')}
        </button>
      </div>
    </form>
  );
}
