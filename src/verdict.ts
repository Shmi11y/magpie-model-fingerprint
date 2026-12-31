import { ACCOUNT_MONITOR_ID, type AccountVerdict, type Job, type ManualVerdict, type TargetResult } from './types';
import { failureForResult } from './failure';
import { canonicalModelId } from './model-id';
import { gradeReply } from './questions';
import { probeOutcome } from './probes';

export const MANUAL_VERDICTS = ['normal', 'degraded', 'pending'] as const satisfies ManualVerdict[];
// These are conservative UI heuristics for the detector's closed-set probabilities.
export const NORMAL_MIN = 0.75;
export const DEVIATION_MAX_EXPECTED = 0.1;
export const DEVIATION_MIN_ALTERNATIVE = 0.8;

const modelId = (id: string) => canonicalModelId(id);
const probability = (value: number | null | undefined): value is number =>
  typeof value === 'number' && value >= 0 && value <= 1;

const isQuickProbe = (m?: TargetResult['probeMethod']) => m === 'ciallo' || m === 'dingdong';

export function assessAccount(
  result: TargetResult,
  options?: { allowUnpinned?: boolean },
): AccountVerdict | undefined {
  if (
    (!result.target.account && !options?.allowUnpinned && !result.probeMethod && !result.steps) ||
    result.state === 'running' ||
    result.state === 'queued'
  )
    return;
  if (result.skip && !result.steps?.length) return { automatic: 'pending', reason: 'skipped' };
  if (result.provenance.some((item) => item.mismatch))
    return { automatic: 'failed', reason: 'route-mismatch' };
  if (result.state === 'cancelled') return { automatic: 'pending', reason: 'cancelled' };
  const leaders = result.sampleLeaders;
  if (leaders && result.state !== 'failed') {
    const expectedSamples = result.samples.length === 1 ? 1 : 3;
    if (leaders.length !== expectedSamples || leaders.some((x) => !x))
      return { automatic: 'failed', reason: 'run-failed', failure: failureForResult(result) };
    if (!result.referenceFound) return { automatic: 'pending', reason: 'missing-reference' };
    const different = leaders.some((x) => x && modelId(x) !== modelId(result.target.model));
    const best = result.analysis?.results[0];
    const expected = result.analysis?.results.find(
      (x) => modelId(x.model) === modelId(result.target.model),
    );
    return {
      automatic: different ? 'degraded' : 'normal',
      reason: different ? 'different' : 'match',
      ...(best && expected && probability(best.probability) && probability(expected.probability)
        ? {
            best: { model: best.model, probability: best.probability },
            expected: { model: expected.model, probability: expected.probability },
          }
        : {}),
    };
  }
  if (result.state === 'failed') {
    const failure = failureForResult(result);
    return {
      automatic: 'failed',
      reason: 'run-failed',
      failure: isQuickProbe(result.probeMethod) && failure !== 'quota' ? 'rate' : failure,
    };
  }
  if (result.probeMethod) {
    const sample = result.samples[0];
    if (sample?.state !== 'complete' || !sample.text.trim()) {
      const failure = failureForResult(result);
      return {
        automatic: 'failed',
        reason: 'run-failed',
        ...(isQuickProbe(result.probeMethod)
          ? { failure: failure === 'quota' ? 'quota' : 'rate' }
          : {}),
      };
    }
    const probe = result.grade
      ? result.grade.score === 100
        ? 'passed'
        : 'missed'
      : probeOutcome(result.probeMethod, sample.text, result.visionCode);
    return {
      automatic: isQuickProbe(result.probeMethod) && probe === 'missed' ? 'degraded' : 'pending',
      reason: 'probe',
      probe,
    };
  }
  const analysis = result.analysis;
  const requiredOutputs = result.samples.length === 1 ? 1 : 3;
  if (
    analysis?.decision !== 'scored' ||
    analysis.used_outputs !== requiredOutputs ||
    analysis.probability_status !== 'reference_calibrated'
  )
    return { automatic: 'pending', reason: 'insufficient' };

  const expectedId = modelId(result.target.model);
  const expectedMatches = analysis.results.filter(
    (candidate) => modelId(candidate.model) === expectedId,
  );
  if (expectedMatches.length !== 1) return { automatic: 'pending', reason: 'missing-reference' };
  const [expected] = expectedMatches;
  const best = analysis.results[0];
  if (!probability(expected.probability) || !probability(best?.probability))
    return { automatic: 'pending', reason: 'insufficient' };

  const evidence = {
    expected: { model: expected.model, probability: expected.probability },
    best: { model: best.model, probability: best.probability },
  };
  if (best === expected && expected.probability >= NORMAL_MIN)
    return { automatic: 'normal', reason: 'match', ...evidence };
  if (
    best !== expected &&
    expected.probability <= DEVIATION_MAX_EXPECTED &&
    best.probability >= DEVIATION_MIN_ALTERNATIVE
  )
    return { automatic: 'degraded', reason: 'different', ...evidence };
  return { automatic: 'pending', reason: 'uncertain', ...evidence };
}

export function addAccountVerdicts(job: Job) {
  for (const result of job.results) {
    const v = result.verdict;
    if (!v) {
      if (
        job.questionVersion &&
        result.probeMethod &&
        result.state === 'completed' &&
        !result.provenance.some((p) => p.mismatch) &&
        result.samples[0]?.state === 'complete'
      )
        result.grade = gradeReply(result.probeMethod, result.samples[0].text, job.config.question);
      result.verdict = assessAccount(result, {
        allowUnpinned: job.preset?.id === ACCOUNT_MONITOR_ID,
      });
      if (result.verdict && result.sampleLeaders)
        result.verdict.sampleLeaders = result.sampleLeaders;
    } else if (v.automatic === 'failed' && v.reason === 'run-failed' && !v.failure)
      v.failure = failureForResult(result);
  }
}
