import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  matchVisionCode,
  randomFourDigits,
  renderDigitsPngBase64,
} from '../src/vision-captcha';
import { probeOutcome } from '../src/probes';
import { requestProbe } from '../src/probe-request';
import { Gateway } from '../src/gateway';
import { assessAccount } from '../src/verdict';
import { createJob, runJob } from '../src/detector';
import { buildFingerprintConclusion } from '../src/fingerprint-verdict';
import { auditProtocol } from '../src/protocol-audit';
import { combined } from '../src/strategy';
import { accountTimelineBars } from '../src/health';
import { Store } from '../src/store';
import { defaultSettings } from '../src/run-settings';
import { methodLabel, ProbeReply } from '../web/method';
import { Evidence } from '../web/comparison';
import { ConvertPlan } from '../web/run-options';
import type { Job, TargetResult } from '../src/types';

test('vision captcha renders a valid PNG binary and matches unambiguous 4-digit replies', () => {
  const code = randomFourDigits();
  expect(code).toMatch(/^\d{4}$/);
  const b64 = renderDigitsPngBase64('4829');
  const buf = Buffer.from(b64, 'base64');
  // PNG magic header
  expect([...buf.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(buf.length).toBeGreaterThan(100);

  expect(matchVisionCode('4829', '4829')).toBe(true);
  expect(matchVisionCode('The number is 4829.', '4829')).toBe(true);
  expect(matchVisionCode('4829 or 1234', '4829')).toBe(false);
  expect(matchVisionCode('9999', '4829')).toBe(false);
});

test('probeOutcome grades toolcall and vision probes accurately', () => {
  expect(
    probeOutcome('toolcall', '{"tool":"fp_echo_code","args":{"code":"FP7391","n":42}}'),
  ).toBe('passed');
  expect(
    probeOutcome('toolcall', '{"tool":"fp_echo_code","args":{"code":"WRONG","n":42}}'),
  ).toBe('missed');
  expect(probeOutcome('toolcall', 'I cannot call tools.')).toBe('missed');

  expect(probeOutcome('vision', '7319', '7319')).toBe('passed');
  expect(probeOutcome('vision', '1234', '7319')).toBe('missed');
  expect(probeOutcome('vision', '7319')).toBe('missed');
});

test('requestProbe sends native tool schemas and vision PNG data URIs and parses responses', async () => {
  const seen: Record<string, any>[] = [];
  const srv = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as Record<string, any>;
      seen.push(body);
      if (body.tools) {
        return Response.json({
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'fp_echo_code',
                      arguments: '{"code":"FP7391","n":42}',
                    },
                  },
                ],
              },
            },
          ],
        });
      }
      return Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: '6042' },
          },
        ],
      });
    },
  });
  try {
    const base = {
      baseUrl: `http://127.0.0.1:${srv.port}/v1`,
      apiKey: 'sk-test',
      model: 'openai/gpt-5',
      api: 'chat_completions' as const,
      stream: false,
    };
    const tcSample = await requestProbe(base, 'call tool', new AbortController().signal, {
      probeMethod: 'toolcall',
    });
    expect(tcSample.state).toBe('complete');
    expect(probeOutcome('toolcall', tcSample.text)).toBe('passed');
    expect(seen[0].tools?.[0]?.function?.name).toBe('fp_echo_code');

    const vSample = await requestProbe(base, 'read digits', new AbortController().signal, {
      probeMethod: 'vision',
      visionCode: '6042',
    });
    expect(vSample.state).toBe('complete');
    expect(probeOutcome('vision', vSample.text, '6042')).toBe('passed');
    const content = seen[1].messages?.[0]?.content;
    expect(Array.isArray(content)).toBe(true);
    expect(content[1]?.image_url?.url).toStartWith('data:image/png;base64,');
  } finally {
    srv.stop(true);
  }
});

test('Gateway.routeGroups extracts routing group members matching known models', async () => {
  const gw = new Gateway('http://127.0.0.1:1');
  const models = [
    { id: 'codex/gpt-5', name: 'GPT-5', provider: 'codex', efforts: [], nativeEndpoints: [] },
    { id: 'anthropic/claude-4', name: 'Claude 4', provider: 'anthropic', efforts: [], nativeEndpoints: [] },
  ];
  const groups = await gw.routeGroups(
    [
      {
        id: 'group/fast-mix',
        name: 'Fast Mix',
        members: ['codex/gpt-5', { provider: 'anthropic', model: 'claude-4' }, 'missing/x'],
      },
    ],
    models,
  );
  const hit = groups.find((g) => g.id === 'group/fast-mix');
  expect(hit?.name).toBe('Fast Mix');
  expect(hit?.members).toEqual(['codex/gpt-5', 'anthropic/claude-4']);
});

