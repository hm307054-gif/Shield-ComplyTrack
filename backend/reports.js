
const { PDFDocument } = require("pdfkit");

const { rateLimit } = require("express-rate-limit");

const {
  getReadiness,
  canReadReadiness,
} = require("./readiness");

const colors = {
  navy: "#111D32",
  blue: "#2866D5",
  dark: "#17243A",
  muted: "#64748B",
  light: "#F1F5FB",
  border: "#DBE3ED",
  green: "#167343",
  orange: "#A66C20",
  white: "#FFFFFF",
};

const statusLabels = {
  pending: "Pending",
  in_review: "In Review",
  implemented: "Implemented",
};

const reportLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 15,
  standardHeaders: true,
  legacyHeaders: false,

  message: {
    success: false,
    message: "Too many report requests. Try again shortly.",
  },
});

function formatPercent(value) {
  return value === null
    ? "N/A"
    : `${value}%`;
}

// Prepare text for the built-in PDF font.
function clean(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[^\x20-\x7E]/g, "?")
    .trim();
}

// Generate a PDF in memory.
function generatePDF(data, user, frameworkId) {
  return new Promise((resolve, reject) => {
    const selectedFramework =
      data.frameworks.find(
        (framework) =>
          framework.id === frameworkId
      );

    const title = selectedFramework
      ? selectedFramework.name
      : "All Frameworks";

    const summary = selectedFramework
      ? selectedFramework.summary
      : data.summary;

    const controls = selectedFramework
      ? data.controls.filter(
          (control) =>
            control.framework_ids.includes(
              frameworkId
            )
        )
      : data.controls;

    const frameworks = selectedFramework
      ? [selectedFramework]
      : data.frameworks;

    const scopeText =
      data.scope === "assigned_controls"
        ? "Assigned controls only"
        : "Organization-wide controls";

    const doc = new PDFDocument({
      size: "A4",
      margin: 48,
      bufferPages: true,

      info: {
        Title: `Shield ComplyTrack - ${clean(title)} Readiness Report`,
        Author: "Shield ComplyTrack",
        Subject: "Internal Compliance Readiness Assessment",
      },
    });

    const chunks = [];

    doc.on("data", (chunk) => chunks.push(chunk));

    doc.on("end", () =>
      resolve(Buffer.concat(chunks))
    );

    doc.on("error", reject);

    try {
      const M = 48;

      const W =
        doc.page.width - M * 2;

      function font(
        bold = false,
        size = 10,
        color = colors.dark
      ) {
        doc
          .font(bold ? "Helvetica-Bold" : "Helvetica")
          .fontSize(size)
          .fillColor(color);
      }

      function line(
        text,
        size = 10,
        bold = false,
        color = colors.dark
      ) {
        font(bold, size, color);

        doc.text(clean(text), M, doc.y, {
          width: W,
          lineGap: 2,
        });
      }

      function space(amount = 8) {
        doc.y += amount;
      }

      function newPage() {
        doc.addPage();

        font(true, 10, colors.blue);

        doc.text(
          "SHIELD COMPLYTRACK  /  READINESS REPORT",
          M,
          35
        );

        doc
          .moveTo(M, 53)
          .lineTo(M + W, 53)
          .strokeColor(colors.border)
          .stroke();

        doc.y = 70;
      }

      function ensureSpace(height) {
        const bottom =
          doc.page.height -
          doc.page.margins.bottom;

        if (doc.y + height > bottom) {
          newPage();
        }
      }

      function section(text) {
        ensureSpace(65);

        space(12);

        line(text, 14, true, colors.navy);

        space(7);
      }

      // Draw a dashboard statistic.
      function metricCard(
        label,
        value,
        x,
        y,
        width
      ) {
        doc
          .roundedRect(x, y, width, 58, 7)
          .fill(colors.light);

        font(false, 10, colors.muted);

        doc.text(
          clean(label),
          x + 12,
          y + 10,
          {
            width: width - 24,
          }
        );

        font(true, 22, colors.navy);

        doc.text(
          clean(value),
          x + 12,
          y + 25,
          {
            width: width - 24,
          }
        );
      }

      // Main report header.
      doc
        .rect(0, 0, doc.page.width, 108)
        .fill(colors.navy);

      font(true, 11, "#91B8FF");

      doc.text(
        "SHIELD COMPLYTRACK",
        M,
        24
      );

      font(true, 24, colors.white);

      doc.text(
        "Compliance Readiness Report",
        M,
        45,
        { width: W }
      );

      font(false, 10, "#CFDDF6");

      doc.text(
        "INTERNAL ASSESSMENT | DEMONSTRATION",
        M,
        82
      );

      doc.y = 127;

      line(`Framework: ${title}`, 11, true);

      line(`Prepared by: ${user.name}`);

      line(`Scope: ${scopeText}`);

      line(`Generated at: ${data.generatedAt} (UTC)`);

      // Executive summary.
      section("01 / Executive Summary");

      const cardWidth = (W - 12) / 2;

      const cardY = doc.y;

      metricCard(
        "Total Controls",
        summary.total,
        M,
        cardY,
        cardWidth
      );

      metricCard(
        "Implementation",
        formatPercent(
          summary.implementationPercent
        ),
        M + cardWidth + 12,
        cardY,
        cardWidth
      );

      metricCard(
        "Overall Readiness",
        formatPercent(
          summary.readinessPercent
        ),
        M,
        cardY + 70,
        cardWidth
      );

      metricCard(
        "Controls with Open Gaps",
        summary.openGaps,
        M + cardWidth + 12,
        cardY + 70,
        cardWidth
      );

      doc.y = cardY + 140;

      line(
        `${summary.implemented} implemented; ` +
        `${summary.ready} ready; ` +
        `${summary.openGaps} with gaps.`
      );

      // Individual framework statistics.
      section("02 / Framework Readiness");

      for (const framework of frameworks) {
        ensureSpace(60);

        const stats = framework.summary;

        line(
          framework.name,
          11,
          true,
          colors.navy
        );

        line(
          `Implementation: ${formatPercent(
            stats.implementationPercent
          )}  |  Readiness: ${formatPercent(
            stats.readinessPercent
          )}  |  ${stats.ready}/${stats.total} ready`,
          10,
          false,
          colors.muted
        );

        const barY = doc.y + 4;

        doc
          .roundedRect(M, barY, W, 6, 3)
          .fill("#E2E8F0");

        if (stats.readinessPercent > 0) {
          doc
            .rect(
              M,
              barY,
              W * stats.readinessPercent / 100,
              6
            )
            .fill(colors.blue);
        }

        doc.y = barY + 16;
      }

      // Evidence and missing requirements.
      section("03 / Evidence and Gap Summary");

      line(
        `Evidence files: ${summary.totalEvidence} total; ` +
        `${summary.approvedEvidence} approved; ` +
        `${summary.pendingEvidence} pending; ` +
        `${summary.rejectedEvidence} rejected.`
      );

      line(
        `Controls without evidence: ${summary.missingEvidence}`
      );

      line(
        `Controls with files but no approval: ${summary.unapprovedEvidence}`
      );

      line(
        `Controls without active owners: ${summary.missingOwner}`
      );

      line(
        `Controls not implemented: ${summary.total - summary.implemented}`
      );

      space(6);

      line(
        "Gap categories may overlap. One control can have multiple gaps.",
        9,
        false,
        colors.muted
      );

      // Detailed control findings.
      newPage();

      section("04 / Control-by-Control Findings");

      if (controls.length === 0) {
        line(
          "No controls are available in the selected scope."
        );
      }

      for (const control of controls) {
        const names = data.frameworks
          .filter((framework) =>
            control.framework_ids.includes(
              framework.id
            )
          )
          .map((framework) => framework.name)
          .join(", ");

        const heading = clean(
          `${control.id} | ${control.name}`
        );

        const owner = control.owner_valid
          ? control.owner
          : control.owner
            ? `${control.owner} (Unavailable)`
            : "Unassigned";

        const details = [
          `Readiness: ${
            control.ready ? "READY" : "OPEN GAPS"
          }`,

          `Implementation: ${
            statusLabels[control.status] || control.status
          }`,

          `Owner: ${owner}`,

          `Frameworks: ${names || "None"}`,

          `Evidence: ${control.total_evidence} files; ` +
          `${control.approved_evidence} approved; ` +
          `${control.pending_evidence} pending; ` +
          `${control.rejected_evidence} rejected.`,

          `Gaps: ${
            control.ready
              ? "None identified by this model"
              : control.gaps.join("; ")
          }`,
        ].map(clean);

        const innerWidth = W - 24;

        const textOptions = {
          width: innerWidth,
          lineGap: 2,
        };

        // Measure the card before drawing it.
        font(true, 12);

        const headingHeight =
          doc.heightOfString(
            heading,
            textOptions
          );

        font(false, 10);

        const bodyHeight = details.reduce(
          (total, detail) =>
            total + doc.heightOfString(
              detail,
              textOptions
            ),
          0
        );

        const height =
          headingHeight + bodyHeight + 34;

        ensureSpace(height + 10);

        const y = doc.y;

        doc
          .roundedRect(M, y, W, height, 7)
          .fill("#F8FAFC");

        doc
          .rect(M, y, 3, height)
          .fill(
            control.ready
              ? colors.green
              : colors.orange
          );

        font(true, 12, colors.navy);

        doc.text(
          heading,
          M + 12,
          y + 12,
          textOptions
        );

        space(5);

        for (let i = 0; i < details.length; i++) {
          font(
            i === 0,
            10,
            i === 0
              ? control.ready
                ? colors.green
                : colors.orange
              : colors.dark
          );

          doc.text(
            details[i],
            M + 12,
            doc.y,
            textOptions
          );
        }

        doc.y = y + height + 10;
      }

      // Recommended remediation actions.
      section("05 / Recommended Actions");

      const actions = [];

      if (summary.missingOwner > 0) {
        actions.push(
          `Assign active owners to ${summary.missingOwner} controls.`
        );
      }

      if (summary.total > summary.implemented) {
        actions.push(
          `Complete and verify ${summary.total - summary.implemented} unimplemented controls.`
        );
      }

      if (summary.missingEvidence > 0) {
        actions.push(
          `Collect supporting evidence for ${summary.missingEvidence} controls.`
        );
      }

      if (summary.unapprovedEvidence > 0) {
        actions.push(
          `Review or replace evidence for ${summary.unapprovedEvidence} controls without approved evidence.`
        );
      }

      if (summary.pendingEvidence > 0) {
        actions.push(
          `Review ${summary.pendingEvidence} pending evidence files.`
        );
      }

      if (summary.total === 0) {
        actions.push(
          "Add or assign applicable controls before assessing readiness."
        );
      }

      if (actions.length === 0) {
        actions.push(
          "Continue monitoring controls and periodically reviewing evidence."
        );
      }

      actions.forEach((action, index) => {
        ensureSpace(40);

        line(`${index + 1}. ${action}`);

        space(4);
      });

      // Explain the assessment methodology.
      section("06 / Assessment Methodology");

      line(
        "A control is ready when it is marked implemented, has an active control owner, and has at least one approved evidence file."
      );

      space(6);

      line(
        "Readiness percentage equals ready controls divided by total controls. Percentages are rounded to whole numbers. An empty scope is shown as N/A."
      );

      space(6);

      line(
        "This report uses illustrative framework mappings and a simplified readiness model. It is not a certification, legal determination or independent audit opinion.",
        10,
        false,
        colors.muted
      );

      // Add page numbers to every PDF page.
      const range = doc.bufferedPageRange();

      for (
        let i = range.start;
        i < range.start + range.count;
        i++
      ) {
        doc.switchToPage(i);

        const pageHeight = doc.page.height;

        const oldBottom =
          doc.page.margins.bottom;

        doc.page.margins.bottom = 0;

        doc
          .moveTo(M, pageHeight - 43)
          .lineTo(M + W, pageHeight - 43)
          .strokeColor(colors.border)
          .stroke();

        font(false, 8, colors.muted);

        doc.text(
          "Shield ComplyTrack | Internal Assessment",
          M,
          pageHeight - 30,
          { lineBreak: false }
        );

        doc.text(
          `Page ${i - range.start + 1} of ${range.count}`,
          doc.page.width - 110,
          pageHeight - 30,
          { lineBreak: false }
        );

        doc.page.margins.bottom = oldBottom;
      }

      // Finish the PDF document.
      doc.end();

    } catch (error) {
      doc.destroy();
      reject(error);
    }
  });
}

