# Distributed Job Processing & Notification System

A TypeScript monorepo for submitting and processing background work. PostgreSQL owns job state and execution history, RabbitMQ carries persistent job messages, Redis is reserved for rate limiting and coordination, and the dashboard reads job state through the API.

## Current implementation

- `apps/api`: Fastify API with validated job creation, idempotency keys, cursor-paginated listing, job details, and attempt history.
- `apps/worker`: RabbitMQ consumer with a registered `invoice.generate` handler, database-backed attempts, and retry scheduling with exponential backoff.
- `apps/web`: React dashboard to create invoice jobs and monitor their progress, result, and attempt history.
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

## Reliability behavior in this milestone

Job creation stores the job and its outbox event in one PostgreSQL transaction. The API publishes outbox events to a durable RabbitMQ quorum queue with publisher confirms. Consumers acknowledge only after job state and attempt history are persisted. Worker handler failures retry up to `maxAttempts` with exponential delays capped at 15 minutes; exhausted jobs become `failed` and remain inspectable in PostgreSQL.

Dead-letter redrive, scheduled jobs, authentication, tenant isolation, rate limiting, notifications, and production AWS infrastructure are still future work. The local credentials are for development only.