test('ProbeReply renders expected call and vision digits for new capability probes', () => {
  expect(methodLabel('toolcall', 'zh-Hans')).toBe('工具调用');
  expect(methodLabel('vision', 'zh-Hans')).toBe('视觉防丢图');
  const visionRes: TargetResult = {
    id: 'r-v',
    target: { model: 'openai/gpt-5' },
    api: 'chat_completions',
    state: 'completed',
    probeMethod: 'vision',
    visionCode: '4829',
    samples: [
      {
        state: 'complete',
        text: '4829',
        raw_text: '4829',
        count: 0,
        expected_count: 0,
        first_byte_ms: 300,
        response_model: 'gpt-5',
        response_id: null,
        error: null,
      },
    ],
    provenance: [],
    analysis: null,
    error: null,
  };
  const html = renderToStaticMarkup(<ProbeReply result={visionRes} locale="zh-Hans" />);
  expect(html).toContain('图片随机数字');
  expect(html).toContain('4829');
});

test('1-round fingerprint verdict scores normally instead of marking failed', () => {
  const res: TargetResult = {
    id: 'r-1',
    target: { model: 'codex/gpt-5.4', account: 'a@example.com' },
    api: 'responses',
    state: 'completed',
    sampleLeaders: ['gpt-5.4'],
    referenceFound: true,
    samples: [
      {
        state: 'complete',
        text: '1, 2, 3',
        raw_text: '1, 2, 3',
        count: 3,
        expected_count: 3,
        first_byte_ms: 200,
        response_model: 'gpt-5.4',
        response_id: 'resp-1',
        error: null,
      },
    ],
    provenance: [{ session: 's1', requestedModel: 'codex/gpt-5.4', sentAt: Date.now() }],
    analysis: {
      decision: 'scored',
      used_outputs: 1,
      probability_status: 'reference_calibrated',
      results: [
        { model: 'gpt-5.4', display_name: 'GPT-5.4', family: 'gpt', family_name: 'GPT', score: 4.1, probability: 0.94 },
        { model: 'gpt-5.4-mini', display_name: 'GPT-5.4 Mini', family: 'gpt', family_name: 'GPT', score: 1.2, probability: 0.06 },
      ],
    } as any,
    error: null,
  };
  const v = assessAccount(res);
  expect(v?.automatic).toBe('normal');
  expect(v?.reason).toBe('match');
});

test('multi-target auto-escalate isolates escalation to the suspicious target only', async () => {
  const models = [
    { id: 'codex/gpt-5.4', name: 'GPT-5.4', provider: 'codex', efforts: [], nativeEndpoints: ['responses'] },
  ];
  const accounts = [
    { id: 'bad@ex.com', name: 'bad', provider: 'codex' },
    { id: 'good@ex.com', name: 'good', provider: 'codex' },
  ];
  const job = createJob(
    {
      ...defaultSettings,
      method: 'fingerprint',
      fingerprintRounds: 'auto',
      strict: true,
      targetParallel: 1,
      sampleParallel: 1,
      paceSeconds: 0,
      targets: [
        { model: 'codex/gpt-5.4', account: 'bad@ex.com' },
        { model: 'codex/gpt-5.4', account: 'good@ex.com' },
      ],
    },
    models,
    '2026-12-22',
    accounts,
  );
  const fakeDetector: any = {
    analyze(samples: { text: string }[]) {
      const isBad = samples[0]?.text === 'BAD';
      return {
        decision: 'scored',
        used_outputs: samples.length,
        probability_status: 'reference_calibrated',
        results: isBad
          ? [
              { model: 'gpt-5.4-mini', display_name: 'GPT-5.4 Mini', family: 'gpt', family_name: 'GPT', score: 3.9, probability: 0.92 },
              { model: 'gpt-5.4', display_name: 'GPT-5.4', family: 'gpt', family_name: 'GPT', score: 1.1, probability: 0.08 },
            ]
          : [
              { model: 'gpt-5.4', display_name: 'GPT-5.4', family: 'gpt', family_name: 'GPT', score: 4.5, probability: 0.96 },
              { model: 'gpt-5.4-mini', display_name: 'GPT-5.4 Mini', family: 'gpt', family_name: 'GPT', score: 1.0, probability: 0.04 },
            ],
      };
    },
  };
  await runJob(job, {
    detector: fakeDetector,
    signal: new AbortController().signal,
    sampleEndpoint: (r) => ({ baseUrl: 'http://127.0.0.1:1', apiKey: r.target.account || '' }),
    onUpdate: () => {},
    sample: async (cfg, ch) => ({
      state: 'complete',
      text: cfg.apiKey === 'bad@ex.com' ? 'BAD' : 'GOOD',
      raw_text: cfg.apiKey === 'bad@ex.com' ? 'BAD' : 'GOOD',
      count: ch.expected_count,
      expected_count: ch.expected_count,
      first_byte_ms: 100,
      response_model: 'gpt-5.4',
      response_id: 'r',
      error: null,
    }),
  });
  expect(job.results[0].escalatedFrom).toBe(1);
  expect(job.results[0].samples.length).toBe(3);
  expect(job.results[0].state).toBe('completed');
  expect(job.results[1].escalatedFrom).toBeUndefined();
  expect(job.results[1].samples.length).toBe(1);
  expect(job.results[1].state).toBe('completed');
});

