import { describe, expect, it } from 'vitest';
import { fairTest, learnFactors } from './eta.learning.js';
import { workMinutes } from './eta.js';

const jobs = (code: string, n: number, ratio: number) =>
  Array.from({ length: n }, () => ({ serviceCode: code, predictedMinutes: 100, actualMinutes: 100 * ratio }));

describe('learning the workshop pace per service (eta-learning-v1)', () => {
  it('trusts the book time with no history', () => {
    expect(learnFactors([]).size).toBe(0);
  });
  it('moves half way after 5 jobs, and nearly all the way after 50', () => {
    expect(learnFactors(jobs('BRAKE', 5, 1.44)).get('BRAKE')!.factor).toBeCloseTo(1.2, 5); // sqrt(1.44)
    expect(learnFactors(jobs('BRAKE', 50, 1.2)).get('BRAKE')!.factor).toBeCloseTo(1.18, 2);
  });
  it('lets 2x over and 2x under cancel out', () => {
    const f = learnFactors([...jobs('OIL', 10, 2), ...jobs('OIL', 10, 0.5)]).get('OIL')!;
    expect(f.factor).toBeCloseTo(1, 10);
    expect(f.jobs).toBe(20);
  });
  it('leaves out jobs that are not real work times (clicked through, left overnight)', () => {
    const f = learnFactors([...jobs('OIL', 4, 1.2), ...jobs('OIL', 1, 40), ...jobs('OIL', 1, 0.05)], 0).get('OIL')!;
    expect(f.jobs).toBe(4);
    expect(f.factor).toBeCloseTo(1.2, 10);
    expect(fairTest([...jobs('OIL', 3, 1), ...jobs('OIL', 2, 10)]).excluded).toBe(2);
  });
  it('the engine scales service and inspection minutes by the factor, but not a confirmed plan', () => {
    expect(workMinutes({ planMinutes: null, serviceMinutes: 100, inspectionHours: [1, 1], factor: 1.1 })).toBe(176);
    expect(workMinutes({ planMinutes: 90, serviceMinutes: 100, inspectionHours: null, factor: 1.5 })).toBe(90);
  });
});

describe('fair test on real jobs (leave-one-out)', () => {
  it('scores nothing without jobs', () => {
    expect(fairTest([])).toEqual({ jobs: 0, excluded: 0, maeBookMinutes: null, maeLearnedMinutes: null });
  });
  it('learning wins when a service runs steadily over the book time', () => {
    const t = fairTest(jobs('BRAKE', 30, 1.3));
    expect(t.maeBookMinutes).toBe(30);
    expect(t.maeLearnedMinutes!).toBeLessThan(10);
  });
  it('a job cannot predict itself: a single job is scored with the book time', () => {
    const t = fairTest(jobs('BRAKE', 1, 1.5));
    expect(t.maeLearnedMinutes).toBe(t.maeBookMinutes);
  });
});
