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
 * almost fully trusts the history.
 *
 * Data cleaning: a job only counts when its actual time is between 1/PLAUSIBLE and PLAUSIBLE times the prediction.
 * Outside that it is not a real work time (a demo clicked through in minutes, a car left "in bay" overnight) and would
 * teach the engine nonsense, so it is left out and counted as excluded.
 */
export const LEARNING_METHOD = 'eta-learning-v1';
export const PRIOR_JOBS = 5;
export const PLAUSIBLE = 4;

export type FinishedJob = { serviceCode: string; predictedMinutes: number; actualMinutes: number };
export type ServiceFactor = { factor: number; jobs: number };

/** Whether a finished job is a real work time to learn from (see the header). */
export function isPlausible(j: FinishedJob): boolean {
  if (!(j.predictedMinutes > 0) || !(j.actualMinutes > 0)) return false;
  const ratio = j.actualMinutes / j.predictedMinutes;
  return ratio >= 1 / PLAUSIBLE && ratio <= PLAUSIBLE;
}

export function learnFactors(jobs: FinishedJob[], prior = PRIOR_JOBS): Map<string, ServiceFactor> {
  const sums = new Map<string, { logSum: number; jobs: number }>();
  for (const j of jobs) {
    if (!isPlausible(j)) continue;
    const ratio = j.actualMinutes / j.predictedMinutes;
    const s = sums.get(j.serviceCode) ?? { logSum: 0, jobs: 0 };
    s.logSum += Math.log(ratio);
    s.jobs += 1;
    sums.set(j.serviceCode, s);
  }
  return new Map([...sums].map(([code, s]) => [code, { factor: Math.exp(s.logSum / (s.jobs + prior)), jobs: s.jobs }]));
}

export type FairTest = { jobs: number; excluded: number; maeBookMinutes: number | null; maeLearnedMinutes: number | null };

/**
 * Fair test on real finished jobs (leave-one-out): each job's work time is predicted with factors learned from all the
 * OTHER jobs, so no job helps predict itself. Mean absolute error in minutes, book times vs learned.
 */
export function fairTest(jobs: FinishedJob[], prior = PRIOR_JOBS): FairTest {
  const ok = jobs.filter(isPlausible);
  const excluded = jobs.length - ok.length;
  if (!ok.length) return { jobs: 0, excluded, maeBookMinutes: null, maeLearnedMinutes: null };
  let book = 0;
  let learned = 0;
  ok.forEach((j, i) => {
    const others = learnFactors(ok.filter((_, k) => k !== i), prior);
    const factor = others.get(j.serviceCode)?.factor ?? 1;
    book += Math.abs(j.predictedMinutes - j.actualMinutes);
    learned += Math.abs(j.predictedMinutes * factor - j.actualMinutes);
  });
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return { jobs: ok.length, excluded, maeBookMinutes: r1(book / ok.length), maeLearnedMinutes: r1(learned / ok.length) };
}