test('buildFingerprintConclusion distinguishes mini/older variants from exact matches', () => {
  const mk = (targetModel: string, topModel: string, family = 'gpt'): TargetResult => ({
    id: 'r',
    target: { model: targetModel },
    api: 'responses',
    state: 'completed',
    samples: [],
    provenance: [],
    analysis: {
      decision: 'scored',
      used_outputs: 3,
      probability_status: 'reference_calibrated',
      results: [
        { model: topModel, display_name: topModel, family, family_name: family.toUpperCase(), score: 4, probability: 0.9 },
      ],
    } as any,
    error: null,
  });
  expect(buildFingerprintConclusion(mk('codex/gpt-5.4', 'gpt-5.4-mini', 'gpt'), ['gpt-5.4', 'gpt-5.4-mini'])?.kind).toBe(
    'family-downgrade',
  );
  expect(
    buildFingerprintConclusion(mk('anthropic/claude-opus-4-6', 'claude-opus-4', 'claude'), ['claude-opus-4-6', 'claude-opus-4'])
      ?.kind,
  ).toBe('family-downgrade');
  expect(
    buildFingerprintConclusion(mk('anthropic/claude-sonnet-4.6', 'claude-sonnet-4-6', 'claude'), ['claude-sonnet-4.6'])?.kind,
  ).toBe('match');
});

test('auditProtocol aligns sample index with provenance when an earlier sample failed', () => {
  const r: TargetResult = {
    id: 'r-audit',
    target: { model: 'codex/gpt-5.4' },
    api: 'responses',
    state: 'failed',
    samples: [
      { state: 'failed', text: '', raw_text: '', count: 0, expected_count: 100, first_byte_ms: null, response_model: null, response_id: null, error: 'HTTP 500' },
      { state: 'complete', text: 'x'.repeat(150), raw_text: 'x'.repeat(150), count: 100, expected_count: 100, first_byte_ms: 200, response_model: 'gpt-5.4', response_id: '2', error: null },
    ],
    provenance: [
      { session: 's0', requestedModel: 'codex/gpt-5.4', sentAt: 1000, finishedAt: 2500, streamChunks: 1, streamSpanMs: 0 },
      { session: 's1', requestedModel: 'codex/gpt-5.4', sentAt: 3000, finishedAt: 4500, streamChunks: 20, streamSpanMs: 1200, usage: { input: 10, output: 20 } },
    ],
    analysis: null,
    error: 'HTTP 500',
  };
  const audit = auditProtocol(r);
  expect(audit.checks.find((c) => c.id === 'fakeStream')?.passed).toBe(true);
});

test('requestProbe strips Anthropic thinking fields on toolcall to prevent HTTP 400', async () => {
  let seenBody: Record<string, any> | undefined;
  const srv = Bun.serve({
    port: 0,
    async fetch(req) {
      seenBody = (await req.json()) as Record<string, any>;
      return Response.json({
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'tu_1', name: 'fp_echo_code', input: { code: 'FP7391', n: 42 } }],
      });
    },
  });
  try {
    const sample = await requestProbe(
      {
        baseUrl: `http://127.0.0.1:${srv.port}/v1`,
        apiKey: 'sk-ant-test',
        model: 'anthropic/claude-sonnet-4-6',
        api: 'messages',
        effort: 'high',
        stream: false,
      },
      'call tool',
      new AbortController().signal,
      { probeMethod: 'toolcall' },
    );
    expect(seenBody?.thinking).toBeUndefined();
    expect(seenBody?.output_config).toBeUndefined();
    expect(seenBody?.tool_choice).toEqual({ type: 'tool', name: 'fp_echo_code' });
    expect(probeOutcome('toolcall', sample.text)).toBe('passed');
  } finally {
    srv.stop(true);
  }
});

