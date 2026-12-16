CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL
    CHECK (
      char_length(btrim(name)) BETWEEN 1 AND 120
    ),
  email VARCHAR(254) NOT NULL UNIQUE
    CHECK (
      email = lower(btrim(email))
    ),
  password_hash TEXT NOT NULL,
  role VARCHAR(30) NOT NULL DEFAULT 'control_owner'
    CHECK (
      role IN (
        'admin',
        'compliance_officer',
        'control_owner',
        'external_auditor'
      )
    ),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS frameworks (
  id VARCHAR(30) PRIMARY KEY,
  name VARCHAR(100) NOT NULL UNIQUE,
  description TEXT
);

CREATE TABLE IF NOT EXISTS controls (
  id VARCHAR(30) PRIMARY KEY,
  name VARCHAR(200) NOT NULL,
  description TEXT,
  status VARCHAR(30) NOT NULL DEFAULT 'pending'
    CHECK (
      status IN (
        'pending',
        'in_review',
        'implemented'
      )
    ),
  owner_id INTEGER REFERENCES users(id)
    ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS control_frameworks (
  control_id VARCHAR(30)
    REFERENCES controls(id) ON DELETE CASCADE,
  framework_id VARCHAR(30)
    REFERENCES frameworks(id) ON DELETE CASCADE,
  PRIMARY KEY (control_id, framework_id)
);

CREATE TABLE IF NOT EXISTS evidence (
  id SERIAL PRIMARY KEY,
  control_id VARCHAR(30) NOT NULL
    REFERENCES controls(id) ON DELETE RESTRICT,
  uploaded_by INTEGER
    REFERENCES users(id) ON DELETE SET NULL,
  original_name VARCHAR(150) NOT NULL,
  mime_type VARCHAR(50) NOT NULL
    CHECK (
      mime_type IN (
        'application/pdf',
        'image/png',
        'image/jpeg'
      )
    ),
  file_size INTEGER NOT NULL
    CHECK (
      file_size BETWEEN 1 AND 5242880
    ),
  file_data BYTEA NOT NULL,
  sha256 CHAR(64) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (
      status IN (
        'pending',
        'approved',
        'rejected'
      )
    ),
  reviewed_by INTEGER
    REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (octet_length(file_data) = file_size)
);

CREATE INDEX IF NOT EXISTS evidence_control_idx
ON evidence(control_id);

ALTER TABLE users
DROP CONSTRAINT IF EXISTS users_role_check;

ALTER TABLE users
ADD CONSTRAINT users_role_check
CHECK (
  role IN (
    'admin',
    'compliance_officer',
    'control_owner',
    'external_auditor'
  )
);

ALTER TABLE users
ADD COLUMN IF NOT EXISTS auth_version
INTEGER NOT NULL DEFAULT 1
CHECK (auth_version > 0);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id INTEGER,
  actor_role VARCHAR(30),
  action VARCHAR(50) NOT NULL,
  target_type VARCHAR(30) NOT NULL,
  target_id VARCHAR(64),
  http_status INTEGER NOT NULL
    CHECK (http_status BETWEEN 100 AND 599),
  created_at TIMESTAMPTZ
    NOT NULL DEFAULT NOW()
);
