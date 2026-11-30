import { ApiError } from '@/lib/api';

/** What the assistant sends while it works (backend modules/assistant/assistant.tools.ts AssistantEvent). */
export type BookingProposal = {
  vehicleId: number; serviceTypeId: number; date: string; time: string; notes: string | null;
  vehicle: string; registrationNo: string; service: string; dayText: string; timeText: string;
};
export type AssistantEvent =
  | { type: 'step'; tool: string; label: string }
  | { type: 'answer'; text: string; source: 'ai' | 'template'; model: string | null }
  | { type: 'proposal'; booking: BookingProposal }
  | { type: 'handover'; reason: string | null }
  | { type: 'link'; label: string; to: string }
  | { type: 'error'; message: string }
  | { type: 'done' };

export type ChatTurn = { role: 'user' | 'assistant'; text: string };

/**
 * Asks "Ask the garage" one question (POST /api/my/assistant). The answer is a stream of server-sent events, passed to
 * onEvent as each one arrives. A refusal before the stream starts (signed out, too many questions) throws ApiError.
 */
export async function askAssistant(message: string, history: ChatTurn[], onEvent: (e: AssistantEvent) => void, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await fetch('/api/my/assistant', {
      method: 'POST',
      signal,
      headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, history }),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK', "Can't reach the AutoSense server. Check your connection and try again.");
  }

  if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('text/event-stream')) {
    const body = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
    throw new ApiError(res.status, body?.error?.code ?? 'BAD_RESPONSE', body?.error?.message ?? 'The assistant could not answer. Please try again.');
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      if (data) {
        try {
          onEvent(JSON.parse(data) as AssistantEvent);
        } catch {
          // a broken event is skipped; the rest of the answer still comes
        }
      }
    }
  }
}

/** The script a text is written in, for the lang attribute and the right font. */
export function scriptOf(text: string): 'si' | 'ta' | 'en' {
  if (/[඀-෿]/.test(text)) return 'si';
  if (/[஀-௿]/.test(text)) return 'ta';
  return 'en';
}
