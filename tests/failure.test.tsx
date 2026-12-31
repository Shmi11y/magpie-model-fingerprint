import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { demoAccounts, demoHistory, demoModels } from '../src/demo';
import { classifyFailure, failureCauses } from '../src/failure';
import { addAccountVerdicts, assessAccount } from '../src/verdict';
import { changesFor } from '../src/account-monitor';
import { AccountVerdicts } from '../web/account-verdict';
import { EvidencePanel } from '../web/monitor-evidence';
import { AlertCenter } from '../web/telemetry';

test('explicit quota, rate, overload and timeout errors vs ambiguous 429', () => {
  for (const msg of [
    'ChatGPT: The usage limit has been reached (429: you can retry your request).',
    'usage_limit_reached',
    'insufficient_quota',
    'You exceeded your current quota',
    '账号额度已用完',
    '余额不足',
    'billing_hard_limit_reached',
  ])
    expect(classifyFailure({ error: { message: msg } }, 429)).toBe('quota');
  expect(classifyFailure('{"error":{"code":"rate_limit_exceeded"}}', 429)).toBe('rate');
  expect(classifyFailure('请求过于频繁')).toBe('rate');
  expect(classifyFailure('Our servers are currently overloaded.')).toBe('overload');
  expect(classifyFailure('request timed out')).toBe('timeout');
  expect(classifyFailure('', 504)).toBe('timeout');
  expect(classifyFailure('HTTP 429: Magpie returned HTTP 429.')).toBe('limited');
  expect(classifyFailure({ output: 'insufficient_quota' }, 429)).toBe('limited');
  expect(classifyFailure('Too few valid numbers: 429')).toBeUndefined();
  expect(classifyFailure('request failed', 503)).toBe('unavailable503');
  expect(classifyFailure('Selected model is at capacity.', 503)).toBe('overload');
  expect(classifyFailure('模型满载')).toBe('overload');
  expect(classifyFailure('The model refused the request.')).toBe('blocked');
});

function failed(message: string) {
  const job = demoHistory();
  job.state = 'failed';
  job.results.length = 1;
  const r = job.results[0];
  r.state = 'failed';
  r.error = message;
  r.verdict = { automatic: 'failed', reason: 'run-failed' };
  addAccountVerdicts(job);
  return job;
}

test('historical failures appear in account rows, filters, attention and alerts', () => {
  const job = failed('usage_limit_reached');
  const r = job.results[0];
  job.alert = 'unread';
  job.changes = [{ resultId: r.id, to: 'failed' }];
  const html = renderToStaticMarkup(
    <>
      <AccountVerdicts
        provider="anthropic"
        onProviderChange={() => {}}
        availableModels={demoModels}
        accounts={demoAccounts}
        jobs={[job]}
        monitoredModels={[]}
        locale="zh-Hans"
        onChange={async () => {}}
        renderDetails={() => null}
      />
      <AlertCenter jobs={[job]} locale="zh-Hans" onRead={async () => {}} />
    </>,
  );
  expect(html).toContain('额度耗尽 · 1');
  expect(html.match(/verdict-badge quota/g)).toHaveLength(2);
  expect(html).toContain('alert-outcome">额度耗尽');
  expect(html).not.toContain('verdict-badge degraded');
  expect(r.verdict?.automatic).toBe('failed');
  r.verdict = {
    ...r.verdict!,
    failure: undefined,
    override: { status: 'normal', updatedAt: job.createdAt },
  };
  addAccountVerdicts(job);
  expect(r.verdict.override?.status).toBe('normal');
  expect(r.verdict.failure).toBe('quota');
});

test('mixed errors show both causes and keep cancellation, route mismatch and success distinct', () => {
  const job = failed('HTTP 429');
  const r = job.results[0];
  r.provenance[0].failure = 'overload';
  r.samples[1].error =
    'Invalid prompt: your prompt was flagged as potentially violating our usage policy.';
  r.samples[2].raw_text = 'insufficient_quota';
  r.verdict = assessAccount(r);
  expect(r.verdict?.failure).toBe('mixed');
  expect(failureCauses(r)).toEqual(['overload', 'blocked']);
  const html = renderToStaticMarkup(
    <EvidencePanel points={[{ job, result: r, verdict: r.verdict! }]} locale="zh-Hans" />,
  );
  expect(html).toContain('服务过载 · 请求被拒');
  r.samples[2].error = 'HTTP 429';
  expect(failureCauses(r)).toEqual(['overload', 'blocked', 'limited']);
  expect(assessAccount({ ...r, state: 'cancelled' })?.reason).toBe('cancelled');
  expect(assessAccount({ ...r, state: 'completed' })?.automatic).toBe('normal');
  r.provenance[0].mismatch = true;
  expect(assessAccount(r)).toEqual({ automatic: 'failed', reason: 'route-mismatch' });
});

test('only changes in failure cause and recovery notify again', () => {
  const a = failed('quota_exceeded');
  const b = failed('rate_limit_exceeded');
  const c = demoHistory();
  c.results.length = 1;
  addAccountVerdicts(c);
  expect(changesFor(b, [a])).toMatchObject([{ from: 'quota', to: 'rate' }]);
  expect(changesFor(b, [b])).toEqual([]);
  expect(changesFor(c, [b])).toMatchObject([{ from: 'rate', to: 'normal' }]);
});
