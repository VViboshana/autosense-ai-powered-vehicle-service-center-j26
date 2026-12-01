import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useSession } from '@/app/session';
import { apiSend, ApiError } from '@/lib/api';
import { BUSINESS, telUrl, whatsappUrl } from '@/site/business';
import { askAssistant, scriptOf, type AssistantEvent, type BookingProposal, type ChatTurn } from './assistant.api';
import { LogoMark } from './LogoMark';
import { AgentIcon } from './AgentIcon';
import type { OrbState } from './Orb';
import './assistant.css';

type UserTurn = { id: number; role: 'user'; text: string };
type BotTurn = {
  id: number; role: 'bot'; steps: string[]; text: string | null; source: 'ai' | 'template' | null;
  proposal: BookingProposal | null; handover: boolean; links: { label: string; to: string }[]; error: string | null; finished: boolean;
};
type Turn = UserTurn | BotTurn;

const SUGGESTIONS = ['Is my car ready?', 'මගේ කාර් එක ready ද?', 'என் கார் எப்போது தயார்?', 'Explain my damage report', 'Book a service'];
/** Per word of the answer, and the least time each step stays on screen. */
const WORD_MS = 45;
const STEP_MS = 900;

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * "Ask the garage": the customer's AI assistant. A floating orb opens a chat that answers questions about the customer's
 * own vehicles, reports and bookings in English, Sinhala or Tamil (POST /api/my/assistant). While it works, the panel's
 * edge glows, the orb swirls and each tool it uses shows as a shimmering step; then the answer streams in word by word.
 * All of these follow one state, so they start and stop together. Bookings are only proposed: the customer confirms.
 */
