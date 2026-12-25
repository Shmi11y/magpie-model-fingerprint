import {
  generateChallenges,
  requestSample,
  type Detector,
  type DetectConfig,
  type Sample,
} from '../vendor/lmfpd-sdk/index.js';
import { resolveAccount } from './accounts';
import { MAX_TARGETS, questionVersion } from './types';
import { readSettings } from './run-settings';
import { prompts } from './probes';
import { requestProbe } from './probe-request';
import { buildFingerprintConclusion } from './fingerprint-verdict';
import { randomFourDigits } from './vision-captcha';
import type {
  Account,
  Api,
  Challenge,
  Job,
  Model,
  RunConfig,
  Target,
  TargetResult,
} from './types.js';

const APIS: Api[] = ['responses', 'chat_completions', 'messages'];
const SDK_VERSION = '0.2.0';

type SampleRequest = (
  config: DetectConfig,
  challenge: Challenge,
  signal?: AbortSignal,
) => Promise<Sample>;

export interface RunDeps {
  detector?: Detector;
  signal: AbortSignal;
  sampleEndpoint: (result: TargetResult, index: number) => { baseUrl: string; apiKey: string };
  onUpdate: () => void | Promise<void>;
  /** Test hook; production uses the SDK requestSample implementation. */
  sample?: SampleRequest;
  /** Wait for proxy route/provenance collection after a sample response. */
  afterSample?: (result: TargetResult, index: number) => void | Promise<void>;
  /** Optional timer override for anti-risk pacing between targets/samples. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function fail(message: string): never {
  throw new Error(message);
}

function validate(config: RunConfig, models: Model[]): void {
  if (
    !Array.isArray(config.targets) ||
    config.targets.length < 1 ||
    config.targets.length > MAX_TARGETS
  )
    fail(`targets must contain 1 to ${MAX_TARGETS} items`);
  const keys = config.targets.map((target) => `${target.model}\0${target.account ?? ''}`);
  if (new Set(keys).size !== keys.length) fail('duplicate targets are not allowed');
  readSettings(config);
  if (
    config.account !== undefined &&
    (typeof config.account !== 'string' || config.account.length > 256)
  )
    fail('account must be at most 256 characters');
  for (const target of config.targets) {
    if (typeof target.model !== 'string' || !target.model.trim()) fail('target model must be text');
    if (
      target.account !== undefined &&
      (typeof target.account !== 'string' || target.account.length > 256)
    )
      fail('account must be at most 256 characters');
    const model = models.find((candidate) => candidate.id === target.model);
    if (!model) fail(`unknown model: ${target.model}`);
  }
}

function chooseApi(configured: RunConfig['api'], model: Model): Api {
  if (configured !== 'auto') return configured;
  const endpoints = (model.nativeEndpoints ?? []).map((value) => value.toLowerCase());
  for (const api of APIS) {
    if (
      endpoints.some(
        (endpoint) =>
          endpoint === api ||
          endpoint.includes(`/${api === 'chat_completions' ? 'chat/completions' : api}`) ||
          endpoint.includes(api),
      )
    )
      return api;
  }
  return 'chat_completions';
}

function queuedSample(challenge: Challenge): Sample {
  return {
    state: 'queued',
    text: '',
    raw_text: '',
    count: 0,
    expected_count: challenge.expected_count,
    first_byte_ms: null,
    response_model: null,
    response_id: null,
    error: null,
  };
}

/**
 * A target as the job keeps it: the account named (its own, else the
 * config's) as Magpie names it, by the catalog's id when the name matches
 * one of the model's provider's accounts by id or, alone, by its name, and
 * that account's name beside it.
 */
function pinned(target: Target, fallback: string | undefined, model: Model, accounts: Account[]) {
  const named = target.account || fallback;
  if (!named) return { model: target.model };
  const hit = resolveAccount(accounts, model.provider, named);
  return {
    model: target.model,
    account: hit?.id ?? named,
    ...(hit ? { accountName: hit.name } : {}),
  };
}

export function normalizeRunConfig(
  config: RunConfig,
  models: Model[],
  accounts: Account[] = [],
): RunConfig {
  validate(config, models);
  const targets: Target[] = config.targets.map((target) =>
    pinned(
      target,
      config.account,
      models.find((candidate) => candidate.id === target.model)!,
      accounts,
    ),
  );
  const keys = targets.map((target) => `${target.model}\0${target.account ?? ''}`);
  if (new Set(keys).size !== keys.length) fail('duplicate targets are not allowed');
  // the account every target is pinned to, for a reader of the job file
  // that asks which seat it measured (plugins#615)
  const first = targets[0];
  const firstProvider = models.find((model) => model.id === first.model)?.provider;
  const one =
    first.account !== undefined &&
    targets.every(
      (target) =>
        target.account === first.account &&
        models.find((model) => model.id === target.model)?.provider === firstProvider,
    )
      ? first
      : undefined;
  return {
    targets,
    ...(one
      ? { account: one.account, ...(one.accountName ? { accountName: one.accountName } : {}) }
      : {}),
    ...readSettings(config),
  };
}

export function createJob(
  config: RunConfig,
  models: Model[],
  builtAt: string,
  accounts: Account[] = [],
): Job {
  const normalizedConfig = normalizeRunConfig(config, models, accounts);
  const composite =
    config.method === 'smart' || config.method === 'quick' || config.method === 'combo';
  const probeMethod =
    config.method &&
    config.method !== 'fingerprint' &&
    config.method !== 'smart' &&
    config.method !== 'quick' &&
    config.method !== 'combo'
      ? config.method
      : undefined;
  const challenges = composite
    ? []
    : probeMethod
      ? [
          {
            id: probeMethod,
            expected_count: 0,
            prompt: normalizedConfig.question?.prompt ?? prompts[probeMethod],
          },
        ]
      : normalizedConfig.fingerprintRounds === 1 || normalizedConfig.fingerprintRounds === 'auto'
        ? generateChallenges(1)
        : generateChallenges(3);
  const results: TargetResult[] = normalizedConfig.targets.map((target, index) => {
    const model = models.find((candidate) => candidate.id === target.model)!;
    const quota = accounts.find(
      (a) => a.id === target.account && a.provider === model.provider,
    )?.quota;
    return {
      ...(quota ? { quota } : {}),
      ...(composite ? { steps: [], strategy: config.method as 'smart' | 'quick' | 'combo' } : {}),
      ...(probeMethod ? { probeMethod } : {}),
      ...(probeMethod === 'vision' ? { visionCode: randomFourDigits() } : {}),
      id: `target-${index + 1}-${crypto.randomUUID()}`,
      target,
      api: chooseApi(config.api, model),
      state: 'queued',
      samples: challenges.map(queuedSample),
      provenance: challenges.map(() => ({ session: '', requestedModel: target.model })),
      analysis: null,
      error: null,
    };
  });
  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    state: 'queued',
    config: normalizedConfig,
    ...(probeMethod || composite ? { questionVersion } : {}),
    challenges,
    results,
    bank: { builtAt, sdk: SDK_VERSION },
  };
}

