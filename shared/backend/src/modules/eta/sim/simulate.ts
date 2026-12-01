/**
 * Workshop simulator for testing the time engine (synthetic data, NOT real workshop records).
 *
 * Pretends to run a service centre day by day: cars arrive, wait for the first free bay (first come, first served),
 * are worked on, and leave. Each job's real ("actual") time is its book time with realistic variation:
 *
 *   actual = book minutes x workshop pace (per service) x vehicle model x technician x everyday noise x surprise
 *
 * - book minutes: the service's minutes in reference/040_service_types.sql (dealer standard labour times).
 * - workshop pace: how this workshop differs from the book for each service, HIDDEN from the engine. This is what the
 *   learning layer has to discover. Drawn once per run (spread PACE_SPREAD).
 * - vehicle model: MODEL_SPREAD is measured from the dealer sheet: for the same operation, the spread of each model's
 *   time around the middle model (8,086 model-operation pairs; ratios beyond 3x left out).
 * - technician, noise, surprise: assumptions (see SimParams), stated in the results.
 *
 * At every arrival the simulator asks the engine (computeEtas, the same code the app uses) for that car's ready time,
 * once with book times only (eta-v1) and once with factors learned from the jobs finished before that day (eta-v2,
 * relearned every night), and records both next to the actual ready time (plus a hindsight lower limit).
 */
import { computeEtas, workMinutes, type InBayJob, type QueuedJob } from '../eta.js';
import { learnFactors, type ServiceFactor } from '../eta.learning.js';

/** Minutes per service, as in reference/040_service_types.sql (a test checks they match), and how common each is. */
export const SERVICES: Record<string, { minutes: number; share: number }> = {
  FULL_SERVICE: { minutes: 192, share: 28 },
  OIL_CHANGE: { minutes: 48, share: 20 },
  BRAKE_SERVICE: { minutes: 151, share: 10 },
  TYRE_SERVICE: { minutes: 70, share: 8 },
  BODY_REPAIR: { minutes: 360, share: 6 },
  AC_REPAIR: { minutes: 75, share: 5 },
  ENGINE_REPAIR: { minutes: 144, share: 5 },
  LIGHTING_REPAIR: { minutes: 60, share: 4 },
  GLASS_REPLACEMENT: { minutes: 126, share: 3 },
  BATTERY_SERVICE: { minutes: 24, share: 3 },
  HYBRID_CHECK: { minutes: 90, share: 3 },
  STEERING_SERVICE: { minutes: 65, share: 2 },
  BELT_REPLACEMENT: { minutes: 30, share: 2 },
  EV_BATTERY: { minutes: 60, share: 1 },
};

/** Measured from the dealer sheet (see the header). */
export const MODEL_SPREAD = 0.21;

export type SimParams = {
  seed: number;
  /** Working days (Monday to Saturday) */
  days: number;
  bays: number;
  carsPerDay: number;
  /** Spread of the hidden workshop pace per service (0.2 = typically about 20% off the book) */
  paceSpread: number;
  /** Spread between vehicle models (MODEL_SPREAD, measured) */
  modelSpread: number;
  /** Spread of technician speed, one technician per bay */
  technicianSpread: number;
  /** Spread of everyday job-to-job variation */
  noiseSpread: number;
  /** Share of jobs with a surprise (a seized bolt, an extra fault) that takes 1.3 to 2 times as long */
  surpriseShare: number;
};

export const DEFAULT_PARAMS: SimParams = {
  seed: 1, days: 90, bays: 9, carsPerDay: 20, paceSpread: 0.2, modelSpread: MODEL_SPREAD, technicianSpread: 0.1, noiseSpread: 0.2, surpriseShare: 0.08,
};

export type SimJob = {
  jobId: number;
  day: number;
  service: string;
  bookMinutes: number;
  actualMinutes: number;
  arrivedAt: Date;
  bay: number;
  startAt: Date;
  readyAt: Date;
  /** Predicted at arrival with book times only (eta-v1) */
  predictedBook: Date;
  /** Predicted at arrival with the factors learned up to the night before (eta-v2) */
  predictedLearned: Date;
  /**
   * Lower limit for comparison: with the best per-service factors in hindsight (learned from all days at once, no pull
   * towards the book). No engine can know these in advance; the gap to it is what more learning could still win.
   */
  predictedHindsight: Date;
};

export type SimResult = { params: SimParams; jobs: SimJob[]; pace: Record<string, number>; learned: Map<string, ServiceFactor> };

// ------------------------------------------------------------------ seeded random numbers (same seed, same run)

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  /** A factor around 1: exp(N(0, spread)) */
  const factor = (spread: number) => Math.exp(spread * normal());
  const poisson = (mean: number) => {
    const limit = Math.exp(-mean);
    let k = 0;
    for (let p = next(); p > limit; p *= next()) k++;
    return k;
  };
  return { next, normal, factor, poisson };
}

