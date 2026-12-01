import type { Db } from '../../db/pool.js';
import { IN_BAY_STAGES } from '../jobs/jobs.repository.js';
import { BAY_READY_STAGES, TEST_CAMERA_PREFIX, TEST_CAMERAS_WITH_JOBS } from '../occupancy/occupancy.repository.js';
import { computeEtas, ETA_METHOD, workMinutes, type JobEta } from './eta.js';

/** What the screens get for one car: ISO times, and whether its work is overrunning. */
export type Eta = { method: string; bayFreeAt: string; readyAt: string; overrun: boolean; queued: boolean };

/**
 * Live ETAs for every open car, read from the database now: the bays that take jobs (the same ones jobs can be moved
 * into), the cars in them, and the queue in the order the bay screen uses (waiting for a bay first, then checked in).
 */
export async function liveEtas(db: Db, now = new Date()): Promise<Map<number, Eta>> {
  const [bays, jobs] = await Promise.all([
    db.query<{ bay_id: number }>(
      `SELECT b.bay_id FROM occupancy.bays b LEFT JOIN occupancy.cameras c ON c.camera_id = b.camera_id
       WHERE b.is_active AND (c.code IS NULL OR c.code NOT LIKE $1 || '%' OR c.code = ANY($2::varchar[]))
       ORDER BY b.display_order, b.code`,
      [TEST_CAMERA_PREFIX, TEST_CAMERAS_WITH_JOBS],
    ),
    db.query(
      `SELECT j.job_id, j.stage, j.bay_id, j.bay_entered_at, j.checked_in_at,
              coalesce(j.estimated_minutes, st.default_minutes) AS service_minutes,
              plan.confirmed_at AS plan_at, plan.minutes AS plan_minutes, insp.hours AS inspection_hours
       FROM workshop.jobs j
       JOIN workshop.service_types st ON st.service_type_id = j.service_type_id
       LEFT JOIN LATERAL (
         SELECT f.confirmed_at, f.estimated_minutes AS minutes FROM maintenance.forecasts f
         WHERE f.job_id = j.job_id AND f.status = 'confirmed' ORDER BY f.confirmed_at DESC LIMIT 1) plan ON true
       LEFT JOIN LATERAL (
         SELECT e.payload -> 'handover' -> 'work' -> 'totalHours' AS hours FROM app.events e
         WHERE e.event_type = 'inspection.report' AND e.payload ->> 'jobId' = j.job_id::text
         ORDER BY e.occurred_at DESC LIMIT 1) insp ON true
       WHERE j.stage = ANY($1::varchar[]) OR (j.stage = ANY($2::varchar[]) AND j.bay_id IS NOT NULL)
       ORDER BY array_position($1::varchar[], j.stage::varchar), j.checked_in_at, j.job_id`,
      [BAY_READY_STAGES, IN_BAY_STAGES],
    ),
  ]);

  const inBay = [];
  const queue = [];
  for (const r of jobs.rows) {
    const minutes = workMinutes({
      planMinutes: r.plan_minutes == null ? null : Number(r.plan_minutes),
      serviceMinutes: Number(r.service_minutes),
      inspectionHours: Array.isArray(r.inspection_hours) ? (r.inspection_hours as [number, number]) : null,
    });
    if ((IN_BAY_STAGES as readonly string[]).includes(r.stage)) {
      // A confirmed plan's minutes count from when it was confirmed; otherwise from when the car went into the bay
      const startedAt = new Date(r.plan_minutes != null && r.plan_at ? r.plan_at : (r.bay_entered_at ?? r.checked_in_at));
      inBay.push({ jobId: r.job_id, bayId: r.bay_id, startedAt, minutes });
    } else {
      queue.push({ jobId: r.job_id, minutes });
    }
  }

  const etas = computeEtas({ now, bayIds: bays.rows.map((b) => b.bay_id), inBay, queue });
  const queued = new Set(queue.map((q) => q.jobId));
  return new Map([...etas].map(([id, e]: [number, JobEta]) => [id, {
    method: ETA_METHOD,
    bayFreeAt: e.startAt.toISOString(),
    readyAt: e.readyAt.toISOString(),
    overrun: e.overrun,
    queued: queued.has(id),
  }]));
}
