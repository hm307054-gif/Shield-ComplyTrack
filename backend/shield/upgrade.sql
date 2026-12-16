-- Preserve legacy evidence in place. New files have only a private object key.
ALTER TABLE evidence ADD COLUMN IF NOT EXISTS object_key TEXT UNIQUE;
ALTER TABLE evidence ALTER COLUMN file_data DROP NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='evidence_one_source'
                 AND conrelid='evidence'::regclass) THEN
    ALTER TABLE evidence ADD CONSTRAINT evidence_one_source
      CHECK ((file_data IS NULL) <> (object_key IS NULL));
  END IF;
END $$;

ALTER TABLE controls
  ADD COLUMN IF NOT EXISTS task_note VARCHAR(500) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS due_date DATE,
  ADD COLUMN IF NOT EXISTS review_status TEXT CHECK (review_status IN ('accepted','changes_requested')),
  ADD COLUMN IF NOT EXISTS review_note VARCHAR(500),
  ADD COLUMN IF NOT EXISTS reviewer_id INTEGER REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

UPDATE controls SET due_date = CURRENT_DATE + 7 WHERE owner_id IS NOT NULL AND due_date IS NULL;

-- One snapshot per explicit assessment, distinct from the live dashboard.
CREATE TABLE IF NOT EXISTS assessments (
  id SERIAL PRIMARY KEY,
  framework_id VARCHAR(30) NOT NULL REFERENCES frameworks(id),
  manager_id INTEGER NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  snapshot JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS deadline_reminders (
  id SERIAL PRIMARY KEY,
  control_id VARCHAR(30) NOT NULL REFERENCES controls(id),
  owner_id INTEGER NOT NULL REFERENCES users(id),
  due_date DATE NOT NULL,
  sent_on DATE NOT NULL DEFAULT CURRENT_DATE,
  UNIQUE(control_id,owner_id,due_date,sent_on)
);

CREATE TABLE IF NOT EXISTS login_attempts (
  fingerprint TEXT PRIMARY KEY,
  tries INTEGER NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO frameworks(id,name,description) VALUES
  ('pcidss','PCI DSS','Payment card security and protection of cardholder data')
  ON CONFLICT DO NOTHING;

INSERT INTO controls(id,name,description) VALUES
  ('CTRL-007','Cardholder Data Scope','Identify payment flows and limit where cardholder information is stored.'),
  ('CTRL-008','Change Management','Record approvals, tests and rollback plans for software releases.'),
  ('CTRL-009','Supplier Risk Review','Evaluate external providers and track evidence of regular reviews.'),
  ('CTRL-010','Business Continuity','Document recovery responsibilities and exercise the continuity plan.')
  ON CONFLICT DO NOTHING;

INSERT INTO control_frameworks(control_id,framework_id) VALUES
  ('CTRL-001','pcidss'),('CTRL-002','pcidss'),('CTRL-003','pcidss'),
  ('CTRL-004','pcidss'),('CTRL-005','pcidss'),('CTRL-006','pcidss'),
  ('CTRL-007','pcidss'),('CTRL-008','pcidss'),('CTRL-008','iso27001'),
  ('CTRL-008','soc2'),('CTRL-009','iso27001'),('CTRL-009','soc2'),
  ('CTRL-010','iso27001'),('CTRL-010','soc2')
  ON CONFLICT DO NOTHING;
