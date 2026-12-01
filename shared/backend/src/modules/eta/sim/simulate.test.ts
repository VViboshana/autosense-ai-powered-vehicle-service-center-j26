import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS, SERVICES, simulate } from './simulate.js';

describe('workshop simulator', () => {
  it('uses the same service minutes as the database reference data', () => {
    const sql = readFileSync(resolve(__dirname, '../../../../../database/reference/040_service_types.sql'), 'utf8');
    const inSql = Object.fromEntries([...sql.matchAll(/\('([A-Z_]+)',\s*'[^']+',\s*(\d+)\)/g)].map((m) => [m[1], Number(m[2])]));
    expect(Object.fromEntries(Object.entries(SERVICES).map(([c, s]) => [c, s.minutes]))).toEqual(inSql);
  });

  it('gives the same run for the same seed, and a physically possible one', () => {
    const p = { ...DEFAULT_PARAMS, days: 6 };
    const a = simulate(p);
    expect(simulate(p).jobs.map((j) => j.actualMinutes)).toEqual(a.jobs.map((j) => j.actualMinutes));
    for (const j of a.jobs) expect(j.startAt.getTime()).toBeGreaterThanOrEqual(j.arrivedAt.getTime());
    // One car per bay at a time
    for (let bay = 1; bay <= p.bays; bay++) {
      const mine = a.jobs.filter((j) => j.bay === bay).sort((x, y) => x.startAt.getTime() - y.startAt.getTime());
      for (let i = 1; i < mine.length; i++) expect(mine[i]!.startAt.getTime()).toBeGreaterThanOrEqual(mine[i - 1]!.readyAt.getTime());
    }
  });

  it('predicts every ready time exactly when the work goes exactly by the book', () => {
    const run = simulate({ ...DEFAULT_PARAMS, days: 12, paceSpread: 0, modelSpread: 0, technicianSpread: 0, noiseSpread: 0, surpriseShare: 0 });
    for (const j of run.jobs) {
      expect(j.predictedBook.getTime()).toBe(j.readyAt.getTime());
      expect(j.predictedLearned.getTime()).toBe(j.readyAt.getTime());
    }
  });
});
