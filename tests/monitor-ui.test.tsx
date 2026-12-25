import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { demoAccounts, demoHistory, demoModels } from '../src/demo';
import { addAccountVerdicts } from '../src/verdict';
import { AccountVerdicts } from '../web/account-verdict';
import { AlertCenter } from '../web/telemetry';
import { changesFor } from '../src/account-monitor';
import { MonitorSettings } from '../web/monitor-settings';
import { resolveProvider } from '../web/provider-picker';

const codexAccounts = [...demoAccounts, { provider: 'codex', id: 'codex-a', name: 'Codex A' }];
const codexModels = [...demoModels, { ...demoModels[1], id: 'codex/gpt-5.5', provider: 'codex' }];

test('Codex becomes the default when accounts arrive, without overriding a manual choice', () => {
  expect(resolveProvider([], '')).toBe('');
  expect(resolveProvider(codexAccounts, '')).toBe('codex');
  expect(resolveProvider(codexAccounts, 'openai')).toBe('openai');
  expect(resolveProvider(codexAccounts, 'removed')).toBe('codex');
  expect(resolveProvider(demoAccounts, 'codex')).toBe('');
  expect(resolveProvider([{ ...demoAccounts[0], provider: 'Codex' }], '')).toBe('Codex');
});

test('account status opens with only Codex accounts, or asks for a provider when absent', () => {
  const render = (accounts = demoAccounts) =>
    renderToStaticMarkup(
      <AccountVerdicts
        provider=""
        onProviderChange={() => {}}
        availableModels={codexModels}
        accounts={accounts}
        jobs={[demoHistory()]}
        monitoredModels={[]}
        locale="zh-Hans"
        onChange={async () => {}}
        renderDetails={() => null}
      />,
    );
  const html = render();
  expect(html).toContain('请选择供应商');
  expect(html).not.toContain('Demo A');
  expect(html).not.toContain('lab-stats');
  expect(html).not.toContain('status-row');
  expect(render([])).toContain('暂无可识别的订阅账号');
  const codex = render(codexAccounts);
  expect(codex).toContain('codex · 1 个账号');
  expect(codex).toContain('Codex A');
  expect(codex).not.toContain('Demo A');
  expect(codex).not.toContain('请选择供应商');
});

test('account status scopes counts, trends, verdicts and missing models to one provider', () => {
  const job = demoHistory();
  addAccountVerdicts(job);
  const render = (provider = 'anthropic') =>
    renderToStaticMarkup(
      <AccountVerdicts
        provider={provider}
        onProviderChange={() => {}}
        availableModels={demoModels.slice(0, 1)}
        accounts={demoAccounts}
        jobs={[job]}
        monitoredModels={demoModels.slice(0, 2).map((m) => m.id)}
        locale="zh-Hans"
        onChange={async () => {}}
        renderDetails={() => null}
      />,
    );
  const html = render();
  expect(html).toContain('疑似降智 · 1');
  expect(html).toContain('anthropic · 2 个账号');
  expect(html).toContain('趋势与详情');
  expect(html).toContain('status-row');
  expect(html).toContain('近期趋势');
  expect(html).toContain('需要关注');
  expect(html).not.toContain('lab-bars');
  expect(html).not.toContain('修改标记');
  expect(html).not.toContain('检测失败 · 0');
  expect(html).not.toContain('Demo C');
  expect(html).not.toContain('暂无可用模型 · 1');
  const other = render('openai');
  expect(other).toContain('暂无可用模型 · 1');
  expect(other).toContain('Demo C');
  expect(other).not.toContain('Demo B');
  expect(html.indexOf('Demo B')).toBeLessThan(html.indexOf('Demo A'));
  job.results[1].verdict!.override = { status: 'normal', updatedAt: new Date().toISOString() };
  expect(render()).toContain('正常 · 2');
});

