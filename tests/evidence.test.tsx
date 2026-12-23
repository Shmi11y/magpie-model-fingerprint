import { test, expect } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { demoHistory, demoAnalysis } from '../src/demo';
import { changesFor } from '../src/account-monitor';
import { comparisons, seriesByAccount, summarize } from '../src/evidence';
import { addAccountVerdicts } from '../src/verdict';
import { AlertCenter } from '../web/telemetry';
import { EvidencePanel, pct } from '../web/monitor-evidence';
import type { Job, VerdictStatus } from '../src/types';

const t = Date.UTC(2026, 11, 13);
test('very small probabilities stay distinct from certainty', () => {
  expect([0, 1e-8, 0.75, 0.99999, 1].map(pct)).toEqual(['0%', '<1%', '75%', '>99%', '100%']);
});
function sample(days: number, status: VerdictStatus, probability?: number) {
  const job = demoHistory();
  job.id = 'observation-' + days;
  job.createdAt = new Date(t - days * 86400000).toISOString();
  const r = job.results[0];
  r.id = job.id + '-a';
  job.results = [r];
  r.analysis = demoAnalysis(r.target.model, status !== 'normal');
  if (status === 'failed') r.state = 'failed';
  if (probability !== undefined) {
    const candidates = r.analysis.results;
    const expected = candidates.find((c) => c.model === r.target.model.split('/')[1])!;
    expected.probability = probability;
    if (status === 'pending') candidates[0].probability = 1 - probability;
  }
  addAccountVerdicts(job);
  expect(r.verdict?.automatic).toBe(status);
  return job;
}
function series(jobs: Job[]) {
  return [...[...seriesByAccount(jobs).values()][0].values()][0];
}
test('comparable rounds strengthen only the same alternative; switching, failure and recovery remain distinct', () => {
  const a = sample(5, 'degraded'),
    b = sample(4, 'degraded'),
    c = sample(3, 'normal'),
    d = sample(2, 'degraded'),
    e = sample(1, 'normal'),
    f = sample(0, 'normal');
  expect(summarize(series([a])).status).toBe('degraded');
  expect(summarize(series([a, b]))).toMatchObject({ status: 'high', streak: 2 });
  expect(changesFor(d, [b, a])).toEqual([]);
  expect(summarize(series([a, b, c])).status).toBe('recovering');
  expect(summarize(series([c, b, a, d])).status).toBe('volatile');
  expect(summarize(series([a, b, c, d, e, f]))).toMatchObject({
    status: 'normal',
    recovered: true,
  });
  expect(changesFor(f, [a, b, c, d, e])).toMatchObject([{ from: 'recovering', to: 'normal' }]);
  const fail = sample(0.5, 'failed');
  expect(summarize(series([d, e, fail, f])).status).toBe('recovering');
  b.results[0].verdict!.best!.model = 'other';
  expect(summarize(series([a, b])).status).toBe('volatile');
  const targetModel = a.results[0].target.model.split('/').at(-1)!;
  const selfA = sample(5, 'degraded');
  const selfB = sample(4, 'degraded');
  selfA.results[0].verdict!.best!.model = targetModel;
  selfB.results[0].verdict!.best!.model = targetModel;
  expect(summarize(series([selfA, selfB])).status).toBe('volatile');
  const normA = sample(5, 'degraded');
  const normB = sample(4, 'degraded');
  normA.results[0].verdict!.best!.model = 'provider/OTHER';
  normB.results[0].verdict!.best!.model = 'other';
  expect(summarize(series([normA, normB])).status).toBe('high');
  b.results[0].verdict!.override = { status: 'normal', updatedAt: b.createdAt };
  expect(summarize(series([a, b])).status).toBe('normal');
});

test('seven day median takes priority, requires five normal samples and excludes current observation', () => {
  const current = sample(0, 'pending', 0.12);
  const runs = [1, 2, 3, 4, 5].map((d, i) => sample(d, 'normal', [0.97, 0.91, 0.96, 0.9, 0.76][i]));
  const extra = [8, 9, 10, 11, 12, 13].map((d) => sample(d, 'normal', 0.79));
  expect(summarize(series([current, ...runs.slice(1)])).status).toBe('pending');
  const all = series([current, ...runs, ...extra]);
  expect(summarize(all)).toMatchObject({
    week: { n: 5, median: 0.91 },
    month: { n: 11, median: 0.79 },
    status: 'drift',
  });
  expect(changesFor(current, runs)[0]).toMatchObject({ from: 'normal', to: 'drift' });
  expect(summarize(series([current, ...extra])).status).toBe('drift');
  expect(summarize(series([current, ...extra.slice(0, 4), sample(31, 'normal')])).status).toBe(
    'pending',
  );
  const markup = renderToStaticMarkup(<EvidencePanel points={all} locale="zh-Hans" />);
  expect(markup).toContain('91%');
  expect(markup).toContain('79 个百分点');
});

