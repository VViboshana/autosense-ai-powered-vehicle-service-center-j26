import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { withTransaction } from '../../db/pool.js';
import { sendOk } from '../../http/envelope.js';
import { BusinessRuleError, NotFoundError } from '../../http/errors.js';
import { parse } from '../../http/validate.js';
import { audit } from '../../lib/audit.js';
import { requireScreen, signedInUser } from '../../middleware/requireScreen.js';
import { fairTest, learnFactors, LEARNING_METHOD } from './eta.learning.js';
import { activateFactorVersion, factorOverview, finishedJobs, insertFactorVersion } from './eta.repository.js';

const versionParam = z.object({ versionNo: z.coerce.number().int().positive() });

/**
 * Time engine learning (Setup > AI performance > Time engine, DAMAGE_SETTINGS):
 *   GET  /api/eta/factors                       versions, the active factor per service, finished jobs available
 *   POST /api/eta/retrain                       learn a new version from every finished job (saved, not active)
 *   POST /api/eta/versions/:versionNo/activate  use this version (activate an older one to roll back)
 *   POST /api/eta/book-times                    stop using learned factors (book times only)
 */
export function etaRoutes(pool: pg.Pool) {
  const router = Router();
  router.use(requireScreen('DAMAGE_SETTINGS'));

  router.get('/factors', async (_req, res) => {
    sendOk(res, await factorOverview(pool));
  });

  router.post('/retrain', async (req, res) => {
    const me = signedInUser(req);
    const jobs = await finishedJobs(pool);
    if (!jobs.length) {
      throw new BusinessRuleError('NOTHING_TO_LEARN', 'No finished jobs yet: a job is learned from once it has gone into a bay and been marked ready.');
    }
    const factors = learnFactors(jobs);
    const test = fairTest(jobs);
    if (!test.jobs) {
      throw new BusinessRuleError('NOTHING_TO_LEARN', `None of the ${jobs.length} finished jobs is a real work time (each took under a quarter or over four times its estimate, like a demo clicked through or a car left in a bay overnight), so there is nothing to learn yet.`);
    }
    const versionNo = await withTransaction(pool, async (client) => {
      const no = await insertFactorVersion(client, { method: LEARNING_METHOD, jobsUsed: test.jobs, fairTest: test, factors, userId: me.userId });
      await audit(client, { table: 'workshop.eta_factor_versions', recordId: no, action: 'trained', userId: me.userId, snapshot: { fairTest: test } });
      return no;
    });
    sendOk(res, { versionNo, jobsUsed: test.jobs, fairTest: test }, 201);
  });

  router.post('/versions/:versionNo/activate', async (req, res) => {
    const me = signedInUser(req);
    const { versionNo } = parse(versionParam, req.params);
    await withTransaction(pool, async (client) => {
      if (!(await activateFactorVersion(client, versionNo))) throw new NotFoundError(`Time engine version ${versionNo} does not exist.`);
      await audit(client, { table: 'workshop.eta_factor_versions', recordId: versionNo, action: 'activated', userId: me.userId });
    });
    sendOk(res, { active: versionNo });
  });

  router.post('/book-times', async (req, res) => {
    const me = signedInUser(req);
    await withTransaction(pool, async (client) => {
      await activateFactorVersion(client, null);
      await audit(client, { table: 'workshop.eta_factor_versions', recordId: 0, action: 'book_times', userId: me.userId });
    });
    sendOk(res, { active: null });
  });

  return router;
}
