import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { TooManyRequestsError } from '../../http/errors.js';
import { parse } from '../../http/validate.js';
import type { GeminiSettings } from '../../integrations/llm/gemini.js';
import { logger } from '../../lib/logger.js';
import { requireCustomer, signedInUser } from '../../middleware/requireScreen.js';
import { runAssistant } from './assistant.agent.js';
import type { AssistantEvent } from './assistant.tools.js';

const question = z.object({
  message: z.string().trim().min(1, 'Type a question.').max(500, 'Keep the question under 500 characters.'),
  /** The chat so far, kept by the browser (nothing is stored on the server). */
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(2000) })).max(20).default([]),
});

/** Questions each customer may ask in the window, to keep within the AI model's daily quota. */
const LIMIT = 20;
const WINDOW_MS = 10 * 60_000;

/**
 * POST /api/my/assistant (customers): one question to "Ask the garage". The answer comes back as a stream of
 * server-sent events (assistant.tools.ts AssistantEvent): a "step" for each tool as it runs, then the "answer", any
 * booking "proposal", "handover" or "link", and "done". Errors before the stream starts use the normal JSON envelope.
 */
export function assistantRoutes(pool: pg.Pool, settings: GeminiSettings) {
  const router = Router();
  const recent = new Map<number, number[]>();

  router.post('/', requireCustomer(), async (req, res) => {
    const user = signedInUser(req);
    const body = parse(question, req.body);
    const me = user.customerId!;

    const now = Date.now();
    const asked = (recent.get(me) ?? []).filter((t) => now - t < WINDOW_MS);
    if (asked.length >= LIMIT) throw new TooManyRequestsError('You have asked a lot of questions in a short time. Please wait a few minutes and try again.');
    recent.set(me, [...asked, now]);

    res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    let open = true;
    res.on('close', () => { open = false; });
    const emit = (e: AssistantEvent) => {
      if (open) res.write(`data: ${JSON.stringify(e)}\n\n`);
    };

    try {
      await runAssistant({ db: pool, settings, user: { customerId: me, screens: user.screens }, message: body.message, history: body.history, emit });
    } catch (err) {
      logger.error('Assistant failed', { error: (err as Error).message });
      emit({ type: 'error', message: 'Sorry, something went wrong. Please try again, or call the service centre.' });
    }
    emit({ type: 'done' });
    res.end();
  });

  return router;
}
