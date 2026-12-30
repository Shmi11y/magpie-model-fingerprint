import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server';
import { defaultSettings } from '../src/run-settings';
import type { Preset, Updates, Job, Bootstrap, RunSettings } from '../src/types';

import { ACCOUNT_MONITOR_ID } from '../src/types';
import { monitorTargets, accountKey } from '../src/account-monitor';
import { demoAccounts, demoModels, demoHistory } from '../src/demo';

async function openDemo(dir: string, uiDir: string) {
  const service = await startServer({ port: 0, dataDir: dir, uiDir, demo: true });
  const origin = `http://127.0.0.1:${service.port}`;
  const page = await (await fetch(origin)).text();
  const { token } = JSON.parse(page.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]);
  const api = (path: string, method = 'GET', body?: object) =>
    fetch(`${origin}/api/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { service, api };
}

test('draft stays inactive; recheck survives restart, consumes one slot, skips excluded accounts and does not loop', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-recheck-'));
  const uiDir = join(dir, 'ui');
  await mkdir(uiDir);
  await writeFile(join(uiDir, 'index.html'), '<head></head>');
  let { service, api } = await openDemo(dir, uiDir);
  const file = join(dir, 'demo-presets.json');
  const state = async () =>
    (await (await api('bootstrap')).json()) as import('../src/types').Bootstrap;
  const completed = async (n: number) => {
    for (let i = 0; i < 200; i++) {
      const s = await state();
      if (
        !s.monitorRunning &&
        s.jobs.length === n &&
        !s.jobs.some((j) => ['queued', 'running'].includes(j.state))
      )
        return s;
      await Bun.sleep(25);
    }
    throw new Error('Missing completed check');
  };
  try {
    const ids = [demoModels[0].id];
    const policy = {
      recheck: true,
      excluded: [accountKey(demoAccounts[0])],
      dailyLimit: 3,
      maxAgeHours: 24,
    };
    expect((await api('monitor-draft', 'POST', { base: 0, ids, minutes: '60', policy })).ok).toBe(
      true,
    );
    expect(
      (
        await api('monitor-draft', 'POST', {
          base: 0,
          ids,
          minutes: '5',
          policy: { excluded: [3] },
        })
      ).status,
    ).toBe(400);
    await service.close();
    ({ service, api } = await openDemo(dir, uiDir));
    expect((await state()).monitorDraft?.ids).toEqual(ids);
    expect((await state()).presets).toEqual([]);
    // The demo seed already contains a deviation. Start with a truly unseen account.
    expect((await api('jobs', 'DELETE')).ok).toBe(true);
    expect(
      (await api('monitor', 'POST', { action: 'save', models: ids, intervalMinutes: 60, policy }))
        .ok,
    ).toBe(true);
    const s = await completed(1);
    expect(s.jobs[0].changes?.[0]).toMatchObject({ to: 'degraded' });
    expect(s.monitorDraft).toBeUndefined();
    const plan = s.presets[0];
    expect(s.jobs[0].results.map((r) => r.target.account)).toEqual(['demo-b']);
    expect(plan.recheck?.at).toBeGreaterThan(Date.now() + 290000);
    expect(plan.recheck?.targets.map((t) => t.account)).toEqual(['demo-b']);
    expect((await api('backup', 'POST')).ok).toBe(true);
    await service.close();
    plan.recheck!.at = Date.now() - 500;
    await writeFile(file, JSON.stringify([plan]));
    ({ service, api } = await openDemo(dir, uiDir));
    const second = await completed(2);
    expect(second.jobs[0].results.map((r) => r.target.account)).toEqual(['demo-b']);
    expect(second.jobs[0].alert).toBe('unread');
    expect(second.jobs[0].changes?.[0]).toMatchObject({ from: 'degraded', to: 'high' });
    expect(second.presets[0].usage?.rounds).toBe(2);
    expect(second.presets[0].nextRunAt).toBe(plan.nextRunAt);
    expect(second.presets[0].recheck).toBeUndefined();
    expect((await api('jobs', 'POST', second.jobs[0].config)).ok).toBe(true);
    const recovering = await completed(3);
    expect(recovering.jobs[0].alert).toBeUndefined();
    expect((await api('jobs?targeted=1', 'POST', second.jobs[0].config)).ok).toBe(true);
    const recovered = await completed(4);
    expect(recovered.jobs[0].targeted).toBe(true);
    expect(recovered.jobs[0].changes?.[0]).toMatchObject({ from: 'recovering', to: 'normal' });
    expect(recovered.jobs[0].alert).toBe('unread');
    expect((await api('jobs', 'DELETE')).ok).toBe(true);
    expect((await api('restore', 'POST')).ok).toBe(true);
    const restored = await state();
    expect(restored.jobs).toHaveLength(1);
    expect(restored.presets[0].nextRunAt).toBeNull();
    expect(restored.presets[0].usage?.rounds).toBe(2);
    expect(restored.presets[0].recheck).toBeUndefined();
    expect(await (await api('restore', 'POST')).json()).toMatchObject({ count: 0 });
  } finally {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

test('legacy custom schedules remain on disk but cannot run or be edited', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-legacy-'));
  const uiDir = join(dir, 'ui');
  const file = join(dir, 'demo-presets.json');
  const legacy = {
    id: 'old-schedule',
    name: 'legacy',
    intervalMinutes: 1,
    config: demoHistory().config,
    nextRunAt: Date.now() - 60000,
  };
  await mkdir(uiDir);
  await writeFile(join(uiDir, 'index.html'), '<head></head>');
  await writeFile(file, JSON.stringify([legacy]));
  const { service, api } = await openDemo(dir, uiDir);
  try {
    const state = (await (await api('bootstrap')).json()) as Updates;
    expect(state.presets).toEqual([]);
    expect((await api('presets', 'POST', legacy)).status).toBe(404);
    expect((await api('presets/' + legacy.id, 'POST', { enabled: true })).status).toBe(404);
    expect((await api('presets/' + legacy.id, 'DELETE')).status).toBe(404);
    expect(
      (
        await api('monitor', 'POST', {
          action: 'save',
          models: [demoModels[0].id],
          intervalMinutes: 60,
        })
      ).ok,
    ).toBe(true);
    expect((await api('monitor', 'POST', { action: 'pause' })).ok).toBe(true);
    const after = (await (await api('updates?since=-1')).json()) as Updates;
    expect(after.presets.map((p) => p.id)).toEqual([ACCOUNT_MONITOR_ID]);
    expect(after.presets[0].nextRunAt).toBeNull();
    expect(after.jobs?.some((j) => j.preset?.id === legacy.id)).toBe(false);
    const stored = JSON.parse(await readFile(file, 'utf8'));
    expect(stored.find((item: Preset) => item.id === legacy.id)).toEqual(legacy);
  } finally {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('rebuilds the monitored pairs from available models, subscription accounts, and API providers without truncation', () => {
  const ids = [demoModels[0].id, demoModels[1].id, 'missing/model'];
  const accounts = Array.from({ length: 25 }, (_, index) => ({
    ...demoAccounts[0],
    id: String(index),
  }));
  // 25 subscription accounts for demoModels[0] + 1 unpinned API-provider target for demoModels[1]
  expect(monitorTargets(ids, demoModels, accounts)).toHaveLength(26);
  expect(monitorTargets(ids, demoModels, accounts).at(-1)).toEqual({ model: ids[1] });
  const expanded = monitorTargets(ids, demoModels, [...accounts, demoAccounts[2]]);
  expect(expanded).toHaveLength(26);
  expect(expanded.at(-1)).toEqual({ model: ids[1], account: 'demo-c', accountName: 'Demo C' });
  expect(monitorTargets(ids, demoModels.slice(1), accounts)).toEqual([{ model: ids[1] }]);
  // Excluding all accounts of a subscription provider yields [] instead of falling back to unpinned
  expect(
    monitorTargets(
      [demoModels[0].id],
      demoModels,
      [demoAccounts[0]],
      [accountKey(demoAccounts[0])],
    ),
  ).toEqual([]);
});

test('monitor starts immediately, persists verdicts, pauses, and refreshes once when overdue', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-monitor-'));
  const file = join(dir, 'demo-presets.json');
  const uiDir = join(dir, 'ui');
  await mkdir(uiDir);
  await writeFile(join(uiDir, 'index.html'), '<head></head>');
  let { service, api } = await openDemo(dir, uiDir);
  const state = async () => (await (await api('updates?since=-1')).json()) as Updates;
  const monitorJobs = async () =>
    (await state()).jobs!.filter((j) => j.preset?.id === ACCOUNT_MONITOR_ID);
  const post = (body: object) => api('monitor', 'POST', body);
  const waitFor = async (predicate: () => Promise<boolean>) => {
    for (let i = 0; i < 250; i++) {
      if (await predicate()) return;
      await Bun.sleep(25);
    }
    throw new Error('Monitor did not reach expected state');
  };
  try {
    const draft = {
      action: 'save',
      models: demoModels.slice(0, 2).map((m) => m.id),
      intervalMinutes: 1,
    };
    expect((await post({ ...draft, models: [] })).status).toBe(400);
    expect((await post({ ...draft, intervalMinutes: 0 })).status).toBe(400);
    expect((await state()).presets).toHaveLength(0);
    expect((await post(draft)).ok).toBe(true);
    await waitFor(async () => (await monitorJobs()).length === 1);
    expect((await post({ action: 'run' })).status).toBe(409);
    expect((await api('jobs', 'DELETE')).status).toBe(409);
    expect((await api('presets/' + ACCOUNT_MONITOR_ID, 'DELETE')).status).toBe(404);
    await waitFor(async () => !(await state()).monitorRunning);
    const [job] = await monitorJobs();
    expect(job.config.targets.map((t) => t.account)).toEqual(['demo-a', 'demo-b', 'demo-c']);
    expect(job.results.map((r) => r.verdict?.automatic)).toEqual(['normal', 'degraded', 'normal']);
    expect(job.alert).toBe('unread');
    expect((await api('jobs/' + job.id + '/ack', 'POST')).ok).toBe(true);
    expect((await state()).presets[0].nextRunAt!).toBeGreaterThan(Date.now());
    expect((await post({ action: 'pause' })).ok).toBe(true);
    await service.close();
    ({ service, api } = await openDemo(dir, uiDir));
    expect((await state()).presets[0].nextRunAt).toBeNull();
    expect((await monitorJobs())[0].results[0].verdict?.automatic).toBe('normal');
    expect((await monitorJobs())[0].alert).toBe('read');
    expect((await post({ action: 'run' })).status).toBe(409);
    expect((await post({ action: 'resume' })).ok).toBe(true);
    await waitFor(async () => (await monitorJobs()).length === 2);
    await service.close();
    const data = JSON.parse(await readFile(file, 'utf8'));
    data[0].nextRunAt = Date.now() - 180000;
    await writeFile(file, JSON.stringify(data));
    ({ service, api } = await openDemo(dir, uiDir));
    await waitFor(async () => (await monitorJobs()).length === 3);
    expect((await state()).presets[0].nextRunAt!).toBeGreaterThan(Date.now());
  } finally {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

test('monitor budget survives edits, pause, clearing history and restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-budget-'));
  const uiDir = join(dir, 'ui');
  await mkdir(uiDir);
  await writeFile(join(uiDir, 'index.html'), '<head></head>');
  let { service, api } = await openDemo(dir, uiDir);
  const draft = {
    action: 'save',
    models: [demoModels[0].id],
    intervalMinutes: 1,
    policy: { dailyLimit: 1, alerts: false },
  };
  const post = (body: object) => api('monitor', 'POST', body);
  try {
    expect((await post({ ...draft, policy: { start: '24:90' } })).status).toBe(400);
    expect((await post(draft)).ok).toBe(true);
    let updated: Updates | undefined;
    for (let i = 0; i < 220; i++) {
      updated = (await (await api('updates?since=-1')).json()) as Updates;
      if (!updated.monitorRunning && updated.presets[0].usage) break;
      await Bun.sleep(25);
    }
    expect(updated?.jobs?.[0].alert).toBeUndefined();
    expect(updated?.jobs?.[0].results[1].verdict?.automatic).toBe('degraded');
    const day = updated!.presets[0].usage!.day;
    expect((await api('jobs', 'DELETE')).ok).toBe(true);
    const cleared = (await (await api('updates?since=-1')).json()) as Updates;
    expect(cleared.jobs).toEqual([]);
    expect(cleared.presets).toEqual(updated!.presets);
    expect(await readdir(join(dir, 'demo-jobs'))).toEqual([]);
    await post({ action: 'pause' });
    await post(draft);
    await service.close();
    ({ service, api } = await openDemo(dir, uiDir));
    const preset = (await (await post({ action: 'run' })).json()) as Preset;
    expect(preset.usage).toEqual({ day, rounds: 1 });
    expect(preset.nextRunAt!).toBeGreaterThan(Date.now());
    expect(await (await api('jobs')).json()).toEqual([]);
  } finally {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 10000);

test('all-account manual run shares one round across batches and continues without the page', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-all-'));
  const uiDir = join(dir, 'ui');
  await mkdir(uiDir);
  await writeFile(join(uiDir, 'index.html'), '<head></head>');
  const { service, api } = await openDemo(dir, uiDir);
  const original = demoAccounts.length;
  const model = demoModels[0];
  try {
    for (let n = 2; n < 25; n++)
      demoAccounts.push({ provider: model.provider, id: 'mock-' + n, name: 'mock-' + n });
    const settings: RunSettings = {
      ...defaultSettings,
      effort: 'high',
      api: 'responses',
      serviceTier: 'fast',
      strict: true,
      targetParallel: 3,
      sampleParallel: 1,
      deadlineSeconds: 90,
    };
    const request = {
      model: model.id,
      count: 25,
      settings,
      headers: { 'X-Client-Test': 'temporary' },
    };
    const start = (body: object) => api('jobs?scope=all', 'POST', body);
    expect((await start({ ...request, count: 24 })).status).toBe(409);
    expect(
      (await start({ ...request, settings: { ...settings, effort: 'unsupported' } })).status,
    ).toBe(400);
    const first = await start(request);
    expect(first.status).toBe(202);
    const job = (await first.json()) as Job;
    expect(job.batch).toEqual({ index: 1, total: 2, accounts: 25 });
    expect((await start(request)).status).toBe(409);
    for (let i = 0; i < 380; i++) {
      const jobs = (await (await api('jobs')).json()) as Job[];
      const round = jobs.filter((j) => j.roundId === job.roundId);
      if (round.length === 2 && round.every((j) => j.state === 'completed')) {
        expect(round.map((j) => j.results.length)).toEqual([1, 24]);
        expect(new Set(round.flatMap((j) => j.results.map((r) => r.target.account)))).toEqual(
          new Set(demoAccounts.filter((a) => a.provider === model.provider).map((a) => a.id)),
        );
        for (const j of round) {
          expect(j.config).toMatchObject(settings);
          expect(j.targeted).toBe(false);
          expect(j.preset).toBeUndefined();
          expect(JSON.stringify(j)).not.toContain('temporary');
        }
        const retry = await start(request);
        expect(retry.status).toBe(202);
        const cancelled = (await retry.json()) as Job;
        expect((await api('jobs/' + cancelled.id + '/cancel', 'POST')).ok).toBe(true);
        for (let i = 0; i < 80; i++) {
          await Bun.sleep(25);
          const current = (await (await api('jobs/' + cancelled.id)).json()) as Job;
          if (current.state === 'cancelled') break;
        }
        await Bun.sleep(100);
        const after = (await (await api('jobs')).json()) as Job[];
        const stopped = after.filter((j) => j.roundId === cancelled.roundId);
        expect(stopped).toHaveLength(1);
        expect(stopped[0].state).toBe('cancelled');
        return;
      }
      await Bun.sleep(100);
    }
    throw new Error('Full round did not complete');
  } finally {
    await service.close();
    demoAccounts.splice(original);
    await rm(dir, { recursive: true, force: true });
  }
}, 50000);

test('conversion delays first run by five hours, keeps safe settings across restart and picks up new accounts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fp-convert-'));
  const uiDir = join(dir, 'ui');
  await mkdir(uiDir);
  await writeFile(join(uiDir, 'index.html'), '<head></head>');
  let { service, api } = await openDemo(dir, uiDir);
  const original = demoAccounts.length;
  const file = join(dir, 'demo-presets.json');
  const state = async () => (await (await api('bootstrap')).json()) as Bootstrap;
  const post = (body: object) => api('monitor', 'POST', body);
  try {
    const model = demoModels[0];
    const settings: RunSettings = {
      ...defaultSettings,
      api: 'responses',
      effort: 'high',
      strict: true,
      serviceTier: 'fast',
      targetParallel: 3,
      sampleParallel: 1,
      deadlineSeconds: 90,
    };
    const dirty = {
      ...settings,
      headers: { 'X-Client-Test': 'private' },
      account: 'wrong',
      targets: [{ model: model.id, account: 'wrong' }],
    };
    const request = { action: 'convert', models: [model.id], base: 0, settings: dirty };
    expect((await post({ ...request, settings: { ...dirty, api: 'x' } })).status).toBe(400);
    expect((await post({ ...request, intervalMinutes: 0 })).status).toBe(400);
    expect(
      (await post({ ...request, models: demoModels.slice(0, 2).map((m) => m.id) })).status,
    ).toBe(400);
    expect(
      (
        await api('monitor-draft', 'POST', {
          base: 0,
          ids: [model.id],
          minutes: '300',
          settings: dirty,
        })
      ).ok,
    ).toBe(true);
    expect((await state()).monitorDraft?.settings).toEqual(settings);
    const before = Date.now();
    const response = await post(request);
    expect(response.ok).toBe(true);
    const p = (await response.json()) as Preset;
    expect(p.intervalMinutes).toBe(300);
    expect(p.nextRunAt!).toBeGreaterThanOrEqual(before + 18000000);
    expect(p.nextRunAt!).toBeLessThanOrEqual(Date.now() + 18000000);
    expect(p.config).toEqual({ ...settings, targets: [] });
    expect((await post(request)).status).toBe(409);
    expect((await state()).jobs.some((j) => j.preset)).toBe(false);
    const edited = (await (
      await post({
        action: 'save',
        models: [model.id],
        intervalMinutes: 120,
        policy: {
          dailyLimit: 4,
          alerts: false,
          excluded: [accountKey(demoAccounts[0]), accountKey(demoAccounts[2])],
        },
      })
    ).json()) as Preset;
    expect(edited.config).toEqual(p.config);
    const converted = (await (
      await post({ ...request, base: edited.savedAt, intervalMinutes: 45 })
    ).json()) as Preset;
    expect(converted.intervalMinutes).toBe(45);
    expect(converted.policy).toMatchObject({
      excluded: [accountKey(demoAccounts[2])],
      alerts: false,
      dailyLimit: 4,
    });
    await service.close();
    const raw = await readFile(file, 'utf8');
    expect(raw).not.toContain('private');
    const [saved] = JSON.parse(raw);
    await writeFile(file, JSON.stringify([{ ...saved, nextRunAt: Date.now() - 1000 }]));
    demoAccounts.push({ provider: model.provider, id: 'new-seat', name: 'New' });
    ({ service, api } = await openDemo(dir, uiDir));
    for (let i = 0; i < 210; i++) {
      const s = await state();
      const job = s.jobs.find((j) => j.preset);
      if (job?.state === 'completed' && !s.monitorRunning) {
        expect(job.config).toMatchObject(settings);
        expect(job.config.targets.map((t) => t.account)).toEqual(['demo-a', 'demo-b', 'new-seat']);
        expect(s.presets[0].usage?.rounds).toBe(1);
        expect(s.presets[0].nextRunAt! - s.presets[0].lastAttemptAt!).toBe(45 * 60000);
        return;
      }
      await Bun.sleep(30);
    }
    throw new Error('Converted schedule failed to run');
  } finally {
    await service.close();
    demoAccounts.splice(original);
    await rm(dir, { recursive: true, force: true });
  }
}, 12000);
