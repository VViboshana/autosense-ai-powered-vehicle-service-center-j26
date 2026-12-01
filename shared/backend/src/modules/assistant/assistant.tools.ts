import type { Db } from '../../db/pool.js';
import type { GeminiFunction } from '../../integrations/llm/gemini.js';
import { addDays, bookableDays, bookingProblem, getBookingRules, nowInZone } from '../bookings/bookingRules.js';
import { liveEtas, type Eta } from '../eta/eta.repository.js';
import { confirmedInspections } from '../my/my.inspections.js';
import { QUEUE_POSITION } from '../my/my.routes.js';
import { summaryFacts } from '../my/my.summary.js';

/**
 * The tools of the customer assistant ("Ask the garage"). Each one reads the signed-in customer's own data, with the
 * same rules as the customer pages (/api/my/*): the customer id comes from the session, never from the model, a vehicle
 * counts only through an APPROVED request, and each tool needs the same customer screen as its page. No tool changes
 * anything: a booking is only proposed, and the customer confirms it with a button (POST /api/my/bookings).
 */

/** Something the chat shows besides the answer text. Sent to the browser as it happens. */
export type AssistantEvent =
  | { type: 'step'; tool: string; label: string }
  | { type: 'answer'; text: string; source: 'ai' | 'template'; model: string | null }
  | { type: 'proposal'; booking: BookingProposal }
  | { type: 'handover'; reason: string | null }
  | { type: 'link'; label: string; to: string }
  | { type: 'error'; message: string }
  | { type: 'done' };

export type BookingProposal = {
  vehicleId: number; serviceTypeId: number; date: string; time: string; notes: string | null;
  vehicle: string; registrationNo: string; service: string; dayText: string; timeText: string;
};

export type AssistantUser = { customerId: number; screens: ReadonlySet<string> };
export type ToolContext = { db: Db; user: AssistantUser; timeZone: string; emit: (e: AssistantEvent) => void };

/** What the chat shows while a tool runs. */
export const STEP_LABELS: Record<string, string> = {
  vehicle_status: 'Checking where your vehicle is',
  latest_report: 'Reading your inspection report',
  my_bookings: 'Looking at your bookings',
  booking_slots: 'Finding open times',
  propose_booking: 'Preparing your booking',
  talk_to_staff: 'Getting the service centre',
};

/** The job stage in customer words (as the visit journey on the portal shows it). */
function stageWords(stage: string, planReady: boolean) {
  switch (stage) {
    case 'checked_in': return 'Checked in';
    case 'waiting_for_bay': return 'Waiting for a free bay';
    case 'in_bay': return 'In a bay, work starting';
    case 'inspecting': return 'Damage inspection in progress';
    case 'inspected': return planReady ? 'Maintenance plan confirmed, work in progress' : 'Inspected, maintenance plan being prepared';
    case 'ready': return 'Ready for pickup';
    default: return stage;
  }
}

/** "3:40 pm" in the centre's time zone. */
export function clockText(at: Date, timeZone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }).format(at).replace(/\s?([ap])m/i, ' $1m').toLowerCase();
}

