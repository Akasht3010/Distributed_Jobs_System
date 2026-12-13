# Architecture and delivery plan

## Runtime boundaries

- **API** authenticates callers (future), validates requests, applies tenant quotas (future), stores jobs, and serves job status/history.
- **Outbox publisher** publishes committed outbox records to durable RabbitMQ queues and marks them delivered.
- **Workers** claim and execute registered handlers with bounded concurrency, attempt history, retry policy, and graceful shutdown.
- **Scheduler** requeues due retries through the outbox. Scheduled job creation is future work.
- **Dashboard** is an operator client of the API; it polls status and history while server-sent updates are future work.

## Data and message flow

`Client → API → PostgreSQL transaction (job + outbox) → publisher confirm → RabbitMQ → worker → PostgreSQL (attempt/status/result)`

The outbox avoids losing a queued job when the database commit succeeds but broker publication fails. Publication can be repeated after a crash, so consumers check terminal state and handlers must remain idempotent.

## Implemented

- Job creation for `invoice.generate`, input validation, idempotency keys, priority and max-attempt settings.
- Cursor-paginated job listing, job details, and execution history API.
- Transactional outbox publisher with persistent messages and confirms.
- Worker consumer with durable job claiming, run-aware attempt records, progress/result updates, exponential retry scheduling, and terminal failure state.
- Atomic manual retry for failed jobs, tracked as a new run without deleting earlier attempt history.
- Dead-letter handling for malformed broker messages and a dashboard view for exhausted jobs; operators can redrive failed jobs or cancel queued/retrying jobs.
- Opt-in local failure simulation and unit checks for retry timing, exhaustion, and run scoping.
- Dashboard form and polling views for job status, retry schedule, results, run history, and manual retry.
- Versioned database migrations run before API and worker startup in Compose.

## Remaining milestones

1. Add scheduled job creation, tenant authentication/authorization, and rate limits.
2. Replace the example invoice result handler with real invoice generation and separate notification jobs.
3. Add API and broker integration tests, metrics/tracing, retention policies, CI release images, AWS infrastructure, backups, and runbooks.

## Important production decisions still open

- Tenant model and authorization boundary.
- Payload size limits and object-storage handling for large inputs.
- Per-job timeout, retryable error taxonomy, and result retention policy.
- Dead-letter retention and poison-message replay policy, queue sizing, and priority service guarantees.
- Database migration ownership, backups, and restore procedure.
