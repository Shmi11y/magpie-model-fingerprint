import { test, expect } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { startServer } from '../src/server';
import { prompts } from '../src/probes';
import { cases, gradeReply } from '../src/questions';
import { defaultSettings, readSettings } from '../src/run-settings';
import { cacheFixture } from './bank-fixture';
import {
  type Job,
  type ProbeMethod,
  type RunSettings,
  type Step,
  type TargetResult,
  requestRange,
} from '../src/types';
import { AccountVerdicts } from '../web/account-verdict';
import { combined, pickTwo, roundChecks } from '../src/strategy';
import { Comparison, Evidence, UsageReport } from '../web/comparison';
import { StrategyOptions } from '../web/strategy-options';
import { svgPreview } from '../web/method';
import { RequestBudget, readUsage, retryTime } from '../src/budget';
import { quotaSnapshot, quotaChange } from '../src/quota';
import { demoHistory } from '../src/demo';
import { summarize, seriesByAccount } from '../src/evidence';

test('grading separates exact field values from formatting and preserves partial scores', () => {
  for (const method of Object.keys(cases) as (keyof typeof cases)[]) {
    expect(gradeReply(method, JSON.stringify(cases[method].expected))?.score).toBe(100);
    expect(gradeReply(method, '{}')?.score).toBe(0);
    expect(gradeReply(method, ' ')?.score).toBeUndefined();
  }
  expect(gradeReply('trace', '{"a":[1,3,3],"b":[1,4,5],"c":18}')).toMatchObject({
    score: 75,
    format: true,
    answer: 'partial',
  });
  expect(gradeReply('math', 'not JSON')?.answer).toBe('unknown');
  expect(gradeReply('format', '{\n"odd":[9,25]}')).toMatchObject({ answer: 'pass', format: false });
  expect(gradeReply('format', '{"odd":[],"odd":[9,25]}')?.format).toBe(false);
  expect(
    gradeReply('custom', 'abcde', { prompt: 'text', rule: 'contains', answer: 'bcd' })?.score,
  ).toBe(100);
  expect(
    gradeReply('custom', '{"x":1}', { prompt: 'text', rule: 'json', answer: '{"x":"1"}' })?.score,
  ).toBeLessThan(100);
  expect(gradeReply('custom', 'x', { prompt: 'text', rule: 'manual', answer: '' })).toBeUndefined();
  expect(gradeReply('ciallo', 'Hi')).toBeUndefined();
  expect(gradeReply('animation', '<svg/>')).toBeUndefined();
  expect(
    svgPreview('<svg><animateTransform attributeName="transform" type="rotate"/></svg>', true),
  ).toBeTruthy();
  expect(svgPreview('<svg><animateTransform attributeName="href"/></svg>', true)).toBeUndefined();
  expect(new Set(pickTwo(() => 0)).size).toBe(2);
  const round = crypto.randomUUID();
  expect(roundChecks(round, () => 0)).toEqual(roundChecks(round, () => 0.99));
});
test('independent expected values for new logic, code and ledger questions', () => {
  const liars = [];
  for (const A of [true, false])
    for (const B of [true, false])
      for (const C of [true, false])
        if (A === !B && B === (A !== C) && C === A) liars.push({ A, B, C });
  expect(liars).toEqual([cases.liars.expected]);
  const zebra = [];
  for (const A of [1, 2, 3, 4])
    for (const B of [1, 2, 3, 4])
      for (const C of [1, 2, 3, 4])
        for (const D of [1, 2, 3, 4])
          if (new Set([A, B, C, D]).size === 4 && D === B - 1 && A > B + 1 && [2, 3].includes(C))
            zebra.push({ A, B, C, D });
  expect(zebra).toEqual([cases.zebra.expected]);
  const a = [1, 2, 3],
    b = a.map((v, i) => {
      if (i === 0) a[1] += v;
      return v + i;
    }),
    c = b.reduce((s, v) => 2 * s + v, 0);
  expect({ a, b, c }).toEqual(cases.trace.expected);
  const values = Array.from({ length: 40 }, (_, i) => i + 1)
    .filter((i) => i % 3 !== 0 && (i + 4) % 7 !== 0)
    .map((i) => 7 * i + 44);
  expect(cases.ledger.expected).toEqual({
    sum: values.reduce((a, b) => a + b, 0),
    count: values.length,
    max: Math.max(...values),
  });
});
test('strategy validation, limits, estimates and manual editing', () => {
  expect(requestRange({ ...defaultSettings, method: 'smart' }, 13)).toBe('13–78');
  expect(
    requestRange(
      { ...defaultSettings, method: 'combo', selectedTests: ['ciallo', 'fingerprint'] },
      2,
    ),
  ).toBe('8');
  for (const s of [
    { method: 'combo', selectedTests: [] },
    { method: 'combo', selectedTests: ['math', 'math'] },
    { method: 'combo', selectedTests: ['smart'] },
    { method: 'custom' },
    { method: 'custom', question: { prompt: 'x', rule: 'json', answer: 'bad' } },
    { auditPercent: 101 },
    { accountLimit: -1 },
  ])
    expect(() => readSettings({ ...defaultSettings, ...s } as RunSettings)).toThrow();
  const html = renderToStaticMarkup(
    <StrategyOptions
      locale="zh-Hans"
      settings={{ ...defaultSettings, method: 'combo', selectedTests: ['math', 'custom'] }}
      change={() => {}}
    />,
  );
  expect(html).toContain('精确数学');
  expect(html).toContain('保存题目');
});
test('capability requires independent failures. Errors, conflicts, weak style and unavailable evidence cannot confirm it', () => {
  const step = (method: ProbeMethod, answer: string): Step => ({
    method,
    grade: gradeReply(method, answer),
    state: 'completed',
    start: 0,
    count: 1,
  });
  const pass = step('carwash', '开车'),
    wrong = step('ice', '{"water":1,"ice":2}'),
    other = step('carwash', '走路');
  const weak: Step = {
    method: 'ciallo',
    state: 'completed',
    start: 0,
    count: 1,
    verdict: { automatic: 'pending', reason: 'probe', probe: 'missed' },
  };
  const fp: Step = {
    method: 'fingerprint',
    state: 'completed',
    start: 3,
    count: 3,
    verdict: {
      automatic: 'degraded',
      reason: 'different',
      expected: { model: 'demo', probability: 0.01 },
      best: { model: 'other', probability: 0.99 },
    },
  };
  const r = (steps: Step[]) => ({
    ...demoHistory().results[0],
    steps,
    state: 'completed' as const,
  });
  expect(combined(r([weak, pass]), true).automatic).toBe('pending');
  expect(combined(r([weak, wrong, pass, fp]), true).automatic).toBe('pending');
  expect(combined(r([weak, wrong, other, fp]), true).automatic).toBe('degraded');
  expect(combined({ ...r([weak, wrong, other]), skip: 'budget' }, true).automatic).toBe('pending');
  expect(
    combined(r([wrong, other, { ...fp, verdict: { automatic: 'normal', reason: 'match' } }]), true)
      .automatic,
  ).toBe('pending');
  expect(
    combined(
      r([
        wrong,
        other,
        {
          ...fp,
          verdict: {
            automatic: 'normal',
            reason: 'match',
            sampleLeaders: ['demo', 'sibling', 'demo'],
            expected: { model: 'demo', probability: 0.88 },
            best: { model: 'demo', probability: 0.88 },
          },
        },
      ]),
      true,
    ).automatic,
  ).toBe('pending');
  expect(
    combined(
      {
        ...r([
          weak,
          {
            ...fp,
            verdict: {
              automatic: 'normal',
              reason: 'match',
              sampleLeaders: ['demo', 'sibling', 'demo'],
              expected: { model: 'demo', probability: 0.88 },
              best: { model: 'demo', probability: 0.88 },
            },
          },
        ]),
        recheck: true,
      },
      true,
    ).automatic,
  ).toBe('normal');
  const jobs = [0, 1].map((i) => {
    const j = demoHistory();
    j.createdAt = new Date(Date.now() - i * 60000).toISOString();
    j.state = 'completed';
    j.config.method = 'smart';
    j.questionVersion = '13.1';
    const result = r([wrong, other, fp]);
    result.verdict = combined(result, true);
    j.results = [result];
    return j;
  });
  const points = () => [...[...seriesByAccount(jobs).values()][0].values()][0];
  expect(summarize(points()).status).toBe('high');
  const recovery = [1, 2].map((i) => {
    const j = structuredClone(jobs[0]);
    j.createdAt = new Date(Date.now() + 60000 * i).toISOString();
    j.results[0].verdict = { automatic: 'normal', reason: 'combined' };
    return j;
  });
  jobs.unshift(recovery[0]);
  expect(summarize(points()).status).toBe('recovering');
  jobs.unshift(recovery[1]);
  expect(summarize(points()).recovered).toBe(true);
  jobs.splice(0, 2);
  jobs[1].questionVersion = 'old';
  expect(summarize(points()).status).toBe('degraded');
});
test('cached quota deltas require fresh, like-for-like windows and no resets', () => {
  const now = Date.now(),
    cache = (time: number, level: number, offset = 0) =>
      quotaSnapshot(
        {
          provider: 'codex',
          readAt: new Date(time).toISOString(),
          windows: [
            {
              name: '5 hours',
              remaining: level,
              resetsAt: new Date(now + 100000 + offset).toISOString(),
            },
          ],
        },
        now,
      );
  const before = cache(now - 3000, 80);
  expect(quotaChange(before, cache(now, 75), now - 1000)).toEqual([{ name: '5 hours', points: 5 }]);
  for (const after of [before, cache(now, 75, 5), cache(now, 83), undefined])
    expect(quotaChange(before, after, now - 1000)).toBeUndefined();
});
test('atomic daily reservations and Retry-After persist separately from history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-limit-'));
  try {
    const file = join(dir, 'budget.json');
    const r = demoHistory().results[0];
    const ledger = new RequestBudget(file);
    expect(await Promise.all([ledger.reserve(r, 3, 4), ledger.reserve(r, 3, 4)])).toEqual([
      undefined,
      'budget',
    ]);
    const now = Date.now();
    r.provenance = [
      { session: 'x', requestedModel: 'codex/x', sentAt: now, retryAt: retryTime('60', now) },
    ];
    await ledger.finish(r, now);
    const next = new RequestBudget(file);
    await next.load();
    expect(next.today()).toBe(3);
    expect(await next.reserve(r, 1, 4)).toBe('cooldown');
    expect(r.retryAt).toBe(now + 60000);
    const p = r.provenance[0];
    readUsage(p, { message: { usage: { input_tokens: 5, output_tokens: 0 } } });
    readUsage(p, { usage: { output_tokens: 6 } });
    expect(p.usage).toMatchObject({ input: 5, output: 6, total: 11 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('mixed smart round gates extra calls, excludes exhausted and failed accounts, tracks usage and keeps limits after history cleanup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-smart-'));
  const model = 'codex/demo-model';
  const accounts = ['fine', 'style', 'wrong', 'empty', 'limited'];
  let recoveredStyle = false;
  const calls: { pin: string; prompt: string }[] = [];
  const reset = new Date(Date.now() + 600000).toISOString();
  const gateway = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === '/v1/models')
        return Response.json({ data: [{ id: model, native_endpoints: ['/v1/chat/completions'] }] });
      if (path === '/v1/magpie/quotas')
        return Response.json({
          data: accounts.map((user) => ({
            provider: 'codex',
            kind: 'subscription',
            user,
            readAt: new Date(Date.now() - 1000).toISOString(),
            windows: [{ name: '5 hours', remaining: user === 'empty' ? 0 : 80, resetsAt: reset }],
          })),
        });
      if (req.method !== 'POST') return Response.json({ route: null });
      const pin = req.headers.get('x-magpie-account')!;
      const { messages } = await req.json();
      const prompt = messages[0].content;
      calls.push({ pin, prompt });
      if (pin === 'limited')
        return Response.json(
          { error: { code: 'rate_limit_exceeded' } },
          { status: 429, headers: { 'retry-after': '120' } },
        );
      const id = Object.keys(prompts).find((k) => prompts[k as ProbeMethod] === prompt);
      const correct =
        id === 'carwash'
          ? '开车'
          : id === 'candy'
            ? '21'
            : JSON.stringify(cases[id as keyof typeof cases]?.expected);
      const text =
        id === 'ciallo'
          ? pin === 'fine' || recoveredStyle
            ? 'Ciallo～(∠・ω< )⌒☆'
            : 'Hello!'
          : !id
            ? '1, 2, 3'
            : pin === 'wrong'
              ? id === 'carwash'
                ? '走路'
                : id === 'candy'
                  ? '18'
                  : '{}'
              : correct;
      const frames = [
        { choices: [{ delta: { content: text } }] },
        { choices: [{ finish_reason: 'stop', delta: {} }] },
        {
          choices: [],
          usage: {
            prompt_tokens: 17,
            completion_tokens: 9,
            completion_tokens_details: { reasoning_tokens: 4 },
            total_tokens: 26,
          },
        },
      ];
      return new Response(
        frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  let service: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    const uiDir = join(dir, 'ui');
    await mkdir(uiDir);
    await writeFile(join(uiDir, 'index.html'), '<head></head>');
    await writeFile(join(dir, 'reference.bin'), cacheFixture());
    service = await startServer({
      port: 0,
      dataDir: dir,
      uiDir,
      gateway: 'http://127.0.0.1:' + gateway.port,
      bankSource: 'http://127.0.0.1:9/',
    });
    const base = 'http://127.0.0.1:' + service.port;
    const token = JSON.parse(
      (await (await fetch(base)).text()).match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1],
    ).token;
    const api = async (path: string, body?: object, method = body ? 'POST' : 'GET') => {
      const res = await fetch(base + '/api/' + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    };
    const run = async (body: object) => {
      let job = (await api('jobs', body)) as Job;
      for (let n = 0; n < 500 && ['queued', 'running'].includes(job.state); n++) {
        await Bun.sleep(10);
        job = (await api('jobs/' + job.id)) as Job;
      }
      expect(job.error).toBeUndefined();
      return job;
    };
    const settings = { ...defaultSettings, paceSeconds: 0, method: 'smart', auditPercent: 0 };
    const job = await run({
      ...settings,
      targets: accounts.map((account) => ({ account, model })),
    });
    expect(accounts.map((id) => calls.filter((c) => c.pin === id).length)).toEqual([1, 3, 6, 0, 1]);
    const [fine, style, wrong, empty, limited] = job.results;
    expect(fine.verdict?.probe).toBe('passed');
    expect(style.verdict?.automatic).toBe('pending');
    expect(style.steps?.map((s) => s.grade?.score)).toEqual([undefined, 100, 100]);
    expect(wrong.steps?.at(-1)?.method).toBe('fingerprint');
    expect(style.steps?.map((s) => s.method)).toEqual(
      wrong.steps?.slice(0, 3).map((s) => s.method),
    );
    expect(empty.skip).toBe('quota');
    expect(limited.verdict?.failure).toBe('rate');
    expect(fine.provenance[0].usage).toEqual({ input: 17, output: 9, reasoning: 4, total: 26 });
    const html = renderToStaticMarkup(
      <>
        <Comparison jobs={[job]} locale="zh-Hans" />
        <Evidence r={style} locale="zh-Hans" />
        <UsageReport jobs={[job]} locale="zh-Hans" />
      </>,
    );
    for (const s of ['并排对比', '无额度', '100/100', '78 Token', '其中推理 12', '各方式平均消耗'])
      expect(html).toContain(s);
    const overview = renderToStaticMarkup(
      <AccountVerdicts
        provider="codex"
        onProviderChange={() => {}}
        jobs={[job]}
        accounts={accounts.map((id) => ({ id, name: id, provider: 'codex' }))}
        availableModels={[
          { id: model, name: 'Demo', provider: 'codex', efforts: [], nativeEndpoints: [] },
        ]}
        monitoredModels={[model]}
        locale="zh-Hans"
        onChange={async () => {}}
        renderDetails={() => null}
      />,
    );
    for (const s of ['能力 / 服务', '待复核', '服务正常']) expect(overview).toContain(s);
    const two = await run({
      ...settings,
      targets: ['limited', 'fine'].map((account) => ({ account, model })),
      auditPercent: 100,
      accountLimit: 4,
    });
    expect(two.results[0].skip).toBe('cooldown');
    expect(two.results[1].steps).toHaveLength(3);
    expect(two.results[1].audit).toBe(true);
    const mix = await run({
      ...settings,
      method: 'combo',
      targets: [{ account: 'style', model }],
      selectedTests: ['math', 'custom', 'fingerprint'],
      question: { prompt: 'only question', answer: 'private-answer', rule: 'exact' },
      accountLimit: 6,
    });
    expect(mix.results[0].skip).toBe('budget');
    expect(mix.results[0].steps).toHaveLength(2);
    expect(calls.at(-1)?.prompt).toBe('only question');
    expect(JSON.stringify(calls)).not.toContain('private-answer');
    recoveredStyle = true;
    const followup = await run({ ...settings, targets: [{ account: 'style', model }] });
    expect(followup.results[0].recheck).toBe(true);
    expect(followup.results[0].steps).toHaveLength(3);
    expect(followup.results[0].verdict?.automatic).toBe('normal');
    const plan = await api('monitor', {
      action: 'convert',
      base: 0,
      models: [model],
      settings: { ...settings, accountLimit: 4 },
    });
    expect(plan.intervalMinutes).toBe(300);
    expect(plan.config).toMatchObject({ method: 'smart', accountLimit: 4, auditPercent: 0 });
    expect((await api('bootstrap')).requestsToday).toBe(calls.length);
    await api('retention', { days: 30 });
    expect((await api('bootstrap')).retentionDays).toBe(30);
    await api('jobs', undefined, 'DELETE');
    const exhausted = await run({
      ...settings,
      accountLimit: 0,
      targets: [{ account: 'fine', model }],
    });
    expect(exhausted.results[0].skip).toBe('budget');
    expect(exhausted.results[0].provenance).toHaveLength(0);
  } finally {
    await service?.close();
    gateway.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);
