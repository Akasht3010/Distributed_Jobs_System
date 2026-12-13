import amqp from 'amqplib';
import { hostname } from 'node:os';
import { closePool, getPool } from '@djs/database';
import { env } from '@djs/config';
import type { InvoiceGeneratePayload, JobStatus, QueueMessage } from '@djs/contracts';
import { retryDelaySecondsForAttempt, shouldRetryAttempt, shouldSimulateFailure } from './retry-policy.js';

const QUEUE = 'jobs.v1';
const DEAD_LETTER_QUEUE = 'jobs.dead-letter.v1';
const workerId = `${hostname()}:${process.pid}`;
const terminalStatuses: JobStatus[] = ['succeeded', 'failed', 'cancelled'];

type JobRow = {
  id: string;
  type: string;
  payload: InvoiceGeneratePayload;
  status: JobStatus;
  attempts: number;
  run_number: number;
  max_attempts: number;
};

type ClaimedJob = { job: JobRow; attemptId: number; attemptNumber: number; runNumber: number };

function parseQueueMessage(content: Buffer): QueueMessage | null {
  try {
    const value = JSON.parse(content.toString('utf8')) as Partial<QueueMessage>;
    if (value.schemaVersion !== 1 || value.type !== 'invoice.generate') return null;
    if (typeof value.jobId !== 'string' || !/^[0-9a-f-]{36}$/i.test(value.jobId)) return null;
    return value as QueueMessage;
  } catch {
    return null;
  }
}

async function claimJob(jobId: string, redelivered: boolean): Promise<ClaimedJob | null> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const selected = await client.query<JobRow>('SELECT id, type, payload, status, attempts, run_number, max_attempts FROM jobs WHERE id = $1 FOR UPDATE', [jobId]);
    const job = selected.rows[0];
    if (!job || terminalStatuses.includes(job.status) || (job.status === 'running' && !redelivered)) {
      await client.query('COMMIT');
      return null;
    }

    const attemptNumber = job.attempts + 1;
    await client.query(
      `UPDATE jobs SET status = 'running', attempts = $2, progress = 10,
       started_at = COALESCE(started_at, now()), updated_at = now() WHERE id = $1`,
      [job.id, attemptNumber]
    );
    const attempt = await client.query<{ id: number }>(
      `INSERT INTO job_attempts (job_id, run_number, attempt_number, outcome, worker_id)
       VALUES ($1, $2, $3, 'started', $4) RETURNING id`,
      [job.id, job.run_number, attemptNumber, workerId]
    );
    await client.query('COMMIT');
    return { job, attemptId: attempt.rows[0]!.id, attemptNumber, runNumber: job.run_number };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function generateInvoice(payload: InvoiceGeneratePayload, jobId: string): Promise<Record<string, unknown>> {
  if (!payload || typeof payload.customerId !== 'string' || typeof payload.period !== 'string' ||
      !Number.isInteger(payload.amountCents) || typeof payload.currency !== 'string') {
    throw new PermanentJobError('Invoice payload is invalid');
  }
  return {
    invoiceId: jobId,
    customerId: payload.customerId,
    period: payload.period,
    amountCents: payload.amountCents,
    currency: payload.currency,
    generatedAt: new Date().toISOString()
  };
}

