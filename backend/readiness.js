
const managerRoles = [
  "admin",
  "compliance_officer",
];

function canReadReadiness(user) {
  return (
    managerRoles.includes(user.role) ||
    user.role === "control_owner" ||
    user.role === "external_auditor"
  );
}

function percentage(completed, total) {
  return total
    ? Math.round((completed / total) * 100)
    : null;
}

// Assess every control.
function assessControl(control) {
  const gaps = [];

  if (control.status !== "implemented") {
    gaps.push("Control not implemented");
  }

  if (control.total_evidence === 0) {
    gaps.push("No evidence uploaded");
  } else if (control.approved_evidence === 0) {
    gaps.push("No approved evidence");
  }

  if (!control.owner_valid) {
    gaps.push("No active control owner");
  }

  return {
    ...control,
    gaps,
    ready: gaps.length === 0,
  };
}

// Calculate readiness statistics.
function summarize(controls) {
  const total = controls.length;

  const implemented = controls.filter(
    (control) => control.status === "implemented"
  ).length;

  const ready = controls.filter(
    (control) => control.ready
  ).length;

  const missingEvidence = controls.filter(
    (control) => control.total_evidence === 0
  ).length;

  const unapprovedEvidence = controls.filter(
    (control) =>
      control.total_evidence > 0 &&
      control.approved_evidence === 0
  ).length;

  const missingOwner = controls.filter(
    (control) => !control.owner_valid
  ).length;

  const sum = (field) =>
    controls.reduce(
      (total, control) => total + control[field],
      0
    );

  return {
    total,
    implemented,
    ready,
    openGaps: total - ready,

    missingEvidence,
    unapprovedEvidence,
    missingOwner,

    totalEvidence: sum("total_evidence"),
    pendingEvidence: sum("pending_evidence"),
    approvedEvidence: sum("approved_evidence"),
    rejectedEvidence: sum("rejected_evidence"),

    implementationPercent:
      percentage(implemented, total),

    readinessPercent:
      percentage(ready, total),
  };
}

// Shared readiness engine.
async function getReadiness(pool, user) {
  if (!canReadReadiness(user)) {
    throw new Error("Unauthorized readiness scope.");
  }

  const isManager =
  managerRoles.includes(user.role) ||
  user.role === "external_auditor";
  ;

  const client = await pool.connect();

  try {
    // Read a consistent database snapshot.
    await client.query(`
      BEGIN ISOLATION LEVEL REPEATABLE READ
      READ ONLY
    `);

    const result = await client.query(`
      SELECT
        c.id,
        c.name,
        c.description,
        c.status,
        c.owner_id,
        u.name AS owner,

        COALESCE(
          u.is_active AND
          u.role = 'control_owner',
          FALSE
        ) AS owner_valid,

        ARRAY(
          SELECT cf.framework_id
          FROM control_frameworks cf
          WHERE cf.control_id = c.id
          ORDER BY cf.framework_id
        ) AS framework_ids,

        ev.total_evidence,
        ev.approved_evidence,
        ev.pending_evidence,
        ev.rejected_evidence

      FROM controls c

      LEFT JOIN users u
        ON u.id = c.owner_id

      LEFT JOIN LATERAL (
        SELECT
          COUNT(*)::integer
            AS total_evidence,

          (
            COUNT(*) FILTER (
              WHERE e.status = 'approved'
            )
          )::integer AS approved_evidence,

          (
            COUNT(*) FILTER (
              WHERE e.status = 'pending'
            )
          )::integer AS pending_evidence,

          (
            COUNT(*) FILTER (
              WHERE e.status = 'rejected'
            )
          )::integer AS rejected_evidence

        FROM evidence e
        WHERE e.control_id = c.id

      ) ev ON TRUE

      WHERE $1::boolean
         OR c.owner_id = $2::integer

      ORDER BY c.id
    `, [
      isManager,
      user.id,
    ]);

    const controls = result.rows.map(
      assessControl
    );

    const frameworkResult = await client.query(`
      SELECT id, name, description
      FROM frameworks
      ORDER BY name
    `);

    const frameworks =
      frameworkResult.rows.map((framework) => {
        const mappedControls = controls.filter(
          (control) =>
            control.framework_ids.includes(
              framework.id
            )
        );

        return {
          ...framework,
          summary: summarize(mappedControls),
        };
      });

    const reportData = {
      success: true,

      scope: isManager
        ? "all_controls"
        : "assigned_controls",

      summary: summarize(controls),

      frameworks,
      controls,

      generatedAt: new Date().toISOString(),
    };

    await client.query("COMMIT");

    return reportData;

  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});

    throw error;

  } finally {
    client.release();
  }
}

// Existing dashboard API.
function registerReadiness(
  app,
  pool,
  authenticate
) {
  app.get(
    "/api/readiness",
    authenticate,

    async (req, res, next) => {
      if (!canReadReadiness(req.user)) {
        return res.status(403).json({
          success: false,
          message: "Access denied.",
        });
      }

      try {
        const data = await getReadiness(
          pool,
          req.user
        );

        res.json(data);

      } catch (error) {
        next(error);
      }
    }
  );
}

module.exports = registerReadiness;

module.exports.getReadiness = getReadiness;

module.exports.canReadReadiness =
  canReadReadiness;
