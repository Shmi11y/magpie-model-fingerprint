import type { AccountVerdict, Job, MonitorStatus, TargetResult } from './types';
import { failureKinds } from './types';

export type Point = { job: Job; result: TargetResult; verdict: AccountVerdict };
const day = 86400000;
const modelId = (id: string) => id.trim().toLowerCase().split('/').at(-1);
export const MIN_BASELINE = 5;
export const DROP = 0.3;
export const needsReview = (status: string) =>
  [
    'missed',
    'degraded',
    'high',
    'volatile',
    'drift',
    'recovering',
    'failed',
    ...failureKinds,
  ].includes(status);
export const observed = (job: Job) => job.state === 'completed' || job.state === 'failed';

// Header values are intentionally never stored. Do not assume equal names mean equal settings.
export function profile({ job, result }: Point) {
  const c = job.config;
  return JSON.stringify([
    result.target.model,
    c.method ?? 'fingerprint',
    job.questionVersion,
    c.question,
    c.selectedTests,
    job.demo ?? false,
    c.method === 'smart' ? null : job.bank.builtAt,
    job.bank.sdk,
    result.api,
    c.effort,
    c.serviceTier,
    result.probeMethod ? false : c.strict,
    c.headerNames?.length ? job.id : null,
  ]);
}

