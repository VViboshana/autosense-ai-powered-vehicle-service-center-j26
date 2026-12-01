/**
 * Runs the workshop simulator and writes the results (npm run eta:sim [-- --seeds 20 --out <dir>]).
 *
 * - jobs-seed1.csv     one simulated workshop, job by job (the synthetic dataset)
 * - first-days.csv     the first 12 days, day by day (the learning starting)
 * - weekly.csv         ready-time error per week, book times vs learned, averaged over all seeds
 * - factors-seed1.csv  each service's hidden pace vs what the engine learned by the end
 * - summary.md         the headline numbers, the settings and the assumptions
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LEARNING_METHOD, PLAUSIBLE, PRIOR_JOBS } from '../eta.learning.js';
import { ETA_METHOD } from '../eta.js';
import { DEFAULT_PARAMS, MODEL_SPREAD, simulate, type SimJob } from './simulate.js';

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
const seeds = Number(arg('seeds', '20'));
const outDir = resolve(arg('out', '../../docs/research/member-2/eta-simulation'));
mkdirSync(outDir, { recursive: true });

const errMin = (predicted: Date, actual: Date) => Math.abs(predicted.getTime() - actual.getTime()) / 60_000;
const time = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ');
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const sd = (xs: number[]) => Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2)));
const r1 = (x: number) => Math.round(x * 10) / 10;

type Week = { book: number[]; learned: number[]; hindsight: number[]; within30Book: number[]; within30Learned: number[] };
const weeks = new Map<number, Week>();
const lastMonth = { book: [] as number[], learned: [] as number[], hindsight: [] as number[], w30b: [] as number[], w30l: [] as number[], w30h: [] as number[] };
/** The first two weeks day by day (mean error over seeds), to show the learning starting */
const firstDays = new Map<number, { book: number[]; learned: number[]; hindsight: number[] }>();

const scoreWeek = (jobs: SimJob[]) => {
  const byWeek = new Map<number, SimJob[]>();
  for (const j of jobs) byWeek.set(Math.floor(j.day / 6), [...(byWeek.get(Math.floor(j.day / 6)) ?? []), j]);
  for (const [w, js] of byWeek) {
    const book = js.map((j) => errMin(j.predictedBook, j.readyAt));
    const learned = js.map((j) => errMin(j.predictedLearned, j.readyAt));
    const week = weeks.get(w) ?? { book: [], learned: [], hindsight: [], within30Book: [], within30Learned: [] };
    week.book.push(mean(book));
    week.learned.push(mean(learned));
    week.hindsight.push(mean(js.map((j) => errMin(j.predictedHindsight, j.readyAt))));
    week.within30Book.push(book.filter((e) => e <= 30).length / js.length);
    week.within30Learned.push(learned.filter((e) => e <= 30).length / js.length);
    weeks.set(w, week);
  }
};

for (let seed = 1; seed <= seeds; seed++) {
  const run = simulate({ ...DEFAULT_PARAMS, seed });
  scoreWeek(run.jobs);
  for (let day = 0; day < 12; day++) {
    const js = run.jobs.filter((j) => j.day === day);
    const d = firstDays.get(day) ?? { book: [], learned: [], hindsight: [] };
    d.book.push(mean(js.map((j) => errMin(j.predictedBook, j.readyAt))));
    d.learned.push(mean(js.map((j) => errMin(j.predictedLearned, j.readyAt))));
    d.hindsight.push(mean(js.map((j) => errMin(j.predictedHindsight, j.readyAt))));
    firstDays.set(day, d);
  }
  const tail = run.jobs.filter((j) => j.day >= DEFAULT_PARAMS.days - 24); // the last 4 weeks
  const eb = tail.map((j) => errMin(j.predictedBook, j.readyAt));
  const el = tail.map((j) => errMin(j.predictedLearned, j.readyAt));
  const eh = tail.map((j) => errMin(j.predictedHindsight, j.readyAt));
  lastMonth.hindsight.push(mean(eh));
  lastMonth.w30h.push(eh.filter((e) => e <= 30).length / tail.length);
  lastMonth.book.push(mean(eb));
  lastMonth.learned.push(mean(el));
  lastMonth.w30b.push(eb.filter((e) => e <= 30).length / tail.length);
  lastMonth.w30l.push(el.filter((e) => e <= 30).length / tail.length);

  if (seed === 1) {
    writeFileSync(resolve(outDir, 'jobs-seed1.csv'), [
      'job_id,day,service,book_min,actual_min,arrived,bay,bay_start,ready,predicted_ready_book,predicted_ready_learned,error_book_min,error_learned_min',
      ...run.jobs.map((j) => [
        j.jobId, j.day, j.service, j.bookMinutes, j.actualMinutes, time(j.arrivedAt), j.bay, time(j.startAt), time(j.readyAt),
        time(j.predictedBook), time(j.predictedLearned), Math.round(errMin(j.predictedBook, j.readyAt)), Math.round(errMin(j.predictedLearned, j.readyAt)),
      ].join(',')),
    ].join('\n') + '\n');
    writeFileSync(resolve(outDir, 'factors-seed1.csv'), [
      'service,hidden_pace,learned_factor,jobs_learned_from',
      ...Object.entries(run.pace).map(([code, pace]) => {
        const f = run.learned.get(code);
        return [code, pace.toFixed(3), (f?.factor ?? 1).toFixed(3), f?.jobs ?? 0].join(',');
      }),
    ].join('\n') + '\n');
  }
}

