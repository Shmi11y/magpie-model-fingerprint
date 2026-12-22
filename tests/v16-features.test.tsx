import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { preservePrefixRemark, setCodexCustomRemark } from '../src/aliases';
import { demoAccounts, demoHistory, demoModels } from '../src/demo';
import { readPolicy } from '../src/monitor-policy';
import {
  buildChangeNotification,
  filterWebhookChanges,
  isQuietWindow,
  type StatusChange,
} from '../src/notify';
import { startServer } from '../src/server';
import type { Account } from '../src/types';
import { addAccountVerdicts } from '../src/verdict';
import {
  AccountVerdicts,
  buildSummaryCsv,
  buildSummaryMarkdown,
} from '../web/account-verdict';
import { AlertCenter } from '../web/telemetry';

test('preservePrefixRemark and setCodexCustomRemark keep colored-dot prefix intact', async () => {
  expect(preservePrefixRemark('🟠降智', '主力')).toBe('🟠降智 · 主力');
  expect(preservePrefixRemark('🔴限流降智 · 旧备注', '备用号')).toBe('🔴限流降智 · 备用号');
  expect(preservePrefixRemark('降智 · 旧备注', '')).toBe('🟠降智');
  expect(preservePrefixRemark('原备注', '新备注')).toBe('新备注');
  expect(preservePrefixRemark('', '')).toBe('');

  let stored = '🟠降智 · 旧';
  const accounts: Account[] = [
    { id: 'alice@example.com · Team', name: stored, provider: 'codex' },
  ];
  const cmd = async (_id: string, value?: string) => {
    if (value !== undefined) stored = value;
    return stored;
  };
  const res = await setCodexCustomRemark('alice@example.com · Team', '主力A', accounts, cmd);
  expect(res).toEqual({ ok: true, alias: '🟠降智 · 主力A' });
  expect(accounts[0].name).toBe('🟠降智 · 主力A');

  const cleared = await setCodexCustomRemark('alice@example.com · Team', '', accounts, cmd);
  expect(cleared).toEqual({ ok: true, alias: '🟠降智' });

  const bad = await setCodexCustomRemark('alice@example.com · Team', '-flag', accounts, cmd);
  expect(bad.ok).toBe(false);
});

test('webhook degrade-only filtering, quiet hours (including overnight), and policy validation', () => {
  const p = readPolicy({
    webhookUrl: 'https://ntfy.sh/test',
    webhookOnlyDegrade: true,
    webhookQuietStart: '23:00',
    webhookQuietEnd: '08:00',
  });
  expect(p.webhookOnlyDegrade).toBe(true);
  expect(p.webhookQuietStart).toBe('23:00');
  expect(p.webhookQuietEnd).toBe('08:00');
  expect(() => readPolicy({ webhookQuietStart: '25:00' })).toThrow();

  const at2330 = new Date(2026, 11, 16, 23, 30, 0);
  const at0200 = new Date(2026, 11, 16, 2, 0, 0);
  const at1200 = new Date(2026, 11, 16, 12, 0, 0);
  expect(isQuietWindow('23:00', '08:00', at2330)).toBe(true);
  expect(isQuietWindow('23:00', '08:00', at0200)).toBe(true);
  expect(isQuietWindow('23:00', '08:00', at1200)).toBe(false);
  expect(isQuietWindow('12:00', '13:00', at1200)).toBe(true);
  expect(isQuietWindow('', '08:00', at0200)).toBe(false);
  expect(isQuietWindow('08:00', '08:00', at0200)).toBe(false);

  const changes: StatusChange[] = [
    { resultId: 'r1', from: 'degraded', to: 'normal' },
    { resultId: 'r2', from: 'degraded', to: 'passed' },
    { resultId: 'r3', from: 'normal', to: 'degraded' },
    { resultId: 'r4', from: 'normal', to: 'rate' },
  ];
  expect(filterWebhookChanges(changes, false)).toHaveLength(4);
  expect(filterWebhookChanges(changes, true).map((c) => c.resultId)).toEqual(['r3', 'r4']);

  const job = demoHistory();
  addAccountVerdicts(job);
  const filtered = [{ resultId: job.results[0].id, from: 'normal' as const, to: 'degraded' as const }];
  const msg = buildChangeNotification(job, filtered);
  expect(msg.title).toContain('1 个账号状态变化');
  expect(msg.changes).toHaveLength(1);
});

