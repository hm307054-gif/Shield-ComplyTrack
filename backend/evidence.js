
const multer = require("multer");
const crypto = require("node:crypto");
const path = require("node:path");
const { rateLimit } = require("express-rate-limit");

const MAX_SIZE = 5 * 1024 * 1024;
const MAX_FILES_PER_CONTROL = 20;

const upload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: MAX_SIZE + 1,
    files: 1,
    fields: 0,
    parts: 2,
    fieldNameSize: 30,
  },
}).single("file");

const uploadLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,

  message: {
    success: false,
    message: "Too many uploads. Try again in one minute.",
  },
});

function fail(res, status, message) {
  return res.status(status).json({
    success: false,
    message,
  });
}

// Validate the file extension and its signature.
function validateFile(file) {
  if (
    !file ||
    !Buffer.isBuffer(file.buffer) ||
    file.size < 1 ||
    file.size > MAX_SIZE
  ) {
    return null;
  }

  const original = file.originalname
    .split(/[\\/]/)
    .pop();

  const extension =
    path.extname(original).toLowerCase();

  const buffer = file.buffer;

  let mimeType;

  if (
    extension === ".pdf" &&
    buffer.subarray(0, 5).toString("ascii") === "%PDF-"
  ) {
    mimeType = "application/pdf";

  } else if (
    extension === ".png" &&
    buffer.subarray(0, 8).equals(
      Buffer.from([
        0x89, 0x50, 0x4e, 0x47,
        0x0d, 0x0a, 0x1a, 0x0a,
      ])
    )
  ) {
    mimeType = "image/png";

  } else if (
    [".jpg", ".jpeg"].includes(extension) &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    mimeType = "image/jpeg";

  } else {
    return null;
  }

  const baseName = path
    .basename(original, path.extname(original))
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .trim()
    .slice(0, 100);

  return {
    name: (baseName || "evidence") + extension,
    mimeType,
    sha256: crypto
      .createHash("sha256")
      .update(buffer)
      .digest("hex"),
  };
}

// Validate numeric evidence IDs.
function validId(value) {
  return (
    /^[1-9]\d*$/.test(value) &&
    Number.isSafeInteger(Number(value)) &&
    Number(value) <= 2147483647
  );
}

