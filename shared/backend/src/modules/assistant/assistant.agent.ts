import type { Db } from '../../db/pool.js';
import { generateWithTools, type GeminiContent, type GeminiSettings } from '../../integrations/llm/gemini.js';
import { logger } from '../../lib/logger.js';
import { centreTimeZone, nowInZone } from '../bookings/bookingRules.js';
import { templateSummary, type SummaryFacts } from '../my/my.summary.js';
import {
  bookingSlots, clockText, FUNCTIONS, latestReport, myBookings, runTool, slotText, STEP_LABELS, talkToStaff, vehicleStatus,
  type AssistantEvent, type AssistantUser, type ToolContext, type VehicleStatus,
} from './assistant.tools.js';

/**
 * The customer assistant ("Ask the garage", assistant-v0). A language model (Gemini Flash-Lite) reads the question,
 * asks for tools (assistant.tools.ts) to fetch the customer's own data, and writes the answer from what they return,
 * in the customer's language. The tools decide what is true; the model only picks which to call and retells the result.
 * Without a key, or when the model fails or runs out of quota, a simple rule picks the tools and a template writes the
 * answer in English, so the chat still works (the answer says which one wrote it).
 */
export const ASSISTANT_METHOD = 'assistant-v0';
const MAX_ROUNDS = 5;
/** After a 429 (quota), how long to answer from templates before trying the model again. */
const REST_MS = 45_000;
let restUntil = 0;

export type ChatTurn = { role: 'user' | 'assistant'; text: string };

/** The language to answer in, from the script of the question (Sinhala and Tamil letters are easy to tell apart). */
export function replyLanguage(message: string) {
  if (/[඀-෿]/.test(message)) {
    return 'Sinhala, in Sinhala script only (no German or other languages). Example of the style: "ඔබේ Toyota Axio (WP CAB-4521) රථය දැන් Bay 3 හි අලුත්වැඩියා වෙමින් පවතී. සවස 3:40 පමණ වන විට සූදානම් වේ."';
  }
  if (/[஀-௿]/.test(message)) {
    return 'Tamil, in Tamil script only. Example of the style: "உங்கள் Toyota Axio (WP CAB-4521) வாகனம் இப்போது Bay 3 இல் பழுதுபார்க்கப்படுகிறது. மாலை 3:40 மணியளவில் தயாராகிவிடும்."';
  }
  return 'English (if the customer wrote Sinhala or Tamil words in English letters, still reply in simple English with a friendly local tone)';
}

function systemPrompt(timeZone: string, message: string) {
  const now = new Date();
  return [
    'You are "Ask the garage", the chat assistant of the AutoSense vehicle service centre in Sri Lanka. You talk to a signed-in vehicle owner about THEIR vehicles, visits, inspection reports and bookings.',
    `Today is ${nowInZone(timeZone, now).date}, the time is ${clockText(now, timeZone)} (Sri Lanka time).`,
    'Rules:',
    '- Get every fact from the tools. Never guess a status, bay, time, damage or booking. If a tool has no answer, say so.',
    '- If the customer has several vehicles but only one is at the service centre now (has a visit), assume they mean that one. Ask which vehicle only when it is truly unclear, naming the vehicles.',
    `- Reply in ${replyLanguage(message)}. Keep number plates, bay names and times as they are.`,
    '- Never quote prices, costs or payments, and never promise exact repair work: for those, call talk_to_staff.',
    '- Bookings: use booking_slots to find a service and an open time, then propose_booking. Never say a booking is made: say the customer should check it and press Confirm.',
    '- If the customer wants a person, is unhappy, or you cannot help, call talk_to_staff.',
    '- Only talk about the customer\'s vehicles and the service centre. Politely decline anything else.',
    '- Answer in 1 to 3 short, warm sentences. Plain text only: no markdown, lists or emojis. Use times like "3:40 pm".',
  ].join('\n');
}

/** The answer without markdown the model may still add. */
const plain = (text: string) => text.replace(/\*\*?|__|^#+\s*/gm, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1500);

export async function runAssistant(opts: {
  db: Db; settings: GeminiSettings; user: AssistantUser; message: string; history: ChatTurn[]; emit: (e: AssistantEvent) => void;
}) {
  const timeZone = await centreTimeZone(opts.db);
  // Each tool shows as one step, even when the model asks for it twice or the template takes over halfway
  const shown = new Set<string>();
  const emit = (e: AssistantEvent) => {
    if (e.type === 'step') {
      if (shown.has(e.tool)) return;
      shown.add(e.tool);
    }
    opts.emit(e);
  };
  const ctx: ToolContext = { db: opts.db, user: opts.user, timeZone, emit };

  if (opts.settings.apiKey && Date.now() >= restUntil) {
    try {
      const text = await modelAnswer(ctx, opts.settings, opts.message, opts.history);
      if (text) {
        emit({ type: 'answer', text, source: 'ai', model: opts.settings.model });
        return;
      }
    } catch (err) {
      const message = (err as Error).message;
      // Over the free tier's per-minute limit: skip the model for a while so answers stay quick
      if (message.includes('429')) restUntil = Date.now() + REST_MS;
      logger.warn('Assistant: the AI model failed; answering from templates', { error: message });
    }
  }
  emit({ type: 'answer', text: await templateAnswer(ctx, opts.message), source: 'template', model: null });
}

/** The tool-calling loop: the model asks for tools until it answers (or the rounds run out, then null). */
async function modelAnswer(ctx: ToolContext, settings: GeminiSettings, message: string, history: ChatTurn[]) {
  const contents: GeminiContent[] = [
    ...history.slice(-8).map((t): GeminiContent => ({ role: t.role === 'user' ? 'user' : 'model', parts: [{ text: t.text }] })),
    { role: 'user', parts: [{ text: message }] },
  ];
  const system = systemPrompt(ctx.timeZone, message);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const turn = await generateWithTools(settings, { system, contents, functions: FUNCTIONS });
    contents.push(turn.content);
    if (!turn.calls.length) return turn.text ? plain(turn.text) : null;
    const responses = [];
    for (const call of turn.calls) {
      ctx.emit({ type: 'step', tool: call.name, label: STEP_LABELS[call.name] ?? 'Checking' });
      const result = await runTool(ctx, call.name, call.args);
      responses.push({ functionResponse: { name: call.name, response: { result } } });
    }
    contents.push({ role: 'user', parts: responses });
  }
  return null;
}

