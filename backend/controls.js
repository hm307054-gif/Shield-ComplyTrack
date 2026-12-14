
function registerControls(app, pool, authenticate) {
  const managerRoles = [
    "admin",
    "compliance_officer",
  ];

  const allowedStatuses = [
    "pending",
    "in_review",
    "implemented",
  ];

  function fail(res, status, message) {
    return res.status(status).json({
      success: false,
      message,
    });
  }

  function canManage(req, res, next) {
    if (!managerRoles.includes(req.user.role)) {
      return fail(
        res,
        403,
        "You do not have permission to manage controls."
      );
    }

    next();
  }

  // Read controls and their framework mappings.
  async function readControls(db, user, id = null) {
    const manager =
   managerRoles.includes(user.role) ||
    user.role === "external_auditor";

    const result = await db.query(`
      SELECT
        c.id,
        c.name,
        c.description,
        c.status,
        c.owner_id,
        u.name AS owner,
        c.updated_at,

        ARRAY(
          SELECT f.name
          FROM control_frameworks cf
          JOIN frameworks f
            ON f.id = cf.framework_id
          WHERE cf.control_id = c.id
          ORDER BY f.name
        ) AS frameworks,

        ARRAY(
          SELECT cf.framework_id
          FROM control_frameworks cf
          WHERE cf.control_id = c.id
          ORDER BY cf.framework_id
        ) AS framework_ids

      FROM controls c

      LEFT JOIN users u
        ON c.owner_id = u.id

      WHERE (
        $1::boolean = TRUE
        OR c.owner_id = $2::integer
      )
      AND (
        $3::varchar IS NULL
        OR c.id = $3::varchar
      )

      ORDER BY c.id
    `, [manager, user.id, id]);

    return result.rows;
  }

  // Retrieve all frameworks.
  app.get(
    "/api/frameworks",
    authenticate,
    async (req, res, next) => {
      try {
        const result = await pool.query(`
          SELECT id, name, description
          FROM frameworks
          ORDER BY name
        `);

        res.json({
          success: true,
          frameworks: result.rows,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // Retrieve active control owners.
  app.get(
    "/api/control-owners",
    authenticate,
    canManage,
    async (req, res, next) => {
      try {
        const result = await pool.query(`
          SELECT id, name
          FROM users
          WHERE role = 'control_owner'
            AND is_active = TRUE
          ORDER BY name, id
        `);

        res.json({
          success: true,
          owners: result.rows,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // Retrieve controls.
  app.get(
    "/api/controls",
    authenticate,
    async (req, res, next) => {
      try {
        const controls = await readControls(
          pool,
          req.user
        );

        res.json({
          success: true,
          controls,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // Update status, owner, or framework mapping.
  app.patch(
    "/api/controls/:id",
    authenticate,
    canManage,
    async (req, res, next) => {
      const { id } = req.params;
      const body = req.body;

      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
      ) {
        return fail(res, 400, "Invalid request.");
      }

      const keys = Object.keys(body);

      if (
        keys.length !== 1 ||
        ![
          "status",
          "owner_id",
          "framework_ids",
        ].includes(keys[0])
      ) {
        return fail(
          res,
          400,
          "Update one control field at a time."
        );
      }

      const field = keys[0];
      const value = body[field];

      // Validate the status.
      if (
        field === "status" &&
        !allowedStatuses.includes(value)
      ) {
        return fail(res, 400, "Invalid status.");
      }

      // Validate the owner ID.
      if (
        field === "owner_id" &&
        value !== null &&
        (
          !Number.isInteger(value) ||
          value < 1 ||
          value > 2147483647
        )
      ) {
        return fail(res, 400, "Invalid owner ID.");
      }

      // Validate framework mappings.
      if (field === "framework_ids") {
        if (
          !Array.isArray(value) ||
          value.length === 0 ||
          value.length > 20 ||
          value.some(
            (item) =>
              typeof item !== "string" ||
              !item.length ||
              item.length > 30 ||
              item.includes("\0")
          ) ||
          new Set(value).size !== value.length
        ) {
          return fail(
            res,
            400,
            "Select at least one valid framework."
          );
        }
      }

      let client;

      try {
        client = await pool.connect();

        await client.query("BEGIN");

        // Lock this control while updating it.
        const existing = await client.query(`
          SELECT id
          FROM controls
          WHERE id = $1
          FOR UPDATE
        `, [id]);

        if (existing.rows.length === 0) {
          await client.query("ROLLBACK");

          return fail(
            res,
            404,
            "Control not found."
          );
        }

        // Change the control status.
        if (field === "status") {
          await client.query(`
            UPDATE controls
            SET status = $1
            WHERE id = $2
          `, [value, id]);
        }

        // Assign or remove a control owner.
        if (field === "owner_id") {
          if (value !== null) {
            const owner = await client.query(`
              SELECT id
              FROM users
              WHERE id = $1
                AND role = 'control_owner'
                AND is_active = TRUE
              FOR SHARE
            `, [value]);

            if (owner.rows.length === 0) {
              await client.query("ROLLBACK");

              return fail(
                res,
                400,
                "Select an active control owner."
              );
            }
          }

          await client.query(`
            UPDATE controls
            SET owner_id = $1
            WHERE id = $2
          `, [value, id]);
        }

        // Update the framework mappings.
        if (field === "framework_ids") {
          const selected = await client.query(`
            SELECT id
            FROM frameworks
            WHERE id = ANY($1::varchar[])
            FOR KEY SHARE
          `, [value]);

          if (selected.rows.length !== value.length) {
            await client.query("ROLLBACK");

            return fail(
              res,
              400,
              "One or more frameworks do not exist."
            );
          }

          await client.query(`
            DELETE FROM control_frameworks
            WHERE control_id = $1
          `, [id]);

          await client.query(`
            INSERT INTO control_frameworks
              (control_id, framework_id)

            SELECT $1::varchar, f.id
            FROM frameworks f
            WHERE f.id = ANY($2::varchar[])
          `, [id, value]);
        }

        await client.query(`
          UPDATE controls
          SET updated_at = NOW()
          WHERE id = $1
        `, [id]);

        const updated = await readControls(
          client,
          req.user,
          id
        );

        await client.query("COMMIT");

        res.json({
          success: true,
          message: "Control updated successfully.",
          control: updated[0],
        });

      } catch (error) {
        if (client) {
          await client.query("ROLLBACK").catch(() => {});
        }

        next(error);

      } finally {
        if (client) {
          client.release();
        }
      }
    }
  );
}

module.exports = registerControls;
