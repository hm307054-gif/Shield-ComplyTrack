const { Pool } = require("pg");

const requiredSettings = [
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
];

for (const setting of requiredSettings) {
  if (!process.env[setting]) {
    throw new Error(`Missing ${setting}. Check your backend/.env file.`);
  }
}

// pg reads the PG settings from process.env.
const pool = new Pool({
  connectionTimeoutMillis: 5000,
});

// Handle unexpected errors from idle database connections.
pool.on("error", (error) => {
  console.error("PostgreSQL connection error:", error.message);
});

module.exports = pool;