// ---------- Template answers (no AI) ----------

const STAFF = /\b(staff|human|person|agent|someone|call|phone|talk|complain|price|cost|pay)\w*|කතා|කෙනෙක්|ගාන|මිල|மனித|அழை|பேச|விலை/i;
const BOOK = /\b(book|booking|appointment|slot|reserve|schedule)\w*|බුක්|වෙන්කර|දවස|முன்பதிவு|புக்|நேரம்/i;
const REPORT = /\b(report|damage|inspect|scratch|dent|crack|broken)\w*|වාර්තා|හානි|කැඩ|அறிக்கை|சேத|உடை/i;

function step(ctx: ToolContext, tool: string) {
  ctx.emit({ type: 'step', tool, label: STEP_LABELS[tool]! });
}

/** Which tools to run, by keywords in English, Sinhala and Tamil, and a fixed English answer from their results. */
export async function templateAnswer(ctx: ToolContext, message: string): Promise<string> {
  if (STAFF.test(message)) {
    step(ctx, 'talk_to_staff');
    talkToStaff(ctx);
    return 'The service centre team will be happy to help. Tap Call or WhatsApp below to reach them.';
  }

  if (BOOK.test(message)) {
    step(ctx, 'my_bookings');
    const mine = await myBookings(ctx);
    if ('error' in mine) return 'Bookings are not available on your account. Please call the service centre.';
    if (mine.upcoming.length) {
      const b = mine.upcoming[0]!;
      return `Your next booking is ${b.service} for your ${b.vehicle}, ${b.day} at ${b.time} (${b.status}).${mine.upcoming.length > 1 ? ` You have ${mine.upcoming.length} upcoming bookings.` : ''}`;
    }
    step(ctx, 'booking_slots');
    const slots = await bookingSlots(ctx);
    ctx.emit({ type: 'link', label: 'Book a service', to: '/my/bookings/new' });
    const next = 'openTimes' in slots ? slots.openTimes[0] : undefined;
    return next
      ? `You have no upcoming bookings. The next open time is ${next.day} at ${slotText(next.open[0]!)}. Tap Book a service to choose a time.`
      : 'You have no upcoming bookings. Tap Book a service to choose a day and time.';
  }

  step(ctx, 'vehicle_status');
  const status = await vehicleStatus(ctx);
  if (!status.vehicles.length) return 'You have no vehicles in your list yet. Add one from the Vehicles page, and the service centre will approve it.';

  if (REPORT.test(message)) {
    step(ctx, 'latest_report');
    for (const v of status.vehicles) {
      const r = await latestReport(ctx, v.vehicleId);
      if ('facts' in r && r.facts) {
        // The first two sentences (what was found, what to fix first); the full report has the rest
        const sentences = templateSummary(r.facts as SummaryFacts).match(/[^.]+\.(\s|$)/g) ?? [];
        return `Your ${v.vehicle} (${v.registrationNo}), inspected ${r.confirmedOn}: ${sentences.slice(0, 2).join('').trim()} Open the full report for the rest.`;
      }
      if ('error' in r) return 'Inspection reports are not available on your account. Please call the service centre.';
    }
    return 'There is no confirmed inspection report for your vehicles yet. We will let you know when one is ready.';
  }

  // The vehicles at the service centre now; all of them when none is
  const here = status.vehicles.filter((v) => v.visit);
  return (here.length ? here : status.vehicles).map(statusSentence).join(' ');
}

function statusSentence(v: VehicleStatus) {
  const name = `Your ${v.vehicle} (${v.registrationNo})`;
  const visit = v.visit;
  if (!visit) return `${name} is not at the service centre right now.`;
  if (visit.readyForPickup) return `${name} is ready for pickup.`;
  const ready = visit.estimatedReady ? ` It should be ready ${visit.estimatedReady}.` : '';
  if (visit.queuePosition) {
    const bay = visit.estimatedBayFree ? ` A bay should free up ${visit.estimatedBayFree}.` : '';
    return `${name} is waiting for a free bay: it is number ${visit.queuePosition} in the queue.${bay}${ready}`;
  }
  const where = visit.bay ? ` in ${visit.bay}` : '';
  const longer = visit.takingLonger ? ' The work is taking a little longer than planned.' : '';
  return `${name}: ${visit.stage.toLowerCase()}${where}.${longer}${ready}`;
}
