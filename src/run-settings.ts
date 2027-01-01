import type { Model, RunSettings } from './types';
import { validateQuestion } from './questions';
import { methods, requestsPerTarget, singles } from './types';

export const MAX_DEADLINE_SECONDS = 3600;

export const defaultSettings: RunSettings = {
  api: 'auto',
  effort: '',
  serviceTier: 'default',
  strict: false,
  targetParallel: 1,
  sampleParallel: 1,
  paceSeconds: 3,
  deadlineSeconds: 300,
};

function effortTimeFactor(effort: string | undefined): number {
  const norm = (effort ?? '').trim().toLowerCase();
  if (norm === 'max' || norm === 'xhigh') return 3;
  if (norm === 'high') return 2;
  if (norm === 'medium') return 1.35;
  return 1;
}

/**
 * Estimate a safe wall-clock deadline (in seconds) for a batch based on target count,
 * parallelism, sample count, reasoning effort, and pacing interval.
 */
export function recommendedDeadlineSeconds(
  settings: Pick<
    RunSettings,
    | 'method'
    | 'effort'
    | 'targetParallel'
    | 'sampleParallel'
    | 'paceSeconds'
    | 'fingerprintRounds'
    | 'selectedTests'
  >,
  targetCount: number,
): number {
  const count = Math.max(1, targetCount);
  const targetParallel = Math.max(1, settings.targetParallel || 1);
  const sampleParallel = Math.max(1, settings.sampleParallel || 1);
  const waves = Math.ceil(count / targetParallel);
  const samplesPerTarget =
    !settings.method || settings.method === 'fingerprint'
      ? settings.fingerprintRounds === 1
        ? 1
        : 3
      : settings.method === 'combo'
        ? Math.max(
            1,
            (settings.selectedTests ?? []).reduce((sum, m) => sum + requestsPerTarget(m), 0),
          )
        : settings.method === 'smart'
          ? 6
          : requestsPerTarget(settings.method);
  const sampleWaves = Math.ceil(samplesPerTarget / sampleParallel);
  const perSampleWaveSeconds = 45 * effortTimeFactor(settings.effort);
  const paceSeconds = Math.max(0, settings.paceSeconds ?? 0);
  const paceAllowance =
    paceSeconds * Math.max(0, waves - 1) +
    Math.min(paceSeconds, 3) * Math.max(0, sampleWaves - 1) * waves;
  const estimated = Math.ceil(waves * sampleWaves * perSampleWaveSeconds + paceAllowance);
  return Math.min(MAX_DEADLINE_SECONDS, Math.max(defaultSettings.deadlineSeconds, estimated));
}

/**
 * Scale the default deadline automatically for larger or high-reasoning batches while
 * strictly preserving any user-customized deadline.
 */
export function resolveBatchDeadline(
  settings: Pick<
    RunSettings,
    | 'deadlineSeconds'
    | 'method'
    | 'effort'
    | 'targetParallel'
    | 'sampleParallel'
    | 'paceSeconds'
    | 'fingerprintRounds'
    | 'selectedTests'
  >,
  targetCount: number,
): number {
  if (settings.deadlineSeconds !== defaultSettings.deadlineSeconds) {
    return settings.deadlineSeconds;
  }
  return recommendedDeadlineSeconds(settings, targetCount);
}

export function commonEfforts(models: Model[]) {
  return (
    models[0]?.efforts.filter((value) => value && models.every((m) => m.efforts.includes(value))) ??
    []
  );
}

// Only these fields may be persisted. Targets are expanded from the live catalog each round.
export function readSettings(input: RunSettings, models?: Model[]): RunSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Invalid detection settings');
  const { api, effort, serviceTier, strict, targetParallel, sampleParallel, paceSeconds, fingerprintRounds, deadlineSeconds } =
    input;
  if (!Number.isInteger(targetParallel) || targetParallel < 1 || targetParallel > 3)
    throw new Error('targetParallel must be 1 to 3');
  if (!Number.isInteger(sampleParallel) || sampleParallel < 1 || sampleParallel > 3)
    throw new Error('sampleParallel must be 1 to 3');
  if (
    fingerprintRounds !== undefined &&
    fingerprintRounds !== 1 &&
    fingerprintRounds !== 3 &&
    fingerprintRounds !== 'auto'
  )
    throw new Error('fingerprintRounds must be 1, 3, or auto');
  if (
    paceSeconds !== undefined &&
    (!Number.isInteger(paceSeconds) || paceSeconds < 0 || paceSeconds > 60)
  )
    throw new Error('paceSeconds must be 0 to 60');
  if (
    !Number.isFinite(deadlineSeconds) ||
    deadlineSeconds < 10 ||
    deadlineSeconds > MAX_DEADLINE_SECONDS
  )
    throw new Error(`deadlineSeconds must be 10 to ${MAX_DEADLINE_SECONDS}`);
  if (typeof effort !== 'string' || effort.length > 64)
    throw new Error('effort must be at most 64 characters');
  if (models && effort && !commonEfforts(models).includes(effort))
    throw new Error('Unsupported reasoning effort for the selected models');
  if (typeof strict !== 'boolean') throw new Error('strict must be boolean');
  if (!['default', 'flex', 'fast', 'ultrafast'].includes(serviceTier))
    throw new Error('unknown service tier');
  if (!['auto', 'responses', 'chat_completions', 'messages'].includes(api))
    throw new Error('unknown API');
  if (input.method !== undefined && !methods.includes(input.method))
    throw new Error('Unknown test method');
  const { method, accountLimit, auditPercent, selectedTests, question } = input;
  if (
    accountLimit !== undefined &&
    (!Number.isInteger(accountLimit) || accountLimit < 0 || accountLimit > 10000)
  )
    throw Error('Invalid daily account limit');
  if (
    auditPercent !== undefined &&
    (!Number.isInteger(auditPercent) || auditPercent < 0 || auditPercent > 100)
  )
    throw Error('Invalid audit percentage');
  if (
    method === 'combo' &&
    (!Array.isArray(selectedTests) ||
      !selectedTests.length ||
      selectedTests.some((m) => !singles.includes(m)) ||
      new Set(selectedTests).size !== selectedTests.length)
  )
    throw Error('请选择至少一道题目，同一题只能选择一次');
  return {
    ...(method === 'combo' ? { selectedTests: [...selectedTests!] } : {}),
    ...(method === 'custom' || (method === 'combo' && selectedTests?.includes('custom'))
      ? { question: validateQuestion(question) }
      : {}),
    ...(method === 'smart' ? { auditPercent: auditPercent ?? 10 } : {}),
    ...(accountLimit ? { accountLimit } : {}),
    ...(input.method ? { method: input.method } : {}),
    api,
    effort,
    serviceTier,
    strict,
    targetParallel,
    sampleParallel,
    ...(paceSeconds !== undefined ? { paceSeconds } : {}),
    ...(fingerprintRounds !== undefined ? { fingerprintRounds } : {}),
    deadlineSeconds,
  };
}