export function seriesByAccount(jobs: Job[], provider?: string) {
  const groups = new Map<string, Map<string, Point[]>>();
  if (provider === '') return groups;
  for (const job of [...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    if (!observed(job)) continue;
    for (const result of job.results) {
      const { model, account } = result.target;
      if (!account || !result.verdict || result.state === 'cancelled') continue;
      const source = model.split('/')[0];
      if (provider && source !== provider) continue;
      const key = JSON.stringify([source, account]);
      const models = groups.get(key) ?? new Map<string, Point[]>();
      const points = models.get(model) ?? [];
      points.push({ job, result, verdict: result.verdict });
      models.set(model, points);
      groups.set(key, models);
    }
  }
  return groups;
}

function baseline(history: Point[]) {
  const values = history
    .flatMap((p) =>
      p.verdict.automatic === 'normal' && p.verdict.expected
        ? [p.verdict.expected.probability]
        : [],
    )
    .sort((a, b) => a - b);
  const n = values.length;
  return {
    n,
    median:
      n >= MIN_BASELINE
        ? (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2
        : undefined,
    min: values[0],
    max: values[n - 1],
  };
}

export function comparableHistory(now: Point, prior: Point[]) {
  const at = Date.parse(now.job.createdAt);
  const key = profile(now);
  return prior.filter(
    (p) =>
      !p.result.skip &&
      !p.verdict.override &&
      Date.parse(p.job.createdAt) >= at - 30 * day &&
      Date.parse(p.job.createdAt) <= at &&
      profile(p) === key &&
      p.result.target.account === now.result.target.account,
  );
}
// Input is newest first, for one account/model. Evaluate as of the selected observation.
export function summarize(points: Point[]) {
  const now = points[0];
  const at = Date.parse(now.job.createdAt);
  const comparable = comparableHistory(now, points.slice(1));
  const history =
    now.result.steps && ['degraded', 'normal'].includes(now.verdict.automatic)
      ? comparable.filter((p) => p.verdict.automatic !== 'failed' && !p.verdict.probe)
      : comparable;
  const week = baseline(history.filter((p) => Date.parse(p.job.createdAt) >= at - 7 * day));
  const month = baseline(history);
  const reference = week.median ?? month.median;
  const delta =
    reference === undefined || !now.verdict.expected
      ? undefined
      : reference - now.verdict.expected.probability;
  const v = now.verdict;
  const previous = history[0]?.verdict;
  const recent = [now, ...history];
  let streak = 0;
  for (const p of recent) {
    if (p.verdict.automatic !== 'degraded') break;
    streak++;
  }
  // An inconclusive result is neither recovery nor another confirmation.
  let open = false;
  let normals = 0;
  for (const p of [...history].reverse()) {
    const s = p.verdict.automatic;
    if (s === 'degraded') open = true;
    normals = s === 'normal' ? normals + 1 : 0;
    if (normals >= 2) open = false;
  }
  let status: MonitorStatus =
    v.automatic === 'failed'
      ? (v.failure ?? 'failed')
      : v.automatic === 'degraded'
        ? 'degraded'
        : (v.probe ?? v.automatic);
  let recovered = false;
  if (v.override) status = v.override.status;
  else if (v.automatic === 'normal' && open) {
    if (normals === 0) status = 'recovering';
    else recovered = true;
  } else if (v.automatic === 'degraded') {
    if (
      streak >= 2 &&
      v.best?.model &&
      modelId(v.best.model) !== modelId(now.result.target.model) &&
      previous?.best?.model &&
      modelId(previous.best.model) === modelId(v.best.model) &&
      (!now.result.steps ||
        recent
          .slice(0, 2)
          .every(
            (p) =>
              p.job.bank.builtAt === now.job.bank.builtAt &&
              p.result.steps?.some(
                (s) => s.method === 'fingerprint' && s.verdict?.automatic === 'degraded',
              ),
          ))
    )
      status = 'high';
    else if (!v.probe && (streak >= 2 || (open && previous?.automatic === 'normal')))
      status = 'volatile';
  } else if (
    v.automatic === 'pending' &&
    v.reason === 'uncertain' &&
    delta !== undefined &&
    delta + Number.EPSILON >= DROP
  )
    status = 'drift';
  const lastNormal = recent.find((p) => !p.verdict.override && p.verdict.automatic === 'normal')
    ?.job.createdAt;
  return {
    status,
    recovered,
    week,
    month,
    delta,
    streak,
    lastNormal,
    since: streak ? recent[streak - 1].job.createdAt : undefined,
    comparable: recent.length,
  };
}

export type Comparison = {
  model: string;
  total: number;
  deviations: number;
  common?: string;
  count: number;
  broad: boolean;
};
// Only compare simultaneous tests. A targeted retry set is biased by design.
export function comparisons(jobs: Job[]) {
  const groups = new Map<string, Map<string, Point>>();
  for (const job of jobs) {
    if (!observed(job) || job.targeted) continue;
    for (const result of job.results) {
      const { account } = result.target;
      const verdict = result.verdict;
      if (
        !account ||
        !verdict ||
        verdict.override ||
        verdict.probe ||
        result.state === 'cancelled' ||
        !['normal', 'degraded'].includes(verdict.automatic)
      )
        continue;
      const p = { job, result, verdict };
      const key = JSON.stringify([job.roundId ?? job.id, profile(p)]);
      const group = groups.get(key) ?? new Map<string, Point>();
      group.set(account, p);
      groups.set(key, group);
    }
  }
  const result = new Map<TargetResult, Comparison>();
  for (const group of groups.values()) {
    if (group.size < 2) continue;
    const points = [...group.values()];
    const others = points.filter((p) => p.verdict.automatic === 'degraded');
    const counts = new Map<string, { label: string; count: number }>();
    for (const p of others) {
      const name = p.verdict.best?.model;
      const norm = name ? modelId(name) : undefined;
      if (!name || !norm || norm === modelId(p.result.target.model)) continue;
      const entry = counts.get(norm);
      if (entry) entry.count++;
      else counts.set(norm, { label: name, count: 1 });
    }
    const top = [...counts.values()].sort((a, b) => b.count - a.count)[0];
    const common = top && top.count >= 2 ? top.label : undefined;
    const count = top?.count ?? 0;
    const summary = {
      model: points[0].result.target.model,
      total: group.size,
      deviations: others.length,
      common,
      count,
      broad: others.length >= 3 && others.length * 3 >= group.size * 2,
    };
    for (const p of points) result.set(p.result, summary);
  }
  return result;
}