// Protected report generation endpoint.
function registerReports(
  app,
  pool,
  authenticate
) {
  app.get(
    "/api/reports/readiness.pdf",

    authenticate,
    reportLimiter,

    async (req, res, next) => {
      if (!canReadReadiness(req.user)) {
        return res.status(403).json({
          success: false,
          message: "Access denied.",
        });
      }

      const frameworkId =
        req.query.framework ?? "all";

      if (
        typeof frameworkId !== "string" ||
        !/^[a-zA-Z0-9_-]{1,30}$/.test(frameworkId)
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid framework selection.",
        });
      }

      try {
        // Recalculate from current database records.
        const data = await getReadiness(
          pool,
          req.user
        );

        if (
          frameworkId !== "all" &&
          !data.frameworks.some(
            (framework) =>
              framework.id === frameworkId
          )
        ) {
          return res.status(404).json({
            success: false,
            message: "Framework not found.",
          });
        }

        const pdf = await generatePDF(
          data,
          req.user,
          frameworkId
        );

        const filename =
          `shield-readiness-${frameworkId}.pdf`;

        res.set(
          "Cache-Control",
          "private, no-store"
        );

        res.set(
          "X-Content-Type-Options",
          "nosniff"
        );

        res.attachment(filename);

        res.type("application/pdf");

        res.send(pdf);

      } catch (error) {
        next(error);
      }
    }
  );
}

module.exports = registerReports;
