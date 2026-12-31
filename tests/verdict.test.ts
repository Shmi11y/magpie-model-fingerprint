import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoHistory } from '../src/demo';
import { bankHasModel } from '../src/external';
import { buildFingerprintConclusion, normalizeModelStem } from '../src/fingerprint-verdict';
import { canonicalModelId, stripModelPrefix } from '../src/model-id';
import { startServer } from '../src/server';
import { assessAccount } from '../src/verdict';
import type { Job, TargetResult } from '../src/types';

test('verdicts use calibrated evidence for the pinned account and exact reference model', () => {
  const [normal, different] = demoHistory().results;
  expect(assessAccount(normal)).toMatchObject({ automatic: 'normal', reason: 'match' });
  expect(assessAccount(different)).toMatchObject({ automatic: 'degraded', reason: 'different' });
  different.analysis!.results[0].probability = 0.79;
  expect(assessAccount(different)).toMatchObject({ automatic: 'pending', reason: 'uncertain' });
  expect(
    assessAccount({ ...normal, target: { ...normal.target, account: undefined } }),
  ).toBeUndefined();
  expect(
    assessAccount({ ...normal, target: { ...normal.target, model: 'anthropic/another-version' } }),
  ).toMatchObject({ automatic: 'pending', reason: 'missing-reference' });
  expect(
    assessAccount({ ...normal, analysis: { ...normal.analysis!, used_outputs: 2 } }),
  ).toMatchObject({ automatic: 'pending', reason: 'insufficient' });
  expect(
    assessAccount({
      ...normal,
      analysis: { ...normal.analysis!, probability_status: 'unavailable' },
    }),
  ).toMatchObject({ automatic: 'pending', reason: 'insufficient' });
  expect(
    assessAccount({ ...normal, provenance: [{ ...normal.provenance[0], mismatch: true }] }),
  ).toMatchObject({ automatic: 'failed', reason: 'route-mismatch' });
  expect(assessAccount({ ...normal, state: 'failed' })).toMatchObject({
    automatic: 'failed',
    reason: 'run-failed',
  });
  expect(assessAccount({ ...normal, state: 'cancelled' })).toMatchObject({
    automatic: 'pending',
    reason: 'cancelled',
  });
});

