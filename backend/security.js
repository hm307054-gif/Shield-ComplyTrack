
// Identify security-relevant API operations.
function describeRequest(req, route) {
  const method = req.method;

  if (
    method === "POST" &&
    route === "/api/auth/login"
  ) {
    return ["LOGIN", "authentication", null];
  }
  if (
  method === "POST" &&
  route === "/api/auth/logout"
) {
  return ["LOGOUT", "authentication", null];
}

  if (
    method === "POST" &&
    route === "/api/users"
  ) {
    return ["USER_CREATE", "users", null];
  }

  if (
    method === "GET" &&
    route === "/api/users"
  ) {
    return ["USER_LIST", "users", null];
  }

  let match = route.match(
    /^\/api\/users\/(\d{1,10})\/active$/
  );

  if (method === "PATCH" && match) {
    const action =
      req.body?.is_active === true
        ? "USER_ACTIVATE"
        : req.body?.is_active === false
          ? "USER_DEACTIVATE"
          : "USER_STATUS_UPDATE";

    return [action, "user", match[1]];
  }

  match = route.match(
    /^\/api\/controls\/([A-Za-z0-9_-]{1,30})$/
  );

  if (method === "PATCH" && match) {
    let action = "CONTROL_UPDATE";

    if (
      Object.hasOwn(req.body || {}, "status")
    ) {
      action = "CONTROL_STATUS_UPDATE";

    } else if (
      Object.hasOwn(req.body || {}, "owner_id")
    ) {
      action = "CONTROL_OWNER_UPDATE";

    } else if (
      Object.hasOwn(req.body || {}, "framework_ids")
    ) {
      action = "CONTROL_MAPPING_UPDATE";
    }

    return [action, "control", match[1]];
  }

  match = route.match(
    /^\/api\/controls\/([A-Za-z0-9_-]{1,30})\/evidence$/
  );

  if (method === "POST" && match) {
    return [
      "EVIDENCE_UPLOAD",
      "control",
      match[1],
    ];
  }

  match = route.match(
    /^\/api\/evidence\/(\d{1,10})\/download$/
  );

  if (method === "GET" && match) {
    return [
      "EVIDENCE_DOWNLOAD",
      "evidence",
      match[1],
    ];
  }

  match = route.match(
    /^\/api\/evidence\/(\d{1,10})\/review$/
  );

  if (method === "PATCH" && match) {
    const action =
      req.body?.status === "approved"
        ? "EVIDENCE_APPROVE"
        : req.body?.status === "rejected"
          ? "EVIDENCE_REJECT"
          : "EVIDENCE_REVIEW";

    return [action, "evidence", match[1]];
  }

  match = route.match(
    /^\/api\/evidence\/(\d{1,10})$/
  );

  if (method === "DELETE" && match) {
    return [
      "EVIDENCE_DELETE",
      "evidence",
      match[1],
    ];
  }

  if (
    method === "GET" &&
    req.route?.path === "/api/reports/readiness.pdf"
  ) {
    const allowed = [
      "all",
      "iso27001",
      "gdpr",
      "soc2",
    ];

    const framework =
      req.query.framework ?? "all";

    return [
      "REPORT_DOWNLOAD",
      "framework",
      allowed.includes(framework)
        ? framework
        : null,
    ];
  }

  return null;
}

// Record API outcomes without storing secrets.
function auditMiddleware(pool) {
  return (req, res, next) => {
    const route = req.path;

    res.once("finish", () => {
      let event = describeRequest(req, route);

      // Record other authentication and permission
      // failures on API routes.
      if (
        !event &&
        route.startsWith("/api/") &&
        [401, 403].includes(res.statusCode)
      ) {
        event = [
          "ACCESS_DENIED",
          "api",
          null,
        ];
      }

      if (!event) return;

      const [action, targetType, targetId] = event;

      pool.query(`
        INSERT INTO audit_logs (
          actor_id,
          actor_role,
          action,
          target_type,
          target_id,
          http_status
        )
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [
        req.user?.id ?? null,
        req.user?.role ?? null,
        action,
        targetType,
        targetId,
        res.statusCode,
      ]).catch((error) => {
        console.error(
          "Audit log write failed:",
          error.code || "unknown error"
        );
      });
    });

    next();
  };
}

function fail(res, status, message) {
  return res.status(status).json({
    success: false,
    message,
  });
}

function registerSecurity(
  app,
  pool,
  authenticate,
  administratorOnly
) {
  // Sign out and invalidate existing account tokens.
app.post(
  "/api/auth/logout",
  authenticate,

  async (req, res, next) => {
    try {
      await pool.query(`
        UPDATE users
        SET auth_version = auth_version + 1
        WHERE id = $1
      `, [req.user.id]);

      res.json({
        success: true,
        message: "Signed out successfully.",
      });

    } catch (error) {
      next(error);
    }
  }
);
  // Activate or deactivate a non-admin account.
  app.patch(
    "/api/users/:id/active",
    authenticate,
    administratorOnly,

    async (req, res, next) => {
      const id = Number(req.params.id);
      const active = req.body?.is_active;

      if (
        !/^[1-9]\d*$/.test(req.params.id) ||
        !Number.isInteger(id) ||
        id > 2147483647 ||
        typeof active !== "boolean"
      ) {
        return fail(
          res,
          400,
          "Invalid user or account status."
        );
      }

      try {
        const result = await pool.query(`
          UPDATE users

          SET is_active = $1,

              auth_version = auth_version +
                CASE
                  WHEN is_active IS DISTINCT FROM $1
                  THEN 1
                  ELSE 0
                END

          WHERE id = $2
            AND role <> 'admin'

          RETURNING
            id,
            name,
            email,
            role,
            is_active,
            created_at
        `, [active, id]);

        if (!result.rows.length) {
          return fail(
            res,
            404,
            "User not found or administrator accounts cannot be changed."
          );
        }

        res.json({
          success: true,

          message: active
            ? "User account activated."
            : "User account deactivated.",

          user: result.rows[0],
        });

      } catch (error) {
        next(error);
      }
    }
  );

  // Retrieve the 200 most recent audit records.
  app.get(
    "/api/audit-logs",
    authenticate,
    administratorOnly,

    async (req, res, next) => {
      try {
        const result = await pool.query(`
          SELECT
            id,
            actor_id,
            actor_role,
            action,
            target_type,
            target_id,
            http_status,
            created_at

          FROM audit_logs

          ORDER BY id DESC

          LIMIT 200
        `);

        res.json({
          success: true,
          logs: result.rows,
        });

      } catch (error) {
        next(error);
      }
    }
  );
}

module.exports = {
  auditMiddleware,
  registerSecurity,
};
