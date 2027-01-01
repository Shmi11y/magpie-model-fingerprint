import { expect, test } from 'bun:test';
import {
  buildFingerprintConclusion,
  buildSummaryText,
  normalizeModelStem,
} from '../src/fingerprint-verdict';
import { auditProtocol, detectForeignUsageKeys } from '../src/protocol-audit';
import { redactJobForExport } from '../src/export-redact';
import { accountTimelineBars } from '../src/health';
import {
  defaultSettings,
  MAX_DEADLINE_SECONDS,
  readSettings,
  recommendedDeadlineSeconds,
  resolveBatchDeadline,
} from '../src/run-settings';
import { requestRange, type Job, type TargetResult } from '../src/types';

function makeResult(overrides: Partial<TargetResult> = {}): TargetResult {
  return {
    id: 'r1',
    target: { model: 'codex/gpt-5.1-2026-10-01', account: 'alice@example.com', accountName: 'Alice' },
    api: 'responses',
    state: 'completed',
    samples: [
      {
        state: 'complete',
        text: '1, 2, 3',
        raw_text: '1, 2, 3',
        count: 3,
        expected_count: 3,
        first_byte_ms: 420,
        response_model: 'gpt-5.1',
        response_id: 'resp-1',
        error: null,
      },
    ],
    provenance: [
      {
        session: 'fp-secret-session',
        requestedModel: 'codex/gpt-5.1-2026-10-01',
        model: 'codex/gpt-5.1-2026-10-01',
        usage: { input: 100, output: 50, total: 150 },
      },
    ],
    analysis: {
      decision: 'scored',
      prediction: 'gpt-5.1',
      prediction_name: 'gpt-5.1',
      family_prediction: 'gpt',
      family_prediction_name: 'GPT',
      results: [
        { model: 'gpt-5.1', display_name: 'gpt-5.1', family: 'gpt', family_name: 'GPT', score: 3.9, probability: 0.82 },
        { model: 'gpt-5.1-mini', display_name: 'gpt-5.1-mini', family: 'gpt', family_name: 'GPT', score: 2.1, probability: 0.12 },
      ],
      ranking_score: 3.9,
      probability: 0.82,
      probability_status: 'reference_calibrated',
      probability_scope: 'bank',
      calibration: { method: 'temp', run: 'r1', tau: 1, sha256: null },
      used_outputs: 3,
      diagnostics: [],
      sequence: { autocorrelation: 0, small_step_share: 0, model_like: true },
      method: 'shared',
      model_version: { base_sha256: 'abc' },
      evidence: { insufficient: false, label: 'ok', reason: '', threshold: null, method: 'shared' },
    },
    error: null,
    ...overrides,
  };
}

function makeJob(result: TargetResult): Job {
  return {
    id: 'job-1',
    createdAt: '2026-12-20T10:00:00.000Z',
    finishedAt: '2026-12-20T10:00:10.000Z',
    state: 'completed',
    config: {
      ...defaultSettings,
      targets: [result.target],
      account: result.target.account,
      accountName: result.target.accountName,
    },
    challenges: [],
    results: [result],
    bank: { builtAt: '2026-12-18T00:00:00.000Z', sdk: '0.2.0' },
  };
}

test('normalizeModelStem strips prefixes and date suffixes', () => {
  expect(normalizeModelStem('codex/GPT-5.1-2026-10-01')).toBe('gpt-5.1');
  expect(normalizeModelStem('anthropic/claude-sonnet-4.6-20250514')).toBe('claude-sonnet-4.6');
});

test('buildFingerprintConclusion detects match, family-downgrade, cross-family, out-of-bank and margin', () => {
  const match = buildFingerprintConclusion(makeResult(), ['gpt-5.1', 'gpt-5.1-mini']);
  expect(match?.kind).toBe('match');
  expect(match?.marginUnit).toBe('pct');
  expect(match?.margin).toBeCloseTo(70, 1);
  expect(match?.cross).toBe('both-clean');

  const downgrade = buildFingerprintConclusion(
    makeResult({ target: { model: 'codex/gpt-5.2' } }),
    ['gpt-5.2', 'gpt-5.1'],
  );
  expect(downgrade?.kind).toBe('family-downgrade');
  expect(downgrade?.cross).toBe('mismatch');

  const crossFam = buildFingerprintConclusion(
    makeResult({ target: { model: 'anthropic/claude-sonnet-4.6' } }),
    ['claude-sonnet-4.6', 'gpt-5.1'],
  );
  expect(crossFam?.kind).toBe('cross-family');

  const outOfBank = buildFingerprintConclusion(
    makeResult({ target: { model: 'openai/gpt-99-unseen' } }),
    ['gpt-5.1'],
  );
  expect(outOfBank?.kind).toBe('out-of-bank');

  const summary = buildSummaryText(makeJob(makeResult()), makeResult(), match!, 'zh-Hans');
  expect(summary).toContain('指纹一致');
  expect(summary).toContain('领先第 2 名: +70.0%');
});

