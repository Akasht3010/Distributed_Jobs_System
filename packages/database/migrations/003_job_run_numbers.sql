ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS run_number INTEGER NOT NULL DEFAULT 1 CHECK (run_number > 0);

ALTER TABLE job_attempts
  ADD COLUMN IF NOT EXISTS run_number INTEGER NOT NULL DEFAULT 1 CHECK (run_number > 0);
ALTER TABLE job_attempts DROP CONSTRAINT IF EXISTS job_attempts_job_id_attempt_number_key;
ALTER TABLE job_attempts ADD CONSTRAINT job_attempts_job_run_attempt_key UNIQUE (job_id, run_number, attempt_number);
