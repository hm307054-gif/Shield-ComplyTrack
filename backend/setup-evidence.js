
const path = require("node:path");

require("dotenv").config({
  path: path.join(__dirname, ".env"),
});

const pool = require("./db");

async function setupEvidence() {
  try {
    await pool.query(`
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
      )
    `);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS evidence_control_idx
      ON evidence(control_id)
    `);

    console.log("Evidence table is ready.");
    console.log("Evidence storage initialized.");
    console.log("Evidence setup completed successfully!");

  } catch (error) {
    console.error("Setup failed:", error.message);
    process.exitCode = 1;

  } finally {
    await pool.end();
  }
}

setupEvidence();