test('channel prefixes (sn-/cn:/zai_) and version separators (- vs .) normalize cleanly while preserving date suffixes', () => {
  // Prefix stripping & version separator normalization
  expect(canonicalModelId('raccoon/sn-kimi-k3-2-flash')).toBe('kimi-k3-2-flash');
  expect(canonicalModelId('kimi-k3.2-flash')).toBe('kimi-k3-2-flash');
  expect(canonicalModelId('workbuddy-2/cn:kimi-k3.2-flash')).toBe('kimi-k3-2-flash');
  expect(canonicalModelId('doubao/kimi-k3-2-flash')).toBe('kimi-k3-2-flash');
  expect(canonicalModelId('provider/zai_glm-4.7')).toBe('glm-4-7');
  expect(canonicalModelId('provider/zai_glm-4-7')).toBe('glm-4-7');
  expect(canonicalModelId('provider/cn:sn-kimi-k3-2-flash')).toBe('kimi-k3-2-flash');
  expect(canonicalModelId('workbuddy-2/cn:deepseek-v4.1-flash')).toBe('deepseek-v4-1-flash');

  // Preserve date suffixes (-1214 vs -1017) & do not corrupt normal models or Ollama tags
  expect(canonicalModelId('raccoon/sn-deepseek-v4-1-flash-1214')).toBe('deepseek-v4-1-flash-1214');
  expect(canonicalModelId('deepseek-v4.1-flash-1214')).toBe('deepseek-v4-1-flash-1214');
  expect(canonicalModelId('deepseek-v4.1-flash-1017')).toBe('deepseek-v4-1-flash-1017');
  expect(canonicalModelId('deepseek-v4.1-flash-1214')).not.toBe(
    canonicalModelId('deepseek-v4.1-flash-1017'),
  );
  expect(stripModelPrefix('qwen3:latest')).toBe('qwen3:latest');
  expect(stripModelPrefix('deepseek-r1:70b')).toBe('deepseek-r1:70b');
  expect(stripModelPrefix('openai/o3-mini')).toBe('o3-mini');

  // bankHasModel recognizes prefixed & dash-versioned targets while distinguishing dates
  const bank = ['kimi-k3.2-flash', 'deepseek-v4.1-flash', 'deepseek-v4.1-flash-1214', 'glm-4.7'];
  expect(bankHasModel(bank, 'raccoon/sn-kimi-k3-2-flash')).toBe(true);
  expect(bankHasModel(bank, 'doubao/kimi-k3-2-flash')).toBe(true);
  expect(bankHasModel(bank, 'workbuddy-2/cn:kimi-k3.2-flash')).toBe(true);
  expect(bankHasModel(bank, 'workbuddy-2/cn:deepseek-v4.1-flash')).toBe(true);
  expect(bankHasModel(bank, 'raccoon/sn-deepseek-v4-1-flash-1214')).toBe(true);
  expect(bankHasModel(bank, 'provider/zai_glm-4-7')).toBe(true);
  expect(bankHasModel(bank, 'raccoon/sn-deepseek-v4-1-flash-1017')).toBe(false);

  // assessAccount (analysis-only path, e.g. workbuddy-2/cn:deepseek-v4.1-flash without sampleLeaders)
  const mkRes = (targetModel: string, topModel: string): TargetResult => ({
    id: 'r-norm',
    target: { model: targetModel, account: 'acct-1' },
    api: 'chat_completions',
    state: 'completed',
    samples: [
      { state: 'complete', text: '1', raw_text: '1', count: 100, expected_count: 100, first_byte_ms: 10, response_model: topModel, response_id: '1', error: null },
      { state: 'complete', text: '1', raw_text: '1', count: 100, expected_count: 100, first_byte_ms: 10, response_model: topModel, response_id: '2', error: null },
      { state: 'complete', text: '1', raw_text: '1', count: 100, expected_count: 100, first_byte_ms: 10, response_model: topModel, response_id: '3', error: null },
    ],
    provenance: [],
    analysis: {
      decision: 'scored',
      used_outputs: 3,
      probability_status: 'reference_calibrated',
      results: [
        { model: topModel, display_name: topModel, family: 'test', family_name: 'Test', score: 0.9, probability: 0.95 },
        { model: 'other-model', display_name: 'other-model', family: 'other', family_name: 'Other', score: 0.1, probability: 0.05 },
      ],
    } as never,
    error: null,
  });

  expect(assessAccount(mkRes('workbuddy-2/cn:deepseek-v4.1-flash', 'deepseek-v4.1-flash'))).toMatchObject({
    automatic: 'normal',
    reason: 'match',
  });
  expect(assessAccount(mkRes('raccoon/sn-kimi-k3-2-flash', 'kimi-k3.2-flash'))).toMatchObject({
    automatic: 'normal',
    reason: 'match',
  });
  expect(assessAccount(mkRes('raccoon/sn-deepseek-v4-1-flash-1017', 'deepseek-v4.1-flash-1214'))).toMatchObject({
    automatic: 'pending',
    reason: 'missing-reference',
  });

  // buildFingerprintConclusion & normalizeModelStem
  expect(normalizeModelStem('raccoon/sn-kimi-k3-2-flash')).toBe('kimi-k3-2-flash');
  expect(normalizeModelStem('workbuddy-2/cn:deepseek-v4.1-flash-1214')).toBe('deepseek-v4.1-flash');
  expect(
    buildFingerprintConclusion(mkRes('raccoon/sn-kimi-k3-2-flash', 'kimi-k3.2-flash'), bank)?.kind,
  ).toBe('match');
  expect(
    buildFingerprintConclusion(
      mkRes('raccoon/sn-deepseek-v4-1-flash-1017', 'deepseek-v4.1-flash-1214'),
      ['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1214'],
    )?.kind,
  ).toBe('version-mismatch');
});

test('manual verdict survives restart and export while automatic evidence is preserved', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fingerprint-verdict-'));
  const uiDir = join(dir, 'ui');
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  async function open() {
    server = await startServer({ port: 0, dataDir: dir, uiDir, demo: true });
    const origin = `http://127.0.0.1:${server.port}`;
    const html = await (await fetch(origin)).text();
    const { token } = JSON.parse(html.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]);
    return (path: string, body?: object) =>
      fetch(`${origin}/api/${path}`, {
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body),
      });
  }
  try {
    await mkdir(uiDir);
    await writeFile(join(uiDir, 'index.html'), '<head></head>');
    let api = await open();
    const list = (await (await api('jobs')).json()) as Job[];
    const [job] = list;
    const target = job.results[1];
    const path = `jobs/${job.id}/results/${target.id}/verdict`;
    expect(target.verdict?.automatic).toBe('degraded');
    expect((await api(path, { status: 'invalid' })).status).toBe(400);
    expect((await api(path, { status: 'normal' })).status).toBe(200);
    await server!.close();
    api = await open();
    const exported = (await (await api(`jobs/${job.id}/export`)).json()) as Job;
    expect(exported.results[1].verdict).toMatchObject({
      automatic: 'degraded',
      override: { status: 'normal' },
    });
    expect(exported.results[1].analysis).toEqual(target.analysis);
    expect(exported.results[0]).toEqual(job.results[0]);
    const reset = (await (await api(path, { status: null })).json()) as Job;
    expect(reset.results[1].verdict).toEqual(target.verdict);
    const same = (await (await api(path, { status: 'degraded' })).json()) as Job;
    expect(same.results[1].verdict?.override?.status).toBe('degraded');
  } finally {
    await server?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
