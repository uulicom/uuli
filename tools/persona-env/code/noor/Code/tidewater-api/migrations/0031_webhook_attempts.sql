-- Every POST of a webhook, for the dashboard's retry view.
CREATE TABLE webhook_attempts (
  id bigserial PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES webhook_jobs (id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES webhook_subscriptions (id),
  attempt smallint NOT NULL CHECK (attempt >= 0), -- 0 marks the row written when retries end
  status smallint,
  duration_ms integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX webhook_attempts_subscription_created ON webhook_attempts (subscription_id, created_at DESC);
CREATE INDEX webhook_attempts_job ON webhook_attempts (job_id);
