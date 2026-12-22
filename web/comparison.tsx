import { useState } from 'react';
import type {
  Job,
  TargetResult,
  TestMethod,
  Grade,
  Provenance,
  Step,
  TokenUsage,
  Skip,
} from '../src/types';
import { methodLabel, ProbeReply } from './method';
import { signals } from './monitor-evidence';
import type { Locale } from './locale';

const lang =
  (l: Locale) =>
  (cn: string, en: string, tw = cn) =>
    l === 'en' ? en : l === 'zh-Hant' ? tw : cn;
export function skipText(skip: Skip, locale: Locale) {
  const t = lang(locale);
  return {
    quota: t('无额度', 'No quota', '無額度'),
    bank: t('指纹库不可用', 'Reference unavailable', '指紋庫不可用'),
    budget: t('今日剩余预算不足', 'Daily budget too low', '今日剩餘預算不足'),
    cooldown: t('服务冷却中', 'Cooling down', '服務冷卻中'),
  }[skip];
}
function total(items: Provenance[], key: keyof TokenUsage) {
  const values = items.flatMap((p) => (p.usage?.[key] != null ? [p.usage[key]!] : []));
  return values.length ? values.reduce((a, b) => a + b, 0) : undefined;
}
export const sent = (r: TargetResult) => r.provenance.filter((p) => p.sentAt || p.session).length;
export function Cost({ r, locale }: { r: TargetResult; locale: Locale }) {
  const t = lang(locale);
  const first = r.samples.find((s) => s.first_byte_ms != null)?.first_byte_ms;
  const ps = r.provenance.filter((p) => p.sentAt || p.session);
  const tokens = total(ps, 'total');
  const partial = ps.some((p) => p.usage?.total == null);
  return (
    <div className="cost-line">
      <span>
        {sent(r)} {t('次请求', 'requests', '次請求')}
      </span>
      {first != null && (
        <span>
          {t('首字节', 'First byte', '首位元組')} {first} ms
        </span>
      )}
      <span>{tokens == null ? '—' : (partial ? '≥' : '') + tokens} Token</span>
      {(['input', 'output', 'reasoning'] as const).map((k) => {
        const n = total(ps, k);
        return (
          n != null && (
            <span key={k}>
              {
                {
                  input: t('输入', 'In', '輸入'),
                  output: t('输出', 'Out', '輸出'),
                  reasoning: t('其中推理', 'Reasoning incl.'),
                }[k]
              }{' '}
              {n}
            </span>
          )
        );
      })}
      {r.quotaChange?.map((w) => (
        <span key={w.name}>
          {w.name} · {t('额度变化', 'Quota change', '額度變化')} −{w.points} pp
        </span>
      ))}
      {r.quotaChange?.length ? (
        <span>
          {t(
            '缓存差值可能含其他会话',
            'Cache delta may include other sessions',
            '快取差值可能含其他對話',
          )}
        </span>
      ) : null}
    </div>
  );
}
export function Grading({ grade: g, locale }: { grade?: Grade; locale: Locale }) {
  const t = lang(locale);
  if (!g) return null;
  return (
    <details className="graded" open={g.score !== 100}>
      <summary>
        {g.score}/100 ·{' '}
        {g.checks.some((c) => c.field === 'format') &&
          (g.format
            ? t('格式正确', 'Valid format', '格式正確')
            : t('格式错误', 'Invalid format', '格式錯誤'))}{' '}
        ·{' '}
        {
          {
            pass: t('答案正确', 'Correct', '答案正確'),
            fail: t('答案错误', 'Wrong answer', '答案錯誤'),
            partial: t('部分正确', 'Partial', '部分正確'),
            unknown: t('答案无法解析', 'Unparseable', '無法解析'),
          }[g.answer]
        }
      </summary>
      <table>
        <thead>
          <tr>
            <th>{t('检查项', 'Check', '檢查項')}</th>
            <th>{t('期望', 'Expected')}</th>
            <th>{t('实际', 'Actual', '實際')}</th>
          </tr>
        </thead>
        <tbody>
          {g.checks.map((c, i) => (
            <tr key={i}>
              <th className={c.passed ? 'ok' : 'miss'}>
                {c.passed ? '✓' : '×'} {c.field}
              </th>
              <td>{c.expected}</td>
              <td>{c.actual}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
function stepResult(r: TargetResult, s: Step): TargetResult {
  return {
    ...r,
    steps: undefined,
    probeMethod: s.method === 'fingerprint' ? undefined : s.method,
    visionCode: s.visionCode ?? r.visionCode,
    grade: s.grade,
    verdict: s.verdict,
    state: s.state,
    error: s.error ?? null,
    samples: r.samples.slice(s.start, s.start + s.count),
    provenance: r.provenance.slice(s.start, s.start + s.count),
  };
}
function shortClock(ms: number, locale: Locale) {
  return new Date(ms).toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
export function Evidence({ r, locale }: { r: TargetResult; locale: Locale }) {
  const t = lang(locale);
  const quotaDetail =
    r.skip === 'quota' && r.quota
      ? `（${t('快照', 'Snapshot', '快照')} ${shortClock(r.quota.readAt, locale)} · ${t('预计', 'Est. reset', '預計')} ${shortClock(r.quota.validUntil, locale)} ${t('后恢复', '', '後恢復')}）`
      : '';
  return (
    <div className="run-evidence">
      <Cost r={r} locale={locale} />
      {r.skip && (
        <p className="run-skip">
          {t('已跳过', 'Skipped', '已略過')} · {skipText(r.skip, locale)}
          {quotaDetail}
          {r.retryAt
            ? ` · ${t('预计', 'Retry after', '預計')} ${shortClock(r.retryAt, locale)}`
            : ''}
        </p>
      )}
      {r.recheck && <small>{t('复核历史异常', 'Following up prior issue', '複核過往異常')}</small>}
      {r.audit && <small>{t('本轮随机抽检', 'Random audit', '本輪隨機抽檢')}</small>}
      {r.steps?.map((s) => {
        const item = stepResult(r, s);
        return (
          <details key={s.method} open={s.grade?.score !== 100 && s.method !== 'fingerprint'}>
            <summary>
              {methodLabel(s.method, locale)} · {summary(item, locale)}
            </summary>
            <Grading grade={s.grade} locale={locale} />
            {item.probeMethod ? (
              <ProbeReply result={item} locale={locale} />
            ) : (
              item.samples.map((sample, i) => (
                <pre key={i}>{sample.text || sample.raw_text || sample.error}</pre>
              ))
            )}
          </details>
        );
      })}
      <Grading grade={r.grade} locale={locale} />
    </div>
  );
}
function summary(r: TargetResult, locale: Locale) {
  const tr = lang(locale),
    v = r.verdict;
  if (v?.override)
    return {
      normal: tr('正常', 'Normal'),
      pending: tr('待观察', 'Watch', '待觀察'),
      degraded: tr('疑似降智', 'Suspected'),
    }[v.override.status];
  if (r.skip) return skipText(r.skip, locale);
  if (v?.failure) return signals(locale)[v.failure];
  if (r.grade) return r.grade.score + '/100';
  if (v?.probe) return signals(locale)[v.probe];
  return v
    ? {
        failed: tr('请求失败', 'Failed', '請求失敗'),
        normal: tr('正常', 'Normal'),
        degraded: tr('疑似降智', 'Suspected'),
        pending: tr('待观察', 'Watch', '待觀察'),
      }[v.automatic] + (v.expected ? ' · ' + Math.round(v.expected.probability * 100) + '%' : '')
    : '—';
}
export function Comparison({
  jobs,
  locale,
  open = false,
}: {
  jobs: Job[];
  locale: Locale;
  open?: boolean;
}) {
  const t = lang(locale);
  const [chosen, setChosen] = useState('');
  const runs = jobs.filter((j) => ['completed', 'failed'].includes(j.state));
  const rounds = [...new Map(runs.map((j) => [j.roundId ?? j.id, j])).values()];
  const active = rounds.find((j) => (j.roundId ?? j.id) === chosen) ?? rounds[0];
  if (!active) return null;
  const results = runs
    .filter((j) => (j.roundId ?? j.id) === (active.roundId ?? active.id))
    .flatMap((j) => j.results);
  const ids = [
    ...new Set(
      results.flatMap(
        (r): TestMethod[] => r.steps?.map((s) => s.method) ?? [r.probeMethod ?? 'fingerprint'],
      ),
    ),
  ];
  return (
    <details className="compare-panel" open={open}>
      <summary>
        {t('并排对比', 'Compare', '並排比較')} · {results.length}
      </summary>
      <select
        aria-label={t('选择检测批次', 'Select run', '選擇檢測批次')}
        value={active.roundId ?? active.id}
        onChange={(e) => setChosen(e.target.value)}
      >
        {rounds.map((j) => (
          <option key={j.id} value={j.roundId ?? j.id}>
            {new Date(j.createdAt).toLocaleString(locale)} · {methodLabel(j.config.method, locale)}{' '}
            · {j.config.effort || 'default'} · {j.config.targets[0]?.model}
          </option>
        ))}
      </select>
      <div className="comparison-scroll">
        <table>
          <thead>
            <tr>
              <th>{t('账号', 'Account', '帳號')}</th>
              {results.map((r) => (
                <th key={r.id}>
                  {r.target.accountName || r.target.account || 'Auto'}
                  <small>{r.target.model}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th>{t('结果', 'Outcome', '結果')}</th>
              {results.map((r) => (
                <td key={r.id}>{summary(r, locale)}</td>
              ))}
            </tr>
            {ids.map((id) => (
              <tr key={id}>
                <th>{methodLabel(id, locale)}</th>
                {results.map((r) => {
                  const s = r.steps?.find((s) => s.method === id);
                  if (r.steps && !s) return <td key={r.id}>—</td>;
                  const item = s ? stepResult(r, s) : r;
                  const picture = id === 'pelican' || id === 'animation';
                  return (
                    <td key={r.id}>
                      {summary(item, locale)}
                      {picture ? (
                        <ProbeReply result={item} locale={locale} />
                      ) : (
                        <>
                          <Grading grade={item.grade} locale={locale} />
                          <pre>
                            {item.samples
                              .map((p) => p.raw_text || p.text)
                              .join('\n')
                              .slice(0, 2000)}
                          </pre>
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr>
              <th>{t('用量', 'Usage')}</th>
              {results.map((r) => (
                <td key={r.id}>
                  <Cost r={r} locale={locale} />
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  );
}
export function UsageReport({ jobs, locale }: { jobs: Job[]; locale: Locale }) {
  const tr = lang(locale);
  const stats = new Map<
    TestMethod,
    { n: number; requests: number; tokens: number; known: number }
  >();
  for (const j of jobs)
    for (const r of j.results) {
      if (j.demo || !sent(r)) continue;
      const id = j.config.method ?? 'fingerprint';
      const s = stats.get(id) ?? { n: 0, requests: 0, tokens: 0, known: 0 };
      s.n++;
      s.requests += sent(r);
      if (r.provenance.every((p) => p.usage?.total != null)) {
        s.known++;
        s.tokens += total(r.provenance, 'total')!;
      }
      stats.set(id, s);
    }
  if (!stats.size) return null;
  return (
    <details className="compare-panel">
      <summary>{tr('各方式平均消耗', 'Usage by method', '各方式平均用量')}</summary>
      <div className="comparison-scroll">
        <table>
          <thead>
            <tr>
              <th>{tr('方式', 'Method')}</th>
              <th>{tr('实际请求', 'Requests', '實際請求')}</th>
              <th>{tr('平均请求 / 目标', 'Avg. requests / target', '平均請求 / 目標')}</th>
              <th>{tr('平均 Token / 目标', 'Avg. tokens / target', '平均 Token / 目標')}</th>
            </tr>
          </thead>
          <tbody>
            {[...stats].map(([id, s]) => (
              <tr key={id}>
                <td>{methodLabel(id, locale)}</td>
                <td>{s.requests}</td>
                <td>{(s.requests / s.n).toFixed(1)}</td>
                <td>
                  {s.known
                    ? Math.round(s.tokens / s.known) + ' (' + s.known + '/' + s.n + ')'
                    : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>
        {tr(
          '按筛选后批次汇总。Token 均值仅统计完整回报的目标，括号中为覆盖数。',
          'Filtered batches. Token averages only include complete reports.',
          '按篩選後批次彙總，Token 均值只計完整回報。',
        )}
      </small>
    </details>
  );
}
