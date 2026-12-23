import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoHistory } from '../src/demo';
import { startServer } from '../src/server';
import { assessAccount } from '../src/verdict';
import type { Job } from '../src/types';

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

test('calibrated 3-sample aggregate takes precedence over single-sample leader noise while keeping truncation failures', () => {
  const [normal, different] = demoHistory().results;
  const targetModel = normal.target.model.split('/').at(-1)!;

  expect(
    assessAccount({
      ...normal,
      referenceFound: true,
      sampleLeaders: [targetModel, 'sibling-variant', targetModel],
    }),
  ).toMatchObject({ automatic: 'normal', reason: 'match' });

  expect(
    assessAccount({
      ...normal,
      referenceFound: true,
      sampleLeaders: [targetModel, null, targetModel],
    }),
  ).toMatchObject({ automatic: 'failed', reason: 'run-failed' });

  expect(
    assessAccount({
      ...different,
      referenceFound: true,
      sampleLeaders: ['claude-haiku-4.5', 'claude-haiku-4.5', 'claude-haiku-4.5'],
    }),
  ).toMatchObject({ automatic: 'degraded', reason: 'different' });

  const uncertain = structuredClone(different);
  uncertain.referenceFound = true;
  uncertain.sampleLeaders = ['claude-haiku-4.5', 'claude-haiku-4.5', targetModel];
  uncertain.analysis!.results[0].probability = 0.62;
  uncertain.analysis!.results.find((c) => c.model === targetModel)!.probability = 0.35;
  expect(assessAccount(uncertain)).toMatchObject({ automatic: 'pending', reason: 'uncertain' });

  const uncalibrated = structuredClone(normal);
  uncalibrated.referenceFound = true;
  uncalibrated.samples = [uncalibrated.samples[0]];
  uncalibrated.sampleLeaders = ['other-model'];
  uncalibrated.analysis!.used_outputs = 1;
  uncalibrated.analysis!.probability_status = 'unavailable';
  expect(assessAccount(uncalibrated)).toMatchObject({ automatic: 'degraded', reason: 'different' });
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
