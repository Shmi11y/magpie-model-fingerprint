import type { Account, Model } from '../src/types';
import { AppMenu } from './AppMenu';
import type { Locale } from './locale';

export function resolveProvider(
  accounts: Account[],
  selection: string,
  models?: Model[],
) {
  if (
    selection &&
    (accounts.some((account) => account.provider === selection) ||
      Boolean(models?.some((model) => model.provider === selection)))
  )
    return selection;
  return accounts.find((account) => account.provider.toLowerCase() === 'codex')?.provider ?? '';
}

export function ProviderPicker({
  accounts,
  manualModels,
  apiModels,
  locale,
  value,
  onChange,
}: {
  accounts: Account[];
  manualModels?: Model[];
  apiModels?: Model[];
  locale: Locale;
  value: string;
  onChange: (provider: string) => void;
}) {
  const tr = (hans: string, hant: string, en: string) =>
    locale === 'en' ? en : locale === 'zh-Hant' ? hant : hans;
  const label = tr('模型供应商', '模型供應商', 'Provider');
  const counts = new Map<string, number>();
  for (const { provider } of accounts) counts.set(provider, (counts.get(provider) ?? 0) + 1);
  for (const { provider } of manualModels ?? apiModels ?? []) {
    if (!counts.has(provider)) counts.set(provider, 0);
  }
  const options = [...counts]
    .sort(([a], [b]) => Number(b.toLowerCase() === 'codex') - Number(a.toLowerCase() === 'codex'))
    .map(([name, count]) => ({
      value: name,
      label: !count
        ? `${name} · ${tr('API 供应商', 'API 供應商', 'API provider')}`
        : name + ' · ' + count + ' ' + tr('个账号', '個帳號', count === 1 ? 'account' : 'accounts'),
    }));
  if (manualModels?.length) {
    options.push({ value: 'all', label: tr('全部供应商', '全部供應商', 'All providers') });
  }
  return (
    <div className="catalog-field provider-picker">
      <span>{label}</span>
      <AppMenu
        label={label}
        value={value}
        placeholder={
          options.length
            ? tr('请选择供应商', '請選擇供應商', 'Choose a provider')
            : tr('暂无可用账号', '暫無可用帳號', 'No available accounts')
        }
        disabled={!options.length}
        options={options}
        onChange={onChange}
      />
    </div>
  );
}

export function ModelPicker({
  models,
  locale,
  label,
  selected,
  disabledReason,
  onAdd,
}: {
  models: Model[];
  locale: Locale;
  label: string;
  selected: (id: string) => boolean;
  disabledReason?: string;
  onAdd: (id: string) => void;
}) {
  const tr = (hans: string, hant: string, en: string) =>
    locale === 'en' ? en : locale === 'zh-Hant' ? hant : hans;
  const available = models.filter((m) => !selected(m.id));
  return (
    <div className="catalog-field">
      <span>{label}</span>
      <AppMenu
        label={label}
        value=""
        placeholder={
          disabledReason ||
          (!models.length
            ? tr('暂无可检测模型', '暫無可檢測模型', 'No available models')
            : !available.length
              ? tr('已添加全部模型', '已加入所有模型', 'All models added')
              : tr('选择模型，可添加多个', '選擇模型，可加入多個', 'Choose a model to add'))
        }
        disabled={!!disabledReason || !available.length}
        search={{
          placeholder: tr('搜索模型', '搜尋模型', 'Search models'),
          empty: tr('没有匹配的模型', '沒有符合的模型', 'No matching models'),
        }}
        options={available.map((m) => ({
          value: m.id,
          label: m.name,
          detail: m.id + ' · ' + (m.nativeEndpoints?.[0]?.replace('/v1/', '') || 'chat'),
        }))}
        onChange={onAdd}
      />
    </div>
  );
}