test('no mixing references, effort, account, tier, unknown header values, strictness or protocol', () => {
  const latest = sample(0, 'degraded');
  const old = Array.from({ length: 8 }, (_, i) => sample(i + 1, 'degraded'));
  old[0].bank.builtAt = 'older';
  old[1].config.effort = 'high';
  old[2].results[0].target.account = 'unrelated';
  old[3].config.serviceTier = 'fast';
  old[4].config.headerNames = ['User-Agent'];
  old[5].config.strict = true;
  old[6].results[0].api = 'responses';
  old[7].state = 'interrupted';
  expect(summarize(series([latest, ...old]))).toMatchObject({ status: 'degraded', comparable: 1 });
  expect(changesFor(latest, old)[0]).toMatchObject({ to: 'degraded', from: undefined });
});

test('same round comparisons merge schedule batches and skip failed, overridden and targeted observations', () => {
  const jobs = Array.from({ length: 6 }, (_, i) => {
    const j = sample(i, i < 4 ? 'degraded' : i === 4 ? 'normal' : 'failed');
    j.roundId = 'one';
    j.results[0].target.account = 'acct-' + i;
    j.results[0].target.accountName = 'sample ' + i;
    return j;
  });
  const first = jobs[0].results[0];
  const check = () => comparisons(jobs).get(first);
  expect(check()).toMatchObject({ broad: true, total: 5, deviations: 4, count: 4 });
  jobs[3].targeted = true;
  expect(check()).toMatchObject({ broad: true, total: 4, deviations: 3 });
  jobs[2].results[0].verdict!.override = { status: 'normal', updatedAt: jobs[2].createdAt };
  expect(check()).toMatchObject({ broad: false, total: 3, deviations: 2 });
  jobs[1].roundId = 'two';
  expect(check()).toMatchObject({ total: 2, deviations: 1 });
  jobs[4].config.effort = 'high';
  expect(check()).toBeUndefined();

  const selfJobs = [0, 1, 2].map((i) => {
    const j = sample(i, 'degraded');
    j.roundId = 'legacy-self';
    j.results[0].target.account = 'self-' + i;
    j.results[0].verdict!.best!.model = j.results[0].target.model.split('/').at(-1)!;
    return j;
  });
  expect(comparisons(selfJobs).get(selfJobs[0].results[0])).toMatchObject({
    broad: true,
    common: undefined,
    count: 0,
  });
});

test('a broad shift yields a single explanation instead of a list of account alerts', () => {
  const j = sample(0, 'degraded');
  j.results = [0, 1, 2, 3].map((i) => ({
    ...j.results[0],
    id: 'r' + i,
    target: { ...j.results[0].target, account: 'a' + i, accountName: 'sample ' + i },
  }));
  j.alert = 'unread';
  j.changes = changesFor(j, []);
  j.roundId = 'shared-round';
  const other = { ...j, id: 'batch2', results: j.results.slice(2) };
  j.results = j.results.slice(0, 2);
  const html = renderToStaticMarkup(
    <AlertCenter jobs={[j, other]} locale="zh-Hans" onRead={async () => {}} />,
  );
  expect(html.match(/4\/4/g)).toHaveLength(1);
  expect(html).toContain('状态变化 · 未读 1');
  expect(html.match(/标为已读/g)).toHaveLength(1);
  expect(html).toContain('claude-haiku-4.5');
  expect(html).not.toContain('sample 0');
});

test('a baseline drop is advisory, respects its threshold and does not repeat on every round', () => {
  const normals = [2, 3, 4, 5, 6].map((d) => sample(d, 'normal', 0.78));
  const borderline = sample(1, 'pending', 0.48);
  expect(summarize(series([borderline, ...normals])).status).toBe('drift');
  expect(summarize(series([sample(1, 'pending', 0.481), ...normals])).status).toBe('pending');
  expect(changesFor(sample(0, 'pending', 0.16), [borderline, ...normals])).toEqual([]);
  expect(borderline.results[0].verdict!.automatic).toBe('pending');
  normals[0].results[0].verdict!.override = { status: 'degraded', updatedAt: normals[0].createdAt };
  expect(summarize(series([borderline, ...normals])).status).toBe('pending');
});
