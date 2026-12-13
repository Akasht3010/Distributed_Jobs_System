import type { FastifyInstance } from 'fastify';
import { env } from '@djs/config';
import { JOB_PRIORITIES, JOB_STATUSES, type JobPriority, type JobRecord, type JobStatus } from '@djs/contracts';

type InvoicePayload = {
  customerId: string;
  period: string;
  amountCents: number;
  currency: string;
  testFailureCount?: number;
};

type CreateBody = {
  type: 'invoice.generate';
  payload: InvoicePayload;
  priority?: JobPriority;
  maxAttempts?: number;
  testFailureCount?: number;
  idempotencyKey?: string;
};

type JobRow = {
  id: string;
  type: 'invoice.generate';
  payload: InvoicePayload;
  status: JobStatus;
  priority: JobPriority;
  progress: number;
  attempts: number;
  run_number: number;
  max_attempts: number;
  result: Record<string, unknown> | null;
  last_error: Record<string, unknown> | null;
  scheduled_at: Date | null;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

type AttemptRow = {
  id: number | string;
  job_id: string;
  run_number: number;
  attempt_number: number;
  outcome: 'started' | 'succeeded' | 'failed' | 'retry_scheduled';
  worker_id: string | null;
  started_at: Date | string;
  finished_at: Date | string | null;
  error: Record<string, unknown> | null;
};

function serializeJob(row: JobRow): JobRecord {
  return {
    id: row.id,
    type: row.type,
    payload: row.payload,
    status: row.status,
    priority: row.priority,
    progress: row.progress,
    attempts: row.attempts,
    runNumber: row.run_number,
    maxAttempts: row.max_attempts,
    result: row.result,
    lastError: row.last_error,
    scheduledAt: row.scheduled_at?.toISOString() ?? null,
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

function encodeCursor(row: Pick<JobRow, 'created_at' | 'id'>): string {
  return Buffer.from(JSON.stringify({ createdAt: row.created_at.toISOString(), id: row.id })).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: string; id: string } | null {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { createdAt?: unknown; id?: unknown };
    if (typeof value.createdAt !== 'string' || typeof value.id !== 'string') return null;
    if (Number.isNaN(Date.parse(value.createdAt)) || !/^[0-9a-f-]{36}$/i.test(value.id)) return null;
    return { createdAt: value.createdAt, id: value.id };
  } catch {
    return null;
  }
}

export async function registerJobRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: CreateBody; Headers: { 'idempotency-key'?: string } }>('/jobs', {
    schema: {
      body: {
        type: 'object',
        required: ['type', 'payload'],
        additionalProperties: false,
        properties: {
          type: { type: 'string', enum: ['invoice.generate'] },
          priority: { type: 'string', enum: JOB_PRIORITIES },
          maxAttempts: { type: 'integer', minimum: 1, maximum: 10 },
          testFailureCount: { type: 'integer', minimum: 0, maximum: 10 },
          idempotencyKey: { type: 'string', minLength: 1, maxLength: 255 },
          payload: {
            type: 'object',
            required: ['customerId', 'period', 'amountCents', 'currency'],
            additionalProperties: false,
            properties: {
              customerId: { type: 'string', minLength: 1, maxLength: 200 },
              period: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' },
              amountCents: { type: 'integer', minimum: 0 },
              currency: { type: 'string', pattern: '^[A-Z]{3}$' }
            }
          }
        }
      },
      headers: {
        type: 'object',
        properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 255 } }
      }
    }
  }, async (request, reply) => {
    const idempotencyKey = request.headers['idempotency-key'] ?? request.body.idempotencyKey ?? null;
    const priority = request.body.priority ?? 'normal';
    const maxAttempts = request.body.maxAttempts ?? 5;
    if ((request.body.testFailureCount ?? 0) > 0 && !env.ENABLE_JOB_FAILURE_SIMULATION) {
      return reply.code(403).send({ error: 'Failure simulation is disabled on this environment' });
    }
    const payload = {
      ...request.body.payload,
      ...(request.body.testFailureCount ? { testFailureCount: request.body.testFailureCount } : {})
    };
    const client = await app.pg.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query<JobRow>(
        `INSERT INTO jobs (type, payload, priority, max_attempts, idempotency_key)
         VALUES ($1, $2::jsonb, $3, $4, $5)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING *`,
        [request.body.type, JSON.stringify(payload), priority, maxAttempts, idempotencyKey]
      );
      let row = inserted.rows[0];
      if (!row && idempotencyKey) {
        const existing = await client.query<JobRow>('SELECT * FROM jobs WHERE idempotency_key = $1', [idempotencyKey]);
        row = existing.rows[0];
      }
      if (!row) throw new Error('Could not create or retrieve the idempotent job');

      if (inserted.rowCount === 1) {
        await client.query(
          `INSERT INTO outbox_events (aggregate_id, event_type, payload)
           VALUES ($1, 'job.enqueue', $2::jsonb)`,
          [row.id, JSON.stringify({ jobId: row.id, type: row.type, schemaVersion: 1 })]
        );
      }
      await client.query('COMMIT');
      return reply.code(inserted.rowCount === 1 ? 202 : 200).send({ job: serializeJob(row) });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.post<{ Params: { jobId: string } }>('/jobs/:jobId/retry', {
    schema: { params: { type: 'object', required: ['jobId'], properties: { jobId: { type: 'string', format: 'uuid' } } } }
  }, async (request, reply) => {
    const client = await app.pg.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query<JobRow>('SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [request.params.jobId]);
      const job = selected.rows[0];
      if (!job) {
        await client.query('COMMIT');
        return reply.code(404).send({ error: 'Job not found' });
      }
      if (job.status !== 'failed') {
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'Only failed jobs can be retried' });
      }
      const updated = await client.query<JobRow>(
        `UPDATE jobs SET status = 'queued', run_number = run_number + 1, attempts = 0,
         progress = 0, scheduled_at = NULL, started_at = NULL, finished_at = NULL,
         result = NULL, last_error = NULL, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [job.id]
      );
      const retriedJob = updated.rows[0]!;
      await client.query(
        `INSERT INTO outbox_events (aggregate_id, event_type, payload)
         VALUES ($1, 'job.enqueue', $2::jsonb)`,
        [retriedJob.id, JSON.stringify({ jobId: retriedJob.id, type: retriedJob.type, schemaVersion: 1 })]
      );
      await client.query('COMMIT');
      return reply.code(202).send({ job: serializeJob(retriedJob) });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.post<{ Params: { jobId: string } }>('/jobs/:jobId/cancel', {
    schema: { params: { type: 'object', required: ['jobId'], properties: { jobId: { type: 'string', format: 'uuid' } } } }
  }, async (request, reply) => {
    const client = await app.pg.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query<JobRow>('SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [request.params.jobId]);
      const job = selected.rows[0];
      if (!job) {
        await client.query('COMMIT');
        return reply.code(404).send({ error: 'Job not found' });
      }
      if (job.status !== 'queued' && job.status !== 'retrying') {
        await client.query('COMMIT');
        return reply.code(409).send({ error: 'Only queued or retrying jobs can be cancelled' });
      }
      const cancelled = await client.query<JobRow>(
        `UPDATE jobs SET status = 'cancelled', scheduled_at = NULL, finished_at = now(), updated_at = now()
         WHERE id = $1 RETURNING *`, [job.id]
      );
      await client.query('COMMIT');
      return reply.code(200).send({ job: serializeJob(cancelled.rows[0]!) });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  app.get<{ Querystring: { status?: JobStatus; limit?: number; cursor?: string } }>('/jobs', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: JOB_STATUSES },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
          cursor: { type: 'string', minLength: 1, maxLength: 512 }
        }
      }
    }
  }, async (request, reply) => {
    const limit = request.query.limit ?? 25;
    const values: unknown[] = [];
    const predicates: string[] = [];
    if (request.query.status) {
      values.push(request.query.status);
      predicates.push(`status = $${values.length}`);
    }
    if (request.query.cursor) {
      const cursor = decodeCursor(request.query.cursor);
      if (!cursor) return reply.code(400).send({ error: 'Invalid cursor' });
      values.push(cursor.createdAt, cursor.id);
      predicates.push(`(created_at, id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`);
    }
    values.push(limit + 1);
    const where = predicates.length ? `WHERE ${predicates.join(' AND ')}` : '';
    const result = await app.pg.query<JobRow>(
      `SELECT * FROM jobs ${where} ORDER BY created_at DESC, id DESC LIMIT $${values.length}`,
      values
    );
    const hasMore = result.rows.length > limit;
    const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
    const last = rows.at(-1);
    return { items: rows.map(serializeJob), nextCursor: hasMore && last ? encodeCursor(last) : null };
  });

  app.get<{ Params: { jobId: string } }>('/jobs/:jobId', {
    schema: { params: { type: 'object', required: ['jobId'], properties: { jobId: { type: 'string', format: 'uuid' } } } }
  }, async (request, reply) => {
    const result = await app.pg.query<JobRow>('SELECT * FROM jobs WHERE id = $1', [request.params.jobId]);
    const row = result.rows[0];
    if (!row) return reply.code(404).send({ error: 'Job not found' });
    return { job: serializeJob(row) };
  });

  app.get<{ Params: { jobId: string } }>('/jobs/:jobId/history', {
    schema: { params: { type: 'object', required: ['jobId'], properties: { jobId: { type: 'string', format: 'uuid' } } } }
  }, async (request, reply) => {
    const exists = await app.pg.query('SELECT 1 FROM jobs WHERE id = $1', [request.params.jobId]);
    if (exists.rowCount === 0) return reply.code(404).send({ error: 'Job not found' });
    const attempts = await app.pg.query<AttemptRow>(
      `SELECT id, job_id, run_number, attempt_number, outcome, worker_id, started_at, finished_at, error
       FROM job_attempts WHERE job_id = $1 ORDER BY run_number ASC, attempt_number ASC`,
      [request.params.jobId]
    );
    return {
      items: attempts.rows.map((attempt) => ({
        id: Number(attempt.id), jobId: attempt.job_id, runNumber: attempt.run_number, attemptNumber: attempt.attempt_number,
        outcome: attempt.outcome, workerId: attempt.worker_id,
        startedAt: new Date(attempt.started_at).toISOString(),
        finishedAt: attempt.finished_at ? new Date(attempt.finished_at).toISOString() : null,
        error: attempt.error
      }))
    };
  });
}
