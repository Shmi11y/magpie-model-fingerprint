import { readFile, rename, writeFile } from 'node:fs/promises';
import { localDay } from './monitor-policy';
import type { Api, TargetResult, Skip, TokenUsage, Provenance } from './types';
import { detectForeignUsageKeys } from './protocol-audit';

type Counters = { day: string; counts: Record<string, number>; until: Record<string, number> };
const empty = (): Counters => ({ day: localDay(Date.now()), counts: {}, until: {} });
function key(r: TargetResult) {
  return JSON.stringify([r.target.model.split('/')[0], r.target.account ?? null]);
}
export class RequestBudget {
  private data = empty();
  private pending = Promise.resolve();
  constructor(private path: string) {}
  async load() {
    try {
      this.data = JSON.parse(await readFile(this.path, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  today() {
    return this.data.day === localDay(Date.now())
      ? Object.values(this.data.counts).reduce((a, b) => a + b, 0)
      : 0;
  }
  // Serialize all account changes. Reserve complete tests before sending any part.
  private change(fn: (draft: Counters) => void) {
    const work = this.pending.then(async () => {
      const d = structuredClone(this.data);
      if (d.day !== localDay(Date.now())) {
        d.day = localDay(Date.now());
        d.counts = {};
      }
      for (const [k, t] of Object.entries(d.until)) if (t <= Date.now()) delete d.until[k];
      fn(d);
      await writeFile(this.path + '.tmp', JSON.stringify(d), { mode: 0o600 });
      await rename(this.path + '.tmp', this.path);
      this.data = d;
    });
    this.pending = work.catch(() => {});
    return work;
  }
  async reserve(r: TargetResult, n: number, limit: number): Promise<Skip | undefined> {
    if (r.quota?.state === 'empty' && r.quota.validUntil > Date.now()) return 'quota';
    let skip: Skip | undefined;
    await this.change((d) => {
      const k = key(r),
        count = d.counts[k] ?? 0;
      if (d.until[k] > Date.now()) {
        r.retryAt = d.until[k];
        skip = 'cooldown';
      } else if (limit && count + n > limit) skip = 'budget';
      else d.counts[k] = count + n;
    });
    return skip;
  }
  async finish(r: TargetResult, started: number) {
    const next = Math.max(0, ...r.provenance.map((p) => p.retryAt ?? 0));
    const unused = r.provenance.filter((p) => !p.sentAt).length;
    if (!next && !unused) return;
    await this.change((d) => {
      const k = key(r);
      if (next) d.until[k] = Math.max(d.until[k] ?? 0, next);
      if (unused && localDay(started) === d.day)
        d.counts[k] = Math.max(0, (d.counts[k] ?? 0) - unused);
    });
  }
}
export function retryTime(value: string | null, now = Date.now()) {
  if (!value) return;
  const t = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(t) && t > now && t <= 8640000000000000 ? t : undefined;
}
export function readUsage(p: Provenance, event: any, api?: Api) {
  const u = event?.response?.usage ?? event?.message?.usage ?? event?.usage;
  if (!u || typeof u !== 'object') return;
  if (api) {
    const foreign = detectForeignUsageKeys(api, u as Record<string, unknown>);
    if (foreign.length) {
      const merged = new Set([...(p.foreignUsageKeys ?? []), ...foreign]);
      p.foreignUsageKeys = [...merged];
    }
  }
  const fields: TokenUsage = {
    input: u.input_tokens ?? u.prompt_tokens,
    output: u.output_tokens ?? u.completion_tokens,
    reasoning:
      u.output_tokens_details?.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens,
    total: u.total_tokens,
  };
  const prev = p.usage ?? {};
  for (const k of Object.keys(fields) as (keyof TokenUsage)[])
    if (Number.isSafeInteger(fields[k]) && fields[k]! >= 0) prev[k] = fields[k];
  if (prev.input != null && prev.output != null && fields.total == null)
    prev.total = prev.input + prev.output;
  if (Object.keys(prev).length) p.usage = prev;
}
