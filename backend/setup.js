const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const dotenv = require("dotenv");
const bcrypt = require("bcryptjs");

const {
  emailOf,
  passwordOK,
  openPrompts,
} = require("./helpers");

async function setup() {
  const envPath = path.join(__dirname, ".env");

  if (!fs.existsSync(envPath)) {
    throw new Error(
      "Keep your working .env file inside backend."
    );
  }

  const text = fs.readFileSync(envPath, "utf8");

  if (!dotenv.parse(text).JWT_SECRET && !process.env.JWT_SECRET) {
    const key = crypto.randomBytes(32).toString("hex");

    fs.appendFileSync(
      envPath,
      `\nJWT_SECRET=${key}\n`
    );

    console.log("Private signing key added to .env.");
  }

  dotenv.config({
    path: envPath,
    quiet: true,
  });

  if (!/^[a-f0-9]{64}$/i.test(process.env.JWT_SECRET || "")) {
    throw new Error(
      "Existing JWT_SECRET must be a 64-character hexadecimal key."
    );
  }

  const pool = require("./db");
  let prompts;

  try {
    await pool.query(`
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
      )
    `);

    console.log("Users table is ready.");

    const existing = await pool.query(
      "SELECT id FROM users WHERE role = $1 LIMIT 1",
      ["admin"]
    );

    if (existing.rows.length) {
      console.log(
        "An administrator already exists. Its account and password were preserved."
      );
      return;
    }

    prompts = openPrompts();

    const name =
      (await prompts.ask("Name [Hamza Mustafa]: ")).trim() ||
      "Hamza Mustafa";

    const email = emailOf(
      (await prompts.ask("Email [hamza@shield.test]: ")) ||
      "hamza@shield.test"
    );

    if (
      name.length > 120 ||
      name.includes("\0") ||
      !email
    ) {
      throw new Error("Enter a valid name and email.");
    }

    console.log(
      "Choose at least 12 characters and at most 72 UTF-8 bytes."
    );

    let password = await prompts.ask(
      "New admin password (hidden): ",
      true
    );

    let confirmation = await prompts.ask(
      "Confirm password (hidden): ",
      true
    );

    if (!passwordOK(password, true)) {
      throw new Error(
        "Password must be 12 or more characters and at most 72 bytes."
      );
    }

    if (password !== confirmation) {
      throw new Error(
        "Passwords did not match. Run setup again."
      );
    }

    const hash = await bcrypt.hash(password, 12);

    password = "";
    confirmation = "";

    prompts.close();
    prompts = null;

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      await client.query(
        "LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE"
      );

      const check = await client.query(
        "SELECT id FROM users WHERE role = $1 LIMIT 1",
        ["admin"]
      );

      if (check.rows.length) {
        await client.query("COMMIT");

        console.log(
          "An administrator already exists. Existing accounts were preserved."
        );
        return;
      }

      await client.query(
        `INSERT INTO users (
          name,
          email,
          password_hash,
          role
        ) VALUES ($1, $2, $3, $4)`,
        [name, email, hash, "admin"]
      );

      await client.query("COMMIT");

      console.log(
        `Administrator created: ${name} (${email}).`
      );
    } catch (error) {
      await client.query("ROLLBACK");

      if (error.code === "23505") {
        throw new Error(
          "This email already exists. No account was overwritten or promoted."
        );
      }

      throw error;
    } finally {
      client.release();
    }
  } finally {
    if (prompts) {
      prompts.close();
    }

    await pool.end();
  }
}

setup().catch((error) => {
  console.error("Setup failed:", error.message);
  process.exitCode = 1;
});
