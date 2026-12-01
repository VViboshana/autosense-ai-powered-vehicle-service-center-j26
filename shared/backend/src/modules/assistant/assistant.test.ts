import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../db/pool.js';
import { runAssistant } from './assistant.agent.js';
import { dayText, slotText, type AssistantEvent } from './assistant.tools.js';

const SCREENS = new Set(['MY_VEHICLE_STATUS', 'MY_INSPECTIONS', 'MY_BOOKINGS']);

const AXIO_IN_BAY = {
  vehicle_id: 7, job_id: 21, registration_no: 'WP CAB-4521', make: 'Toyota', model: 'Axio', year: 2016,
  stage: 'inspected', checked_in_at: new Date(), bay: 'Bay 3', service: 'Full service', queue_position: null,
  plan: { confirmedAt: new Date().toISOString(), minutes: 90 },
};

/**
 * A fake database: my vehicles query returns one car (by default the Axio in Bay 3 with a confirmed plan); the time
 * engine's workshop-wide queries (bays, open jobs) return `workshop`; everything else is empty. Only the customer's
 * queries are recorded in `seen` (the time engine's are not about one customer).
 */
function fakeDb(seen: unknown[][] = [], car: object = AXIO_IN_BAY, workshop: { bays: object[]; jobs: object[] } = { bays: [], jobs: [] }): Db {
  return {
    query: (async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM occupancy.bays b')) return { rows: workshop.bays };
      if (sql.includes('FROM workshop.jobs j') && !sql.includes('vehicle_claims')) return { rows: workshop.jobs };
      if (sql.includes('eta_factors')) return { rows: [] };
      seen.push(params);
      if (sql.includes('vehicle_claims') && sql.includes('LEFT JOIN LATERAL')) return { rows: [car] };
      return { rows: [] };
    }) as unknown as Db['query'],
  };
}

async function ask(message: string, opts: { db?: Db; apiKey?: string } = {}) {
  const events: AssistantEvent[] = [];
  await runAssistant({
    db: opts.db ?? fakeDb(), settings: { apiKey: opts.apiKey, model: 'test-model' },
    user: { customerId: 42, screens: SCREENS }, message, history: [], emit: (e) => events.push(e),
  });
  return events;
}

afterEach(() => vi.unstubAllGlobals());

describe('assistant helpers', () => {
  it('writes booking times and days in plain words', () => {
    expect(slotText('09:30')).toBe('9:30 am');
    expect(slotText('13:30')).toBe('1:30 pm');
    expect(slotText('12:00')).toBe('12:00 pm');
    expect(dayText('2026-12-01', '2026-12-01')).toBe('today');
    expect(dayText('2026-12-02', '2026-12-01')).toBe('tomorrow');
    expect(dayText('2026-12-05', '2026-12-01')).toBe('Sat 5 Dec');
  });
});

describe('assistant without the AI model (templates)', () => {
  it('answers "is my car ready?" from the vehicle status tool', async () => {
    const events = await ask('Is my car ready?');
    expect(events[0]).toEqual({ type: 'step', tool: 'vehicle_status', label: expect.any(String) });
    const answer = events.find((e) => e.type === 'answer');
    expect(answer).toMatchObject({ source: 'template' });
    expect(answer && 'text' in answer && answer.text).toMatch(/Toyota Axio.*Bay 3.*ready/);
  });

  it('tells a waiting customer when a bay frees up and when the car should be ready (time engine)', async () => {
    const now = new Date();
    const waiting = { ...AXIO_IN_BAY, stage: 'waiting_for_bay', bay: null, queue_position: '1', plan: null };
    const workshop = {
      bays: [{ bay_id: 1 }],
      jobs: [
        { job_id: 20, stage: 'in_bay', bay_id: 1, bay_entered_at: now, checked_in_at: now, service_code: 'OIL', service_minutes: 60 },
        { job_id: 21, stage: 'waiting_for_bay', bay_id: null, bay_entered_at: null, checked_in_at: now, service_code: 'OIL', service_minutes: 48 },
      ],
    };
    const events = await ask('Is my car ready?', { db: fakeDb([], waiting, workshop) });
    const answer = events.find((e) => e.type === 'answer');
    const text = answer && 'text' in answer ? answer.text : '';
    expect(text).toMatch(/number 1 in the queue\. A bay should free up (today|tomorrow) around .*\. It should be ready (today|tomorrow) around/);
  });

  it('offers the service centre for prices, in Sinhala too', async () => {
    for (const q of ['How much will it cost?', 'මට කෙනෙක් එක්ක කතා කරන්න ඕනේ']) {
      const events = await ask(q);
      expect(events.some((e) => e.type === 'handover')).toBe(true);
    }
  });

  it('filters every query by the signed-in customer', async () => {
    const seen: unknown[][] = [];
    await ask('Is my car ready?', { db: fakeDb(seen) });
    const scoped = seen.filter((p) => p.length > 0);
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.every((p) => p[0] === 42)).toBe(true);
  });
});

describe('assistant with the AI model (tool calling)', () => {
  it('runs the tool the model asks for, sends the result back, and streams the answer', async () => {
    const bodies: { contents: { role: string; parts: Record<string, unknown>[] }[] }[] = [];
    const replies = [
      { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'vehicle_status', args: { customerId: 999 } }, thoughtSignature: 'sig' }] } }] },
      { candidates: [{ content: { role: 'model', parts: [{ text: 'ඔබේ Toyota Axio රථය Bay 3 හි ඇත.' }] } }] },
    ];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(replies.shift()), { status: 200 });
    }));
    const seen: unknown[][] = [];
    const events = await ask('මගේ කාර් එක ready ද?', { db: fakeDb(seen), apiKey: 'test-key-123' });

    expect(events.map((e) => e.type)).toEqual(['step', 'answer']);
    expect(events[1]).toMatchObject({ source: 'ai', model: 'test-model', text: 'ඔබේ Toyota Axio රථය Bay 3 හි ඇත.' });
    // The model's turn goes back unchanged (thought signature), followed by the tool's result
    const second = bodies[1]!.contents;
    expect(second.at(-2)!.parts[0]).toMatchObject({ thoughtSignature: 'sig' });
    expect(second.at(-1)!.parts[0]).toMatchObject({ functionResponse: { name: 'vehicle_status' } });
    // A customer id from the model is ignored: queries use the session's
    expect(seen.filter((p) => p.length > 0).every((p) => p[0] === 42)).toBe(true);
  });

  it('falls back to the template when the model is over its quota', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 429 })));
    const events = await ask('Is my car ready?', { apiKey: 'test-key-123' });
    expect(events.find((e) => e.type === 'answer')).toMatchObject({ source: 'template' });
  });
});
