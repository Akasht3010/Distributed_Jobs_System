import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import './reliability.css';

type JobStatus = 'queued' | 'running' | 'retrying' | 'succeeded' | 'failed' | 'cancelled';
type Priority = 'low' | 'normal' | 'high' | 'critical';
type Job = {
  id: string;
  type: string;
  payload: { customerId: string; period: string; amountCents: number; currency: string; testFailureCount?: number };
  status: JobStatus;
  priority: Priority;
  progress: number;
  attempts: number;
  runNumber: number;
  maxAttempts: number;
  result: Record<string, unknown> | null;
  lastError: Record<string, unknown> | null;
  scheduledAt: string | null;
  createdAt: string;
  updatedAt: string;
};
type Attempt = {
  id: number;
  runNumber: number;
  attemptNumber: number;
  outcome: string;
  workerId: string | null;
  startedAt: string;
  finishedAt: string | null;
  error: Record<string, unknown> | null;
};
type FormState = {
  customerId: string;
  period: string;
  amount: string;
  currency: string;
  priority: Priority;
  maxAttempts: string;
  testFailureCount: string;
};

const initialForm: FormState = { customerId: '', period: '', amount: '', currency: '', priority: 'normal', maxAttempts: '5', testFailureCount: '0' };

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('The API could not load job data.');
  return response.json() as Promise<T>;
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function formatMoney(amountCents: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amountCents / 100);
}