function registerEvidence(app, pool, authenticate) {
  const managerRoles = [
    "admin",
    "compliance_officer",
  ];

  function isManager(user) {
    return managerRoles.includes(user.role);
  }
  function canReadAll(user) {
  return (
    isManager(user) ||
    user.role === "external_auditor"
  );
}
   function readerRole(req, res, next) {
  if (req.user.role === "external_auditor") {
    return next();
  }

  return allowedRole(req, res, next);
}

  function allowedRole(req, res, next) {
    if (
      !isManager(req.user) &&
      req.user.role !== "control_owner"
    ) {
      return fail(res, 403, "Access denied.");
    }

    next();
  }

  function managerOnly(req, res, next) {
    if (!isManager(req.user)) {
      return fail(
        res,
        403,
        "Only administrators and compliance officers can review evidence."
      );
    }

    next();
  }

  // Check control permissions before accepting a file.
  async function checkControl(req, res, next) {
    try {
      const result = await pool.query(`
        SELECT id
        FROM controls
        WHERE id = $1
          AND (
            $2::boolean
            OR owner_id = $3::integer
          )
      `, [
        req.params.controlId,
        isManager(req.user),
        req.user.id,
      ]);

      if (!result.rows.length) {
        return fail(
          res,
          404,
          "Control not found or unavailable."
        );
      }

      next();

    } catch (error) {
      next(error);
    }
  }

  // Handle upload errors.
  function receiveFile(req, res, next) {
    if (!req.is("multipart/form-data")) {
      return fail(
        res,
        415,
        "Send a multipart file upload."
      );
    }

    upload(req, res, (error) => {
      if (error?.code === "LIMIT_FILE_SIZE") {
        return fail(
          res,
          413,
          "File must not exceed 5 MB."
        );
      }

      if (error) {
        return fail(
          res,
          400,
          "Invalid upload. Select one file only."
        );
      }

      next();
    });
  }

  // GET: List authorized evidence records.
  app.get(
    "/api/evidence",
    authenticate,
    readerRole,

    async (req, res, next) => {
      try {
        const result = await pool.query(`
          SELECT
            e.id,
            e.control_id,
            c.name AS control_name,
            e.original_name,
            e.mime_type,
            e.file_size,
            e.sha256,
            e.status,
            e.uploaded_by,
            uploader.name AS uploader,
            reviewer.name AS reviewer,
            e.reviewed_at,
            e.uploaded_at

          FROM evidence e

          JOIN controls c
            ON c.id = e.control_id

          LEFT JOIN users uploader
            ON uploader.id = e.uploaded_by

          LEFT JOIN users reviewer
            ON reviewer.id = e.reviewed_by

          WHERE $1::boolean
             OR c.owner_id = $2::integer

          ORDER BY e.uploaded_at DESC, e.id DESC
        `, [
          isManager(req.user),
          req.user.id,
        ]);

        res.json({
          success: true,
          evidence: result.rows,
        });

      } catch (error) {
        next(error);
      }
    }
  );

  // POST: Upload evidence against a control.
  app.post(
    "/api/controls/:controlId/evidence",
    authenticate,
    allowedRole,
    uploadLimiter,
    checkControl,
    receiveFile,

    async (req, res, next) => {
      if (req.file?.size > MAX_SIZE) {
        return fail(
          res,
          413,
          "File must not exceed 5 MB."
        );
      }

      const validated = validateFile(req.file);

      if (!validated) {
        return fail(
          res,
          400,
          "Select a valid PDF, PNG or JPEG file."
        );
      }

      let client;

      try {
        client = await pool.connect();
        await client.query("BEGIN");

        // Check permissions again and lock the control.
        const control = await client.query(`
          SELECT id
          FROM controls
          WHERE id = $1
            AND (
              $2::boolean
              OR owner_id = $3::integer
            )
          FOR UPDATE
        `, [
          req.params.controlId,
          isManager(req.user),
          req.user.id,
        ]);

        if (!control.rows.length) {
          await client.query("ROLLBACK");

          return fail(
            res,
            404,
            "Control not found or unavailable."
          );
        }

        const count = await client.query(`
          SELECT COUNT(*)::integer AS total
          FROM evidence
          WHERE control_id = $1
        `, [req.params.controlId]);

        if (
          count.rows[0].total >= MAX_FILES_PER_CONTROL
        ) {
          await client.query("ROLLBACK");

          return fail(
            res,
            409,
            "This control already has 20 evidence files."
          );
        }

        const result = await client.query(`
          INSERT INTO evidence (
            control_id,
            uploaded_by,
            original_name,
            mime_type,
            file_size,
            file_data,
            sha256
          )

          VALUES ($1, $2, $3, $4, $5, $6, $7)

          RETURNING id, original_name, status
        `, [
          req.params.controlId,
          req.user.id,
          validated.name,
          validated.mimeType,
          req.file.size,
          req.file.buffer,
          validated.sha256,
        ]);

        await client.query("COMMIT");

        res.status(201).json({
          success: true,
          message: "Evidence uploaded successfully.",
          evidence: result.rows[0],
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

  // GET: Download one authorized evidence file.
  app.get(
    "/api/evidence/:id/download",
    authenticate,
    readerRole,

    async (req, res, next) => {
      if (!validId(req.params.id)) {
        return fail(res, 400, "Invalid evidence ID.");
      }

      try {
        const result = await pool.query(`
          SELECT
            e.original_name,
            e.file_data,
            e.sha256

          FROM evidence e

          JOIN controls c
            ON c.id = e.control_id

          WHERE e.id = $1
            AND (
              $2::boolean
              OR c.owner_id = $3::integer
            )
        `, [
          req.params.id,
          canReadAll(req.user),
          req.user.id,
        ]);

        const file = result.rows[0];

        if (!file) {
          return fail(
            res,
            404,
            "Evidence not found or unavailable."
          );
        }

        // Verify the stored file against its saved hash.
        const actualHash = crypto
          .createHash("sha256")
          .update(file.file_data)
          .digest("hex");

        if (actualHash !== file.sha256) {
          return fail(
            res,
            409,
            "Evidence integrity check failed."
          );
        }

        res.set("X-Content-Type-Options", "nosniff");
        res.set("Cache-Control", "no-store");

        // Download as an attachment, not an inline page.
        res.attachment(file.original_name);
        res.type("application/octet-stream");
        res.send(file.file_data);

      } catch (error) {
        next(error);
      }
    }
  );

  // PATCH: Approve or reject pending evidence.
  app.patch(
    "/api/evidence/:id/review",
    authenticate,
    managerOnly,

    async (req, res, next) => {
      if (!validId(req.params.id)) {
        return fail(res, 400, "Invalid evidence ID.");
      }

      const status = req.body?.status;

      if (!["approved", "rejected"].includes(status)) {
        return fail(res, 400, "Invalid review status.");
      }

      try {
        const result = await pool.query(`
          UPDATE evidence

          SET status = $1,
              reviewed_by = $2,
              reviewed_at = NOW()

          WHERE id = $3
            AND status = 'pending'

          RETURNING id, status, reviewed_at
        `, [
          status,
          req.user.id,
          req.params.id,
        ]);

        if (!result.rows.length) {
          return fail(
            res,
            409,
            "Evidence not found or already reviewed."
          );
        }

        res.json({
          success: true,
          message: "Evidence reviewed successfully.",
          evidence: result.rows[0],
        });

      } catch (error) {
        next(error);
      }
    }
  );

  // DELETE: Remove evidence with permission checks.
  app.delete(
    "/api/evidence/:id",
    authenticate,
    allowedRole,

    async (req, res, next) => {
      if (!validId(req.params.id)) {
        return fail(res, 400, "Invalid evidence ID.");
      }

      try {
        const result = await pool.query(`
          DELETE FROM evidence e
          USING controls c

          WHERE e.control_id = c.id
            AND e.id = $1

            AND (
              $2::boolean
              OR (
                c.owner_id = $3::integer
                AND e.uploaded_by = $3::integer
                AND e.status = 'pending'
              )
            )

          RETURNING e.id
        `, [
          req.params.id,
          canReadAll(req.user),
          req.user.id,
        ]);

        if (!result.rows.length) {
          return fail(
            res,
            404,
            "Evidence not found or deletion not permitted."
          );
        }

        res.json({
          success: true,
          message: "Evidence deleted successfully.",
        });

      } catch (error) {
        next(error);
      }
    }
  );
}

module.exports = registerEvidence;