async function completeJob(claim: ClaimedJob, result: Record<string, unknown>): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE jobs SET status = 'succeeded', progress = 100, result = $2::jsonb,
       last_error = NULL, finished_at = now(), updated_at = now() WHERE id = $1`,
      [claim.job.id, JSON.stringify(result)]
    );
    await client.query(
      `UPDATE job_attempts SET outcome = 'succeeded', finished_at = now() WHERE id = $1`,
      [claim.attemptId]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function failJob(claim: ClaimedJob, error: unknown): Promise<void> {
  const retryable = shouldRetryAttempt(claim.attemptNumber, claim.job.max_attempts, error instanceof PermanentJobError);
  const retryDelaySeconds = retryDelaySecondsForAttempt(claim.attemptNumber);
  const errorRecord = {
    message: error instanceof Error ? error.message : 'Job handler failed',
    retryable,
    ...(retryable ? { retryDelaySeconds } : {})
  };
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE jobs SET status = CASE WHEN $3 THEN 'retrying'::job_status ELSE 'failed'::job_status END,
       scheduled_at = CASE WHEN $3 THEN now() + ($4 * interval '1 second') ELSE NULL END,
       last_error = $2::jsonb, finished_at = CASE WHEN $3 THEN NULL ELSE now() END,
       updated_at = now() WHERE id = $1`,
      [claim.job.id, JSON.stringify(errorRecord), retryable, retryDelaySeconds]
    );
    await client.query(
      `UPDATE job_attempts SET outcome = CASE WHEN $3 THEN 'retry_scheduled' ELSE 'failed' END,
       error = $2::jsonb, finished_at = now() WHERE id = $1`,
      [claim.attemptId, JSON.stringify(errorRecord), retryable]
    );
    await client.query('COMMIT');
  } catch (dbError) {
    await client.query('ROLLBACK');
    throw dbError;
  } finally {
    client.release();
  }
}

class PermanentJobError extends Error {}

async function processMessage(message: QueueMessage, redelivered: boolean): Promise<void> {
  const claim = await claimJob(message.jobId, redelivered);
  if (!claim) return;
  let result: Record<string, unknown>;
  try {
    if (claim.job.type !== 'invoice.generate') throw new PermanentJobError(`No handler registered for job type: ${claim.job.type}`);
    if (shouldSimulateFailure(
      env.ENABLE_JOB_FAILURE_SIMULATION,
      claim.runNumber,
      claim.attemptNumber,
      claim.job.payload.testFailureCount ?? 0
    )) {
      throw new Error(`Development failure simulation on attempt ${claim.attemptNumber}`);
    }
    result = await generateInvoice(claim.job.payload, claim.job.id);
  } catch (error) {
    await failJob(claim, error);
    console.error(JSON.stringify({ level: 'error', message: 'Job handler failed', jobId: claim.job.id, error: String(error) }));
    return;
  }
  await completeJob(claim, result);
  console.info(JSON.stringify({ level: 'info', message: 'Job completed', jobId: claim.job.id, attempt: claim.attemptNumber }));
}

export async function startJobConsumer(): Promise<() => Promise<void>> {
  const connection = await amqp.connect(env.AMQP_URL);
  const channel = await connection.createConfirmChannel();
  await channel.assertQueue(QUEUE, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
  await channel.assertQueue(DEAD_LETTER_QUEUE, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
  await channel.prefetch(8);
  const consumer = await channel.consume(QUEUE, (message) => {
    if (!message) return;
    const parsed = parseQueueMessage(message.content);
    if (!parsed) {
      void new Promise<void>((resolve, reject) => {
        channel.sendToQueue(DEAD_LETTER_QUEUE, message.content, {
          persistent: true,
          contentType: message.properties.contentType ?? 'application/octet-stream',
          messageId: message.properties.messageId,
          headers: { ...message.properties.headers, 'x-dead-letter-reason': 'invalid_job_message' }
        }, (error) => error ? reject(error) : resolve());
      }).then(() => {
        console.error(JSON.stringify({ level: 'error', message: 'Moved invalid job message to dead-letter queue', messageId: message.properties.messageId }));
        channel.ack(message);
      }).catch((error) => {
        console.error(JSON.stringify({ level: 'error', message: 'Could not dead-letter invalid job message; requeueing', error: String(error) }));
        channel.nack(message, false, true);
      });
      return;
    }
    void processMessage(parsed, message.fields.redelivered)
      .then(() => channel.ack(message))
      .catch((error) => {
        console.error(JSON.stringify({ level: 'error', message: 'Job delivery could not be persisted; requeueing', jobId: parsed.jobId, error: String(error) }));
        channel.nack(message, false, true);
      });
  });

  return async () => {
    await channel.cancel(consumer.consumerTag);
    await channel.close();
    await connection.close();
    await closePool();
  };
}