export function App() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<'all' | 'dead-letter'>('all');
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [form, setForm] = useState<FormState>(initialForm);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshJobs = useCallback(async () => {
    try {
      const statusFilter = view === 'dead-letter' ? '&status=failed' : '';
      const result = await getJson<{ items: Job[] }>('/api/jobs?limit=50' + statusFilter);
      setJobs(result.items);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load jobs.');
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void refreshJobs();
    const timer = window.setInterval(() => void refreshJobs(), 2500);
    return () => window.clearInterval(timer);
  }, [refreshJobs]);

  useEffect(() => {
    if (!selectedId) {
      setAttempts([]);
      return;
    }
    let active = true;
    const refreshHistory = async () => {
      try {
        const result = await getJson<{ items: Attempt[] }>('/api/jobs/' + selectedId + '/history');
        if (active) setAttempts(result.items);
      } catch {
        if (active) setAttempts([]);
      }
    };
    void refreshHistory();
    const timer = window.setInterval(() => void refreshHistory(), 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedId, jobs]);

  const selectedJob = jobs.find((job) => job.id === selectedId) ?? null;
  const counts = useMemo(() => ({
    active: jobs.filter((job) => job.status === 'queued' || job.status === 'running' || job.status === 'retrying').length,
    succeeded: jobs.filter((job) => job.status === 'succeeded').length,
    failed: jobs.filter((job) => job.status === 'failed').length
  }), [jobs]);

  async function submitJob(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({
          type: 'invoice.generate',
          priority: form.priority,
          maxAttempts: Number(form.maxAttempts),
          testFailureCount: Number(form.testFailureCount),
          payload: {
            customerId: form.customerId.trim(),
            period: form.period,
            amountCents: Math.round(Number(form.amount) * 100),
            currency: form.currency.toUpperCase()
          }
        })
      });
      const result = await response.json() as { job?: Job; message?: string; error?: string };
      if (!response.ok || !result.job) throw new Error(result.message ?? result.error ?? 'Could not create the job.');
      setSelectedId(result.job.id);
      setNotice('Invoice job ' + result.job.id.slice(0, 8) + ' was queued.');
      setForm(initialForm);
      await refreshJobs();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not create the job.');
    } finally {
      setSubmitting(false);
    }
  }

  async function retryFailedJob() {
    if (!selectedId) return;
    setRetrying(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/jobs/' + selectedId + '/retry', { method: 'POST' });
      const result = await response.json() as { job?: Job; error?: string };
      if (!response.ok || !result.job) throw new Error(result.error ?? 'Could not retry this job.');
      setNotice('Job queued for run ' + result.job.runNumber + '.');
      await refreshJobs();
    } catch (retryError) {
      setError(retryError instanceof Error ? retryError.message : 'Could not retry this job.');
    } finally {
      setRetrying(false);
    }
  }

  async function cancelJob() {
    if (!selectedId) return;
    setCancelling(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/jobs/' + selectedId + '/cancel', { method: 'POST' });
      const result = await response.json() as { job?: Job; error?: string };
      if (!response.ok || !result.job) throw new Error(result.error ?? 'Could not cancel this job.');
      setNotice('Job ' + result.job.id.slice(0, 8) + ' was cancelled.');
      await refreshJobs();
    } catch (cancelError) {
      setError(cancelError instanceof Error ? cancelError.message : 'Could not cancel this job.');
    } finally {
      setCancelling(false);
    }
  }

  return <main className="shell">
    <header className="topbar">
      <div><p className="eyebrow">OPERATIONS / JOBS</p><h1>Job Control</h1></div>
      <span className="environment"><i /> Local environment</span>
    </header>

    <section className="hero">
      <div><p className="eyebrow">ASYNC WORK, UNDER CONTROL</p><h2>Job activity</h2><p className="hero-copy">Submit invoice work and follow each job from queue to completion.</p></div>
      <div className="stats">
        <div className="stat"><span>Active</span><strong>{counts.active}</strong></div>
        <div className="stat"><span>Succeeded</span><strong>{counts.succeeded}</strong></div>
        <div className="stat"><span>Failed</span><strong>{counts.failed}</strong></div>
      </div>
    </section>

    {error && <div className="banner error" role="alert">{error}</div>}
    {notice && <div className="banner success" role="status">{notice}</div>}

    <div className="workspace">
      <section className="panel jobs-panel">
        <div className="panel-heading">
          <div><h3>{view === 'dead-letter' ? 'Failed jobs' : 'Recent jobs'}</h3><p>{view === 'dead-letter' ? 'Jobs that exhausted their retries. Select one to start a new run.' : 'Refreshes automatically every few seconds'}</p></div>
          <button className="icon-button" onClick={() => void refreshJobs()} aria-label="Refresh jobs">↻</button>
        </div>
        <div className="view-switch" role="group" aria-label="Job view">
          <button className={view === 'all' ? 'active' : ''} onClick={() => setView('all')}>All jobs</button>
          <button className={view === 'dead-letter' ? 'active' : ''} onClick={() => setView('dead-letter')}>Failed jobs</button>
        </div>
        {loading ? <div className="empty-state compact">Loading jobs…</div> : jobs.length === 0
          ? <div className="empty-state compact"><div className="pulse">↗</div><h3>No jobs yet</h3><p>Submit an invoice job to see it move through the worker.</p></div>
          : <div className="table-wrap"><table>
            <thead><tr><th>Job</th><th>Status</th><th>Priority</th><th>Progress</th><th>Created</th></tr></thead>
            <tbody>{jobs.map((job) => <tr key={job.id} className={selectedId === job.id ? 'selected' : ''} onClick={() => setSelectedId(job.id)}>
              <td><button className="job-link">{job.type}<small>{job.id.slice(0, 8)}</small></button></td>
              <td><span className={'badge ' + job.status}>{job.status}</span></td>
              <td><span className={'priority ' + job.priority}>{job.priority}</span></td>
              <td><div className="progress-cell"><div className="progress"><i style={{ width: job.progress + '%' }} /></div><span>{job.progress}%</span></div></td>
              <td className="date-cell">{formatDate(job.createdAt)}</td>
            </tr>)}</tbody>
          </table></div>}
      </section>

      <aside className="panel form-panel">
        <div className="panel-heading"><div><h3>Generate an invoice</h3><p>Creates one asynchronous invoice job</p></div></div>
        <form onSubmit={submitJob}>
          <label>Customer ID<input required maxLength={200} value={form.customerId} onChange={(event) => setForm({ ...form, customerId: event.target.value })} placeholder="customer_123" /></label>
          <div className="form-row">
            <label>Billing period<input required type="month" value={form.period} onChange={(event) => setForm({ ...form, period: event.target.value })} /></label>
            <label>Currency<input required minLength={3} maxLength={3} pattern="[A-Za-z]{3}" value={form.currency} onChange={(event) => setForm({ ...form, currency: event.target.value.toUpperCase() })} placeholder="USD" /></label>
          </div>
          <label>Amount<input required type="number" min="0" step="0.01" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} placeholder="125.00" /></label>
          <div className="form-row">
            <label>Priority<select value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value as Priority })}>
              <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="critical">Critical</option>
            </select></label>
            <label>Max attempts<input required type="number" min="1" max="10" value={form.maxAttempts} onChange={(event) => setForm({ ...form, maxAttempts: event.target.value })} /></label>
          </div>
          <label>Simulate transient failures<input type="number" min="0" max="10" value={form.testFailureCount} onChange={(event) => setForm({ ...form, testFailureCount: event.target.value })} /><small className="field-hint">Local demo only. Set 1 to retry then succeed; set it to Max attempts to reach Failed.</small></label>
          <button className="primary-button" disabled={submitting}>{submitting ? 'Submitting…' : 'Queue invoice job'}<span>→</span></button>
        </form>
      </aside>
    </div>

    {selectedJob && <section className="panel detail-panel">
      <div className="panel-heading">
        <div><p className="eyebrow">JOB DETAILS</p><h3>{selectedJob.type} <span className="detail-id">{selectedJob.id}</span></h3></div>
        <button className="icon-button" onClick={() => setSelectedId(null)} aria-label="Close job details">×</button>
      </div>
      <div className="detail-grid">
        <div><span className="detail-label">Customer</span><strong>{selectedJob.payload.customerId}</strong></div>
        <div><span className="detail-label">Period</span><strong>{selectedJob.payload.period}</strong></div>
        <div><span className="detail-label">Amount</span><strong>{formatMoney(selectedJob.payload.amountCents, selectedJob.payload.currency)}</strong></div>
        <div><span className="detail-label">Run / attempts</span><strong>{selectedJob.runNumber} · {selectedJob.attempts} / {selectedJob.maxAttempts}</strong></div>
      </div>
      {selectedJob.status === 'retrying' && selectedJob.scheduledAt && <p className="muted retry-note">Next attempt scheduled for {formatDate(selectedJob.scheduledAt)}.</p>}
      {selectedJob.status === 'failed' && <button className="secondary-button" onClick={() => void retryFailedJob()} disabled={retrying}>{retrying ? 'Retrying…' : 'Retry failed job'}</button>}
      {(selectedJob.status === 'queued' || selectedJob.status === 'retrying') && <button className="secondary-button danger-button" onClick={() => void cancelJob()} disabled={cancelling}>{cancelling ? 'Cancelling…' : 'Cancel job'}</button>}
      {selectedJob.result && <pre className="result-box">{JSON.stringify(selectedJob.result, null, 2)}</pre>}
      {selectedJob.lastError && <pre className="result-box error-box">{JSON.stringify(selectedJob.lastError, null, 2)}</pre>}
      <div className="history-heading"><h4>Execution history</h4><span>{attempts.length} {attempts.length === 1 ? 'attempt' : 'attempts'}</span></div>
      {attempts.length === 0 ? <p className="muted">The worker has not started this job yet.</p> : <div className="attempt-list">
        {attempts.map((attempt) => <div className="attempt" key={attempt.id}>
          <span className={'attempt-dot ' + attempt.outcome} />
          <div><strong>Run {attempt.runNumber} · Attempt {attempt.attemptNumber} · {attempt.outcome.replace('_', ' ')}</strong><small>{formatDate(attempt.startedAt)}{attempt.workerId ? ' · ' + attempt.workerId : ''}</small></div>
          {attempt.error && <code>{String(attempt.error.message ?? 'Error')}</code>}
        </div>)}
      </div>}
    </section>}
  </main>;
}
