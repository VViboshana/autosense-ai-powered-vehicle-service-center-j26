import type { Db } from '../../db/pool.js';
import { groupRegions, type Region, type ViewAngle } from '../inspections/inspections.areas.js';
import { repairFor, repairPlan } from '../inspections/inspections.repair.js';
import { withServiceNames } from '../inspections/inspections.repository.js';
import { mechanicalPlan } from '../inspections/inspections.mechanical.js';
import { SOUND_FAULTS, type SoundLabel, type SoundSituation } from '../inspections/inspections.sound.js';

/**
 * A vehicle's confirmed inspection reports, as the customer sees them: the technician-checked regions only (never
 * rejected ones, possible damage nobody accepted, or the model's confidence), with the technician's corrections,
 * joined into damaged areas (inspections/inspections.areas.ts) and numbered across the report, the photos, the overall severity,
 * the technician's note, and the repair guide (priority, services, rough effort; inspections/inspections.repair.ts).
 */
export async function confirmedInspections(pool: Db, vehicleId: number, { limit = 20, inspectionId = null as number | null } = {}) {
  const heads = await pool.query(
    `SELECT inspection_id, inspection_no, reviewed_at, overall_severity, review_notes
     FROM damage.inspections WHERE vehicle_id = $1 AND status = 'confirmed' AND ($3::int IS NULL OR inspection_id = $3)
     ORDER BY reviewed_at DESC LIMIT $2`,
    [vehicleId, limit, inspectionId],
  );
  if (!heads.rows.length) return [];
  const ids = heads.rows.map((r) => r.inspection_id);
  const images = await pool.query(
    'SELECT image_id, inspection_id, view_angle, width, height FROM damage.inspection_images WHERE inspection_id = ANY($1) ORDER BY image_id',
    [ids],
  );
  const regions = await pool.query(
    `SELECT d.detection_id, d.image_id, COALESCE(d.corrected_label, d.label) AS label,
            COALESCE(d.corrected_severity, d.severity) AS severity, d.bbox, d.polygon, d.source
     FROM damage.detections d JOIN damage.inspection_images im USING (image_id)
     WHERE im.inspection_id = ANY($1) AND d.review_status <> 'rejected'
       AND (NOT d.is_suggestion OR d.review_status IN ('confirmed', 'corrected'))
     ORDER BY d.detection_id`,
    [ids],
  );
  // Only what a technician confirmed or corrected; the customer never sees a rejected or unchecked result
  const sounds = await pool.query<{ inspection_id: number; situation: SoundSituation; label: SoundLabel }>(
    `SELECT inspection_id, situation, COALESCE(corrected_label, label) AS label FROM damage.sound_checks
     WHERE inspection_id = ANY($1) AND review_status IN ('confirmed', 'corrected')
     ORDER BY CASE situation WHEN 'starting' THEN 0 WHEN 'idling' THEN 1 ELSE 2 END`,
    [ids],
  );
  return Promise.all(heads.rows.map(async (h) => {
    let no = 0; // numbered across the report's photos: the same number on the photo, the map and the list
    const photos = images.rows
      .filter((im) => im.inspection_id === h.inspection_id)
      .map((im) => {
        const width = im.width ?? 1280;
        const height = im.height ?? 960;
        const mine: Region[] = regions.rows.filter((d) => d.image_id === im.image_id);
        return {
          imageId: im.image_id,
          viewAngle: im.view_angle as ViewAngle,
          width,
          height,
          url: `/api/my/vehicles/${vehicleId}/inspections/${h.inspection_id}/photos/${im.image_id}`,
          areas: groupRegions(mine, im.view_angle, width, height).map((a) => ({ no: ++no, ...a, repair: repairFor(a.label, a.severity) })),
        };
      });
    return {
      inspectionId: h.inspection_id,
      inspectionNo: h.inspection_no,
      confirmedAt: h.reviewed_at,
      overallSeverity: h.overall_severity,
      notes: h.review_notes,
      photos,
      areas: photos.flatMap((p) => p.areas.map((a) => ({ ...a, viewAngle: p.viewAngle, imageId: p.imageId }))),
      repair: await withServiceNames(pool, repairPlan(photos.flatMap((p) => p.areas))),
      sounds: sounds.rows
        .filter((s) => s.inspection_id === h.inspection_id)
        .map((s) => ({ label: s.label, ...SOUND_FAULTS[s.label] })), // situation, name, advice, normal
      mechanical: await withServiceNames(pool, mechanicalPlan(sounds.rows.filter((s) => s.inspection_id === h.inspection_id))),
    };
  }));
}
