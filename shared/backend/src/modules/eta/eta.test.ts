import { describe, expect, it } from 'vitest';
import { computeEtas, OVERRUN_MINUTES, workMinutes } from './eta.js';

const now = new Date('2026-12-01T09:00:00Z');
const at = (hhmm: string) => new Date(`2026-12-01T${hhmm}:00Z`);
const hhmm = (d: Date) => d.toISOString().slice(11, 16);

describe('work minutes per car', () => {
  it('uses the confirmed plan first', () => {
    expect(workMinutes({ planMinutes: 90, serviceMinutes: 48, inspectionHours: [2, 4] })).toBe(90);
  });
  it('else adds the middle of the inspection hours to the service minutes', () => {
    expect(workMinutes({ planMinutes: null, serviceMinutes: 48, inspectionHours: [1, 2] })).toBe(138);
  });
  it('else uses the service minutes', () => {
    expect(workMinutes({ planMinutes: null, serviceMinutes: 192, inspectionHours: null })).toBe(192);
  });
});

describe('live ETAs from bays and queue (eta-v1)', () => {
  it('a car in a bay is ready when its work is done', () => {
    const etas = computeEtas({ now, bayIds: [1], inBay: [{ jobId: 10, bayId: 1, startedAt: at('08:30'), minutes: 60 }], queue: [] });
    expect(hhmm(etas.get(10)!.readyAt)).toBe('09:30');
    expect(etas.get(10)!.overrun).toBe(false);
  });

  it('a car past its estimate is assumed done in a few minutes', () => {
    const etas = computeEtas({ now, bayIds: [1], inBay: [{ jobId: 10, bayId: 1, startedAt: at('07:00'), minutes: 60 }], queue: [] });
    expect(etas.get(10)!.overrun).toBe(true);
    expect(etas.get(10)!.readyAt.getTime() - now.getTime()).toBe(OVERRUN_MINUTES * 60_000);
  });

  it('waiting cars take the bay that frees up first, in queue order', () => {
    const etas = computeEtas({
      now,
      bayIds: [1, 2],
      inBay: [
        { jobId: 10, bayId: 1, startedAt: at('08:00'), minutes: 120 }, // free 10:00
        { jobId: 11, bayId: 2, startedAt: at('08:30'), minutes: 60 }, // free 09:30
      ],
      queue: [{ jobId: 20, minutes: 48 }, { jobId: 21, minutes: 151 }, { jobId: 22, minutes: 30 }],
    });
    // 20 -> bay 2 at 09:30, ready 10:18; 21 -> bay 1 at 10:00, ready 12:31; 22 -> bay 2 at 10:18, ready 10:48
    expect([etas.get(20)!.bayId, hhmm(etas.get(20)!.startAt), hhmm(etas.get(20)!.readyAt)]).toEqual([2, '09:30', '10:18']);
    expect([etas.get(21)!.bayId, hhmm(etas.get(21)!.startAt), hhmm(etas.get(21)!.readyAt)]).toEqual([1, '10:00', '12:31']);
    expect([etas.get(22)!.bayId, hhmm(etas.get(22)!.startAt), hhmm(etas.get(22)!.readyAt)]).toEqual([2, '10:18', '10:48']);
  });

  it('an empty bay is used straight away, the earlier bay first', () => {
    const etas = computeEtas({ now, bayIds: [3, 4], inBay: [], queue: [{ jobId: 20, minutes: 30 }] });
    expect([etas.get(20)!.bayId, hhmm(etas.get(20)!.startAt)]).toEqual([3, '09:00']);
  });

  it('gives queued cars no ETA when there are no bays', () => {
    const etas = computeEtas({ now, bayIds: [], inBay: [], queue: [{ jobId: 20, minutes: 30 }] });
    expect(etas.has(20)).toBe(false);
  });
});
