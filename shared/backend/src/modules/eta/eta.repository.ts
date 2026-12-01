import type { Db } from '../../db/pool.js';
import { IN_BAY_STAGES } from '../jobs/jobs.repository.js';
import { BAY_READY_STAGES, TEST_CAMERA_PREFIX, TEST_CAMERAS_WITH_JOBS } from '../occupancy/occupancy.repository.js';
import { computeEtas, ETA_LEARNED_METHOD, ETA_METHOD, workMinutes, type JobEta } from './eta.js';
import type { FairTest, FinishedJob, ServiceFactor } from './eta.learning.js';

/** What the screens get for one car: ISO times, and whether its work is overrunning. */
export type Eta = { method: string; bayFreeAt: string; readyAt: string; overrun: boolean; queued: boolean };

const inspectionHours = (v: unknown) => (Array.isArray(v) ? (v as [number, number]) : null);

/**
 * Live ETAs for every open car, read from the database now: the bays that take jobs (the same ones jobs can be moved
 * into), the cars in them, and the queue in the order the bay screen uses (waiting for a bay first, then checked in).
 * Work minutes are scaled by the active learned factors (step 3), if a version is active.
 */
export async function liveEtas(db: Db, now = new Date()): Promise<Map<number, Eta>> {
  const [bays, jobs, factors] = await Promise.all([
    db.query<{ bay_id: number }>(
      `SELECT b.bay_id FROM occupancy.bays b LEFT JOIN occupancy.cameras c ON c.camera_id = b.camera_id
       WHERE b.is_active AND (c.code IS NULL OR c.code NOT LIKE $1 || '%' OR c.code = ANY($2::varchar[]))
       ORDER BY b.display_order, b.code`,
      [TEST_CAMERA_PREFIX, TEST_CAMERAS_WITH_JOBS],
    ),
    db.query(
      `SELECT j.job_id, j.stage, j.bay_id, j.bay_entered_at, j.checked_in_at, st.code AS service_code,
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
    activeFactors(db),
  ]);

  const inBay = [];
  const queue = [];
  for (const r of jobs.rows) {
    const minutes = workMinutes({
      planMinutes: r.plan_minutes == null ? null : Number(r.plan_minutes),
      serviceMinutes: Number(r.service_minutes),
      inspectionHours: inspectionHours(r.inspection_hours),
      factor: factors.get(r.service_code) ?? 1,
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
    method: factors.size ? ETA_LEARNED_METHOD : ETA_METHOD,
    bayFreeAt: e.startAt.toISOString(),
    readyAt: e.readyAt.toISOString(),
    overrun: e.overrun,
    queued: queued.has(id),
  }]));
}

// ---------------------------------------------------------------- learning (step 3): saved factor versions

/** The active version's factor per service code; empty = book times. */
export async function activeFactors(db: Db): Promise<Map<string, number>> {
  const { rows } = await db.query<{ code: string; factor: string }>(
    `SELECT st.code, f.factor FROM workshop.eta_factors f
     JOIN workshop.eta_factor_versions v ON v.version_no = f.version_no AND v.is_active
     JOIN workshop.service_types st ON st.service_type_id = f.service_type_id`,
  );
  return new Map(rows.map((r) => [r.code, Number(r.factor)]));
}

/**
 * Finished jobs to learn from: went into a bay and were marked ready. Actual = bay entered -> ready; predicted = what
 * the engine uses without learning (today's service minutes plus the inspection's repair hours).
 */
export async function finishedJobs(db: Db): Promise<FinishedJob[]> {
  const { rows } = await db.query(
    `SELECT st.code, st.default_minutes, extract(epoch FROM j.ready_at - j.bay_entered_at) / 60 AS actual,
            (SELECT e.payload -> 'handover' -> 'work' -> 'totalHours' FROM app.events e
             WHERE e.event_type = 'inspection.report' AND e.payload ->> 'jobId' = j.job_id::text
             ORDER BY e.occurred_at DESC LIMIT 1) AS inspection_hours
     FROM workshop.jobs j JOIN workshop.service_types st ON st.service_type_id = j.service_type_id
     WHERE j.bay_entered_at IS NOT NULL AND j.ready_at > j.bay_entered_at`,
  );
  return rows.map((r) => ({
    serviceCode: r.code,
    predictedMinutes: workMinutes({ planMinutes: null, serviceMinutes: Number(r.default_minutes), inspectionHours: inspectionHours(r.inspection_hours) }),
    actualMinutes: Number(r.actual),
  }));
}

export type FactorVersion = {
  versionNo: number; method: string; jobsUsed: number; fairTest: FairTest; isActive: boolean; trainedAt: string; trainedBy: string | null;
};
export type ServiceRow = { code: string; name: string; bookMinutes: number; factor: number | null; jobs: number };

/** Every saved version, newest first; each service with the active version's factor; finished jobs available. */
export async function factorOverview(db: Db): Promise<{ versions: FactorVersion[]; services: ServiceRow[]; finishedJobs: number }> {
  const [versions, services, finished] = await Promise.all([
    db.query(
      `SELECT v.version_no, v.method, v.jobs_used, v.fair_test, v.is_active, v.trained_at,
              u.first_name || ' ' || u.last_name AS trained_by
       FROM workshop.eta_factor_versions v LEFT JOIN app.users u ON u.user_id = v.trained_by
       ORDER BY v.version_no DESC`,
    ),
    db.query(
      `SELECT st.code, st.name, st.default_minutes, f.factor, coalesce(f.jobs, 0) AS jobs
       FROM workshop.service_types st
       LEFT JOIN workshop.eta_factor_versions v ON v.is_active
       LEFT JOIN workshop.eta_factors f ON f.version_no = v.version_no AND f.service_type_id = st.service_type_id
       WHERE st.is_active ORDER BY st.name`,
    ),
    db.query(`SELECT count(*)::int AS n FROM workshop.jobs WHERE bay_entered_at IS NOT NULL AND ready_at > bay_entered_at`),
  ]);
  return {
    versions: versions.rows.map((v) => ({
      versionNo: v.version_no, method: v.method, jobsUsed: v.jobs_used, fairTest: v.fair_test, isActive: v.is_active,
      trainedAt: v.trained_at, trainedBy: v.trained_by,
    })),
    services: services.rows.map((s) => ({
      code: s.code, name: s.name, bookMinutes: s.default_minutes, factor: s.factor == null ? null : Number(s.factor), jobs: s.jobs,
    })),
    finishedJobs: finished.rows[0].n,
  };
}

/** Saves a new (inactive) version of factors; returns its number. */
export async function insertFactorVersion(
  db: Db,
  v: { method: string; jobsUsed: number; fairTest: FairTest; factors: Map<string, ServiceFactor>; userId: number },
): Promise<number> {
  const { rows } = await db.query<{ version_no: number }>(
    `INSERT INTO workshop.eta_factor_versions (method, jobs_used, fair_test, trained_by) VALUES ($1, $2, $3, $4) RETURNING version_no`,
    [v.method, v.jobsUsed, JSON.stringify(v.fairTest), v.userId],
  );
  const versionNo = rows[0]!.version_no;
  for (const [code, f] of v.factors) {
    await db.query(
      `INSERT INTO workshop.eta_factors (version_no, service_type_id, factor, jobs)
       SELECT $1, service_type_id, $3, $4 FROM workshop.service_types WHERE code = $2`,
      [versionNo, code, Math.round(f.factor * 1000) / 1000, f.jobs],
    );
  }
  return versionNo;
}

/** Makes one version the active one (null = back to book times). False when the version does not exist. */
export async function activateFactorVersion(db: Db, versionNo: number | null): Promise<boolean> {
  if (versionNo !== null) {
    const { rowCount } = await db.query('SELECT 1 FROM workshop.eta_factor_versions WHERE version_no = $1', [versionNo]);
    if (!rowCount) return false;
  }
  await db.query('UPDATE workshop.eta_factor_versions SET is_active = false WHERE is_active');
  if (versionNo !== null) await db.query('UPDATE workshop.eta_factor_versions SET is_active = true WHERE version_no = $1', [versionNo]);
  return true;
}