const MINUTE = 60_000;
/** Day 0 is a Monday; times are plain clock time like the engine (written as UTC so they print as workshop time). */
const BASE = Date.UTC(2026, 0, 5);
const dayStart = (day: number) => BASE + (day + Math.floor(day / 6)) * 24 * 60 * MINUTE; // skips Sundays

export function simulate(p: SimParams = DEFAULT_PARAMS): SimResult {
  const r = rng(p.seed);
  const codes = Object.keys(SERVICES);
  const pace = Object.fromEntries(codes.map((c) => [c, r.factor(p.paceSpread)]));
  const technician = Array.from({ length: p.bays }, () => r.factor(p.technicianSpread));
  const totalShare = codes.reduce((s, c) => s + SERVICES[c]!.share, 0);
  const pickService = () => {
    let x = r.next() * totalShare;
    for (const c of codes) if ((x -= SERVICES[c]!.share) < 0) return c;
    return codes[0]!;
  };

  // 1. Arrivals: most cars come in the morning (60% from 08:00 to 11:00, the rest until 16:00)
  const arrivals: { day: number; at: number; service: string; carFactor: number; noise: number }[] = [];
  for (let day = 0; day < p.days; day++) {
    const n = r.poisson(p.carsPerDay);
    for (let i = 0; i < n; i++) {
      const minuteOfDay = r.next() < 0.6 ? 480 + r.next() * 180 : 660 + r.next() * 300;
      const surprise = r.next() < p.surpriseShare ? 1.3 + r.next() * 0.7 : 1;
      arrivals.push({
        day, at: dayStart(day) + Math.round(minuteOfDay) * MINUTE, service: pickService(),
        carFactor: r.factor(p.modelSpread), noise: r.factor(p.noiseSpread) * surprise,
      });
    }
  }
  arrivals.sort((a, b) => a.at - b.at);

  // 2. What really happens: first come, first served, into the bay that frees up first
  const freeAt = new Array<number>(p.bays).fill(0);
  const jobs = arrivals.map((a, i) => {
    let bay = 0;
    for (let b = 1; b < p.bays; b++) if (freeAt[b]! < freeAt[bay]!) bay = b;
    const book = SERVICES[a.service]!.minutes;
    const actual = Math.max(5, Math.round(book * pace[a.service]! * technician[bay]! * a.carFactor * a.noise));
    const start = Math.max(a.at, freeAt[bay]!);
    freeAt[bay] = start + actual * MINUTE;
    return { i, day: a.day, service: a.service, book, actual, arrived: a.at, bay, start, end: start + actual * MINUTE };
  });

  // 3. What the engine predicts at each arrival, from what it can see at that moment
  let learned = new Map<string, ServiceFactor>();
  let learnedDay = -1;
  const predict = (j: (typeof jobs)[number], factors: Map<string, ServiceFactor> | null) => {
    const t = j.arrived;
    const minutes = (k: (typeof jobs)[number]) =>
      workMinutes({ planMinutes: null, serviceMinutes: k.book, inspectionHours: null, factor: factors?.get(k.service)?.factor ?? 1 });
    const inBay: InBayJob[] = [];
    const queue: QueuedJob[] = [];
    for (const k of jobs) {
      if (k.arrived > t) break; // sorted by arrival: nobody later is known yet
      if (k !== j && k.start <= t && t < k.end) inBay.push({ jobId: k.i, bayId: k.bay, startedAt: new Date(k.start), minutes: minutes(k) });
      else if (k === j || k.start > t) queue.push({ jobId: k.i, minutes: minutes(k) });
    }
    return computeEtas({ now: new Date(t), bayIds: [...Array(p.bays).keys()], inBay, queue }).get(j.i)!.readyAt;
  };

  const hindsight = learnFactors(jobs.map((k) => ({ serviceCode: k.service, predictedMinutes: k.book, actualMinutes: k.actual })), 0);
  const out: SimJob[] = jobs.map((j) => {
    if (j.day !== learnedDay) {
      // Relearn every night from the jobs finished before the day starts (what a nightly retrain would see)
      const before = dayStart(j.day);
      learned = learnFactors(jobs.filter((k) => k.end <= before).map((k) => ({ serviceCode: k.service, predictedMinutes: k.book, actualMinutes: k.actual })));
      learnedDay = j.day;
    }
    return {
      jobId: j.i + 1, day: j.day, service: j.service, bookMinutes: j.book, actualMinutes: j.actual,
      arrivedAt: new Date(j.arrived), bay: j.bay + 1, startAt: new Date(j.start), readyAt: new Date(j.end),
      predictedBook: predict(j, null), predictedLearned: predict(j, learned), predictedHindsight: predict(j, hindsight),
    };
  });
  return { params: p, jobs: out, pace, learned };
}