writeFileSync(resolve(outDir, 'weekly.csv'), [
  'week,mae_book_min,mae_learned_min,mae_hindsight_min,within30_book,within30_learned',
  ...[...weeks].sort((a, b) => a[0] - b[0]).map(([w, x]) =>
    [w + 1, r1(mean(x.book)), r1(mean(x.learned)), r1(mean(x.hindsight)), mean(x.within30Book).toFixed(3), mean(x.within30Learned).toFixed(3)].join(',')),
].join('\n') + '\n');
writeFileSync(resolve(outDir, 'first-days.csv'), [
  'day,mae_book_min,mae_learned_min,mae_hindsight_min',
  ...[...firstDays].map(([d, x]) => [d + 1, r1(mean(x.book)), r1(mean(x.learned)), r1(mean(x.hindsight))].join(',')),
].join('\n') + '\n');

const p = DEFAULT_PARAMS;
const summary = `# Time engine: simulation results

Synthetic data from the workshop simulator (\`shared/backend/src/modules/eta/sim\`), **not** real workshop records.
It tests whether the engine's learning works, not how accurate it is at a real workshop.

## Headline (last 4 weeks of ${p.days} working days, ${seeds} simulated workshops)

| Ready-time prediction at check-in | Mean absolute error | Within ±30 min |
|---|---|---|
| Book times only (${ETA_METHOD}) | ${r1(mean(lastMonth.book))} min (sd ${r1(sd(lastMonth.book))}) | ${(mean(lastMonth.w30b) * 100).toFixed(0)}% |
| Learned pace (${LEARNING_METHOD}, relearned nightly) | ${r1(mean(lastMonth.learned))} min (sd ${r1(sd(lastMonth.learned))}) | ${(mean(lastMonth.w30l) * 100).toFixed(0)}% |
| *Lower limit: best per-service factors in hindsight* | *${r1(mean(lastMonth.hindsight))} min* | *${(mean(lastMonth.w30h) * 100).toFixed(0)}%* |

Error reduction: **${((1 - mean(lastMonth.learned) / mean(lastMonth.book)) * 100).toFixed(0)}%**, which is
${(((mean(lastMonth.book) - mean(lastMonth.learned)) / (mean(lastMonth.book) - mean(lastMonth.hindsight))) * 100).toFixed(0)}% of what a per-service factor
could win at most. The rest of the error comes from each car, technician and surprise, which no per-service factor
can predict. Week by week: \`weekly.csv\`; the first 12 days: \`first-days.csv\`.

## Settings

- ${p.bays} bays, about ${p.carsPerDay} cars a day (Poisson), Monday to Saturday, 60% arriving 08:00-11:00, the rest until 16:00.
- First come, first served into the first free bay; plain clock time, labour only (like the engine).
- Service mix and minutes: \`SERVICES\` in simulate.ts (minutes = dealer standard labour times).
- Learning: factor = exp(sum ln(actual/book) / (jobs + ${PRIOR_JOBS})), jobs under 1/${PLAUSIBLE} or over ${PLAUSIBLE} times the book time left out (not real work times).

## Where the variation comes from

| Source | Spread (sd of ln) | Basis |
|---|---|---|
| Workshop pace per service (hidden, to be learned) | ${p.paceSpread} | assumption |
| Vehicle model | ${MODEL_SPREAD} | **measured** from the dealer sheet (same operation, different models) |
| Technician (one per bay) | ${p.technicianSpread} | assumption |
| Everyday job-to-job | ${p.noiseSpread} | assumption |
| Surprise (x1.3-2.0) | ${p.surpriseShare * 100}% of jobs | assumption |

Only the workshop pace can be learned per service; the other sources are random for each job, so even a perfect
learner keeps some error. The fair test is the drop in error, and the real accuracy needs real timed jobs.
`;
writeFileSync(resolve(outDir, 'summary.md'), summary);
console.log(summary);
console.log(`Written to ${outDir}`);
