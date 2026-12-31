import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { failureCauses } from './failure';
import type { Account, Badge, FailureKind, Job, Step, TargetResult } from './types';

const LEGACY_PREFIX = /^(?:🔴限流降智|🟠降智|限流降智|降智)(?: · |$)/u;
const RATE_LIMIT_CAUSES: ReadonlySet<FailureKind> = new Set([
  'rate',
  'limited',
  'available429',
]);

function isRateLimitFailure(r: TargetResult): boolean {
  const f = r.verdict?.failure;
  if (f && RATE_LIMIT_CAUSES.has(f)) return true;
  return failureCauses(r).some((c) => RATE_LIMIT_CAUSES.has(c));
}

function isStepRateLimited(r: TargetResult, s: Step): boolean {
  if (s.verdict?.failure && RATE_LIMIT_CAUSES.has(s.verdict.failure)) return true;
  const slice: TargetResult = {
    ...r,
    error: s.error ?? null,
    samples: r.samples.slice(s.start, s.start + s.count),
    provenance: r.provenance.slice(s.start, s.start + s.count),
  };
  return failureCauses(slice).some((c) => RATE_LIMIT_CAUSES.has(c));
}

export function stripLegacyLabel(name: string): string {
  return name.replace(LEGACY_PREFIX, '').trim();
}

export function markFor(r: TargetResult): Badge | undefined {
  const v = r.verdict;
  if (
    !v ||
    r.skip ||
    r.state === 'cancelled' ||
    r.quota?.state === 'empty' ||
    v.failure === 'quota' ||
    failureCauses(r).includes('quota') ||
    !r.provenance.some((p) => p?.sentAt)
  )
    return;
  if (v.automatic === 'failed' || r.state === 'failed') {
    return isRateLimitFailure(r) ? 'limited' : undefined;
  }
  if (v.automatic === 'degraded') return 'degraded';
  if (v.automatic === 'normal') return 'normal';
  if (v.probe === 'missed') return 'degraded';
  if (v.probe === 'passed') return 'normal';
  if (r.strategy === 'combo' && r.steps?.length) {
    if (
      r.steps.some(
        (s) =>
          (s.verdict?.automatic === 'failed' || s.state === 'failed') && isStepRateLimited(r, s),
      )
    )
      return 'limited';
    if (
      r.steps.some(
        (s) =>
          s.verdict?.automatic === 'degraded' ||
          s.verdict?.probe === 'missed' ||
          (s.grade && s.grade.score < 100),
      )
    )
      return 'degraded';
    if (
      r.steps.some(
        (s) =>
          s.verdict?.automatic === 'normal' ||
          s.verdict?.probe === 'passed' ||
          (s.grade && s.grade.score === 100),
      )
    )
      return 'normal';
  }
}

const key = (a: Pick<Account, 'provider' | 'id'>) =>
  createHash('sha256').update(JSON.stringify([a.provider, a.id])).digest('hex');

const priority: Badge[] = ['normal', 'degraded', 'limited'];

type Entry = { badge: Badge; round?: string };

export class Badges {
  private data = new Map<string, Entry>();
  private writing = Promise.resolve();
  error = false;

  constructor(private readonly path: string) {}

  async load() {
    try {
      const rows = JSON.parse(await readFile(this.path, 'utf8'));
      if (
        !Array.isArray(rows) ||
        !rows.every(
          (x) => Array.isArray(x) && typeof x[0] === 'string' && priority.includes(x[1]?.badge),
        )
      )
        throw Error('Invalid badge store');
      this.data = new Map(rows);
      this.error = false;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.error = true;
    }
  }

  decorate(accounts: Account[]) {
    for (const a of accounts) {
      const saved = this.data.get(key(a));
      // The legacy alias prefix is a fallback only, never allowed to overwrite a recorded status.
      const legacy = a.provider === 'codex' ? a.name.split(' · ')[0] : '';
      const badge =
        saved?.badge ??
        (legacy === '降智' || legacy === '🟠降智'
          ? 'degraded'
          : legacy === '限流降智' || legacy === '🔴限流降智'
            ? 'limited'
            : undefined);
      if (badge) a.badge = badge;
      else delete a.badge;
    }
    return accounts;
  }

  async record(job: Job, accounts: Account[]) {
    if (job.demo || !['completed', 'failed'].includes(job.state)) return;
    let changed = false;
    for (const r of job.results) {
      const mark = markFor(r);
      if (!mark || !r.target.account) continue;
      const found = accounts.filter(
        (a) => a.provider === r.target.model.split('/')[0] && a.id === r.target.account,
      );
      if (found.length !== 1) continue;
      const k = key(found[0]);
      const prev = this.data.get(k);
      const round = job.roundId || job.id;
      if (prev?.round === round && priority.indexOf(prev.badge) > priority.indexOf(mark)) continue;
      this.data.set(k, { badge: mark, round });
      changed = true;
    }
    this.decorate(accounts);
    if (!changed || this.error) return;
    this.writing = this.writing
      .then(async () => {
        await mkdir(dirname(this.path), { recursive: true });
        const tmp = this.path + '.tmp';
        await writeFile(tmp, JSON.stringify([...this.data]), { mode: 0o600 });
        await rename(tmp, this.path);
      })
      .catch(() => {
        this.error = true;
      });
    await this.writing;
  }

  async setManual(
    account: Pick<Account, 'provider' | 'id'>,
    badge: Badge,
    accounts: Account[],
  ) {
    const found = accounts.filter(
      (a) => a.provider === account.provider && a.id === account.id,
    );
    if (found.length !== 1) return;
    this.data.set(key(found[0]), { badge });
    this.decorate(accounts);
    if (this.error) return;
    this.writing = this.writing
      .then(async () => {
        await mkdir(dirname(this.path), { recursive: true });
        const tmp = this.path + '.tmp';
        await writeFile(tmp, JSON.stringify([...this.data]), { mode: 0o600 });
        await rename(tmp, this.path);
      })
      .catch(() => {
        this.error = true;
      });
    await this.writing;
  }

  flush() {
    return this.writing;
  }
}
