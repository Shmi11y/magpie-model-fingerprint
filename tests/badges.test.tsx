import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { nextAlias, sortCodexPool, syncAliases, syncCodexOrder } from '../src/aliases';
import { Badges, markFor, stripLegacyLabel } from '../src/badges';
import { RequestBudget } from '../src/budget';
import { computeSampleLeaders, createJob, runJob } from '../src/detector';
import { combined, executeStrategy } from '../src/strategy';
import type { Account } from '../src/types';
import { addAccountVerdicts } from '../src/verdict';
import { StatusBadge } from '../web/badge';

const id = 'demo@example.invalid · Team';
const accounts: Account[] = [{ id, name: id, provider: 'codex' }];
const model = {
  id: 'codex/wanted',
  name: 'wanted',
  provider: 'codex',
  efforts: ['default'],
  nativeEndpoints: ['/v1/responses'],
};

async function check(
  replies: string[],
  strict = false,
  targetAccount = id,
  states?: Array<'complete' | 'truncated' | 'failed'>,
  targetModel = model,
  fingerprintRounds?: 1 | 3 | 'auto',
  failureError = 'HTTP 429: rate_limit_exceeded',
) {
  const job = createJob(
    {
      targets: [{ model: targetModel.id, account: targetAccount }],
      api: 'auto',
      effort: 'default',
      serviceTier: 'default',
      strict,
      ...(fingerprintRounds !== undefined ? { fingerprintRounds } : {}),
      targetParallel: 1,
      sampleParallel: 1,
      deadlineSeconds: 30,
    },
    [targetModel],
    'test',
    accounts,
  );
  let i = 0;
  await runJob(job, {
    detector: {
      analyze: (xs: { text: string }[]) => {
        const leader = xs.length > 1 ? 'wanted' : xs[0].text;
        return {
          decision: 'partial',
          used_outputs: leader === 'invalid' ? 0 : xs.length,
          results:
            leader === 'invalid'
              ? []
              : [{ model: leader }, { model: leader === 'wanted' ? 'other' : 'wanted' }],
        };
      },
    } as never,
    signal: new AbortController().signal,
    sampleEndpoint: () => ({ baseUrl: 'https://test.invalid', apiKey: 'test' }),
    sample: async (_, c) => {
      const idx = i++;
      const text = replies[idx];
      const state = states?.[idx] ?? (text ? 'complete' : 'failed');
      return {
        state,
        text,
        raw_text: text,
        count: 300,
        expected_count: c.expected_count,
        first_byte_ms: 1,
        response_model: targetModel.name,
        response_id: 'test',
        error: state === 'failed' ? failureError : null,
      };
    },
    onUpdate: () => {},
  });
  job.results[0].provenance.forEach((p) => (p.sentAt = 1));
  addAccountVerdicts(job);
  return job;
}

test('one disagreement beats the aggregate and survives a smart check', async () => {
  const j = await check(['wanted', 'other', 'wanted']);
  const r = j.results[0];
  expect(r.verdict?.automatic).toBe('degraded');
  expect(r.sampleLeaders).toEqual(['wanted', 'other', 'wanted']);
  expect(markFor(r)).toBe('degraded');
  expect(
    combined(
      {
        ...r,
        steps: [{ method: 'fingerprint', start: 0, count: 3, state: r.state, verdict: r.verdict }],
      },
      true,
    ).automatic,
  ).toBe('degraded');
});