export function AskTheGarage() {
  const { me } = useSession();
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [phase, setPhase] = useState<'idle' | 'thinking' | 'speaking'>('idle');
  const nextId = useRef(1);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const busy = phase !== 'idle';
  const first = me.displayName.split(' ')[0];

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => () => abort.current?.abort(), []);

  // Keep the newest message in view
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [turns, phase]);

  const update = (id: number, patch: (t: BotTurn) => Partial<BotTurn>) =>
    setTurns((all) => all.map((t) => (t.id === id && t.role === 'bot' ? { ...t, ...patch(t) } : t)));

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    const history: ChatTurn[] = turns
      .map((t): ChatTurn | null => (t.role === 'user' ? { role: 'user', text: t.text } : t.text ? { role: 'assistant', text: t.text } : null))
      .filter((t): t is ChatTurn => t !== null)
      .slice(-8);
    const userId = nextId.current++;
    const botId = nextId.current++;
    setTurns((all) => [
      ...all,
      { id: userId, role: 'user', text: message },
      { id: botId, role: 'bot', steps: [], text: null, source: null, proposal: null, handover: false, links: [], error: null, finished: false },
    ]);
    setDraft('');
    setPhase('thinking');

    // Events are shown one after another at a readable pace, however fast the server sends them
    const queue: AssistantEvent[] = [];
    let ended = false;
    let wake: (() => void) | null = null;
    const controller = new AbortController();
    abort.current = controller;
    askAssistant(message, history, (e) => { queue.push(e); wake?.(); }, controller.signal)
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        queue.push({ type: 'error', message: err instanceof ApiError ? err.message : 'Sorry, something went wrong. Please try again.' });
      })
      .finally(() => { ended = true; wake?.(); });

    for (;;) {
      const e = queue.shift();
      if (!e) {
        if (ended) break;
        await new Promise<void>((r) => { wake = r; });
        wake = null;
        continue;
      }
      const slow = !reducedMotion();
      if (e.type === 'step') {
        update(botId, (t) => ({ steps: [...t.steps, e.label] }));
        if (slow) await sleep(STEP_MS);
      } else if (e.type === 'answer') {
        update(botId, () => ({ text: e.text, source: e.source }));
        setPhase('speaking');
        if (slow) await sleep(e.text.split(/\s+/).length * WORD_MS + 500);
      } else if (e.type === 'proposal') update(botId, () => ({ proposal: e.booking }));
      else if (e.type === 'handover') update(botId, () => ({ handover: true }));
      else if (e.type === 'link') update(botId, (t) => ({ links: t.links.some((l) => l.to === e.to) ? t.links : [...t.links, { label: e.label, to: e.to }] }));
      else if (e.type === 'error') update(botId, () => ({ error: e.message }));
    }
    update(botId, () => ({ finished: true }));
    setPhase('idle');
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void send(draft);
  }

  const orbState: OrbState = phase === 'thinking' ? 'thinking' : phase === 'speaking' ? 'speaking' : draft ? 'listening' : 'idle';
  const subtitle = phase === 'thinking' ? 'Checking…' : phase === 'speaking' ? 'Answering…' : 'English · සිංහල · தமிழ்';

  return (
    <>
      <button
        type="button"
        className={`ag-launcher${open ? ' open' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={open ? 'Close Ask the garage' : 'Ask the garage: AI assistant'}
      >
        <AgentIcon state={open ? orbState : 'idle'} size={42} />
        <span className="ag-launcher-text">Ask the garage</span>
      </button>

      {open && (
        <div className={`ag-shell${phase === 'thinking' ? ' working' : ''}`} role="dialog" aria-label="Ask the garage">
          <div className="ag-halo" aria-hidden="true" />
          <div className="ag-ring" aria-hidden="true" />
          <section className="ag-panel">
            <div className="ag-mesh" aria-hidden="true"><i /><i /><i /></div>
            <header className="ag-head">
              <AgentIcon state={orbState} size={38} />
              <div className="ag-title">
                <b>Ask the garage</b>
                <small><span className="ag-ai">✦ AI assistant</span> · {subtitle}</small>
              </div>
              <button type="button" className="ag-close" onClick={() => setOpen(false)} aria-label="Close">
                <i className="bi bi-x-lg" aria-hidden="true" />
              </button>
            </header>

            <div className="ag-list" ref={list} aria-live="polite">
              <div className="ag-msg ag-bot ag-welcome">
                Hi {first}! Ask me about your vehicle, its reports or your bookings, in English, සිංහල or தமிழ்.
              </div>
              {turns.length === 0 && (
                <div className="ag-chips">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} type="button" className="ag-chip" lang={scriptOf(s)} onClick={() => void send(s)}>{s}</button>
                  ))}
                </div>
              )}
              {turns.map((t) => (t.role === 'user'
                ? <div key={t.id} className="ag-msg ag-me" lang={scriptOf(t.text)}>{t.text}</div>
                : <BotMessage key={t.id} turn={t} onLink={() => window.matchMedia('(max-width: 575.98px)').matches && setOpen(false)} />))}
            </div>

            <form className="ag-input" onSubmit={submit}>
              <input
                ref={input}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={busy ? 'Working on it…' : 'Ask about your vehicle…'}
                maxLength={500}
                aria-label="Your question"
                lang={scriptOf(draft)}
              />
              <button type="submit" disabled={busy || !draft.trim()} aria-label="Send">
                <i className="bi bi-arrow-up" aria-hidden="true" />
              </button>
            </form>
            <p className="ag-foot">AI answers from your service records. Prices and repairs are always confirmed by the service centre.</p>
          </section>
        </div>
      )}
    </>
  );
}

/** One answer: the steps it took (shimmering while it works), the words streaming in, then any cards. */
function BotMessage({ turn, onLink }: { turn: BotTurn; onLink: () => void }) {
  const [showSteps, setShowSteps] = useState(false);
  const working = turn.text === null && !turn.error && !turn.finished;
  const current = turn.steps.at(-1);
  const lang = turn.text ? scriptOf(turn.text) : 'en';

  return (
    <div className="ag-bot-turn">
      {working && (
        <div className="ag-thinking">
          <LogoMark state="think" />
          <span className="ag-shimmer" key={current}>{current ? `${current}…` : 'Thinking…'}</span>
        </div>
      )}
      {!working && turn.steps.length > 0 && (
        <button type="button" className="ag-checked" onClick={() => setShowSteps((s) => !s)} aria-expanded={showSteps}>
          <LogoMark state="done" size={16} />
          Checked {turn.steps.length === 1 ? '1 thing' : `${turn.steps.length} things`}
          <i className={`bi bi-chevron-${showSteps ? 'up' : 'down'}`} aria-hidden="true" />
        </button>
      )}
      {showSteps && (
        <ul className="ag-steps">
          {turn.steps.map((s, i) => <li key={i}><i className="bi bi-check2" aria-hidden="true" />{s}</li>)}
        </ul>
      )}
      {turn.text && (
        <div className="ag-msg ag-bot" lang={lang}>
          <StreamedText text={turn.text} />
          {turn.source === 'template' && <small className="ag-source">Quick answer (AI is resting)</small>}
        </div>
      )}
      {turn.error && <div className="ag-msg ag-bot ag-error"><i className="bi bi-exclamation-circle me-1" aria-hidden="true" />{turn.error}</div>}
      {turn.finished && (
        <>
          {turn.proposal && <ProposalCard booking={turn.proposal} />}
          {turn.handover && (
            <div className="ag-card ag-pop">
              <b>Talk to the service centre</b>
              <span>{BUSINESS.phone}</span>
              <div className="ag-card-actions">
                <a className="btn btn-primary btn-sm" href={telUrl}><i className="bi bi-telephone me-1" aria-hidden="true" />Call</a>
                <a className="btn btn-outline-secondary btn-sm" href={whatsappUrl} target="_blank" rel="noreferrer"><i className="bi bi-whatsapp me-1" aria-hidden="true" />WhatsApp</a>
              </div>
            </div>
          )}
          {turn.links.length > 0 && (
            <div className="ag-links ag-pop">
              {turn.links.map((l) => <Link key={l.to} to={l.to} className="ag-chip" onClick={onLink}>{l.label} <i className="bi bi-arrow-right" aria-hidden="true" /></Link>)}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The answer, each word fading in from blurry to sharp, with a glowing cursor that leaves when the last word lands. */
function StreamedText({ text }: { text: string }) {
  const words = text.split(/\s+/).filter(Boolean);
  return (
    <span className="ag-stream" style={{ '--ag-words': words.length } as CSSProperties}>
      {words.map((w, i) => (
        <span key={i} className="ag-word" style={{ animationDelay: `${i * WORD_MS}ms` }}>{w}{' '}</span>
      ))}
      <span className="ag-caret" style={{ animationDelay: `0s, ${words.length * WORD_MS + 300}ms` }} aria-hidden="true" />
    </span>
  );
}

/** A booking the assistant prepared. Nothing is booked until the customer presses Confirm. */
function ProposalCard({ booking }: { booking: BookingProposal }) {
  const [state, setState] = useState<'ask' | 'saving' | 'booked' | 'dismissed'>('ask');
  const [result, setResult] = useState<string | null>(null);

  async function confirm() {
    setState('saving');
    setResult(null);
    try {
      const made = await apiSend<{ bookingNo: string }>('POST', '/my/bookings', {
        vehicleId: booking.vehicleId, serviceTypeId: booking.serviceTypeId, date: booking.date, time: booking.time, notes: booking.notes ?? undefined,
      });
      setResult(`Booked: ${made.bookingNo}. The service centre will confirm it soon.`);
      setState('booked');
    } catch (err) {
      setResult(err instanceof ApiError ? err.message : 'Could not book. Please try again.');
      setState('ask');
    }
  }

  if (state === 'dismissed') return null;
  return (
    <div className={`ag-card ag-pop${state === 'booked' ? ' done' : ''}`}>
      <b><i className="bi bi-calendar-check me-1" aria-hidden="true" />{booking.service}</b>
      <span>{booking.vehicle} · {booking.registrationNo}</span>
      <span className="ag-card-when">{booking.dayText}, {booking.timeText}</span>
      {result && <span className={state === 'booked' ? 'text-success' : 'text-danger'}>{result}</span>}
      {state !== 'booked' && (
        <div className="ag-card-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void confirm()} disabled={state === 'saving'}>
            {state === 'saving' ? 'Booking…' : 'Confirm booking'}
          </button>
          <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => setState('dismissed')} disabled={state === 'saving'}>Not now</button>
        </div>
      )}
    </div>
  );
}
