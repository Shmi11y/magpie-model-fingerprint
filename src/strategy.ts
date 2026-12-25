import { seriesByAccount, comparableHistory, summarize } from './evidence';
import { createJob } from './detector';
import { addAccountVerdicts } from './verdict';
import {
  type Job,
  type TargetResult,
  type SingleMethod,
  type Model,
  type AccountVerdict,
  type Step,
  type Account,
  requestsPerTarget,
} from './types';
import type { RequestBudget } from './budget';
import type { Detector } from '../vendor/lmfpd-sdk/index.js';

export function combined(r: TargetResult, smart: boolean): AccountVerdict {
  const steps = r.steps ?? [];
  const quick = steps.find((s) => s.method === 'ciallo')?.verdict?.probe;
  const fp = steps.find((s) => s.method === 'fingerprint')?.verdict;
  const scored = steps.filter((s) => s.grade);
  const bad = scored.filter(
    (s) => s.grade!.answer === 'fail' || s.grade!.answer === 'partial',
  ).length;
  const missed = scored.some((s) => s.grade!.score < 100);
  const evidence = fp?.expected ? { expected: fp.expected, best: fp.best } : {};
  if (r.state === 'cancelled') return { automatic: 'pending', reason: 'cancelled' };
  if (!steps.length && r.skip) return { automatic: 'pending', reason: 'skipped' };
  const failure = steps.find((s) => s.verdict?.automatic === 'failed')?.verdict;
  if (failure) return failure;
  if (r.strategy === 'quick') {
    if (r.skip) return { automatic: 'pending', reason: 'skipped' };
    if (
      steps.some((s) => s.verdict?.probe === 'missed' || s.verdict?.automatic === 'degraded')
    )
      return { automatic: 'degraded', reason: 'probe', probe: 'missed' };
    if (steps.length > 0 && steps.every((s) => s.verdict?.probe === 'passed'))
      return { automatic: 'normal', reason: 'probe', probe: 'passed' };
    return { automatic: 'pending', reason: 'combined' };
  }
  if (fp?.sampleLeaders && (fp.automatic === 'degraded' || fp.automatic === 'normal')) return {...fp};
  if (r.skip) return { automatic: 'pending', reason: 'combined', ...evidence };
  if (!smart && steps.length === 1 && steps[0].verdict) return steps[0].verdict;
  // Two distinct wrong answers are required. A style-only miss is weak evidence.
  const automatic =
    bad >= 2 && fp?.automatic !== 'normal'
      ? 'degraded'
      : missed ||
          quick === 'missed' ||
          fp?.automatic === 'degraded' ||
          (fp && fp.automatic !== 'normal')
        ? 'pending'
        : scored.length || fp?.automatic === 'normal'
          ? 'normal'
          : 'pending';
  if (!scored.length && !fp && quick === 'passed')
    return { automatic: 'pending', reason: 'combined', probe: 'passed' };
  if (!scored.length && !fp && !quick)
    return {
      automatic: 'pending',
      reason: 'combined',
      probe: steps.some((s) => s.verdict?.probe === 'missed')
        ? 'missed'
        : steps.some((s) => s.verdict?.probe === 'passed') &&
            !steps.some((s) => s.verdict?.probe === 'visual')
          ? 'passed'
          : 'visual',
    };
  return { automatic, reason: 'combined', ...evidence };
}

