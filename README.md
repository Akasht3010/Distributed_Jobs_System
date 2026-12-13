# Distributed Job Processing & Notification System

A TypeScript monorepo for submitting and processing background work. PostgreSQL owns job state and execution history, RabbitMQ carries persistent job messages, Redis is reserved for rate limiting and coordination, and the dashboard reads job state through the API.

## Current implementation

- `apps/api`: Fastify API with validated job creation, idempotency keys, cursor-paginated listing, job details, attempt history, and manual retry for failed jobs.
- `apps/worker`: RabbitMQ consumer with a registered `invoice.generate` handler, run-aware attempt history, retry scheduling with exponential backoff, an opt-in failure simulator for local development, and a durable broker dead-letter queue for malformed messages.
- `apps/web`: React dashboard to create invoice jobs and monitor progress, retry schedules, results, and attempt history across runs.
- `packages/database`: PostgreSQL pool and versioned SQL migrations. Compose runs the migration service before the API and worker.
- `packages/contracts`: shared job, payload, and queue-message types.
- `packages/config`: validated runtime environment configuration.
- `infra/docker`: Dockerfiles and Compose services for the API, worker, web, PostgreSQL, Redis, and RabbitMQ.

The invoice handler is an example workload: it creates and stores an invoice result record on the job; it does not yet generate a PDF or call an external billing system.

## Start locally

Prerequisites: Node.js 22+, pnpm 11.25.0, and Docker Desktop with its engine running. If pnpm is missing, install the pinned version with `npm install --global pnpm@11.25.0`.

```sh
cp .env.example .env
pnpm install
pnpm infra:up
```

`pnpm infra:up` builds the images and starts the stack. The dashboard is at http://localhost:5173, the API is at http://localhost:3000, and RabbitMQ management is at http://localhost:15672 (local credentials are in `.env.example`). `pnpm infra:ps` lists containers, `pnpm infra:logs` follows logs, and `pnpm infra:down` stops the stack while preserving database and broker volumes.

## Try a job

Use the dashboard form, or submit directly:

```sh
curl -X POST http://localhost:3000/jobs \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: invoice-demo-2026-01-customer-123' \
  -d '{"type":"invoice.generate","priority":"normal","maxAttempts":5,"payload":{"customerId":"customer_123","period":"2026-01","amountCents":12500,"currency":"USD"}}'
```

The response includes a job ID. Fetch `/jobs/<job-id>` for current status and result, or `/jobs/<job-id>/history` for attempts. The dashboard polls for updates automatically.

## Exercise retries and manual retry

The Docker Compose environment enables a development-only failure simulator. In the dashboard, set **Simulate transient failures** to `1` to see the first attempt fail, wait five seconds, and then succeed on the retry. Set it to the same value as **Max attempts** (for example, `2`) to exhaust retries and reach `Failed`; the **Retry failed job** button starts a new run, while preserving the earlier run's attempt history.

The API also accepts `testFailureCount` on `POST /jobs`, but only when `ENABLE_JOB_FAILURE_SIMULATION=true`. This flag defaults to `false` outside the local Compose configuration. `POST /jobs/<job-id>/retry` returns `202` for failed jobs, `404` for unknown IDs, and `409` if the job is not currently failed. Run `pnpm --filter @djs/worker test` for retry-policy unit checks.

## Reliability behavior in this milestone

Job creation and manual retries store the job state change and outbox event in one PostgreSQL transaction. The API publishes outbox events to a durable RabbitMQ quorum queue with publisher confirms. Consumers acknowledge only after job state and attempt history are persisted. Worker handler failures retry up to `maxAttempts` with exponential delays capped at 15 minutes; exhausted jobs appear in the dashboard dead-letter view and remain inspectable in PostgreSQL. An operator can retry a failed job as a new run or cancel a queued/retrying job. Malformed broker messages are routed to the durable `jobs.dead-letter.v1` quorum queue before acknowledgement. A manual retry begins a new run with a fresh attempt budget while keeping previous runs in history.

Scheduled jobs, authentication, tenant isolation, rate limiting, notifications, and production AWS infrastructure are still future work. The local credentials are for development only.
