
const path = require("node:path");

require("dotenv").config({
  path: path.join(__dirname, ".env"),
});

const pool = require("./db");

async function setupControls() {
  let client;

  try {
    client = await pool.connect();

    await client.query("BEGIN");

    // Create the frameworks table.
    await client.query(`
      CREATE TABLE IF NOT EXISTS frameworks (
        id VARCHAR(30) PRIMARY KEY,
        name VARCHAR(100) NOT NULL UNIQUE,
        description TEXT
      )
    `);

    // Create the controls table.
    await client.query(`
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
      )
    `);

    // Create the framework mapping table.
    await client.query(`
      CREATE TABLE IF NOT EXISTS control_frameworks (
        control_id VARCHAR(30)
          REFERENCES controls(id) ON DELETE CASCADE,
        framework_id VARCHAR(30)
          REFERENCES frameworks(id) ON DELETE CASCADE,
        PRIMARY KEY (control_id, framework_id)
      )
    `);

    // Insert the starter frameworks.
    await client.query(`
      INSERT INTO frameworks (id, name, description)
      VALUES
        (
          'iso27001',
          'ISO 27001',
          'Information Security Management'
        ),
        (
          'gdpr',
          'GDPR',
          'Personal Data Protection and Privacy'
        ),
        (
          'soc2',
          'SOC 2',
          'Security and Trust Services'
        )
      ON CONFLICT (id) DO NOTHING
    `);

    // Insert illustrative starter controls.
    await client.query(`
      INSERT INTO controls (id, name, description)
      VALUES
        (
          'CTRL-001',
          'Information Security Policy',
          'Document and maintain security policies.'
        ),
        (
          'CTRL-002',
          'Access Control Management',
          'Restrict access based on user responsibilities.'
        ),
        (
          'CTRL-003',
          'Data Encryption',
          'Protect sensitive information using encryption.'
        ),
        (
          'CTRL-004',
          'Incident Response',
          'Maintain procedures for security incidents.'
        ),
        (
          'CTRL-005',
          'Audit Log Monitoring',
          'Record and review security-related activities.'
        ),
        (
          'CTRL-006',
          'Data Retention Policy',
          'Define appropriate retention and deletion practices.'
        )
      ON CONFLICT (id) DO NOTHING
    `);

    // Create illustrative framework mappings.
    await client.query(`
      INSERT INTO control_frameworks
        (control_id, framework_id)
      VALUES
        ('CTRL-001', 'iso27001'),
        ('CTRL-001', 'soc2'),

        ('CTRL-002', 'iso27001'),
        ('CTRL-002', 'gdpr'),
        ('CTRL-002', 'soc2'),

        ('CTRL-003', 'iso27001'),
        ('CTRL-003', 'gdpr'),
        ('CTRL-003', 'soc2'),

        ('CTRL-004', 'iso27001'),
        ('CTRL-004', 'gdpr'),
        ('CTRL-004', 'soc2'),

        ('CTRL-005', 'iso27001'),
        ('CTRL-005', 'soc2'),

        ('CTRL-006', 'gdpr'),
        ('CTRL-006', 'iso27001')

      ON CONFLICT DO NOTHING
    `);

    await client.query("COMMIT");

    console.log("Frameworks table is ready.");
    console.log("Controls table is ready.");
    console.log("Control mapping table is ready.");
    console.log("Starter compliance data inserted.");
    console.log("Compliance setup completed successfully!");

  } catch (error) {
    if (client) {
      await client.query("ROLLBACK");
    }

    console.error("Setup failed:", error.message);
    process.exitCode = 1;

  } finally {
    if (client) {
      client.release();
    }

    await pool.end();
  }
}

setupControls();