const checks: SingleMethod[] = [
  'carwash',
  'ice',
  'liars',
  'format',
  'math',
  'trace',
  'candy',
  'zebra',
];
export function pickTwo(random = Math.random) {
  const pool = [...checks];
  return [
    pool.splice(Math.floor(random() * pool.length), 1)[0],
    pool[Math.floor(random() * pool.length)],
  ];
}
// A round has one random UUID, shared by all its batches. Its first two
// random words select the same questions even if earlier batches were recycled.
export function roundChecks(roundId?: string, random = Math.random) {
  if (!roundId || !/^[a-f\d]{8}-/i.test(roundId)) return pickTwo(random);
  let offset = 0;
  return pickTwo(() => {
    const word = roundId.slice(offset, offset + 4);
    offset += 4;
    return parseInt(word, 16) / 65536;
  });
}
export async function executeStrategy(
  job: Job,
  ctx: {
    history?: Job[];
    models: Model[];
    accounts: Account[];
    budget: RequestBudget;
    signal: AbortSignal;
    run: (part: Job, engine?: Detector) => Promise<void>;
    bank: () => Promise<Detector | undefined>;
    update: () => Promise<void>;
    random?: () => number;
  },
) {
  const { config } = job,
    smart = config.method === 'smart',
    quickMode = config.method === 'quick',
    multi = smart || quickMode || config.method === 'combo';
  const random = ctx.random ?? Math.random;
  job.state = 'running';
  const alive = (r: TargetResult) =>
    !r.skip && r.state !== 'failed' && r.state !== 'cancelled' && !ctx.signal.aborted;
  let engine: Detector | undefined;
  async function stage(method: SingleMethod, parents: TargetResult[]) {
    const targets = parents.filter(alive);
    if (!targets.length) return;
    const part = multi
      ? createJob(
          { ...config, method, targets: targets.map((r) => r.target), account: undefined },
          ctx.models,
          '',
          ctx.accounts,
        )
      : { ...job, results: targets };
    part.preset = job.preset;
    part.demo = job.demo;

    const pairs = targets.map((parent, i) => ({ parent, item: part.results[i] }));
    const accepted: typeof pairs = [];
    const started = Date.now();
    for (const pair of pairs) {
      if (ctx.signal.aborted) break;
      const { parent, item } = pair;
      const skip = await ctx.budget.reserve(
        item,
        requestsPerTarget(method),
        config.accountLimit ?? 0,
      );
      if (skip) {
        parent.skip = skip;
        parent.retryAt = item.retryAt;
        if (!multi) {
          parent.samples = [];
          parent.provenance = [];
        }
        if (parent.state === 'queued' || parent.state === 'running') {
          parent.state = 'completed';
        }
        continue;
      }
      accepted.push(pair);
      if (multi) parent.state = 'running';
    }
    if (!accepted.length) return;
    part.results = accepted.map((p) => p.item);
    let executed = false;
    try {
      if (method === 'fingerprint' && !job.demo) {
        engine ??= await ctx.bank();
        if (!engine) {
          for (const { parent } of accepted) parent.skip = 'bank';
          return;
        }
        job.bank.builtAt = engine.builtAt;
      }
      if (ctx.signal.aborted) return;
      if (multi) job.challenges.push(...part.challenges);
      await ctx.update();
      executed = true;
      await ctx.run(part, engine);
      addAccountVerdicts(part);
    } finally {
      for (const { parent, item } of accepted) {
        await ctx.budget.finish(item, started);
        if (!multi || !executed) continue;
        const step: Step = {
          method,
          start: parent.samples.length,
          count: item.samples.length,
          state: item.state,
          grade: item.grade,
          verdict: item.verdict,
          ...(item.visionCode ? { visionCode: item.visionCode } : {}),
          error: item.error ?? undefined,
        };
        parent.steps!.push(step);
        parent.samples.push(...item.samples);
        parent.provenance.push(...item.provenance);
        if (item.visionCode) parent.visionCode = item.visionCode;
        if (item.sampleLeaders) parent.sampleLeaders = item.sampleLeaders;
        if (item.analysis) parent.analysis = item.analysis;
        if (item.state !== 'completed') {
          parent.state = item.state;
          parent.error = item.error;
          if (item.state === 'failed') parent.service = item.verdict?.failure ?? 'error';
        }
      }
    }
    await ctx.update();
  }
  if (smart) {
    await stage('ciallo', job.results);
    const previous = seriesByAccount(ctx.history ?? []);
    const flagged = new Set(
      job.results.filter((r) =>
        ctx.accounts.some(
          (a) =>
            a.id === r.target.account &&
            a.provider === r.target.model.split('/')[0] &&
            (a.badge === 'limited' || a.badge === 'degraded'),
        ),
      ),
    );
    const review = job.results.filter((r) => {
      if (!alive(r)) return false;
      if (flagged.has(r)) {
        r.recheck = true;
        return false;
      }
      if (r.steps?.[0]?.verdict?.probe === 'missed') return true;
      const prior =
        previous
          .get(JSON.stringify([r.target.model.split('/')[0], r.target.account]))
          ?.get(r.target.model) ?? [];
      const matching = comparableHistory(
        { job, result: r, verdict: r.steps![0].verdict! },
        prior,
      ).filter((p) => p.verdict.automatic !== 'failed' && !p.verdict.probe);
      if (
        matching.length &&
        ['degraded', 'high', 'recovering', 'volatile', 'pending'].includes(
          summarize(matching).status,
        )
      ) {
        r.recheck = true;
        return true;
      }
      r.audit = random() * 100 < (config.auditPercent ?? 10);
      return r.audit;
    });
    for (const id of roundChecks(job.roundId, random)) await stage(id, review);
    await stage(
      'fingerprint',
      job.results.filter(
        (r) => flagged.has(r) || r.steps?.some((s) => s.grade && s.grade.score < 100),
      ),
    );
  } else if (quickMode) {
    await stage('ciallo', job.results);
    await stage('dingdong', job.results);
  } else if (multi) {
    for (const id of config.selectedTests!) await stage(id, job.results);
  } else await stage((config.method ?? 'fingerprint') as SingleMethod, job.results);
  for (const r of job.results) {
    if (ctx.signal.aborted && ['queued', 'running'].includes(r.state)) r.state = 'cancelled';
    else if ((multi || r.skip) && !['failed', 'cancelled'].includes(r.state)) r.state = 'completed';
    if (multi) {
      r.verdict = combined(r, smart);
      if (r.sampleLeaders) r.verdict.sampleLeaders = r.sampleLeaders;
    }
  }
  return ctx.signal.aborted || job.results.some((r) => r.state === 'cancelled')
    ? 'cancelled'
    : job.results.some((r) => r.state === 'failed')
      ? 'failed'
      : 'completed';
}
