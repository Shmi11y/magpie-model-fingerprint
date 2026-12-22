import type { Model, RunSettings } from './types';
import { validateQuestion } from './questions';
import { methods, singles } from './types';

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
  if (!Number.isFinite(deadlineSeconds) || deadlineSeconds < 10 || deadlineSeconds > 900)
    throw new Error('deadlineSeconds must be 10 to 900');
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
