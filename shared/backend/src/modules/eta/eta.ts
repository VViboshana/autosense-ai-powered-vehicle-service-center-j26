/**
 * Time engine, step 2 (eta-v1): live ETAs from the bays and the queue.
 *
 * Like the queue at a bank counter: every bay is busy until its car's work is done, and the waiting cars take the bay
 * that frees up first, in queue order. Each car gets "bay free around" (when its work can start) and "ready around".
 *
 * - Work minutes per car (workMinutes): the confirmed maintenance plan's minutes; otherwise the service's minutes plus
 *   the repair hours from a confirmed inspection; otherwise the service's minutes. Service minutes come from a Sri
 *   Lankan authorised dealer's standard labour times (reference/040_service_types.sql).
 * - A car past its estimate is assumed to be done in OVERRUN_MINUTES, until staff mark it ready.
 * - Labour time only, plain clock time (no opening hours, no waiting for parts).
 *
 * Pure: no database, so it can be tested and later fed by the learning layer (step 3) or the workshop simulator.
 */
export const ETA_METHOD = 'eta-v1';
/** The same engine with the active learned factors (step 3) */
export const ETA_LEARNED_METHOD = 'eta-v2';
export const OVERRUN_MINUTES = 15;

export type InBayJob = { jobId: number; bayId: number; startedAt: Date; minutes: number };
export type QueuedJob = { jobId: number; minutes: number };
export type EtaInput = {
  now: Date;
  /** Bays that take jobs, in the order to fill them when several are free at once */
  bayIds: number[];
  inBay: InBayJob[];
  /** Waiting cars, first in the queue first */
  queue: QueuedJob[];
};
export type JobEta = {
  jobId: number;
  /** The bay it is in, or the bay it is expected to get */
  bayId: number;
  /** When its work starts (in a bay: when it started) */
  startAt: Date;
  readyAt: Date;
  /** In a bay longer than its estimate */
  overrun: boolean;
};

const addMinutes = (d: Date, minutes: number) => new Date(d.getTime() + minutes * 60_000);

/**
 * The work minutes for one car (see the header). Inspection hours are a range: its middle is used. `factor` is the
 * learned pace of this service at this workshop (eta.learning.ts; 1 = the book time); a confirmed plan is used as is.
 */
export function workMinutes(w: {
  planMinutes: number | null; serviceMinutes: number; inspectionHours: [number, number] | null; factor?: number;
}): number {
  if (w.planMinutes != null && w.planMinutes > 0) return w.planMinutes;
  const inspection = w.inspectionHours ? ((w.inspectionHours[0] + w.inspectionHours[1]) / 2) * 60 : 0;
  return Math.round((w.serviceMinutes + inspection) * (w.factor ?? 1));
}

/** ETAs for every car in a bay or in the queue. Queued cars get none when there are no bays. */
export function computeEtas(input: EtaInput): Map<number, JobEta> {
  const { now } = input;
  const etas = new Map<number, JobEta>();
  // When each bay is next free: now, or when the car in it is done
  const freeAt = new Map<number, Date>(input.bayIds.map((id) => [id, now]));

  for (const j of input.inBay) {
    const due = addMinutes(j.startedAt, j.minutes);
    const overrun = due.getTime() <= now.getTime();
    const readyAt = overrun ? addMinutes(now, OVERRUN_MINUTES) : due;
    etas.set(j.jobId, { jobId: j.jobId, bayId: j.bayId, startAt: j.startedAt, readyAt, overrun });
    const current = freeAt.get(j.bayId) ?? now;
    freeAt.set(j.bayId, readyAt > current ? readyAt : current);
  }

  if (freeAt.size === 0) return etas;
  for (const q of input.queue) {
    // The bay that frees up first (ties: the earlier bay in the list)
    let bayId = -1;
    let startAt: Date | null = null;
    for (const [id, at] of freeAt) {
      if (startAt === null || at < startAt) { bayId = id; startAt = at; }
    }
    const readyAt = addMinutes(startAt!, q.minutes);
    etas.set(q.jobId, { jobId: q.jobId, bayId, startAt: startAt!, readyAt, overrun: false });
    freeAt.set(bayId, readyAt);
  }
  return etas;
}
