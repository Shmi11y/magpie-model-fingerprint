import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_PORT, migrateLegacyDataDir, options } from '../src/config';
import { demoAccounts, demoHistory, demoModels } from '../src/demo';
import { createJob, runJob } from '../src/detector';
import { poolStabilityReport } from '../src/health';
import { readPolicy } from '../src/monitor-policy';
import { defaultSettings, readSettings } from '../src/run-settings';
import { serviceIdentity } from '../src/service-identity';
import type { Account, Job } from '../src/types';
import { addAccountVerdicts } from '../src/verdict';
import { AccountVerdicts } from '../web/account-verdict';
import { MonitorSettings } from '../web/monitor-settings';

test('readPolicy validates quotaRecheck flag with backward-compatible false default', () => {
  expect(readPolicy({}).quotaRecheck).toBe(false);
  expect(readPolicy({ quotaRecheck: true }).quotaRecheck).toBe(true);
  expect(() => readPolicy({ quotaRecheck: 'yes' })).toThrow();
});

test('poolStabilityReport ranks accounts by healthy rate and identifies 24h peak degradation hour', () => {
  const now = new Date(2026, 11, 17, 14, 0, 0).getTime();
  const makeJob = (id: string, hourOffsetMs: number, statuses: Record<string, 'normal' | 'degraded' | 'failed'>): Job => {
    const job = demoHistory();
    job.id = id;
    job.demo = false;
    job.createdAt = new Date(now - hourOffsetMs).toISOString();
    job.results = Object.entries(statuses).map(([acc, st], idx) => ({
      ...structuredClone(job.results[0]),
      id: `${id}-r${idx}`,
      target: { model: 'codex/gpt-6.3-astra', account: acc, accountName: acc },
      state: st === 'failed' ? 'failed' : 'completed',
      verdict: { automatic: st, reason: st === 'normal' ? 'match' : 'different' },
    }));
    return job;
  };

  // Place degraded events at local hour 21 (17 hours before 14:00 -> 21:00 previous day)
  const at21 = new Date(2026, 11, 16, 21, 15, 0).getTime();
  const j1 = makeJob('j1', now - at21, { 'a@x.com': 'normal', 'b@x.com': 'degraded' });
  const j2 = makeJob('j2', now - (at21 + 60_000), { 'a@x.com': 'normal', 'b@x.com': 'failed' });
  const old = makeJob('old', 20 * 86400_000, { 'a@x.com': 'degraded' });

  const accs: Account[] = [
    { id: 'a@x.com', name: 'a@x.com', provider: 'codex' },
    { id: 'b@x.com', name: '🟠降智', provider: 'codex' },
  ];

  const r7 = poolStabilityReport([j1, j2, old], accs, 'codex', 7, now);
  expect(r7.ranking.map((x) => [x.id, x.rate])).toEqual([
    ['a@x.com', 100],
    ['b@x.com', 0],
  ]);
  expect(r7.peakHour).toBe(21);
  expect(r7.peakCount).toBe(2);
  expect(r7.totalIssues).toBe(2);

  // 30-day window includes the older degraded run for a@x.com (2/3 = 67%).
  const r30 = poolStabilityReport([j1, j2, old], accs, 'codex', 30, now);
  expect(r30.ranking[0]).toMatchObject({ id: 'a@x.com', healthy: 2, total: 3, rate: 67 });
});

test('Overview renders clean account cards and MonitorSettings shows quotaRecheck', () => {
  const job = demoHistory();
  addAccountVerdicts(job);
  const html = renderToStaticMarkup(
    <AccountVerdicts
      provider={demoAccounts[0].provider}
      onProviderChange={() => {}}
      jobs={[job]}
      accounts={demoAccounts}
      availableModels={demoModels}
      monitoredModels={[]}
      locale="zh-Hans"
      onChange={async () => {}}
      renderDetails={() => null}
    />,
  );
  expect(html).not.toContain('card-quick-ops');

  const msHtml = renderToStaticMarkup(
    <MonitorSettings
      accounts={demoAccounts}
      models={demoModels}
      running={false}
      ready
      locale="zh-Hans"
      onAction={async () => true}
    />,
  );
  expect(msHtml).toContain('额度恢复或隔离到期后自动补测一次');
});

