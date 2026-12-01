import { useState, type CSSProperties } from 'react';
import { Card } from '@/components/ui/Card';
import { Alert } from '@/components/ui/Form';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { StatusPill } from '@/components/ui/StatusPill';
import { ApiError, apiSend } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { useApi } from '@/lib/useApi';

type FairTest = { jobs: number; excluded: number; maeBookMinutes: number | null; maeLearnedMinutes: number | null };
type FactorVersion = { versionNo: number; method: string; jobsUsed: number; fairTest: FairTest; isActive: boolean; trainedAt: string; trainedBy: string | null };
type ServiceRow = { code: string; name: string; bookMinutes: number; factor: number | null; jobs: number };
type Factors = { versions: FactorVersion[]; services: ServiceRow[]; finishedJobs: number };

const pct = (factor: number) => `${factor >= 1 ? '+' : '−'}${Math.abs(Math.round((factor - 1) * 100))}%`;

/**
 * Time engine: the live ETAs start from the dealer's book times; this learns how this workshop's real job times
 * differ per service (from finished jobs), with a fair test, and lets staff activate a version or roll back.
 */
export function AiEtaTab() {
  const data = useApi<Factors>('/eta/factors');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trained, setTrained] = useState<{ versionNo: number; fairTest: FairTest } | null>(null);

  async function send(path: string, after?: (r: { versionNo: number; fairTest: FairTest }) => void) {
    setBusy(true);
    setError(null);
    try {
      const r = await apiSend<{ versionNo: number; fairTest: FairTest }>('POST', path);
      after?.(r);
      data.reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (data.error && !data.data) return <ErrorState error={data.error} onRetry={data.reload} title="The time engine couldn't be loaded" />;
  if (!data.data) return <Card><div className="as-card-body pt-3"><Skeleton width="60%" /><div className="mt-3"><Skeleton width="100%" /></div></div></Card>;

  const { versions, services, finishedJobs } = data.data;
  const active = versions.find((v) => v.isActive) ?? null;
  const latest = versions[0] ?? null;
  // Jobs finished since the latest version (it saw the ones it used plus the ones it left out)
  const fresh = finishedJobs - (latest ? latest.jobsUsed + (latest.fairTest.excluded ?? 0) : 0);

  return (
    <div className="d-grid gap-3">
      {error && <Alert>{error}</Alert>}
      <section className="as-card ai-teach">
        <div className="ai-teach-main">
          <span className="ai-eyebrow"><i className="bi bi-stopwatch me-1" aria-hidden="true" />Time engine · learns your workshop's pace</span>
          <h2>{active ? <>Using learned version <b>V{active.versionNo}</b></> : 'Using book times'}</h2>
          <p>
            Ready times start from a Sri Lankan authorised dealer's standard labour times. Every finished job (into a bay,
            then marked ready) shows how long that service really takes here. {finishedJobs} finished {finishedJobs === 1 ? 'job' : 'jobs'} so far
            {latest ? <>; {fresh > 0 ? `${fresh} new since V${latest.versionNo}` : `all already in V${latest.versionNo}`}</> : ''}.
            Jobs that took under a quarter or over four times their estimate (a demo clicked through, a car left in a bay
            overnight) are left out. A new version is only used after you activate it.
          </p>
          <div className="d-flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary btn-lg ai-teach-btn" disabled={busy || finishedJobs === 0} onClick={() => void send('/eta/retrain', setTrained)}>
              <i className="bi bi-arrow-repeat me-2" aria-hidden="true" />{busy ? 'Working…' : 'Learn from finished jobs'}
            </button>
            {active && (
              <button type="button" className="btn btn-light btn-lg" disabled={busy} onClick={() => void send('/eta/book-times')}>
                Go back to book times
              </button>
            )}
          </div>
        </div>
      </section>

      {trained && !versions.find((v) => v.versionNo === trained.versionNo)?.isActive && (
        <Card
          className="ai-result"
          icon="bi-trophy"
          title={`V${trained.versionNo} learned from ${trained.fairTest.jobs} finished ${trained.fairTest.jobs === 1 ? 'job' : 'jobs'}`}
          subtitle="Fair test: each job's work time predicted with what was learned from all the other jobs."
          actions={
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send(`/eta/versions/${trained.versionNo}/activate`)}>
              <i className="bi bi-rocket-takeoff me-1" aria-hidden="true" />Activate V{trained.versionNo}
            </button>
          }
        >
          <div className="as-card-body"><Verdict test={trained.fairTest} /></div>
        </Card>
      )}

      <Card icon="bi-list-check" title="Pace per service" subtitle={active ? `Learned in V${active.versionNo}. With few jobs a service stays close to its book time.` : 'No learned version is active: every service uses its book time.'}>
        <div className="table-responsive">
          <table className="table as-table mb-0">
            <thead><tr><th>Service</th><th className="text-end">Book time</th><th className="text-end">Here</th><th className="text-end">Used for ETAs</th><th className="text-end">Jobs</th></tr></thead>
            <tbody>
              {services.map((s) => (
                <tr key={s.code}>
                  <td>{s.name}</td>
                  <td className="text-end as-num">{s.bookMinutes} min</td>
                  <td className="text-end as-num">{s.factor == null ? <span className="text-body-secondary">book</span> : pct(s.factor)}</td>
                  <td className="text-end as-num"><b>{Math.round(s.bookMinutes * (s.factor ?? 1))} min</b></td>
                  <td className="text-end as-num">{s.jobs || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card icon="bi-clock-history" title="Versions" subtitle="Every version keeps its fair test. Activate one to use it; activate an older one to roll back.">
        <div className="as-card-body">
          {!versions.length ? <p className="text-body-secondary mb-0">No versions yet.</p> : (
            <ol className="ai-versions">
              {versions.map((v, i) => (
                <li key={v.versionNo} className={v.isActive ? 'on' : ''} style={{ '--d': `${i * 80}ms` } as CSSProperties}>
                  <span className="ai-v-badge">V{v.versionNo}</span>
                  <span className="ai-v-body">
                    <b>{v.method}</b> {v.isActive && <StatusPill tone="success">Active</StatusPill>}
                    <small>{new Date(v.trainedAt).toLocaleDateString()} {formatTime(v.trainedAt)} · {v.jobsUsed} jobs used{v.fairTest.excluded ? `, ${v.fairTest.excluded} left out` : ''}{v.trainedBy ? ` · ${v.trainedBy}` : ''}</small>
                  </span>
                  <span className="ai-v-score">
                    {v.fairTest.maeLearnedMinutes ?? '—'} min
                    <small>error (book {v.fairTest.maeBookMinutes ?? '—'})</small>
                  </span>
                  {!v.isActive && (
                    <button type="button" className="btn btn-sm btn-light" disabled={busy} onClick={() => void send(`/eta/versions/${v.versionNo}/activate`)}>
                      {active && v.versionNo < active.versionNo ? 'Roll back to this' : 'Activate'}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      </Card>
    </div>
  );
}

function Verdict({ test }: { test: FairTest }) {
  if (test.maeBookMinutes == null || test.maeLearnedMinutes == null) return <p className="mb-0">Not enough jobs for a fair test.</p>;
  const better = test.maeLearnedMinutes <= test.maeBookMinutes;
  return (
    <p className={`ai-verdict ${better ? 'good' : 'bad'} mb-0`}>
      <i className={`bi ${better ? 'bi-graph-up-arrow' : 'bi-exclamation-triangle'}`} aria-hidden="true" />
      {better
        ? <>Recommended: average work-time error <b>{test.maeBookMinutes} → {test.maeLearnedMinutes} min</b> on {test.jobs} jobs{test.excluded ? ` (${test.excluded} left out as not real work times)` : ''}.</>
        : <>Not better ({test.maeBookMinutes} → {test.maeLearnedMinutes} min): keep the current setting unless you have a reason.</>}
    </p>
  );
}