test('combined marks passing combo of toolcall + vision as passed, not visual', () => {
  const r: TargetResult = {
    id: 'r-combo',
    target: { model: 'codex/gpt-5.4', account: 'a@ex.com' },
    api: 'responses',
    strategy: 'combo',
    state: 'completed',
    steps: [
      { method: 'toolcall', start: 0, count: 1, state: 'completed', verdict: { automatic: 'pending', reason: 'probe', probe: 'passed' } },
      { method: 'vision', start: 1, count: 1, state: 'completed', visionCode: '4829', verdict: { automatic: 'pending', reason: 'probe', probe: 'passed' } },
    ],
    samples: [],
    provenance: [],
    analysis: null,
    error: null,
  };
  expect(combined(r, false).probe).toBe('passed');
});

test('accountTimelineBars skips quota-empty and undecided pending checks', () => {
  const mkJob = (id: string, verdict: TargetResult['verdict']): Job => ({
    id,
    createdAt: '2026-12-22T10:00:00Z',
    finishedAt: '2026-12-22T10:01:00Z',
    state: 'completed',
    config: { ...defaultSettings, targets: [{ model: 'codex/gpt-5.4', account: 'u1' }] },
    challenges: [],
    bank: { builtAt: '2026-12-22', sdk: '0.2.0' },
    results: [
      {
        id: 'res-' + id,
        target: { model: 'codex/gpt-5.4', account: 'u1' },
        api: 'responses',
        state: 'completed',
        samples: [],
        provenance: [],
        analysis: null,
        error: null,
        verdict,
      },
    ],
  });
  const bars = accountTimelineBars(
    [
      mkJob('j1', { automatic: 'failed', reason: 'run-failed', failure: 'quota' }),
      mkJob('j2', { automatic: 'pending', reason: 'probe', probe: 'visual' }),
      mkJob('j3', { automatic: 'normal', reason: 'match' }),
    ],
    'codex',
    'u1',
  );
  expect(bars.length).toBe(1);
  expect(bars[0].jobId).toBe('j3');
});

test('Store.clear(true) preserves protected jobs and removes unprotected ones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-store-'));
  try {
    const store = new Store(dir);
    await store.load();
    const base: Job = {
      id: 'j-open',
      createdAt: new Date().toISOString(),
      state: 'completed',
      config: { ...defaultSettings, targets: [] },
      challenges: [],
      results: [],
      bank: { builtAt: '', sdk: '0.2.0' },
    };
    const kept: Job = { ...base, id: 'j-protected', protected: true };
    store.jobs.set(base.id, base);
    store.jobs.set(kept.id, kept);
    await store.save(base);
    await store.save(kept);
    await store.clear(true);
    expect(store.jobs.has('j-open')).toBe(false);
    expect(store.jobs.has('j-protected')).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ConvertPlan renders without native <form> element for Magpie sandbox safety', () => {
  const html = renderToStaticMarkup(
    <ConvertPlan
      locale="zh-Hans"
      model="gpt-5.4"
      provider="codex"
      accounts={2}
      settings={defaultSettings}
      disabled={false}
      onSave={async () => {}}
      onCancel={() => {}}
    />,
  );
  expect(html).not.toContain('<form');
});

test('Evidence renders quota snapshot time and estimated reset time for quota-skipped targets', () => {
  const skippedRes: TargetResult = {
    id: 'r-skip',
    target: { model: 'codex/gpt-6.3-astra', account: 'u@example.com' },
    api: 'responses',
    state: 'completed',
    skip: 'quota',
    quota: {
      state: 'empty',
      readAt: Date.parse('2026-12-22T15:08:41Z'),
      validUntil: Date.parse('2026-12-22T15:32:26Z'),
    },
    samples: [],
    provenance: [],
    analysis: null,
    error: null,
  };
  const html = renderToStaticMarkup(<Evidence r={skippedRes} locale="zh-Hans" />);
  expect(html).toContain('已跳过');
  expect(html).toContain('无额度');
  expect(html).toContain('快照');
  expect(html).toContain('后恢复');
});
