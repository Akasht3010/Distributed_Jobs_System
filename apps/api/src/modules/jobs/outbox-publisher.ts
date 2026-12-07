import amqp, { type ConfirmChannel } from 'amqplib';
import type { Pool, PoolClient } from 'pg';
import type { FastifyBaseLogger } from 'fastify';
import { env } from '@djs/config';
import type { JobPriority, QueueMessage } from '@djs/contracts';

const QUEUE = 'jobs.v1';
const PRIORITY_VALUE: Record<JobPriority, number> = { low: 0, normal: 3, high: 6, critical: 9 };
type OutboxRow = { id: string; payload: QueueMessage; priority: JobPriority };

function publishConfirmed(channel: ConfirmChannel, event: OutboxRow): Promise<void> {
  return new Promise((resolve, reject) => {
    channel.sendToQueue(QUEUE, Buffer.from(JSON.stringify(event.payload)), {
      persistent: true, contentType: 'application/json', messageId: event.id,
      type: 'job.enqueue', priority: PRIORITY_VALUE[event.priority]
    }, (error) => error ? reject(error) : resolve());
  });
}

export async function startOutboxPublisher(pool: Pool, logger: FastifyBaseLogger): Promise<() => Promise<void>> {
  const connection = await amqp.connect(env.AMQP_URL);
  const channel = await connection.createConfirmChannel();
  await channel.assertQueue(QUEUE, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
  let stopped = false;
  let active = false;

  const flush = async (): Promise<void> => {
    if (stopped || active) return;
    active = true;
    let client: PoolClient | undefined;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const dueRetries = await client.query<{ id: string; type: QueueMessage['type'] }>(
        `WITH due AS (
           SELECT id FROM jobs
           WHERE status = 'retrying' AND scheduled_at <= now()
           ORDER BY scheduled_at ASC LIMIT 25
           FOR UPDATE SKIP LOCKED
         )
         UPDATE jobs j SET status = 'queued', scheduled_at = NULL, updated_at = now()
         FROM due WHERE j.id = due.id
         RETURNING j.id, j.type`
      );
      for (const job of dueRetries.rows) {
        await client.query(
          `INSERT INTO outbox_events (aggregate_id, event_type, payload)
           VALUES ($1, 'job.enqueue', $2::jsonb)`,
          [job.id, JSON.stringify({ jobId: job.id, type: job.type, schemaVersion: 1 })]
        );
      }
      const pending = await client.query<OutboxRow>(
        `SELECT e.id, e.payload, j.priority
         FROM outbox_events e JOIN jobs j ON j.id = e.aggregate_id
         WHERE e.event_type = 'job.enqueue' AND e.published_at IS NULL
         ORDER BY e.created_at ASC
         LIMIT 25 FOR UPDATE OF e SKIP LOCKED`
      );
      for (const event of pending.rows) {
        await publishConfirmed(channel, event);
        await client.query('UPDATE outbox_events SET published_at = now() WHERE id = $1', [event.id]);
      }
      await client.query('COMMIT');
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => undefined);
      logger.error({ err: error }, 'Outbox publish cycle failed; pending events will be retried');
    } finally {
      client?.release();
      active = false;
    }
  };

  const timer = setInterval(() => { void flush(); }, 250);
  timer.unref();
  void flush();
  return async () => {
    stopped = true;
    clearInterval(timer);
    while (active) await new Promise((resolve) => setTimeout(resolve, 10));
    await channel.close();
    await connection.close();
  };
}
