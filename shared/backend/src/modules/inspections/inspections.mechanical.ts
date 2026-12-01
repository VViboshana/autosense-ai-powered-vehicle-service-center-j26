import { PRIORITIES, sumHours, type Priority } from './inspections.repair.js';
import { SOUND_FAULTS, type SoundLabel, type SoundSituation } from './inspections.sound.js';

/**
 * Mechanical repair guide (sound-repair-v1): from a sound finding's final fault (after the technician's review) to a
 * priority, the service that fixes it (a workshop.service_types code) and an estimated effort in workshop hours.
 * Kept apart from the body-damage plan (repair-v1): a different kind of work, often a different technician.
 * PROPOSED rules and hours, not yet confirmed by the service centre's technician: a guide, never a quote.
 */
export const MECHANICAL_METHOD = 'sound-repair-v1';
export const MECHANICAL_VALIDATED = false;

type Hours = [number, number];
type Rule = { priority: Priority; why: string; service: string; effortHours: Hours };

/**
 * Per fault: priority, service and workshop hours (normal sounds have no rule). Hours come from a Sri Lankan authorised
 * dealer's standard labour times (median across vehicle models). Also used by the forecast hand-over.
 */
export const MECHANICAL_RULES: Partial<Record<SoundLabel, Rule>> = {
  worn_brakes: { priority: 'before_driving', why: 'Worn brakes make the vehicle unsafe to drive.', service: 'BRAKE_SERVICE', effortHours: [2, 2] }, // dealer: pads 1.0 h per wheel x 2
  low_oil: { priority: 'before_driving', why: 'Driving with low oil can damage the engine.', service: 'OIL_CHANGE', effortHours: [0.8, 0.8] }, // dealer: oil 0.4 + filter 0.4
  misfire: { priority: 'soon', why: 'A misfire wastes fuel and can damage the catalytic converter.', service: 'ENGINE_REPAIR', effortHours: [1.4, 1.4] }, // dealer: spark plugs 0.8 + ignition coil 0.6
  bad_ignition: { priority: 'soon', why: 'The vehicle may fail to start.', service: 'ENGINE_REPAIR', effortHours: [0.6, 1.4] }, // dealer: ignition coil 0.6, + plugs 0.8
  dead_battery: { priority: 'soon', why: 'The vehicle may fail to start.', service: 'BATTERY_SERVICE', effortHours: [0.4, 0.4] }, // dealer: recharge or replace 0.4
  power_steering: { priority: 'soon', why: 'Steering can become heavy or fail.', service: 'STEERING_SERVICE', effortHours: [1.1, 2.6] }, // dealer: fluid change 1.08 to pump 2.6
  serpentine_belt: { priority: 'soon', why: 'A failing belt can stop the alternator, water pump and steering pump.', service: 'BELT_REPLACEMENT', effortHours: [0.5, 0.5] }, // dealer: drive belt 0.5
  tappet: { priority: 'planned', why: 'Valve noise: adjust before it causes wear.', service: 'ENGINE_REPAIR', effortHours: [1.2, 1.2] }, // dealer: adjust tappets & timing 1.2
};

export type MechanicalItem = { situation: SoundSituation; label: SoundLabel; name: string } & Rule;

export type MechanicalPlan = {
  method: string;
  validated: boolean;
  /** The most urgent priority, or null when every sound was normal (or there were none) */
  priority: Priority | null;
  /** One per fault heard, most urgent first */
  items: MechanicalItem[];
  services: { code: string; faults: number; priority: Priority; effortHours: Hours | null }[];
  effortHours: Hours | null;
};

/** The plan from the final sound findings (normal results need nothing). */
export function mechanicalPlan(findings: { situation: SoundSituation; label: SoundLabel }[]): MechanicalPlan {
  const items: MechanicalItem[] = findings
    .filter((f) => MECHANICAL_RULES[f.label])
    .map((f) => ({ situation: f.situation, label: f.label, name: SOUND_FAULTS[f.label].name, ...MECHANICAL_RULES[f.label]! }))
    .sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority));
  const codes = [...new Set(items.map((i) => i.service))];
  return {
    method: MECHANICAL_METHOD,
    validated: MECHANICAL_VALIDATED,
    priority: items[0]?.priority ?? null,
    items,
    services: codes.map((code) => {
      const mine = items.filter((i) => i.service === code);
      return { code, faults: mine.length, priority: mine[0]!.priority, effortHours: sumHours(mine.map((i) => i.effortHours)) };
    }),
    effortHours: sumHours(items.map((i) => i.effortHours)),
  };
}
