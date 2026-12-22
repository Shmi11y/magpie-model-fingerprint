import { useState } from 'react';
import {
  requestRange,
  type CustomQuestion,
  type RunSettings,
  type SingleMethod,
  type TestMethod,
} from '../src/types';
import { readSettings } from '../src/run-settings';
import { validateQuestion } from '../src/questions';
import { AppMenu } from './AppMenu';
import { methodLabel } from './method';
import type { Locale } from './locale';

export function selectMethod(settings: RunSettings, method: TestMethod): RunSettings {
  return {
    ...settings,
    method,
    ...(method === 'combo' && !settings.selectedTests
      ? { selectedTests: ['ice', 'trace'] as SingleMethod[] }
      : {}),
    ...(method === 'custom' && !settings.question
      ? { question: { prompt: '', answer: '', rule: 'exact' as const } }
      : {}),
  };
}
export function strategyError(settings: RunSettings) {
  try {
    readSettings({ ...settings, targetParallel: 2, sampleParallel: 3, deadlineSeconds: 300 });
    return '';
  } catch (e) {
    return (e as Error).message;
  }
}
type Saved = { name: string; question: CustomQuestion };
const key = 'fp-custom-questions-v1';
function savedQuestions(): Saved[] {
  try {
    const items = JSON.parse(localStorage.getItem(key) ?? '[]');
    return items
      .slice(0, 30)
      .map((item: Saved) => ({
        name: String(item.name),
        question: validateQuestion(item.question),
      }));
  } catch {
    return [];
  }
}
export function StrategyOptions({
  settings,
  change,
  locale,
}: {
  settings: RunSettings;
  change: (s: RunSettings) => void;
  locale: Locale;
}) {
  const t = (cn: string, en: string, tw = cn) =>
    locale === 'en' ? en : locale === 'zh-Hant' ? tw : cn;
  const [saved, setSaved] = useState(savedQuestions);
  const [name, setName] = useState('');
  const [notice, setNotice] = useState('');
  const ids = settings.selectedTests ?? [];
  const custom =
    settings.method === 'custom' || (settings.method === 'combo' && ids.includes('custom'));
  const q = settings.question ?? { prompt: '', answer: '', rule: 'exact' };
  const edit = (v: Partial<CustomQuestion>) => {
    setNotice('');
    change({ ...settings, question: { ...q, ...v } });
  };
  const valid = strategyError(settings);
  const groups: [string, SingleMethod[]][] = [
    [t('极速', 'Quick', '極速'), ['ciallo']],
    [t('防阉割', 'Capabilities', '防閹割'), ['toolcall', 'vision']],
    [t('基础', 'Basic', '基礎'), ['carwash', 'ice', 'liars', 'format']],
    [t('推理', 'Reasoning'), ['candy', 'math', 'trace', 'zebra']],
    [t('深度', 'Deep'), ['fingerprint', 'ledger', 'schedule', 'pelican', 'animation']],
    [t('自定义', 'Custom', '自訂'), ['custom']],
  ];
  return (
    <div className="strategy-settings">
      {settings.method === 'combo' && (
        <div className="test-groups">
          {groups.map(([label, group]) => (
            <div key={label}>
              <strong>{label}</strong>
              {group.map((id) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={ids.includes(id)}
                    onChange={(e) =>
                      change({
                        ...settings,
                        selectedTests: e.target.checked
                          ? [...ids, id]
                          : ids.filter((m) => m !== id),
                      })
                    }
                  />
                  {methodLabel(id, locale)} · {requestRange({ ...settings, method: id })}
                </label>
              ))}
            </div>
          ))}
        </div>
      )}
      {custom && (
        <div className="custom-question">
          <div className="lab-flex">
            <AppMenu
              label={t('已保存题目', 'Saved questions', '已儲存題目')}
              placeholder={t('读取题目', 'Load question', '讀取題目')}
              options={saved.map((x) => ({ value: x.name, label: x.name }))}
              value={''}
              disabled={!saved.length}
              onChange={(value) => {
                const item = saved.find((x) => x.name === value);
                if (item) {
                  setName(value);
                  edit(item.question);
                }
              }}
            />
            <input
              type="text"
              placeholder={t('题目名称', 'Question name', '題目名稱')}
              maxLength={60}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNotice('');
              }}
            />
            <button
              className="secondary-button"
              type="button"
              disabled={!!valid || !name.trim()}
              onClick={() => {
                try {
                  const list = [
                    { name: name.trim(), question: validateQuestion(q) },
                    ...saved.filter((x) => x.name !== name.trim()),
                  ];
                  if (list.length > 30) {
                    setNotice(t('最多保存 30 道题', 'Up to 30 questions'));
                    return;
                  }
                  localStorage.setItem(key, JSON.stringify(list));
                  setSaved(list);
                  setNotice(t('已保存在本机', 'Saved locally', '已儲存在本機'));
                } catch {
                  setNotice(t('本地保存失败', 'Local save failed', '本機儲存失敗'));
                }
              }}
            >
              {saved.some((x) => x.name === name.trim())
                ? t('更新同名题目', 'Update', '更新同名題目')
                : t('保存题目', 'Save question', '儲存題目')}
            </button>
            <small role="status">{notice}</small>
          </div>
          <textarea
            maxLength={2000}
            placeholder={t(
              '发送给模型的题目（最多 2000 字）',
              'Prompt (up to 2000 characters)',
              '傳給模型的題目',
            )}
            value={q.prompt}
            onChange={(e) => edit({ prompt: e.target.value })}
          />
          <AppMenu
            label={t('评分规则', 'Grading rule', '評分規則')}
            value={q.rule}
            options={[
              { value: 'exact', label: t('完全匹配', 'Exact match') },
              { value: 'contains', label: t('包含关键词', 'Contains', '包含關鍵詞') },
              {
                value: 'json',
                label: t('单行 JSON 分项评分', 'One-line JSON fields', '單行 JSON 分項評分'),
              },
              { value: 'manual', label: t('人工判断', 'Manual', '人工判斷') },
            ]}
            onChange={(rule) => edit({ rule: rule as CustomQuestion['rule'] })}
          />
          {q.rule !== 'manual' && (
            <textarea
              maxLength={1000}
              placeholder={
                q.rule === 'json'
                  ? '{"result":42}'
                  : t('本地参考答案', 'Local answer key', '本機參考答案')
              }
              value={q.answer}
              onChange={(e) => edit({ answer: e.target.value })}
            />
          )}
        </div>
      )}
      <details className="strategy-limits">
        <summary>
          {t('额度与复核', 'Budget & audits', '額度與複核')} ·{' '}
          {settings.accountLimit
            ? settings.accountLimit +
              t(' 次 / 账号 / 天', ' per account per day', ' 次 / 帳號 / 天')
            : t('不限请求数', 'Unlimited', '不限請求數')}
          {settings.method === 'smart'
            ? ' · ' + t('抽检 ', 'Audit ', '抽檢 ') + (settings.auditPercent ?? 10) + '%'
            : ''}
        </summary>
        <div className="lab-flex">
          <label>
            {t(
              '单账号每日请求上限（0 不限）',
              'Daily requests per account (0 unlimited)',
              '單帳號每日請求上限（0 不限）',
            )}
            <input
              type="number"
              min="0"
              max="10000"
              value={settings.accountLimit ?? 0}
              onChange={(e) => change({ ...settings, accountLimit: Number(e.target.value) })}
            />
          </label>
          {settings.method === 'smart' && (
            <label>
              {t('快测通过后抽检比例 %', 'Audit probability %', '快測通過後抽檢比例 %')}
              <input
                type="number"
                min="0"
                max="100"
                value={settings.auditPercent ?? 10}
                onChange={(e) => change({ ...settings, auditPercent: Number(e.target.value) })}
              />
            </label>
          )}
        </div>
        <small>
          {t(
            '手动、定时、复测按本地日期共享计数，已保存的计划上限也适用。指纹预留 3 次请求。',
            'All runs share a local daily count. Saved schedule limits also apply. Fingerprints reserve three requests.',
            '按本機日期累計所有檢測，已儲存的排程上限也適用。指紋預留 3 次請求。',
          )}
        </small>
      </details>
      {valid && <small role="alert">{valid}</small>}
    </div>
  );
}