test('quick actions respect overrides, retain a valid result after cancel and display recoveries', () => {
  const a = demoHistory();
  addAccountVerdicts(a);
  const b = structuredClone(a);
  b.id = 'next';
  b.createdAt = new Date().toISOString();
  const render = () =>
    renderToStaticMarkup(
      <AccountVerdicts
        provider="anthropic"
        accounts={demoAccounts}
        jobs={[b, a]}
        onProviderChange={() => {}}
        monitoredModels={[]}
        availableModels={demoModels}
        locale="zh-Hans"
        onChange={async () => {}}
        renderDetails={() => null}
        onTest={() => {}}
      />,
    );
  expect(render()).toContain('高度疑似');
  expect(render()).toContain('复测异常 · 1');
  expect(render()).toContain('row-test');
  b.results[1].verdict!.override = { status: 'normal', updatedAt: b.createdAt };
  expect(render()).toContain('复测异常 · 0');
  b.state = 'cancelled';
  expect(render()).toContain('复测异常 · 1');
  expect(changesFor(b, [a])).toEqual([]);
  b.state = 'completed';
  b.results[1].verdict = a.results[0].verdict;
  b.changes = changesFor(b, [a]);
  expect(b.changes).toHaveLength(0);
  expect(render()).toContain('恢复中');
  const c = {
    ...b,
    id: 'recovered',
    createdAt: new Date(Date.now() + 1000).toISOString(),
    alert: 'unread' as const,
  };
  c.changes = changesFor(c, [b, a]);
  expect(c.changes).toHaveLength(1);
  const html = renderToStaticMarkup(
    <AlertCenter jobs={[c]} locale="zh-Hans" onRead={async () => {}} />,
  );
  expect(html).toContain('已恢复正常');
  expect(html).toContain('aria-label="状态变化 · 未读 1"');
  expect(html).toContain('class="unread-count"');
  expect(html).toContain('aria-label="关闭通知"');
  expect(html).not.toContain('Demo A');
});

test('notifications keep a compact trigger after all rounds are read', () => {
  const html = renderToStaticMarkup(
    <AlertCenter
      jobs={[{ ...demoHistory(), alert: 'read' }]}
      locale="zh-Hans"
      onRead={async () => {}}
    />,
  );
  expect(html).toContain('aria-label="状态变化 · 未读 0"');
  expect(html).toContain('暂无未读通知');
  expect(html).not.toContain('unread-count');
  expect(html).not.toContain('标为已读');
});

test('automatic tests default to Codex without selecting a model or changing an existing plan', () => {
  const render = (monitor?: Preset) =>
    renderToStaticMarkup(
      <MonitorSettings
        accounts={codexAccounts}
        models={codexModels}
        monitor={monitor}
        running={false}
        ready
        locale="zh-Hans"
        onAction={async () => false}
      />,
    );
  const initial = render();
  expect(initial).toContain('codex · 1 个账号');
  expect(initial).toContain('监测模型');
  expect(initial).toContain('5 小时');
  expect(initial).toContain('监测对象');
  expect(initial).toContain('巡检频率');
  expect(initial).toContain('推送提醒');
  expect(initial).not.toContain('尚未开启');
  expect(initial).toContain('覆盖 0/4 个账号 · 每轮 0 次请求');
  expect(initial).toMatch(/<button[^>]*class="primary-button"[^>]*type="button"[^>]*disabled/);
  expect(initial).not.toContain('type="submit"');
  const saved = render({
    id: 'account-monitor',
    name: 'demo',
    config: demoHistory().config,
    intervalMinutes: 60,
    nextRunAt: null,
    monitorModels: [demoModels[0].id],
  });
  expect(saved).toContain('codex · 1 个账号');
  expect(saved).toContain('移除 anthropic · Claude Sonnet 4.6');
  expect(saved).toContain('覆盖 2/4 个账号 · 每轮 6 次请求');
  expect(saved).toContain('已暂停');
  expect(saved).toContain('1 小时');
  expect(saved).toContain('思考强度');
});

test('without Codex, first setup requires an explicit provider and model', () => {
  const html = renderToStaticMarkup(
    <MonitorSettings
      accounts={demoAccounts}
      models={demoModels}
      running={false}
      ready
      locale="zh-Hans"
      onAction={async () => false}
    />,
  );
  expect(html).toContain('请选择供应商');
  expect(html).not.toContain('监测模型');
  expect(html).not.toContain(demoModels[0].name);
  expect(html).toContain('覆盖 0/3 个账号 · 每轮 0 次请求');
  expect(html).toMatch(/<button[^>]*class="primary-button"[^>]*type="button"[^>]*disabled/);
  expect(html).toContain('保存并开始首轮');
});

