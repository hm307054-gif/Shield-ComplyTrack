
const path = require("node:path");

require("dotenv").config({
  path: path.join(__dirname, ".env"),
});

const pool = require("./db");

async function setupFinal() {
  let client;

  try {
    client = await pool.connect();

    await client.query("BEGIN");

    // Extend the existing role constraint.
    await client.query(`
      ALTER TABLE users
      DROP CONSTRAINT IF EXISTS users_role_check
    `);

    await client.query(`
      ALTER TABLE users
      ADD CONSTRAINT users_role_check
      CHECK (
        role IN (
          'admin',
          'compliance_officer',
          'control_owner',
          'external_auditor'
        )
      )
    `);

    // Used to invalidate old login tokens.
    await client.query(`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS auth_version
      INTEGER NOT NULL DEFAULT 1
      CHECK (auth_version > 0)
    `);

    // Create the security activity register.
    await client.query(`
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
      )
    `);

    await client.query("COMMIT");

    console.log("External auditor role added.");
    console.log("Session invalidation field added.");
    console.log("Audit logs table created.");
    console.log("Final database setup completed!");

  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("Setup failed:", error.message);
    process.exitCode = 1;

  } finally {
    if (client) client.release();

    await pool.end();
  }
}

setupFinal();