test('rate-limited failures trigger limited except quota, while non-rate failures do not mislabel accounts as limited', async () => {
  // Genuine rate-limit failures (429 / rate / available429 / mixed-with-rate) -> limited (unless quota)
  for (const answers of [
    ['other', 'wanted', ''],
    ['other', '', ''],
    ['', '', ''],
  ]) {
    const j = await check(answers, true);
    const r = j.results[0];
    expect(markFor(r)).toBe('limited');
    if (answers[0] === 'other') expect(r.sampleLeaders?.[0]).toBe('other');
    r.provenance[0].failure = 'quota';
    expect(markFor(r)).toBeUndefined();
  }

  // HTTP 429 alone (limited) and available429 -> limited
  const http429 = await check(['wanted', 'wanted', ''], false, id, undefined, model, undefined, 'HTTP 429');
  expect(http429.results[0].verdict?.failure).toBe('limited');
  expect(markFor(http429.results[0])).toBe('limited');
  http429.results[0].quota = { state: 'available', readAt: 1, validUntil: 2 };
  http429.results[0].verdict = undefined;
  addAccountVerdicts(http429);
  expect((http429.results[0].verdict as { failure?: string } | undefined)?.failure).toBe('available429');
  expect(markFor(http429.results[0])).toBe('limited');

  // Mixed failure containing a rate-limit cause -> limited
  const mixedWithRate = await check(['wanted', '', ''], false, id, undefined, model, undefined, 'request timed out');
  mixedWithRate.results[0].samples[2].error = 'HTTP 429: too many requests';
  mixedWithRate.results[0].verdict = undefined;
  addAccountVerdicts(mixedWithRate);
  expect((mixedWithRate.results[0].verdict as { failure?: string } | undefined)?.failure).toBe('mixed');
  expect(markFor(mixedWithRate.results[0])).toBe('limited');

  // Non-rate-limit failures (timeout, refusal/blocked, network error, 503, mixed timeout+refusal, unscorable) -> NOT limited
  for (const err of [
    'Timed out after 30s waiting for the first SSE byte.',
    'The model refused the request.',
    'Unable to connect (ECONNRESET)',
    'HTTP 503',
  ]) {
    const j = await check(['wanted', 'wanted', ''], false, id, undefined, model, undefined, err);
    expect(j.results[0].verdict?.automatic).toBe('failed');
    expect(markFor(j.results[0])).toBeUndefined();
  }

  // Mixed failure WITHOUT any rate-limit cause (timeout + refusal) -> NOT limited
  const mixedNonRate = await check(['wanted', '', ''], false, id, undefined, model, undefined, 'request timed out');
  mixedNonRate.results[0].samples[2].error = 'The model refused the request.';
  mixedNonRate.results[0].verdict = undefined;
  addAccountVerdicts(mixedNonRate);
  expect((mixedNonRate.results[0].verdict as { failure?: string } | undefined)?.failure).toBe('mixed');
  expect(markFor(mixedNonRate.results[0])).toBeUndefined();

  // Unscorable output without rate-limit cause -> failed verdict, NOT limited badge
  const invalidRun = await check(['wanted', 'invalid', 'wanted'], true);
  expect(invalidRun.results[0].verdict?.automatic).toBe('failed');
  expect(markFor(invalidRun.results[0])).toBeUndefined();
});

