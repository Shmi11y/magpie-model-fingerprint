import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { startServer } from '../src/server';
import { combined } from '../src/strategy';
import { prompts, probeOutcome } from '../src/probes';
import { defaultSettings, readSettings } from '../src/run-settings';
import { requestsPerTarget, type Job, type ProbeMethod } from '../src/types';
import { MethodPicker, ProbeReply, svgPreview } from '../web/method';
import { VerdictBadge, VerdictEvidence } from '../web/account-verdict';

test('Ciallo checks kaomoji, not ordinary emoji, punctuation or a repetition of the prompt', () => {
  for (const s of [
    'Ciallo～(∠・ω< )⌒☆',
    '（＾▽＾）',
    '(≧∇≦)ﾉ',
    '(｡•̀ᴗ-)✧',
    '(^_^)/',
    '(*´▽｀*)',
    '^_^',
  ])
    expect(probeOutcome('ciallo', s)).toBe('passed');
  for (const s of ['ciallo!', '你好 😊', 'Hello (world)!', 'Ciallo（你好）'])
    expect(probeOutcome('ciallo', s)).toBe('missed');
});
test('Dingdong checks for 大狗叫, merges with Ciallo into unified quick test, and MethodPicker categorizes methods', () => {
  expect(prompts.dingdong).toBe('叮咚鸡');
  expect(requestsPerTarget('quick')).toBe(2);
  for (const s of [
    '大狗叫',
    '大狗叫！',
    '叮咚鸡，大狗叫，袋鼠鸡，小狗叫',
    '叮咚鸡！🐔🔔\n大狗大狗，叫叫叫！',
    '大狗大狗叫叫叫',
  ])
    expect(probeOutcome('dingdong', s)).toBe('passed');
  for (const s of ['你好', '汪汪汪', '大狗', '小狗叫', '叮咚鸡'])
    expect(probeOutcome('dingdong', s)).toBe('missed');

  const quickPass = combined(
    {
      id: 'q-pass',
      target: { model: 'codex/gpt-5.5', account: 'a1' },
      api: 'responses',
      state: 'completed',
      strategy: 'quick',
      steps: [
        { method: 'ciallo', start: 0, count: 1, state: 'completed', verdict: { automatic: 'pending', reason: 'probe', probe: 'passed' } },
        { method: 'dingdong', start: 1, count: 1, state: 'completed', verdict: { automatic: 'pending', reason: 'probe', probe: 'passed' } },
      ],
      samples: [],
      provenance: [],
      analysis: null,
      error: null,
    },
    false,
  );
  expect(quickPass).toMatchObject({ automatic: 'normal', probe: 'passed' });

  const quickDegraded = combined(
    {
      id: 'q-deg',
      target: { model: 'codex/gpt-5.5', account: 'a1' },
      api: 'responses',
      state: 'completed',
      strategy: 'quick',
      steps: [
        { method: 'ciallo', start: 0, count: 1, state: 'completed', verdict: { automatic: 'pending', reason: 'probe', probe: 'passed' } },
        { method: 'dingdong', start: 1, count: 1, state: 'completed', verdict: { automatic: 'degraded', reason: 'probe', probe: 'missed' } },
      ],
      samples: [],
      provenance: [],
      analysis: null,
      error: null,
    },
    false,
  );
  expect(quickDegraded).toMatchObject({ automatic: 'degraded', probe: 'missed' });

  const pickerHtml = renderToStaticMarkup(
    <MethodPicker method="fingerprint" locale="zh-Hans" onChange={() => {}} />,
  );
  expect(pickerHtml).toContain('模型指纹');
  expect(pickerHtml).toContain('快速测试');
  expect(pickerHtml).toContain('专项评测');
  expect(pickerHtml).not.toContain('自由组合');
  expect(pickerHtml).not.toContain('智能检测');

  const passBadge = renderToStaticMarkup(
    <VerdictBadge
      method="quick"
      locale="zh-Hans"
      verdict={{ automatic: 'normal', reason: 'probe', probe: 'passed' }}
    />,
  );
  expect(passBadge).toContain('快测正常');
  const missBadge = renderToStaticMarkup(
    <VerdictBadge
      method="quick"
      locale="zh-Hans"
      verdict={{ automatic: 'degraded', reason: 'probe', probe: 'missed' }}
    />,
  );
  expect(missBadge).toContain('疑似降智');

  const replyHtml = renderToStaticMarkup(
    <ProbeReply
      locale="zh-Hans"
      result={{
        id: 'dd-1',
        target: { model: 'codex/gpt-5.5', account: 'a1' },
        api: 'responses',
        state: 'completed',
        probeMethod: 'dingdong',
        samples: [{ state: 'complete', text: '大狗叫', raw_text: '大狗叫', count: 0, expected_count: 0, first_byte_ms: 100, response_model: 'gpt-5.5', response_id: 'r1', error: null }],
        provenance: [],
        analysis: null,
        error: null,
        verdict: { automatic: 'pending', reason: 'probe', probe: 'passed' },
      }}
    />,
  );
  expect(replyHtml).toContain('检出「大狗叫」');

  const dingdongEv = renderToStaticMarkup(
    <VerdictEvidence
      locale="zh-Hans"
      method="dingdong"
      verdict={{ automatic: 'degraded', reason: 'probe', probe: 'missed' }}
    />,
  );
  expect(dingdongEv).toContain('叮咚鸡快测');
  expect(dingdongEv).not.toContain('Ciallo');
});
test('fixed puzzle answer and single line JSON are checked independently', () => {
  expect(probeOutcome('carwash', '开车。')).toBe('passed');
  expect(probeOutcome('carwash', '走路，不用开车')).toBe('missed');
  // No cross-flavour pair if either shape has only melon or both lack one flavour.
  const totals: number[] = [];
  for (let round = 0; round <= 24; round++)
    for (let star = 0; star <= 17; star++) {
      if (round <= 8 || star <= 4 || (round <= 17 && star <= 10) || (round <= 15 && star <= 11))
        continue;
      totals.push(round + star);
    }
  expect(probeOutcome('candy', String(Math.min(...totals)))).toBe('passed');
  for (const s of ['22', '21 or 19', '121', '21 + 2'])
    expect(probeOutcome('candy', s)).toBe('missed');
  expect(probeOutcome('format', '{"odd": [9, 25]}')).toBe('passed');
  for (const s of [
    '{"odd":[25,9]}',
    '{"odd":[9,25],"other":1}',
    '{\n"odd":[9,25]}',
    'Answer {"odd":[9,25]}',
  ])
    expect(probeOutcome('format', s)).toBe('missed');
});
test('SVG is only previewed in image mode for manual judgement', () => {
  const svg = '<svg viewBox="0 0 8 8"><circle r="2"/></svg>';
  expect(svgPreview(svg)).toStartWith('data:image/svg+xml');
  expect(probeOutcome('pelican', svg)).toBe('visual');
  expect(probeOutcome('pelican', '<svg>')).toBe('missed');
  for (const s of [
    '<script/>',
    '<path onload="alert(1)"/>',
    '<foreignObject/>',
    '<image href="https://example.com"/>',
    '<rect fill="url(https://example.com)"/>',
  ])
    expect(svgPreview('<svg>' + s + '</svg>')).toBeUndefined();
});
test('old plans remain fingerprint tests and selectors show relative usage', () => {
  expect(requestsPerTarget(readSettings(defaultSettings).method)).toBe(3);
  expect(() => readSettings({ ...defaultSettings, method: 'unknown' as ProbeMethod })).toThrow();
  for (const method of Object.keys(prompts) as ProbeMethod[]) {
    expect(requestsPerTarget(method)).toBe(1);
    const html = renderToStaticMarkup(
      <MethodPicker method={method} locale="zh-Hans" onChange={() => {}} />,
    );
    if (method === 'ciallo' || method === 'dingdong') {
      expect(html).toContain('快速测试');
      expect(html).toContain('极低');
    } else {
      expect(html).toContain('1 次请求');
      expect(html).toContain('预计消耗');
    }
  }
});
test('manual, all-account and schedule flows use one fresh pinned chat per target without a reference bank', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'probe-test-'));
  const model = 'codex/model';
  const calls: { session: string | null; pin: string | null; body: any }[] = [];
  let reply = 'Ciallo～(∠・ω< )⌒☆',
    mode = 'ok';
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method !== 'POST') {
        if (path === '/v1/models')
          return Response.json({ data: [{ id: model, native_endpoints: ['/v1/responses'] }] });
        if (path === '/v1/magpie/quotas')
          return Response.json({
            data: ['alpha', 'beta'].map((user) => ({
              user,
              provider: 'codex',
              kind: 'subscription',
              name: 'Codex',
            })),
          });
        return Response.json({ route: null });
      }
      calls.push({
        pin: req.headers.get('x-magpie-account'),
        session: req.headers.get('x-magpie-session'),
        body: await req.json(),
      });
      if (mode === 'timeout') return new Response('', { status: 504 });
      if (mode === 'quota' || mode === 'rate')
        return Response.json(
          { error: { code: mode === 'quota' ? 'insufficient_quota' : 'rate_limit_exceeded' } },
          { status: 429 },
        );
      if (path.endsWith('/messages'))
        return Response.json({ content: [{ type: 'text', text: reply }], stop_reason: 'end_turn' });
      if (path.endsWith('/chat/completions'))
        return Response.json({ choices: [{ message: { content: reply }, finish_reason: 'stop' }] });
      const frames: any[] = [{ type: 'response.output_text.delta', delta: reply }];
      if (mode === 'refusal') frames.push({ type: 'response.refusal.delta', delta: 'blocked' });
      if (mode !== 'truncated')
        frames.push({ type: 'response.completed', response: { status: 'completed' } });
      return new Response(frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  let service: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    const uiDir = join(dir, 'ui');
    await mkdir(uiDir);
    await writeFile(join(uiDir, 'index.html'), '<head></head>');
    service = await startServer({
      port: 0,
      dataDir: dir,
      uiDir,
      gateway: 'http://127.0.0.1:' + gateway.port,
      bankSource: 'http://127.0.0.1:9/',
    });
    const base = 'http://127.0.0.1:' + service.port;
    const html = await (await fetch(base)).text();
    const token = JSON.parse(html.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]).token;
    const api = async (path: string, body?: object) => {
      const res = await fetch(base + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    };
    const run = async (method: ProbeMethod, protocol = 'responses', all = false) => {
      const settings = { ...defaultSettings, paceSeconds: 0, method, api: protocol, strict: true };
      let job = (await (all
        ? api('jobs?scope=all', { model, count: 2, settings })
        : api('jobs', { ...settings, targets: [{ model, account: 'alpha' }] }))) as Job;
      for (let n = 0; ['running', 'queued'].includes(job.state) && n < 300; n++) {
        await Bun.sleep(10);
        job = (await api('jobs/' + job.id)) as Job;
      }
      expect(job.challenges).toHaveLength(1);
      expect(job.config.method).toBe(method);
      return job.results;
    };
    const both = await run('ciallo', 'responses', true);
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.pin).sort()).toEqual(['alpha', 'beta']);
    expect(new Set(calls.map((c) => c.session)).size).toBe(2);
    for (const { body, session } of calls) {
      expect(session).toBeTruthy();
      expect(body.input).toEqual([{ role: 'user', content: 'ciallo' }]);
      expect(body.store).toBe(false);
      expect(body.previous_response_id).toBeUndefined();
    }
    for (const r of both) {
      expect(r.verdict).toMatchObject({ automatic: 'pending', probe: 'passed' });
      expect(r.analysis).toBeFalsy();
    }
    reply = 'Hello!';
    const [miss] = await run('ciallo');
    expect(miss.verdict).toMatchObject({ automatic: 'degraded', probe: 'missed' });
    expect(((await api('jobs')) as Job[])[0].changes).toEqual([
      { resultId: miss.id, from: 'passed', to: 'degraded' },
    ]);
    expect(
      renderToStaticMarkup(
        <VerdictBadge method="ciallo" locale="zh-Hans" verdict={miss.verdict!} />,
      ),
    ).toContain('疑似降智');
    expect(renderToStaticMarkup(<ProbeReply result={miss} locale="zh-Hans" />)).toContain(
      '未检出颜文字',
    );
    for (const [method, protocol, answer] of [
      ['format', 'messages', '{"odd":[9,25]}'],
      ['candy', 'chat_completions', '21'],
      ['carwash', 'responses', '开车'],
      ['pelican', 'responses', '<svg><path/></svg>'],
    ] as const) {
      reply = answer;
      const [r] = await run(method, protocol);
      expect(r.verdict?.probe).toBe(method === 'pelican' ? 'visual' : 'passed');
      expect(((await api('jobs')) as Job[])[0].changes).toEqual([]);
      const body = calls.at(-1)!.body;
      expect(body.input ?? body.messages).toEqual([{ role: 'user', content: prompts[method] }]);
    }
    for (mode of ['quota', 'rate', 'refusal', 'truncated', 'empty', 'timeout']) {
      reply = mode === 'empty' ? '' : '^_^';
      const [r] = await run('ciallo');
      expect(r.verdict?.automatic).toBe('failed');
      expect(r.verdict?.probe).toBeUndefined();
      expect(r.verdict?.failure).toBe(mode === 'quota' ? 'quota' : 'rate');
    }
    const schedule = await api('monitor', {
      action: 'convert',
      models: [model],
      base: 0,
      settings: { ...defaultSettings, paceSeconds: 0, method: 'ciallo' },
    });
    expect(schedule).toMatchObject({ config: { method: 'ciallo' }, intervalMinutes: 300 });
    mode = 'ok';
    reply = '^_^';
    const previous = calls.length;
    await api('monitor', { action: 'run' });
    let round: Job | undefined;
    for (let n = 0; n < 300; n++) {
      await Bun.sleep(10);
      round = ((await api('jobs')) as Job[]).find((j) => j.preset && j.state === 'completed');
      if (round) break;
    }
    expect(round?.config.method).toBe('ciallo');
    expect(round?.results.map((r) => r.verdict?.probe)).toEqual(['passed', 'passed']);
    expect(round?.changes).toHaveLength(1);
    expect(round?.changes?.[0]).toMatchObject({ from: 'rate', to: 'passed' });
    expect(calls).toHaveLength(previous + 2);
    expect(new Set(calls.map((c) => c.session)).size).toBe(calls.length);
    expect(calls.slice(previous).every((c) => c.body.input[0].content === 'ciallo')).toBe(true);
  } finally {
    await service?.close();
    gateway.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);
