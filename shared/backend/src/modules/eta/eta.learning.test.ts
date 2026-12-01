import { describe, expect, it } from 'vitest';
import { learnFactors } from './eta.learning.js';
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
  it('clips wild ratios (a forgotten "mark ready")', () => {
    const f = learnFactors(jobs('OIL', 1, 40), 0).get('OIL')!;
    expect(f.factor).toBeCloseTo(3, 10);
  });
  it('the engine scales service and inspection minutes by the factor, but not a confirmed plan', () => {
    expect(workMinutes({ planMinutes: null, serviceMinutes: 100, inspectionHours: [1, 1], factor: 1.1 })).toBe(176);
    expect(workMinutes({ planMinutes: 90, serviceMinutes: 100, inspectionHours: null, factor: 1.5 })).toBe(90);
  });
});
