export const JOB_STATUSES = ['queued', 'running', 'retrying', 'succeeded', 'failed', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const JOB_PRIORITIES = ['low', 'normal', 'high', 'critical'] as const;
export type JobPriority = (typeof JOB_PRIORITIES)[number];
export const JOB_TYPES = ['invoice.generate'] as const;
export type JobType = (typeof JOB_TYPES)[number];

export interface InvoiceGeneratePayload {
  customerId: string;
  period: string;
  amountCents: number;
  currency: string;
  testFailureCount?: number;
}

export interface CreateJobRequest {
  type: JobType;
  payload: InvoiceGeneratePayload;
  priority?: JobPriority;
  maxAttempts?: number;
  testFailureCount?: number;
  idempotencyKey?: string;
}

export interface JobRecord {
  id: string;
  type: JobType;
  payload: InvoiceGeneratePayload;
  status: JobStatus;
  priority: JobPriority;
  progress: number;
  attempts: number;
  runNumber: number;
  maxAttempts: number;
  result: Record<string, unknown> | null;
  lastError: Record<string, unknown> | null;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface JobAttemptRecord {
  id: number;
  jobId: string;
  runNumber: number;
  attemptNumber: number;
  outcome: 'started' | 'succeeded' | 'failed' | 'retry_scheduled';
  workerId: string | null;
  startedAt: string;
  finishedAt: string | null;
  error: Record<string, unknown> | null;
}

export interface QueueMessage {
  jobId: string;
  type: JobType;
  schemaVersion: 1;
}
