const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { rateLimit } = require("express-rate-limit");
const { emailOf, passwordOK } = require("./helpers");
const security = require("./security");

// ==========================================
// USER ROLES
// ==========================================

const roles = [
  "admin",
  "compliance_officer",
  "control_owner",
  "external_auditor",
];

const fields =
  "id, name, email, role, is_active, created_at, auth_version";

const tokenOptions = {
  issuer: "shield-complytrack",
  audience: "shield-complytrack-web",
};

// ==========================================
// HELPER FUNCTIONS
// ==========================================

function publicUser(user) {
  const {
    id,
    name,
    email,
    role,
    is_active,
    created_at,
  } = user;

  return {
    id,
    name,
    email,
    role,
    is_active,
    created_at,
  };
}

function fail(res, status, message) {
  return res.status(status).json({
    success: false,
    message,
  });
}

function databaseError(res, error) {
  console.error("Database error:", error.message);

  return fail(
    res,
    503,
    "Database unavailable. Please try again shortly."
  );
}

// ==========================================
// CREATE EXPRESS APPLICATION
// ==========================================

function createApp({
  pool,
  jwtSecret,
  loginLimit = 10,
}) {
  if (
    typeof jwtSecret !== "string" ||
    !/^[a-f0-9]{64}$/i.test(jwtSecret)
  ) {
    throw new Error(
      "JWT_SECRET is missing or invalid. Run node setup.js first."
    );
  }

  const app = express();

  const dummyHash = bcrypt.hash(
    "shield-complytrack-dummy-value",
    12
  );

  app.disable("x-powered-by");

  // Audit logging middleware.
  app.use(security.auditMiddleware(pool));

  // CORS configuration.
  app.use(
    cors({
      origin:
        process.env.CLIENT_ORIGIN ||
        "http://localhost:5173",
    })
  );

  // JSON request body limit.
  app.use(express.json({ limit: "16kb" }));

  // Prevent caching of API responses.
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  // ==========================================
  // AUTHENTICATION MIDDLEWARE
  // ==========================================

  async function authenticate(req, res, next) {
    const authorization =
      req.get("Authorization") || "";

    const match = authorization.match(
      /^Bearer ([^\s]+)$/i
    );

    if (!match) {
      return fail(
        res,
        401,
        "Authentication required. Please log in."
      );
    }

    let payload;

    // Verify the JWT token.
    try {
      payload = jwt.verify(
        match[1],
        jwtSecret,
        {
          ...tokenOptions,
          algorithms: ["HS256"],
        }
      );

    } catch (error) {
      return fail(
        res,
        401,
        "Invalid or expired session. Please log in again."
      );
    }

    const userId = Number(payload?.sub);

    // Validate token information.
    if (
      !/^[1-9]\d*$/.test(payload?.sub || "") ||
      !Number.isInteger(userId) ||
      userId > 2147483647 ||
      !Number.isInteger(payload?.ver) ||
      payload.ver < 1 ||
      !Number.isInteger(payload?.exp)
    ) {
      return fail(
        res,
        401,
        "Invalid session. Please log in again."
      );
    }

    try {
      const result = await pool.query(`
        SELECT ${fields}
        FROM users
        WHERE id = $1
      `, [userId]);

      const user = result.rows[0];

      // Verify that the account is active
      // and the session has not been invalidated.
      if (
        !user ||
        !user.is_active ||
        user.auth_version !== payload.ver
      ) {
        return fail(
          res,
          401,
          "Account unavailable or session invalidated. Please log in again."
        );
      }

      // Attach authenticated user information.
      req.user = publicUser(user);

    } catch (error) {
      return databaseError(res, error);
    }

    // Continue without sending another response.
    return next();
  }

  // ==========================================
  // ADMINISTRATOR PERMISSION CHECK
  // ==========================================

  function administratorOnly(req, res, next) {
    if (req.user.role !== "admin") {
      return fail(
        res,
        403,
        "You do not have permission to perform this action."
      );
    }

    next();
  }

  // ==========================================
  // API HEALTH CHECK
  // ==========================================

  app.get("/api/health", (req, res) => {
    res.json({
      success: true,
      message: "Shield ComplyTrack API is running!",
    });
  });

  // ==========================================
  // DATABASE HEALTH CHECK
  // ==========================================

  app.get("/api/db-health", async (req, res) => {
    try {
      await pool.query("SELECT 1");

      res.json({
        success: true,
        database: "connected",
      });

    } catch (error) {
      return databaseError(res, error);
    }
  });

  // ==========================================
  // LOGIN RATE LIMITING
  // ==========================================

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,

    limit: loginLimit,

    standardHeaders: true,

    legacyHeaders: false,

    skipSuccessfulRequests: true,

    message: {
      success: false,
      message:
        "Too many login attempts. Try again in 15 minutes.",
    },
  });

  // ==========================================
  // LOGIN ENDPOINT
  // ==========================================

  app.post(
    "/api/auth/login",
    loginLimiter,

    async (req, res, next) => {
      const rawEmail = req.body?.email;
      const password = req.body?.password;

      // Validate input types.
      if (
        typeof rawEmail !== "string" ||
        typeof password !== "string"
      ) {
        return fail(
          res,
          400,
          "Invalid email or password."
        );
      }

      const email = emailOf(rawEmail);

      // Validate email and password.
      if (!email || !passwordOK(password)) {
        return fail(
          res,
          400,
          "Invalid email or password."
        );
      }

      let user;

      // Retrieve the account from PostgreSQL.
      try {
        const result = await pool.query(`
          SELECT ${fields}, password_hash
          FROM users
          WHERE email = $1
          LIMIT 1
        `, [email]);

        user = result.rows[0];

      } catch (error) {
        return databaseError(res, error);
      }

      try {
        // Verify the password.
        const hash = user
          ? user.password_hash
          : await dummyHash;

        const validPassword = await bcrypt.compare(
          password,
          hash
        );

        // Reject invalid or inactive accounts.
        if (
          !user ||
          !validPassword ||
          !user.is_active
        ) {
          return fail(
            res,
            401,
            "Invalid email or password."
          );
        }

        // Generate the authentication token.
        const token = jwt.sign(
          {
            ver: user.auth_version,
          },

          jwtSecret,

          {
            ...tokenOptions,
            algorithm: "HS256",
            subject: String(user.id),
            expiresIn: "1h",
          }
        );

        // Identify the authenticated user
        // for the audit logging system.
        req.user = publicUser(user);

        // Send exactly one successful response.
        return res.json({
          success: true,
          token,
          user: publicUser(user),
        });

      } catch (error) {
        return next(error);
      }
    }
  );

  // ==========================================
  // GET CURRENT LOGGED-IN USER
  // ==========================================

  app.get(
    "/api/auth/me",
    authenticate,

    (req, res) => {
      res.json({
        success: true,
        user: req.user,
      });
    }
  );

  // ==========================================
  // GET ALL USERS - ADMIN ONLY
  // ==========================================

  app.get(
    "/api/users",
    authenticate,
    administratorOnly,

    async (req, res) => {
      try {
        const result = await pool.query(`
          SELECT ${fields}
          FROM users
          ORDER BY id ASC
          LIMIT 100
        `);

        res.json({
          success: true,
          users: result.rows.map(publicUser),
        });

      } catch (error) {
        return databaseError(res, error);
      }
    }
  );

  // ==========================================
  // CREATE USER - ADMIN ONLY
  // ==========================================

  app.post(
    "/api/users",
    authenticate,
    administratorOnly,

    async (req, res, next) => {
      const body = req.body || {};

      const name =
        typeof body.name === "string"
          ? body.name.trim()
          : "";

      const email = emailOf(body.email);

      // Validate user name and email.
      if (
        !name ||
        name.length > 120 ||
        name.includes("\0") ||
        !email
      ) {
        return fail(
          res,
          400,
          "Provide a name of up to 120 characters and a valid email."
        );
      }

      // Validate password.
      if (!passwordOK(body.password, true)) {
        return fail(
          res,
          400,
          "Use at least 12 characters and at most 72 UTF-8 bytes for the password."
        );
      }

      // Validate role.
      if (!roles.includes(body.role)) {
        return fail(
          res,
          400,
          "Role must be admin, compliance_officer, control_owner, or external_auditor."
        );
      }

      let hash;

      // Securely hash the password.
      try {
        hash = await bcrypt.hash(
          body.password,
          12
        );

      } catch (error) {
        return next(error);
      }

      // Store the account in PostgreSQL.
      try {
        const result = await pool.query(
          `
            INSERT INTO users (
              name,
              email,
              password_hash,
              role
            )

            VALUES ($1, $2, $3, $4)

            RETURNING ${fields}
          `,

          [
            name,
            email,
            hash,
            body.role,
          ]
        );

        res.status(201).json({
          success: true,
          user: publicUser(result.rows[0]),
        });

      } catch (error) {
        // PostgreSQL duplicate value error.
        if (error.code === "23505") {
          return fail(
            res,
            409,
            "An account with this email already exists."
          );
        }

        return databaseError(res, error);
      }
    }
  );

  // ==========================================
  // COMPLIANCE CONTROLS AND FRAMEWORKS
  // ==========================================

  require("./controls")(
    app,
    pool,
    authenticate
  );

  // ==========================================
  // EVIDENCE MANAGEMENT
  // ==========================================

  require("./evidence")(
    app,
    pool,
    authenticate
  );

  // ==========================================
  // LIVE DASHBOARD AND GAP ANALYSIS
  // ==========================================

  require("./readiness")(
    app,
    pool,
    authenticate
  );

  // ==========================================
  // PDF REPORT GENERATION
  // ==========================================

  require("./reports")(
    app,
    pool,
    authenticate
  );

  // ==========================================
  // USER MANAGEMENT AND AUDIT LOGGING
  // ==========================================

  security.registerSecurity(
    app,
    pool,
    authenticate,
    administratorOnly
  );

  // ==========================================
  // 404 ROUTE NOT FOUND
  // ==========================================

  app.use((req, res) => {
    return fail(
      res,
      404,
      "Route not found."
    );
  });

  // ==========================================
  // GLOBAL ERROR HANDLER
  // ==========================================

  app.use((error, req, res, next) => {
    if (res.headersSent) {
      return next(error);
    }

    if (error.type === "entity.parse.failed") {
      return fail(
        res,
        400,
        "Send a valid JSON request body."
      );
    }

    if (error.type === "entity.too.large") {
      return fail(
        res,
        413,
        "Request body is too large."
      );
    }

    console.error(
      "API error:",
      error.message
    );

    return fail(
      res,
      500,
      "An unexpected server error occurred."
    );
  });

  return app;
}

// ==========================================
// EXPORT APPLICATION
// ==========================================

module.exports = {
  createApp,
};

// ==========================================
// START BACKEND SERVER
// ==========================================

if (require.main === module) {
  const path = require("node:path");

  require("dotenv").config({
    path: path.join(__dirname, ".env"),
  });

  const pool = require("./db");

  const app = createApp({
    pool,
    jwtSecret: process.env.JWT_SECRET,
  });

  const port =
    Number(process.env.PORT) || 5000;

  const server = app.listen(
    port,

    "127.0.0.1",

    () => {
      console.log(
        `Shield ComplyTrack backend running on http://localhost:${port}`
      );
    }
  );

  server.on("error", (error) => {
    console.error(
      "Server could not start:",
      error.message
    );

    pool.end().finally(() => {
      process.exitCode = 1;
    });
  });
}