test('protocol audit detects foreign usage keys and triggers match-protocol-warn', () => {
  expect(
    detectForeignUsageKeys('chat_completions', { cache_read_input_tokens: 10, prompt_tokens: 5 }),
  ).toEqual(['cache_read_input_tokens']);
  expect(detectForeignUsageKeys('messages', { prompt_tokens: 5 })).toEqual(['prompt_tokens']);

  const r = makeResult({
    provenance: [
      {
        session: 's1',
        requestedModel: 'codex/gpt-5.1',
        foreignUsageKeys: ['cache_read_input_tokens'],
        streamNormalization: 'chat-done-after-stop',
      },
    ],
  });
  const audit = auditProtocol(r);
  expect(audit.hasWarning).toBe(true);
  expect(audit.score).toBeLessThan(60);
  const concl = buildFingerprintConclusion(r, ['gpt-5.1']);
  expect(concl?.cross).toBe('match-protocol-warn');
});

test('redactJobForExport strips emails, account names, external URL host and session IDs', () => {
  const job = makeJob(makeResult());
  job.external = { baseUrl: 'https://secret-relay.example.com/v1', model: 'gpt-5.1' };
  const redacted = redactJobForExport(job);
  expect(JSON.stringify(redacted)).not.toContain('alice@example.com');
  expect(JSON.stringify(redacted)).not.toContain('Alice');
  expect(JSON.stringify(redacted)).not.toContain('secret-relay.example.com');
  expect(JSON.stringify(redacted)).not.toContain('fp-secret-session');
  expect(redacted.external?.baseUrl).toBe('https://[redacted-host]');
  expect(redacted.results[0].target.account).toBe('account-1');
});

test('accountTimelineBars builds chronological cells capped at maxBars', () => {
  const j1 = makeJob(
    makeResult({
      verdict: { automatic: 'normal', reason: 'match' },
    }),
  );
  const j2 = makeJob(
    makeResult({
      verdict: { automatic: 'degraded', reason: 'different' },
    }),
  );
  j2.id = 'job-2';
  j2.createdAt = '2026-12-21T10:00:00.000Z';
  j2.finishedAt = '2026-12-21T10:00:10.000Z';
  const bars = accountTimelineBars([j2, j1], 'codex', 'alice@example.com', 60);
  expect(bars.map((b) => b.state)).toEqual(['normal', 'degraded']);
});

test('readSettings and requestRange support fingerprintRounds 1, 3 and auto', () => {
  expect(readSettings({ ...defaultSettings, fingerprintRounds: 'auto' }).fingerprintRounds).toBe(
    'auto',
  );
  expect(() => readSettings({ ...defaultSettings, fingerprintRounds: 2 as any })).toThrow();
  expect(requestRange({ ...defaultSettings, method: 'fingerprint', fingerprintRounds: 1 }, 2)).toBe(
    '2',
  );
  expect(
    requestRange({ ...defaultSettings, method: 'fingerprint', fingerprintRounds: 'auto' }, 2),
  ).toBe('2–6');
});

test('protocol audit flags suspected fake streaming from chunk count and timing span', () => {
  const r = makeResult({
    samples: [
      {
        state: 'complete',
        text: '1, 2, 3',
        raw_text: '1, 2, 3, '.repeat(25),
        count: 75,
        expected_count: 75,
        first_byte_ms: 1900,
        response_model: 'gpt-5.1',
        response_id: 'r-fake',
        error: null,
      },
    ],
    provenance: [
      {
        session: 's-fake',
        requestedModel: 'codex/gpt-5.1',
        model: 'codex/gpt-5.1',
        sentAt: 1000,
        finishedAt: 3100,
        streamChunks: 1,
        streamSpanMs: 0,
        usage: { input: 100, output: 120, total: 220 },
      },
    ],
  });
  const audit = auditProtocol(r);
  expect(audit.checks.find((c) => c.id === 'fakeStream')?.passed).toBe(false);
  expect(audit.score).toBe(85);
});

test('recommendedDeadlineSeconds and resolveBatchDeadline scale for serial high-effort batches while respecting custom deadlines (FP-2GDP-N73E)', () => {
  // Single target at default effort stays at 300s baseline
  expect(recommendedDeadlineSeconds(defaultSettings, 1)).toBe(300);

  // Exact FP-2GDP-N73E repro: 3 serial targets, 3 serial samples, effort="max" -> auto-scales well above 300s
  const maxEffort3 = resolveBatchDeadline({ ...defaultSettings, effort: 'max' }, 3);
  expect(maxEffort3).toBeGreaterThanOrEqual(1200);
  expect(maxEffort3).toBeLessThanOrEqual(MAX_DEADLINE_SECONDS);

  // Higher parallelism reduces needed wall-clock allowance proportionally
  const maxEffortParallel = resolveBatchDeadline(
    { ...defaultSettings, effort: 'max', targetParallel: 3, sampleParallel: 3 },
    3,
  );
  expect(maxEffortParallel).toBe(300);

  // Explicit user-customized deadline is strictly preserved
  expect(resolveBatchDeadline({ ...defaultSettings, effort: 'max', deadlineSeconds: 180 }, 3)).toBe(
    180,
  );
  expect(
    resolveBatchDeadline({ ...defaultSettings, effort: 'max', deadlineSeconds: 1800 }, 3),
  ).toBe(1800);

  // readSettings accepts up to MAX_DEADLINE_SECONDS (3600) and rejects out-of-range values
  expect(readSettings({ ...defaultSettings, deadlineSeconds: 1800 }).deadlineSeconds).toBe(1800);
  expect(() =>
    readSettings({ ...defaultSettings, deadlineSeconds: MAX_DEADLINE_SECONDS + 1 }),
  ).toThrow();
});