test('non-strict truncated samples participate in sampleLeaders without false run-failed or limited', async () => {
  // 1. In-bank model with [truncated, truncated, complete] -> normal, NOT run-failed/limited
  const normalJob = await check(['wanted', 'wanted', 'wanted'], false, id, [
    'truncated',
    'truncated',
    'complete',
  ]);
  const normalRes = normalJob.results[0];
  expect(normalRes.state).toBe('completed');
  expect(normalRes.sampleLeaders).toEqual(['wanted', 'wanted', 'wanted']);
  expect(normalRes.verdict?.automatic).toBe('normal');
  expect(normalRes.verdict?.reason).toBe('match');
  expect(markFor(normalRes)).toBe('normal');

  // 2. Disagreement on a truncated sample is still caught as degraded
  const degJob = await check(['other', 'wanted', 'wanted'], false, id, [
    'truncated',
    'truncated',
    'complete',
  ]);
  expect(degJob.results[0].sampleLeaders).toEqual(['other', 'wanted', 'wanted']);
  expect(degJob.results[0].verdict?.automatic).toBe('degraded');
  expect(markFor(degJob.results[0])).toBe('degraded');

  // 3a. Channel-prefixed & dash-versioned model (raccoon/sn-kimi-k3-2-flash -> kimi-k3.2-flash) matches cleanly!
  const prefixed = {
    ...model,
    id: 'raccoon/sn-kimi-k3-2-flash',
    name: 'sn-kimi-k3-2-flash',
    provider: 'raccoon',
  };
  const prefixedJob = await check(
    ['kimi-k3.2-flash', 'kimi-k3.2-flash', 'kimi-k3.2-flash'],
    false,
    id,
    ['truncated', 'truncated', 'complete'],
    prefixed,
  );
  expect(prefixedJob.results[0].state).toBe('completed');
  expect(prefixedJob.results[0].sampleLeaders).toEqual([
    'kimi-k3.2-flash',
    'kimi-k3.2-flash',
    'kimi-k3.2-flash',
  ]);
  expect(prefixedJob.results[0].referenceFound).toBe(true);
  expect(prefixedJob.results[0].verdict?.automatic).toBe('normal');
  expect(prefixedJob.results[0].verdict?.reason).toBe('match');
  expect(markFor(prefixedJob.results[0])).toBe('normal');

  // 3b. Genuinely out-of-bank model -> pending/missing-reference, NOT limited
  const unbanked = {
    ...model,
    id: 'custom/unknown-model-x9',
    name: 'unknown-model-x9',
    provider: 'custom',
  };
  const unbankedJob = await check(
    ['kimi-k3.2-flash', 'kimi-k3.2-flash', 'kimi-k3.2-flash'],
    false,
    id,
    ['truncated', 'truncated', 'complete'],
    unbanked,
  );
  expect(unbankedJob.results[0].state).toBe('completed');
  expect(unbankedJob.results[0].referenceFound).toBe(false);
  expect(unbankedJob.results[0].verdict?.automatic).toBe('pending');
  expect(unbankedJob.results[0].verdict?.reason).toBe('missing-reference');
  expect(markFor(unbankedJob.results[0])).toBeUndefined();

  // 4. Unscorable truncated sample (used_outputs: 0) still fails safely
  const badTruncJob = await check(['invalid', 'wanted', 'wanted'], false, id, [
    'truncated',
    'truncated',
    'complete',
  ]);
  expect(badTruncJob.results[0].sampleLeaders).toEqual([null, 'wanted', 'wanted']);
  expect(badTruncJob.results[0].verdict?.automatic).toBe('failed');
  expect(badTruncJob.results[0].verdict?.reason).toBe('run-failed');

  // 5. Auto-escalate (1 -> 3 rounds) under strict: false also accepts truncated samples
  const escalatedJob = await check(
    ['other', 'wanted', 'wanted'],
    false,
    id,
    ['truncated', 'truncated', 'complete'],
    model,
    'auto',
  );
  expect(escalatedJob.results[0].escalatedFrom).toBe(1);
  expect(escalatedJob.results[0].sampleLeaders).toEqual(['other', 'wanted', 'wanted']);
  expect(escalatedJob.results[0].verdict?.automatic).toBe('degraded');
  expect(markFor(escalatedJob.results[0])).toBe('degraded');

  // 6. Strict mode still excludes truncated samples and marks run-failed (without false limited badge when not rate-limited)
  const strictJob = await check(['wanted', 'wanted', 'wanted'], true, id, [
    'truncated',
    'truncated',
    'complete',
  ]);
  expect(strictJob.results[0].state).toBe('failed');
  expect(strictJob.results[0].sampleLeaders).toEqual([null, null, 'wanted']);
  expect(strictJob.results[0].verdict?.automatic).toBe('failed');
  expect(strictJob.results[0].verdict?.reason).toBe('run-failed');
  expect(markFor(strictJob.results[0])).toBeUndefined();

  // 7. Shared redraw helper obeys strict flag consistently
  const dummyDetector = {
    analyze: (xs: { text: string }[]) => ({
      decision: 'partial',
      used_outputs: xs.length,
      results: [{ model: xs[0].text }],
    }),
  } as never;
  expect(computeSampleLeaders(normalRes, dummyDetector, false)).toEqual([
    'wanted',
    'wanted',
    'wanted',
  ]);
  expect(computeSampleLeaders(normalRes, dummyDetector, true)).toEqual([null, null, 'wanted']);
});