test('safe anti-risk defaults use 1x1 serial execution and jittered inter-account pacing', async () => {
  expect(defaultSettings.targetParallel).toBe(1);
  expect(defaultSettings.sampleParallel).toBe(1);
  expect(defaultSettings.paceSeconds).toBe(3);
  expect(readSettings({ ...defaultSettings, paceSeconds: 5 }).paceSeconds).toBe(5);
  expect(() => readSettings({ ...defaultSettings, paceSeconds: -1 })).toThrow();
  expect(() => readSettings({ ...defaultSettings, paceSeconds: 61 })).toThrow();

  const sleeps: number[] = [];
  const job = createJob(
    {
      ...defaultSettings,
      method: 'ciallo',
      paceSeconds: 4,
      targets: [
        { model: demoModels[0].id, account: 'a1' },
        { model: demoModels[0].id, account: 'a2' },
        { model: demoModels[0].id, account: 'a3' },
      ],
    },
    demoModels,
    'test',
    demoAccounts,
  );
  await runJob(job, {
    signal: new AbortController().signal,
    sampleEndpoint: () => ({ baseUrl: 'https://test.invalid', apiKey: 'test' }),
    onUpdate: () => {},
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    sample: async () => ({
      state: 'complete',
      text: 'Ciallo～(∠・ω< )⌒☆',
      raw_text: 'Ciallo～(∠・ω< )⌒☆',
      count: 1,
      expected_count: 1,
      first_byte_ms: 1,
      response_model: 'm',
      response_id: 'r',
      error: null,
    }),
  });
  // For 3 targets with targetParallel=1, pauses occur before target #2 and #3 (2 pauses, 60%-140% of 4000ms).
  expect(sleeps).toHaveLength(2);
  for (const ms of sleeps) {
    expect(ms).toBeGreaterThanOrEqual(2400);
    expect(ms).toBeLessThanOrEqual(5600);
  }
  expect(job.pacingUntil).toBeUndefined();
});

test('Overview renders clean toolbar controls and one-click defaultModel test button', () => {
  const html = renderToStaticMarkup(
    <AccountVerdicts
      provider={demoAccounts[0].provider}
      defaultModel={demoModels[0].id}
      onProviderChange={() => {}}
      onTest={() => {}}
      jobs={[]}
      accounts={demoAccounts}
      availableModels={demoModels}
      monitoredModels={[]}
      locale="zh-Hans"
      onChange={async () => {}}
      renderDetails={() => null}
    />,
  );
  expect(html).toContain('批量操作');
  expect(html).toContain('排序：异常优先');
  expect(html).toContain(demoModels[0].id);
});

test('coexistence isolation uses port 4389, isolated model-fingerprint dataDir, distinct app identity, and one-time legacy migration', async () => {
  const opt = options({});
  expect(DEFAULT_PORT).toBe(4389);
  expect(opt.port).toBe(4389);
  expect(opt.dataDir.endsWith('model-fingerprint')).toBe(true);
  expect(serviceIdentity({ dataDir: tmpdir() }).app).toBe('magpie-model-fingerprint');

  const root = await mkdtemp(join(tmpdir(), 'fp-migrate-'));
  try {
    const legacy = join(root, 'fingerprint');
    const target = join(root, 'model-fingerprint');
    await mkdir(join(legacy, 'jobs'), { recursive: true });
    await writeFile(join(legacy, 'account-badges.json'), '[["k",{"badge":"normal"}]]', 'utf8');
    await writeFile(join(legacy, 'jobs', 'j1.json'), '{"id":"j1"}', 'utf8');

    expect(await migrateLegacyDataDir(target, legacy)).toBe(true);
    expect(await readFile(join(target, 'account-badges.json'), 'utf8')).toBe(
      '[["k",{"badge":"normal"}]]',
    );
    expect(await readFile(join(target, 'jobs', 'j1.json'), 'utf8')).toBe('{"id":"j1"}');
    // Original legacy dir remains untouched for side-by-side coexistence.
    expect(await readFile(join(legacy, 'account-badges.json'), 'utf8')).toBe(
      '[["k",{"badge":"normal"}]]',
    );
    // Second run is a no-op because target already exists.
    await writeFile(join(target, 'account-badges.json'), '[]', 'utf8');
    expect(await migrateLegacyDataDir(target, legacy)).toBe(false);
    expect(await readFile(join(target, 'account-badges.json'), 'utf8')).toBe('[]');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