function cancelledSample(
  challenge: Challenge,
  message = 'Cancelled. This round was not scored.',
): Sample {
  return { ...queuedSample(challenge), state: 'cancelled', error: message };
}

async function update(deps: RunDeps): Promise<void> {
  await deps.onUpdate();
}

export async function runJob(job: Job, deps: RunDeps): Promise<void> {
  job.state = 'running';
  await update(deps);
  const sampleFn = deps.sample ?? ((config, challenge) => requestSample(config, challenge));
  const paceSeconds = job.config.paceSeconds ?? 0;
  const shouldPace = paceSeconds > 0 && !job.demo && (!deps.sample || Boolean(deps.sleep));
  const waitFn = deps.sleep ?? sleepWithSignal;
  let cursor = 0;
  const targetWorker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= job.results.length) return;
      if (index > 0 && shouldPace && !deps.signal.aborted) {
        const ms = Math.round(paceSeconds * 1000 * (0.6 + Math.random() * 0.8));
        job.pacingUntil = Date.now() + ms;
        await update(deps);
        await waitFn(ms, deps.signal);
        delete job.pacingUntil;
      }
      const result = job.results[index];
      result.state = 'running';
      await update(deps);
      const initialSampleCount = result.samples.length;
      let sampleCursor = 0;
      const sampleWorker = async () => {
        while (true) {
          const sampleIndex = sampleCursor++;
          if (sampleIndex >= initialSampleCount) return;
          if (sampleIndex > 0 && job.config.sampleParallel === 1 && shouldPace && !deps.signal.aborted) {
            const ms = Math.round(Math.min(paceSeconds, 3) * 500 * (0.6 + Math.random() * 0.8));
            job.pacingUntil = Date.now() + ms;
            await update(deps);
            await waitFn(ms, deps.signal);
            delete job.pacingUntil;
          }
          const challenge = job.challenges[sampleIndex];
          if (deps.signal.aborted) {
            result.samples[sampleIndex] = cancelledSample(challenge);
            await update(deps);
            continue;
          }
          try {
            // Credentials and the proxy route are scoped to each target/challenge.
            const endpoint = deps.sampleEndpoint(result, sampleIndex);
            const baseConfig: DetectConfig = {
              baseUrl: endpoint.baseUrl,
              apiKey: endpoint.apiKey,
              model: result.target.model,
              api: result.api,
              effort: job.config.effort,
              serviceTier: job.config.serviceTier,
              strict: job.config.strict,
              count: 3,
              parallel: 1,
              stream: true,
            };
            result.samples[sampleIndex] = { ...result.samples[sampleIndex], state: 'waiting' };
            await update(deps);
            const sample = result.probeMethod
              ? await requestProbe(baseConfig, challenge.prompt, deps.signal, {
                  probeMethod: result.probeMethod,
                  visionCode: result.visionCode,
                })
              : await sampleFn(baseConfig, challenge, deps.signal);
            sample.first_byte_ms ??= result.samples[sampleIndex].first_byte_ms;
            result.samples[sampleIndex] = sample;
            if (deps.afterSample) await deps.afterSample(result, sampleIndex);
            await update(deps);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            result.samples[sampleIndex] = {
              ...result.samples[sampleIndex],
              state: deps.signal.aborted ? 'cancelled' : 'failed',
              error: message,
            };
            result.error ??= message;
            await update(deps);
          }
        }
      };
      await Promise.all(
        Array.from(
          { length: Math.min(job.config.sampleParallel, initialSampleCount) },
          sampleWorker,
        ),
      );
      let cancelled = result.samples.some((sample) => sample.state === 'cancelled');
      const aborted = deps.signal.aborted;
      let mismatch = result.provenance.some((item) => item.mismatch);
      const scoreable = result.samples.filter(
        (sample) =>
          sample.state === 'complete' || (!job.config.strict && sample.state === 'truncated'),
      );
      // Score individual replies locally, including completed replies from an incomplete round.
      if (
        result.target.account &&
        !result.probeMethod &&
        deps.detector &&
        !aborted &&
        !cancelled &&
        !mismatch
      ) {
        const detector = deps.detector;
        const id = (s: string) => s.trim().toLowerCase().split('/').at(-1);
        result.sampleLeaders = result.samples.map((sample) => {
          if (sample.state !== 'complete') return null;
          const one = detector.analyze(
            [{ text: sample.text, expected_count: sample.expected_count }],
            { strict: false },
          );
          if (!one.results?.length || !one.used_outputs) return null;
          result.referenceFound =
            one.results.filter((x) => id(x.model) === id(result.target.model)).length === 1;
          return one.results[0].model;
        });
      }
      let strictInvalid =
        !result.probeMethod &&
        job.config.strict &&
        (result.samples.length !== initialSampleCount ||
          result.samples.some((sample) => sample.state !== 'complete'));
      if (
        !result.probeMethod &&
        !aborted &&
        !cancelled &&
        !mismatch &&
        !strictInvalid &&
        scoreable.length > 0
      ) {
        if (!deps.detector) throw new Error('Reference data unavailable');
        result.analysis = deps.detector.analyze(
          scoreable.map((sample) => ({ text: sample.text, expected_count: sample.expected_count })),
          { strict: job.config.strict },
        );
        // Auto-escalate: 1-round fingerprint checks expand to 3 rounds when uncertain or mismatched.
        if (
          job.config.fingerprintRounds === 'auto' &&
          result.samples.length === 1 &&
          !result.escalatedFrom &&
          deps.detector &&
          !deps.signal.aborted
        ) {
          const firstVerdict = buildFingerprintConclusion(result);
          const strongMatch =
            firstVerdict?.kind === 'match' &&
            (firstVerdict.marginUnit !== 'pct' ||
              firstVerdict.margin == null ||
              firstVerdict.margin >= 15);
          if (!strongMatch) {
            result.escalatedFrom = 1;
            const extraChallenges = generateChallenges(2);
            while (job.challenges.length < 3) {
              const next = extraChallenges[job.challenges.length - 1];
              if (!next) break;
              job.challenges.push(next);
            }
            for (let ei = 1; ei < 3; ei++) {
              const ch = job.challenges[ei];
              if (!ch) continue;
              result.samples[ei] = queuedSample(ch);
              result.provenance[ei] = { session: '', requestedModel: result.target.model };
            }
            await update(deps);
            for (let ei = 1; ei < 3; ei++) {
              const ch = job.challenges[ei];
              if (!ch) continue;
              if (job.config.sampleParallel === 1 && shouldPace && !deps.signal.aborted) {
                const ms = Math.round(Math.min(paceSeconds, 3) * 500 * (0.6 + Math.random() * 0.8));
                job.pacingUntil = Date.now() + ms;
                await update(deps);
                await waitFn(ms, deps.signal);
                delete job.pacingUntil;
              }
              if (deps.signal.aborted) {
                result.samples[ei] = cancelledSample(ch);
                continue;
              }
              try {
                const endpoint = deps.sampleEndpoint(result, ei);
                const baseConfig: DetectConfig = {
                  baseUrl: endpoint.baseUrl,
                  apiKey: endpoint.apiKey,
                  model: result.target.model,
                  api: result.api,
                  effort: job.config.effort,
                  serviceTier: job.config.serviceTier,
                  strict: job.config.strict,
                  count: 3,
                  parallel: 1,
                  stream: true,
                };
                result.samples[ei] = { ...result.samples[ei], state: 'waiting' };
                await update(deps);
                const extraSample = await sampleFn(baseConfig, ch, deps.signal);
                extraSample.first_byte_ms ??= result.samples[ei].first_byte_ms;
                result.samples[ei] = extraSample;
                if (deps.afterSample) await deps.afterSample(result, ei);
                await update(deps);
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                result.samples[ei] = {
                  ...result.samples[ei],
                  state: deps.signal.aborted ? 'cancelled' : 'failed',
                  error: msg,
                };
                result.error ??= msg;
                await update(deps);
              }
            }
            cancelled = result.samples.some((sample) => sample.state === 'cancelled');
            mismatch = result.provenance.some((item) => item.mismatch);
            strictInvalid =
              job.config.strict &&
              ((result.samples.length as number) !== 3 ||
                result.samples.some((sample) => sample.state !== 'complete'));
            if (cancelled || deps.signal.aborted) {
              result.analysis = null;
              result.error =
                deps.signal.reason instanceof Error
                  ? deps.signal.reason.message
                  : 'Cancelled. This round was not scored.';
            } else if (mismatch) {
              result.analysis = null;
              result.error =
                'Provider/model response does not match the requested target; result was not scored.';
            } else if (strictInvalid) {
              result.analysis = null;
              result.error = 'Strict mode requires three complete, untruncated samples.';
            } else {
              const rescored = result.samples.filter(
                (s) => s.state === 'complete' || (!job.config.strict && s.state === 'truncated'),
              );
              if (rescored.length > 0) {
                result.analysis = deps.detector.analyze(
                  rescored.map((s) => ({ text: s.text, expected_count: s.expected_count })),
                  { strict: job.config.strict },
                );
                if (result.target.account) {
                  const det = deps.detector;
                  const leaf = (s: string) => s.trim().toLowerCase().split('/').at(-1);
                  result.sampleLeaders = result.samples.map((s) => {
                    if (s.state !== 'complete') return null;
                    const one = det.analyze(
                      [{ text: s.text, expected_count: s.expected_count }],
                      { strict: false },
                    );
                    if (!one.results?.length || !one.used_outputs) return null;
                    result.referenceFound =
                      one.results.filter((x) => leaf(x.model) === leaf(result.target.model))
                        .length === 1;
                    return one.results[0].model;
                  });
                }
              }
            }
          }
        }
      } else if (aborted || cancelled) {
        result.error =
          deps.signal.reason instanceof Error
            ? deps.signal.reason.message
            : 'Cancelled. This round was not scored.';
      } else if (mismatch) {
        result.error =
          'Provider/model response does not match the requested target; result was not scored.';
      } else if (strictInvalid) {
        result.error = 'Strict mode requires three complete, untruncated samples.';
      }
      result.state =
        aborted || cancelled
          ? 'cancelled'
          : mismatch || result.samples.some((sample) => sample.state === 'failed') || strictInvalid
            ? 'failed'
            : 'completed';
      await update(deps);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(job.config.targetParallel, job.results.length) }, targetWorker),
  );
  delete job.pacingUntil;
  job.finishedAt = new Date().toISOString();
  if (deps.signal.aborted || job.results.some((result) => result.state === 'cancelled')) {
    job.state = 'cancelled';
    if (deps.signal.aborted)
      job.error = deps.signal.reason instanceof Error ? deps.signal.reason.message : 'Cancelled';
  } else if (job.results.some((result) => result.state === 'failed')) job.state = 'failed';
  else job.state = 'completed';
  await update(deps);
}