/** "today", "tomorrow" or "Tue 2 Dec", for a 'YYYY-MM-DD' day. */
export function dayText(date: string, today: string) {
  if (date === today) return 'today';
  if (date === addDays(today, 1)) return 'tomorrow';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${date}T00:00:00Z`));
}

/** "09:30" -> "9:30 am" */
export const slotText = (time: string) => {
  const [h, m] = time.split(':').map(Number) as [number, number];
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};

const NO_ACCESS = { error: 'This information is switched off for this customer account. Suggest calling the service centre.' };

type VehicleRow = {
  vehicle_id: number; registration_no: string; make: string; model: string; year: number | null;
  job_id: number | null; stage: string | null; checked_in_at: Date | null; bay: string | null; service: string | null; queue_position: string | null;
  plan: { confirmedAt: string; minutes: number | null } | null;
};

/** My approved vehicles, and for each the visit in progress (if any). */
async function myVehicles(db: Db, customerId: number) {
  const { rows } = await db.query<VehicleRow>(
    `SELECT v.vehicle_id, v.registration_no, v.make, v.model, v.year,
            j.job_id, j.stage, j.checked_in_at, b.name AS bay, st.name AS service, ${QUEUE_POSITION('j')} AS queue_position,
            (SELECT json_build_object('confirmedAt', f.confirmed_at, 'minutes', f.estimated_minutes)
             FROM maintenance.forecasts f WHERE f.job_id = j.job_id AND f.status = 'confirmed'
             ORDER BY f.confirmed_at DESC LIMIT 1) AS plan
     FROM workshop.vehicle_claims vc
     JOIN workshop.vehicles v ON v.vehicle_id = vc.vehicle_id
     LEFT JOIN LATERAL (
       SELECT * FROM workshop.jobs jj WHERE jj.vehicle_id = v.vehicle_id AND jj.stage NOT IN ('completed', 'cancelled')
       ORDER BY jj.checked_in_at DESC LIMIT 1
     ) j ON true
     LEFT JOIN workshop.service_types st ON st.service_type_id = j.service_type_id
     LEFT JOIN occupancy.bays b ON b.bay_id = j.bay_id
     WHERE vc.customer_id = $1 AND vc.status = 'approved'
     ORDER BY j.checked_in_at DESC NULLS LAST, v.registration_no`,
    [customerId],
  );
  return rows;
}

export type VehicleStatus = {
  vehicleId: number; registrationNo: string; vehicle: string;
  visit: null | {
    stage: string; service: string | null; bay: string | null; queuePosition: number | null;
    checkedIn: string | null; estimatedBayFree: string | null; estimatedReady: string | null; takingLonger: boolean; readyForPickup: boolean;
  };
};

export async function vehicleStatus(ctx: ToolContext): Promise<{ now: string; vehicles: VehicleStatus[]; visitsShown: boolean }> {
  const rows = await myVehicles(ctx.db, ctx.user.customerId);
  const visitsShown = ctx.user.screens.has('MY_VEHICLE_STATUS');
  const today = nowInZone(ctx.timeZone).date;
  const when = (at: Date) => `${dayText(nowInZone(ctx.timeZone, at).date, today)} around ${clockText(at, ctx.timeZone)}`;
  // The time engine's live ETAs (the same times the vehicle page shows), only when there is a visit to time
  const etas = visitsShown && rows.some((r) => r.job_id != null && r.stage !== 'ready') ? await liveEtas(ctx.db) : new Map<number, Eta>();
  return {
    now: clockText(new Date(), ctx.timeZone),
    visitsShown,
    vehicles: rows.map((r) => {
      let visit: VehicleStatus['visit'] = null;
      if (visitsShown && r.stage) {
        const eta = r.job_id != null && r.stage !== 'ready' ? etas.get(r.job_id) ?? null : null;
        // Without a live ETA: the confirmed plan's labour estimate, counted from when it was confirmed
        const planReady = r.plan?.minutes != null && r.stage !== 'ready' ? new Date(new Date(r.plan.confirmedAt).getTime() + Number(r.plan.minutes) * 60_000) : null;
        const ready = eta ? new Date(eta.readyAt) : planReady;
        const checkedIn = r.checked_in_at ? new Date(r.checked_in_at) : null;
        visit = {
          stage: stageWords(r.stage, Boolean(r.plan)),
          service: r.service,
          bay: ['in_bay', 'inspecting', 'inspected', 'ready'].includes(r.stage) ? r.bay : null,
          queuePosition: r.queue_position === null ? null : Number(r.queue_position),
          checkedIn: checkedIn ? `${dayText(nowInZone(ctx.timeZone, checkedIn).date, today)} ${clockText(checkedIn, ctx.timeZone)}` : null,
          estimatedBayFree: eta?.queued ? when(new Date(eta.bayFreeAt)) : null,
          estimatedReady: ready ? when(ready) : null,
          takingLonger: eta?.overrun ?? false,
          readyForPickup: r.stage === 'ready',
        };
      }
      return { vehicleId: r.vehicle_id, registrationNo: r.registration_no, vehicle: `${r.make} ${r.model}${r.year ? ` ${r.year}` : ''}`, visit };
    }),
  };
}

async function ownsVehicle(ctx: ToolContext, vehicleId: number) {
  const { rows } = await ctx.db.query(
    `SELECT v.registration_no, v.make, v.model FROM workshop.vehicle_claims vc JOIN workshop.vehicles v ON v.vehicle_id = vc.vehicle_id
     WHERE vc.customer_id = $1 AND vc.status = 'approved' AND vc.vehicle_id = $2`,
    [ctx.user.customerId, vehicleId],
  );
  return rows[0] as { registration_no: string; make: string; model: string } | undefined;
}

/** The latest confirmed inspection of one of my vehicles, as the plain facts the report summary is made from. */
export async function latestReport(ctx: ToolContext, vehicleId: number) {
  if (!ctx.user.screens.has('MY_INSPECTIONS')) return NO_ACCESS;
  const v = await ownsVehicle(ctx, vehicleId);
  if (!v) return { error: 'No such vehicle in this customer\'s list. Call vehicle_status to get the right vehicleId.' };
  const [report] = await confirmedInspections(ctx.db, vehicleId, { limit: 1 });
  if (!report) return { vehicle: `${v.make} ${v.model}`, report: null, note: 'No confirmed inspection report yet.' };
  ctx.emit({ type: 'link', label: 'Open the full report', to: `/my/vehicles/${vehicleId}` });
  const confirmed = report.confirmedAt ? new Date(report.confirmedAt) : null;
  return {
    vehicle: `${v.make} ${v.model}`,
    inspectionNo: report.inspectionNo,
    confirmedOn: confirmed ? dayText(nowInZone(ctx.timeZone, confirmed).date, nowInZone(ctx.timeZone).date) : null,
    facts: summaryFacts(report),
  };
}

const BOOKING_WORDS: Record<string, string> = {
  pending: 'waiting for the service centre to confirm', confirmed: 'confirmed', declined: 'declined', cancelled: 'cancelled', checked_in: 'checked in',
};

export async function myBookings(ctx: ToolContext) {
  if (!ctx.user.screens.has('MY_BOOKINGS')) return NO_ACCESS;
  const today = nowInZone(ctx.timeZone).date;
  const { rows } = await ctx.db.query(
    `SELECT b.booking_no, b.status, to_char(b.booking_date, 'YYYY-MM-DD') AS date, to_char(b.slot_time, 'HH24:MI') AS time,
            st.name AS service, v.registration_no, v.make, v.model
     FROM workshop.bookings b
     JOIN workshop.service_types st ON st.service_type_id = b.service_type_id
     JOIN workshop.vehicles v ON v.vehicle_id = b.vehicle_id
     WHERE b.customer_id = $1 AND b.status IN ('pending', 'confirmed') AND b.booking_date >= $2::date
     ORDER BY b.booking_date, b.slot_time LIMIT 10`,
    [ctx.user.customerId, today],
  );
  return {
    upcoming: rows.map((r) => ({
      bookingNo: r.booking_no, status: BOOKING_WORDS[r.status] ?? r.status, day: dayText(r.date, today), time: slotText(r.time),
      service: r.service, vehicle: `${r.make} ${r.model} (${r.registration_no})`,
    })),
  };
}

/** The services and the next open times (or one day's open times). */
export async function bookingSlots(ctx: ToolContext, date?: string) {
  if (!ctx.user.screens.has('MY_BOOKINGS')) return NO_ACCESS;
  const rules = await getBookingRules(ctx.db);
  const now = nowInZone(ctx.timeZone);
  const [services, taken] = await Promise.all([
    ctx.db.query('SELECT service_type_id, name, default_minutes FROM workshop.service_types WHERE is_active ORDER BY name'),
    ctx.db.query<{ day: string; time: string; n: string }>(
      `SELECT to_char(booking_date, 'YYYY-MM-DD') AS day, to_char(slot_time, 'HH24:MI') AS time, count(*) AS n
       FROM workshop.bookings WHERE status IN ('pending', 'confirmed') AND booking_date >= $1::date GROUP BY booking_date, slot_time`,
      [now.date],
    ),
  ]);
  const days = bookableDays(rules, now, new Map(taken.rows.map((t) => [`${t.day} ${t.time}`, Number(t.n)])))
    .map((d) => ({ date: d.date, day: dayText(d.date, now.date), open: d.slots.filter((s) => s.left > 0).map((s) => s.time) }))
    .filter((d) => d.open.length && (!date || d.date === date))
    .slice(0, date ? 1 : 6);
  return {
    today: now.date,
    services: services.rows.map((s) => ({ serviceTypeId: s.service_type_id, name: s.name, minutes: s.default_minutes })),
    openTimes: days,
    note: date && !days.length ? 'No open times that day (closed, full or too soon). Offer the next open days instead.' : undefined,
  };
}

/** Checks a booking and shows it to the customer with a Confirm button. Nothing is booked until they press it. */
export async function proposeBooking(ctx: ToolContext, a: { vehicleId: number; serviceTypeId: number; date: string; time: string; notes?: string | null }) {
  if (!ctx.user.screens.has('MY_BOOKINGS')) return NO_ACCESS;
  const v = await ownsVehicle(ctx, a.vehicleId);
  if (!v) return { error: 'No such vehicle in this customer\'s list. Call vehicle_status to get the right vehicleId.' };
  const s = await ctx.db.query('SELECT name FROM workshop.service_types WHERE service_type_id = $1 AND is_active', [a.serviceTypeId]);
  if (!s.rows[0]) return { error: 'Unknown service. Call booking_slots for the serviceTypeId values.' };
  const now = nowInZone(ctx.timeZone);
  const problem = bookingProblem(await getBookingRules(ctx.db), now, a.date, a.time);
  if (problem) return { error: problem };
  const booking: BookingProposal = {
    vehicleId: a.vehicleId, serviceTypeId: a.serviceTypeId, date: a.date, time: a.time, notes: a.notes?.trim().slice(0, 500) || null,
    vehicle: `${v.make} ${v.model}`, registrationNo: v.registration_no, service: s.rows[0].name,
    dayText: dayText(a.date, now.date), timeText: slotText(a.time),
  };
  ctx.emit({ type: 'proposal', booking });
  return { shown: true, note: 'The customer will see this booking as a card below your answer, with a Confirm button. It is NOT booked until they press Confirm. Ask them to check the card and press Confirm.' };
}

export function talkToStaff(ctx: ToolContext, reason?: string) {
  ctx.emit({ type: 'handover', reason: reason?.slice(0, 200) || null });
  return { shown: true, note: 'The customer will see Call and WhatsApp buttons below your answer for the service centre (open Mon-Fri 8:00-17:30, Sat 8:00-14:00).' };
}

/** The tools as Gemini sees them. */
export const FUNCTIONS: GeminiFunction[] = [
  {
    name: 'vehicle_status',
    description: 'The customer\'s vehicles (vehicleId, plate, model) and, for each, the visit in progress: stage, bay, place in the queue, check-in time, when a bay should free up (if still waiting), estimated ready time (an estimate, say "around") and takingLonger (work running past its estimate). Call this first for any question about their car.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'latest_report',
    description: 'The latest technician-confirmed damage inspection report of one vehicle, as plain facts (damage, where, how urgent, rough repair time, sounds).',
    parameters: { type: 'OBJECT', properties: { vehicleId: { type: 'INTEGER', description: 'From vehicle_status' } }, required: ['vehicleId'] },
  },
  {
    name: 'my_bookings',
    description: 'The customer\'s upcoming service bookings.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'booking_slots',
    description: 'The services that can be booked (serviceTypeId) and the next open booking times. Pass a date to see one day.',
    parameters: { type: 'OBJECT', properties: { date: { type: 'STRING', description: 'YYYY-MM-DD, optional' } } },
  },
  {
    name: 'propose_booking',
    description: 'Show the customer a booking to confirm with a button. Use only when vehicle, service, day and an open time are all known. It does not book by itself.',
    parameters: {
      type: 'OBJECT',
      properties: {
        vehicleId: { type: 'INTEGER' }, serviceTypeId: { type: 'INTEGER' },
        date: { type: 'STRING', description: 'YYYY-MM-DD' }, time: { type: 'STRING', description: 'HH:MM, one of the open times' },
        notes: { type: 'STRING', description: 'Optional note from the customer' },
      },
      required: ['vehicleId', 'serviceTypeId', 'date', 'time'],
    },
  },
  {
    name: 'talk_to_staff',
    description: 'Show the customer buttons to call or message the service centre. Use when they ask for a person, are unhappy, ask about prices or payments, or you cannot help.',
    parameters: { type: 'OBJECT', properties: { reason: { type: 'STRING' } } },
  },
];

const int = (v: unknown) => (typeof v === 'number' ? Math.trunc(v) : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** Runs one tool the model asked for. Bad arguments come back as an error for the model to fix, never as an exception. */
export async function runTool(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'vehicle_status': return vehicleStatus(ctx);
    case 'latest_report': {
      const id = int(args.vehicleId);
      return Number.isNaN(id) ? { error: 'vehicleId is required.' } : latestReport(ctx, id);
    }
    case 'my_bookings': return myBookings(ctx);
    case 'booking_slots': {
      const date = str(args.date);
      return bookingSlots(ctx, date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined);
    }
    case 'propose_booking': {
      const vehicleId = int(args.vehicleId), serviceTypeId = int(args.serviceTypeId), date = str(args.date), time = str(args.time);
      if (Number.isNaN(vehicleId) || Number.isNaN(serviceTypeId) || !date || !time) return { error: 'vehicleId, serviceTypeId, date and time are required.' };
      return proposeBooking(ctx, { vehicleId, serviceTypeId, date, time, notes: str(args.notes) });
    }
    case 'talk_to_staff': return talkToStaff(ctx, str(args.reason));
    default: return { error: `Unknown tool ${name}.` };
  }
}
