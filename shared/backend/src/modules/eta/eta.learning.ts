/**
 * Time engine, step 3 (learning): how this workshop's real job times compare with the book times, per service type.
 *
 * For every finished job, ratio = actual minutes / predicted minutes (2.0 = took twice as long). A service's factor is
 * the typical ratio of its jobs (the geometric mean, so 2x over and 2x under cancel out), pulled towards 1 (the book
 * time) as if the book time were PRIOR_JOBS extra jobs that ran exactly on time:
 *
 *     factor = exp( sum(ln ratio) / (jobs + PRIOR_JOBS) )
 *
 * So with no history the engine uses the book time; with 5 jobs it is half way to their typical ratio; with 50 jobs it
 * almost fully trusts the history. Ratios are clipped to [1/3, 3] so one forgotten "mark ready" cannot swing a factor.
 */
export const LEARNING_METHOD = 'eta-learning-v1';
export const PRIOR_JOBS = 5;
export const RATIO_LIMIT = 3;

export type FinishedJob = { serviceCode: string; predictedMinutes: number; actualMinutes: number };
export type ServiceFactor = { factor: number; jobs: number };

export function learnFactors(jobs: FinishedJob[], prior = PRIOR_JOBS): Map<string, ServiceFactor> {
  const sums = new Map<string, { logSum: number; jobs: number }>();
  for (const j of jobs) {
    if (!(j.predictedMinutes > 0) || !(j.actualMinutes > 0)) continue;
    const ratio = Math.min(RATIO_LIMIT, Math.max(1 / RATIO_LIMIT, j.actualMinutes / j.predictedMinutes));
    const s = sums.get(j.serviceCode) ?? { logSum: 0, jobs: 0 };
    s.logSum += Math.log(ratio);
    s.jobs += 1;
    sums.set(j.serviceCode, s);
  }
  return new Map([...sums].map(([code, s]) => [code, { factor: Math.exp(s.logSum / (s.jobs + prior)), jobs: s.jobs }]));
}