test('AlertCenter renders clickable account jump buttons when onSelect is provided', () => {
  const job = demoHistory();
  addAccountVerdicts(job);
  job.alert = 'unread';
  job.results[0].target.account = 'bob@example.com';
  job.results[0].target.accountName = '🔴限流降智';
  job.changes = [{ resultId: job.results[0].id, to: 'rate' }];

  const html = renderToStaticMarkup(
    <AlertCenter
      jobs={[job]}
      locale="zh-Hans"
      onRead={async () => {}}
      onSelect={() => {}}
    />,
  );
  expect(html).toContain('alert-event-btn');
  expect(html).toContain('bob@example.com');
  expect(html).not.toContain('<strong>🔴限流降智</strong>');
});

test('Overview renders fine-grained badge filter chips, batch toggle, and summary export formats', () => {
  const job = demoHistory();
  addAccountVerdicts(job);
  const accounts: Account[] = [
    { ...demoAccounts[0], badge: 'degraded' },
    { ...demoAccounts[1], badge: 'limited' },
    { ...demoAccounts[2], badge: 'normal' },
  ];
  const html = renderToStaticMarkup(
    <AccountVerdicts
      provider={accounts[0].provider}
      onProviderChange={() => {}}
      jobs={[job]}
      accounts={accounts}
      availableModels={demoModels}
      monitoredModels={[]}
      locale="zh-Hans"
      onChange={async () => {}}
      renderDetails={() => null}
    />,
  );
  expect(html).toContain('批量操作');
  expect(html).toContain('复制汇总');
  expect(html).toContain('CSV');
  expect(html).toContain('限流降智');

  const sample = [
    {
      account: 'alice@example.com | Team',
      badge: '正常',
      status: '测试通过',
      m5h: '100%',
      m7d: '84%',
      rate7d: '92%',
      load: '0/5',
      testedAt: '12/16 12:00',
    },
  ];
  const md = buildSummaryMarkdown(sample, 'zh-Hans');
  expect(md).toContain('alice@example.com \\| Team');
  expect(md).toContain('| 账号 | 标记 | 状态 | 5h | 7d | 7天正常率 | 过载 | 最新检测 |');

  const csv = buildSummaryCsv(sample, 'zh-Hans');
  expect(csv.startsWith('\uFEFF')).toBe(true);
  expect(csv).toContain('"alice@example.com | Team","正常","测试通过","100%","84%","92%","0/5","12/16 12:00"');
});

test('POST /api/monitor/exclude supports batch keys array', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-batch-ex-'));
  const uiDir = join(dir, 'ui');
  await mkdir(uiDir);
  await writeFile(join(uiDir, 'index.html'), '<head></head>');
  const app = await startServer({ demo: true, dataDir: dir, uiDir, port: 0 });
  try {
    const origin = `http://127.0.0.1:${app.port}`;
    const page = await (await fetch(origin)).text();
    const { token } = JSON.parse(page.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]);
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

    const saveRes = await fetch(`${origin}/api/monitor`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'save',
        models: [demoModels[0].id],
        intervalMinutes: 60,
        policy: { alerts: true, start: '00:00', end: '00:00', dailyLimit: 0, jitter: 0 },
      }),
    });
    expect(saveRes.ok).toBe(true);
    // Pause the monitor immediately and wait for any in-flight demo round to settle
    await fetch(`${origin}/api/monitor`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'pause' }),
    });
    for (let i = 0; i < 160; i++) {
      const b = (await (await fetch(`${origin}/api/bootstrap`, { headers })).json()) as {
        monitorRunning: boolean;
      };
      if (!b.monitorRunning) break;
      await Bun.sleep(25);
    }

    const exRes = await fetch(`${origin}/api/monitor/exclude`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ keys: ['codex:a', 'codex:b'], excluded: true }),
    });
    expect(exRes.status).toBe(200);
    const updated = (await exRes.json()) as { policy?: { excluded?: string[] } };
    expect(updated.policy?.excluded).toContain('codex:a');
    expect(updated.policy?.excluded).toContain('codex:b');

    const incRes = await fetch(`${origin}/api/monitor/exclude`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ keys: ['codex:a'], excluded: false }),
    });
    expect(incRes.status).toBe(200);
    const updated2 = (await incRes.json()) as { policy?: { excluded?: string[] } };
    expect(updated2.policy?.excluded).not.toContain('codex:a');
    expect(updated2.policy?.excluded).toContain('codex:b');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