test('saved models remain visible and counted across providers before opening the picker', () => {
  const monitor: Preset = {
    id: 'account-monitor',
    name: 'demo',
    config: demoHistory().config,
    intervalMinutes: 60,
    nextRunAt: null,
    monitorModels: demoModels.slice(0, 2).map((m) => m.id),
  };
  const html = renderToStaticMarkup(
    <MonitorSettings
      accounts={demoAccounts}
      models={demoModels}
      monitor={monitor}
      running={false}
      ready
      locale="zh-Hans"
      onAction={async () => false}
    />,
  );
  expect(html).not.toContain('监测模型');
  expect(html).toContain('移除 anthropic · Claude Sonnet 4.6');
  expect(html).toContain('移除 openai · GPT-5.5');
  expect(html).toContain('覆盖 3/3 个账号 · 每轮 9 次请求');
});

import { readPolicy, nextRound, permittedTime, reserveRound } from '../src/monitor-policy';
import { seriesByAccount, distribution, Trend } from '../web/telemetry';
import type { Preset } from '../src/types';

test('activity windows roll over midnight and daily limits are per round', () => {
  const time = (d: number, h: number, m = 0) => +new Date(2026, 11, d, h, m);
  const p: Preset = {
    id: 'account-monitor',
    config: demoHistory().config,
    name: 'demo',
    nextRunAt: null,
    intervalMinutes: 60,
    policy: readPolicy({ dailyLimit: 1, start: '22:00', end: '06:00', jitter: 20 }),
  };
  expect(permittedTime(p, time(12, 6))).toBe(time(12, 22));
  expect(permittedTime(p, time(12, 1))).toBe(time(12, 1));
  expect(nextRound(p, time(12, 22), 0.5)).toBe(time(12, 23, 6));
  expect(reserveRound(p, time(12, 7)).usage).toBeUndefined();
  const claimed = reserveRound(p, time(12, 22));
  expect(claimed.nextRunAt).toBe(time(13, 0));
  expect(reserveRound(claimed, time(13, 0)).usage?.rounds).toBe(1);
  const day = { ...p, policy: readPolicy({ start: '08:30', end: '18:00' }) };
  expect(permittedTime(day, time(12, 18))).toBe(time(13, 8, 30));
  expect(permittedTime(day, time(12, 8, 30))).toBe(time(12, 8, 30));
  for (const policy of [{ dailyLimit: -1 }, { jitter: 51 }, { end: '13:66' }, { alerts: 'yes' }])
    expect(() => readPolicy(policy)).toThrow();
});

test('timeline isolates each provider, account and model and honors overrides', () => {
  const a = demoHistory(),
    b = demoHistory();
  b.createdAt = new Date(Date.parse(a.createdAt) + 60000).toISOString();
  b.results[0].id = 'newer';
  for (const job of [a, b]) addAccountVerdicts(job);
  b.results[0].verdict!.override = { status: 'degraded', updatedAt: b.createdAt };
  const index = seriesByAccount([a, b, { ...b, state: 'running' }]);
  expect(seriesByAccount([a, b], '').size).toBe(0);
  expect(seriesByAccount([a, b], 'openai').has(JSON.stringify(['anthropic', 'demo-a']))).toBe(
    false,
  );
  const points = index.get(JSON.stringify(['anthropic', 'demo-a']))!.get(demoModels[0].id)!;
  expect(points.map((p) => p.result.id)).toEqual(['newer', 'demo-0']);
  const html = renderToStaticMarkup(
    <Trend points={points} locale="zh-Hans" render={(p) => p.result.id} />,
  );
  expect(html).toContain('1 次疑似降智');
  expect(html).toContain('newer');
});

test('live sample histogram uses streamed numbers until the scoring text is ready', () => {
  const sample = {
    ...demoHistory().results[0].samples[0],
    text: '',
    raw_text: '1, 1, 2, 5, 10',
    expected_count: 4,
  };
  expect(distribution(sample).bins).toEqual([2, 1, 0, 0, 1]);
  expect(distribution({ ...sample, text: '3, 3' }).bins).toEqual([0, 0, 2]);
});
