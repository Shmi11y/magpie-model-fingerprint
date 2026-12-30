import type {
  Account,
  Model,
  Target,
  Job,
  TargetResult,
  VerdictStatus,
  ProbeOutcome,
} from './types';
import { seriesByAccount, summarize, needsReview, comparableHistory } from './evidence';
import { ACCOUNT_MONITOR_ID, failureKinds } from './types';

export const accountKey = (a: Account) => JSON.stringify([a.provider, a.id]);
export const pairKey = (t: Target) => JSON.stringify([t.model, t.account ?? null]);
export const issue = (s?: VerdictStatus | ProbeOutcome) =>
  s === 'degraded' || s === 'failed' || s === 'missed';

export function latestChecks(history: Job[]) {
  const latest = new Map<string, TargetResult>();
  for (const job of history) {
    if (['running', 'queued', 'cancelled', 'interrupted'].includes(job.state)) continue;
    const isMonitor = job.preset?.id === ACCOUNT_MONITOR_ID;
    for (const r of job.results) {
      if (r.skip || (!r.target.account && !isMonitor) || !r.verdict || r.state === 'cancelled') continue;
      const key = pairKey(r.target);
      if (!latest.has(key)) latest.set(key, r);
    }
  }
  return latest;
}

// Compare automatic results per pinned pair (or monitored API provider model). A manual label is not a new observation.
export function changesFor(job: Job, history: Job[]) {
  const changes: NonNullable<Job['changes']> = [];
  if (job.state === 'cancelled' || job.state === 'interrupted') return changes;
  const isMonitor = job.preset?.id === ACCOUNT_MONITOR_ID;
  const series = seriesByAccount(history);
  for (const r of job.results) {
    if (r.skip || (!r.target.account && !isMonitor) || !r.verdict || r.state === 'cancelled') continue;
    const key = JSON.stringify([r.target.model.split('/')[0], r.target.account ?? '']);
    const prior = series.get(key)?.get(r.target.model) ?? [];
    const current = { job, result: r, verdict: r.verdict };
    const before = comparableHistory(current, prior);
    const from = before.length ? summarize(before).status : undefined;
    const { status: to, recovered } = summarize([current, ...before]);
    if (
      from !== to &&
      ((needsReview(to) && to !== 'recovering') ||
        (to === 'pending' && !!r.steps) ||
        recovered ||
        (to === 'passed' &&
          !!from &&
          needsReview(from) &&
          (!r.steps || failureKinds.some((k) => k === from) || from === 'failed')) ||
        (to === 'normal' && from && ['failed', 'drift', ...failureKinds].includes(from)))
    )
      changes.push({ resultId: r.id, from, to });
  }
  return changes;
}

export function monitorTargets(
  modelIds: string[],
  models: Model[],
  accounts: Account[],
  excluded: string[] = [],
): Target[] {
  const skip = new Set(excluded);
  const visible = new Map(models.map((model) => [model.id, model]));
  return modelIds.flatMap((id) => {
    const model = visible.get(id);
    if (!model) return [];
    const providerAccounts = accounts.filter((account) => account.provider === model.provider);
    if (!providerAccounts.length) {
      // API provider without subscription accounts: monitor the model directly.
      return [{ model: id }];
    }
    return providerAccounts
      .filter((account) => !skip.has(accountKey(account)))
      .map((account) => ({ model: id, account: account.id, accountName: account.name }));
  });
}