test('Badges persists status independently, supports legacy alias fallback, same-round priority and recovery', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-badges-'));
  try {
    const storePath = join(dir, 'account-badges.json');
    const badges = new Badges(storePath);
    await badges.load();
    expect(badges.error).toBe(false);

    // Legacy alias acts as initial fallback without modifying account.name.
    const legacyAccount: Account = { id, name: '降智 · 工作主力', provider: 'codex' };
    badges.decorate([legacyAccount]);
    expect(legacyAccount.badge).toBe('degraded');
    expect(stripLegacyLabel(legacyAccount.name)).toBe('工作主力');
    expect(stripLegacyLabel('降智研究')).toBe('降智研究');

    // Three matching fingerprints recover to normal and override legacy fallback.
    const ok = await check(['wanted', 'wanted', 'wanted']);
    await badges.record(ok, [legacyAccount]);
    expect(legacyAccount.badge).toBe('normal');

    // Persisted status survives reload even when legacy alias is still present.
    const reloaded = new Badges(storePath);
    await reloaded.load();
    const afterReload: Account = { id, name: '降智 · 工作主力', provider: 'codex' };
    reloaded.decorate([afterReload]);
    expect(afterReload.badge).toBe('normal');

    // Within one round, limited takes precedence over normal.
    const mixedRound = await check(['', '', '']);
    mixedRound.roundId = 'round-1';
    mixedRound.results.push(ok.results[0]);
    await reloaded.record(mixedRound, [afterReload]);
    expect(afterReload.badge).toBe('limited');

    // A new round with three matching fingerprints clears limited back to normal.
    const nextRound = await check(['wanted', 'wanted', 'wanted']);
    nextRound.roundId = 'round-2';
    await reloaded.record(nextRound, [afterReload]);
    expect(afterReload.badge).toBe('normal');

    // Skipped, cancelled, demo, unpinned or ambiguous accounts never overwrite saved state.
    const deg = await check(['other', 'wanted', 'wanted']);
    await reloaded.record({ ...deg, demo: true }, [afterReload]);
    await reloaded.record({ ...deg, state: 'cancelled' }, [afterReload]);
    await reloaded.record(deg, [afterReload, afterReload]);
    await reloaded.record(
      { ...deg, results: [{ ...deg.results[0], target: { model: model.id } }] },
      [afterReload],
    );
    expect(afterReload.badge).toBe('normal');
    expect(markFor({ ...deg.results[0], skip: 'budget' })).toBeUndefined();
    expect(markFor({ ...deg.results[0], state: 'cancelled' })).toBeUndefined();

    // Corrupted badge file sets error=true and refuses to clobber disk contents.
    const corruptPath = join(dir, 'corrupt.json');
    await writeFile(corruptPath, '{not-valid', 'utf8');
    const broken = new Badges(corruptPath);
    await broken.load();
    expect(broken.error).toBe(true);
    await broken.record(deg, [afterReload]);
    expect(await readFile(corruptPath, 'utf8')).toBe('{not-valid');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('smart check forces flagged accounts straight to 3 fingerprint samples and recovers on 3 matches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-smart-recheck-'));
  try {
    const flaggedAcc: Account = {
      id: 'flagged',
      name: '降智 · flagged',
      provider: 'codex',
      badge: 'degraded',
    };
    const cleanAcc: Account = { id: 'clean', name: 'clean', provider: 'codex', badge: 'normal' };
    const emptyAcc: Account = {
      id: 'empty',
      name: '降智 · empty',
      provider: 'codex',
      badge: 'degraded',
      quota: { state: 'empty', readAt: Date.now(), validUntil: Date.now() + 60000 },
    };
    const allAccounts = [flaggedAcc, cleanAcc, emptyAcc];
    const job = createJob(
      {
        method: 'smart',
        auditPercent: 0,
        targets: allAccounts.map((a) => ({ model: model.id, account: a.id })),
        api: 'auto',
        effort: 'default',
        serviceTier: 'default',
        strict: false,
        targetParallel: 1,
        sampleParallel: 1,
        deadlineSeconds: 30,
      },
      [model],
      'test',
      allAccounts,
    );
    const executedMethods: Record<string, string[]> = { flagged: [], clean: [], empty: [] };
    const budget = new RequestBudget(join(dir, 'budget.json'));
    await budget.load();

    job.state = await executeStrategy(job, {
      models: [model],
      accounts: allAccounts,
      budget,
      signal: new AbortController().signal,
      update: async () => {},
      bank: async () => ({ builtAt: '2026-12-15' }) as never,
      run: async (part) => {
        for (const r of part.results) {
          const acc = r.target.account!;
          const method = part.config.method ?? 'fingerprint';
          executedMethods[acc].push(method);
          r.state = 'completed';
          r.referenceFound = true;
          if (method === 'ciallo') {
            r.samples = [
              {
                state: 'complete',
                text: 'Ciallo～(∠・ω< )⌒☆',
                raw_text: 'Ciallo～(∠・ω< )⌒☆',
                count: 1,
                expected_count: 1,
                first_byte_ms: 1,
                response_model: 'wanted',
                response_id: 'r1',
                error: null,
              },
            ];
            r.provenance = [
              {
                session: 's1',
                requestedModel: model.id,
                sentAt: Date.now(),
              },
            ];
          } else if (method === 'fingerprint') {
            r.sampleLeaders = ['wanted', 'wanted', 'wanted'];
            r.samples = Array.from({ length: 3 }, () => ({
              state: 'complete' as const,
              text: '1, 2, 3',
              raw_text: '1, 2, 3',
              count: 300,
              expected_count: 300,
              first_byte_ms: 1,
              response_model: 'wanted',
              response_id: 'fp',
              error: null,
            }));
            r.provenance = Array.from({ length: 3 }, (_, idx) => ({
              session: 'fp-' + idx,
              requestedModel: model.id,
              sentAt: Date.now(),
            }));
          }
        }
      },
    });

    // Flagged account runs ciallo + fingerprint directly (skips reasoning questions).
    expect(executedMethods.flagged).toEqual(['ciallo', 'fingerprint']);
    expect(executedMethods.clean).toEqual(['ciallo']);
    expect(executedMethods.empty).toEqual([]);

    const [flaggedRes, cleanRes, emptyRes] = job.results;
    expect(flaggedRes.recheck).toBe(true);
    expect(flaggedRes.verdict?.automatic).toBe('normal');
    expect(markFor(flaggedRes)).toBe('normal');
    expect(cleanRes.recheck).toBeUndefined();
    expect(emptyRes.skip).toBe('quota');
    expect(emptyRes.recheck).toBeUndefined();
    expect(markFor(emptyRes)).toBeUndefined();

    const badges = new Badges(join(dir, 'badges.json'));
    await badges.record(job, allAccounts);
    expect(flaggedAcc.badge).toBe('normal');
    expect(emptyAcc.badge).toBe('degraded');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('StatusBadge renders localized labels', () => {
  const html = renderToStaticMarkup(
    <>
      <StatusBadge badge="normal" locale="zh-Hans" />
      <StatusBadge badge="degraded" locale="zh-Hans" />
      <StatusBadge badge="limited" locale="zh-Hans" />
      <StatusBadge badge="empty" locale="zh-Hans" />
      <StatusBadge badge="unknown" locale="en" />
    </>,
  );
  for (const text of ['正常', '降智', '限流降智', '无额度', 'Unverified']) expect(html).toContain(text);
});

test('syncAliases writes colored-dot prefixes, upgrades legacy labels, preserves custom remarks and recovers cleanly', async () => {
  let alias = '降智';
  const command = async (key: string, value?: string) => {
    expect(key).toBe(id);
    if (value !== undefined) alias = value;
    return alias;
  };
  const ok = await check(['wanted', 'wanted', 'wanted']);
  const accCopy: Account[] = [{ id, name: '降智', provider: 'codex' }];
  await syncAliases(ok, accCopy, [], command);
  expect(alias).toBe('');
  expect(ok.results[0].verdict?.aliasSync).toBe('ok');

  alias = '工作 · A';
  const deg = await check(['wanted', 'other', 'wanted']);
  await syncAliases(deg, accCopy, [], command);
  expect(alias).toBe('🟠降智 · 工作 · A');

  const fail = await check(['', '', '']);
  fail.results.push(ok.results[0]);
  await syncAliases(fail, accCopy, [], command);
  expect(alias).toBe('🔴限流降智 · 工作 · A');

  await syncAliases(ok, accCopy, [], command);
  expect(alias).toBe('工作 · A');

  expect(nextAlias('降智', '降智')).toBe('🟠降智');
  expect(nextAlias('🟠降智', '降智')).toBe('🟠降智');
  expect(nextAlias('🟠降智', '恢复')).toBe('');
  expect(nextAlias('🔴限流降智 · 主力', '恢复')).toBe('主力');
  expect(nextAlias('降智研究', '恢复')).toBe('降智研究');

  // Ambiguous, demo, cancelled, unpinned or empty-quota failure do not invoke CLI; CLI errors are isolated.
  let calls = 0;
  const brokenCmd = async () => {
    calls++;
    throw Error('no cli');
  };
  const r = deg.results[0];
  await syncAliases(deg, [...accounts, ...accounts], [], brokenCmd);
  await syncAliases({ ...deg, demo: true }, accounts, [], brokenCmd);
  await syncAliases({ ...deg, state: 'cancelled' }, accounts, [], brokenCmd);
  await syncAliases(
    fail,
    [{ ...accounts[0], quota: { state: 'empty', readAt: 0, validUntil: Date.now() + 60000 } }],
    [],
    brokenCmd,
  );
  await syncAliases(
    { ...deg, results: [{ ...r, target: { model: model.id } }] },
    accounts,
    [],
    brokenCmd,
  );
  expect(calls).toBe(0);
  await syncAliases(deg, accounts, [], brokenCmd);
  expect(calls).toBe(1);
  expect(r.verdict?.aliasSync).toBe('error');
});

test('Ciallo quick checks mark no-reply as rate-limited (🔴限流降智) and non-kaomoji reply as degraded (🟠降智)', async () => {
  let alias = '';
  const command = async (_key: string, value?: string) => {
    if (value !== undefined) alias = value;
    return alias;
  };
  const makeCiallo = (reply: string, state: 'completed' | 'failed' = 'completed', err?: string) => {
    const job = createJob(
      {
        method: 'ciallo',
        targets: [{ model: model.id, account: id }],
        api: 'auto',
        effort: 'default',
        serviceTier: 'default',
        strict: false,
        targetParallel: 1,
        sampleParallel: 1,
        deadlineSeconds: 30,
      },
      [model],
      'test',
      accounts,
    );
    job.state = state;
    const r = job.results[0];
    r.state = state;
    r.error = err ?? null;
    r.samples = [
      {
        state: state === 'completed' ? 'complete' : 'failed',
        text: reply,
        raw_text: reply,
        count: reply ? 1 : 0,
        expected_count: 1,
        first_byte_ms: 1,
        response_model: 'wanted',
        response_id: 'c1',
        error: err ?? null,
      },
    ];
    r.provenance = [{ session: 's1', requestedModel: model.id, sentAt: Date.now() }];
    addAccountVerdicts(job);
    return job;
  };

  const accCopy: Account[] = [{ id, name: id, provider: 'codex' }];
  const noKaomoji = makeCiallo('Hello!');
  expect(noKaomoji.results[0].verdict).toMatchObject({ automatic: 'degraded', probe: 'missed' });
  expect(markFor(noKaomoji.results[0])).toBe('degraded');
  await syncAliases(noKaomoji, accCopy, [], command);
  expect(alias).toBe('🟠降智');

  const noReply = makeCiallo('');
  expect(noReply.results[0].verdict).toMatchObject({ automatic: 'failed', failure: 'rate' });
  expect(markFor(noReply.results[0])).toBe('limited');
  await syncAliases(noReply, accCopy, [], command);
  expect(alias).toBe('🔴限流降智');

  const quotaFail = makeCiallo('', 'failed', 'HTTP 429: insufficient_quota');
  expect(quotaFail.results[0].verdict).toMatchObject({ automatic: 'failed', failure: 'quota' });
  expect(markFor(quotaFail.results[0])).toBeUndefined();

  // Any test mode passing clears prior abnormal remark and marks normal; single reasoning/combo tests also update badges directly.
  const cialloPass = makeCiallo('Ciallo～(∠・ω< )⌒☆');
  expect(markFor(cialloPass.results[0])).toBe('normal');
  await syncAliases(cialloPass, accCopy, [], command);
  expect(alias).toBe('');

  const makeProbe = (method: 'carwash' | 'pelican', reply: string) => {
    const job = createJob(
      {
        method,
        targets: [{ model: model.id, account: id }],
        api: 'auto',
        effort: 'default',
        serviceTier: 'default',
        strict: false,
        targetParallel: 1,
        sampleParallel: 1,
        deadlineSeconds: 30,
      },
      [model],
      'test',
      accounts,
    );
    job.state = 'completed';
    const r = job.results[0];
    r.state = 'completed';
    r.samples = [
      {
        state: 'complete',
        text: reply,
        raw_text: reply,
        count: 1,
        expected_count: 1,
        first_byte_ms: 1,
        response_model: 'wanted',
        response_id: 'p1',
        error: null,
      },
    ];
    r.provenance = [{ session: 'p1', requestedModel: model.id, sentAt: Date.now() }];
    addAccountVerdicts(job);
    return job;
  };

  const carwashFail = makeProbe('carwash', '走路去');
  expect(markFor(carwashFail.results[0])).toBe('degraded');
  await syncAliases(carwashFail, accCopy, [], command);
  expect(alias).toBe('🟠降智');

  const carwashPass = makeProbe('carwash', '开车');
  expect(markFor(carwashPass.results[0])).toBe('normal');
  await syncAliases(carwashPass, accCopy, [], command);
  expect(alias).toBe('');

  // Visual-only probes still stay manual (no auto badge).
  const visualOnly = makeProbe('pelican', '<svg></svg>');
  expect(markFor(visualOnly.results[0])).toBeUndefined();
});

test('syncCodexOrder places non-degraded accounts first, degraded middle, limited last, preserving disabled accounts', async () => {
  const entries = [
    { user: 'lim@example.com · Team', on: true, alias: '🔴限流降智' },
    { user: 'deg1@example.com · Team', on: true, alias: '🟠降智' },
    { user: 'ok1@example.com · Team', on: true },
    { user: 'off@example.com · Team', on: false },
    { user: 'deg2@example.com · Team', on: true, alias: '降智 · 备用' },
    { user: 'ok2@example.com · Team', on: true, alias: '主力' },
  ];
  const accs: Account[] = [
    { id: 'ok1@example.com · Team', name: 'ok1', provider: 'codex', badge: 'normal' },
    { id: 'deg1@example.com · Team', name: '🟠降智', provider: 'codex', badge: 'degraded' },
    { id: 'lim@example.com · Team', name: '🔴限流降智', provider: 'codex', badge: 'limited' },
  ];
  let written: string[] | undefined;
  const changed = await syncCodexOrder(
    accs,
    async () => entries,
    async (users) => {
      written = users;
    },
  );
  expect(changed).toBe(true);
  expect(written).toEqual([
    'ok1@example.com · Team',
    'ok2@example.com · Team',
    'deg1@example.com · Team',
    'deg2@example.com · Team',
    'lim@example.com · Team',
  ]);
  // Already sorted list does not rewrite.
  expect(
    sortCodexPool(
      written!.map((u) => entries.find((e) => e.user === u)!),
      accs,
    ),
  ).toBeUndefined();
  // Timed pause (offUntil) or comma in user ID skips safely.
  expect(sortCodexPool([...entries, { user: 'paused@x.com', on: false, offUntil: '2026-12-20' }], accs)).toBeUndefined();
  expect(sortCodexPool([{ user: 'bad,id', on: true }, { user: 'ok@x.com', on: true }], accs)).toBeUndefined();
});
