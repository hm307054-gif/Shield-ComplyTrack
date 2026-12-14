
import { useEffect, useState } from "react";
import { API_URL } from "./api.js";

function formatPercent(value) {
  return value === null
    ? "N/A"
    : `${value}%`;
}

function Reports({ token, user }) {
  const [data, setData] = useState(null);

  const [frameworkId, setFrameworkId] =
    useState("all");

  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] =
    useState(false);

  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [reload, setReload] = useState(0);

  // Load the current readiness report preview.
  useEffect(() => {
    const controller = new AbortController();

    async function loadPreview() {
      try {
        const response = await fetch(
          `${API_URL}/api/readiness`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },

            signal: controller.signal,
          }
        );

        const result = await response.json();

        if (
          !response.ok ||
          result.success !== true
        ) {
          throw new Error(
            result.message ||
            "Could not load report preview."
          );
        }

        if (controller.signal.aborted) return;

        setData(result);

        setFrameworkId((previous) =>
          previous === "all" ||
          result.frameworks.some(
            (framework) =>
              framework.id === previous
          )
            ? previous
            : "all"
        );

        setError("");

      } catch (problem) {
        if (!controller.signal.aborted) {
          setError(
            problem instanceof TypeError
              ? "Could not connect to the backend."
              : problem.message
          );
        }

      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    loadPreview();

    return () => controller.abort();

  }, [token, reload]);

  function refreshPreview() {
    setLoading(true);
    setData(null);
    setError("");
    setSuccess("");

    setReload((previous) => previous + 1);
  }

  // Download the PDF using the authentication token.
  async function downloadReport() {
    if (!data || downloading) return;

    setDownloading(true);
    setError("");
    setSuccess("");

    try {
      const response = await fetch(
        `${API_URL}/api/reports/readiness.pdf?framework=${encodeURIComponent(frameworkId)}`,

        {
          headers: {
            Authorization: `Bearer ${token}`,
          },

          signal: AbortSignal.timeout(60000),
        }
      );

      if (!response.ok) {
        const result =
          await response.json().catch(() => null);

        throw new Error(
          result?.message ||
          `Report generation failed (${response.status}).`
        );
      }

      const contentType =
        response.headers.get("Content-Type") || "";

      if (
        !contentType
          .toLowerCase()
          .startsWith("application/pdf")
      ) {
        throw new Error(
          "The server did not return a PDF."
        );
      }

      const blob = await response.blob();

      if (blob.size === 0) {
        throw new Error(
          "The generated report is empty."
        );
      }

      const url = URL.createObjectURL(blob);

      const link = document.createElement("a");

      link.href = url;

      link.download =
        `shield-readiness-${frameworkId}.pdf`;

      document.body.appendChild(link);

      link.click();

      link.remove();

      window.setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1000);

      setSuccess(
        "PDF generated. Download requested successfully."
      );

    } catch (problem) {
      setError(
        problem.message ||
        "Could not generate the PDF report."
      );

    } finally {
      setDownloading(false);
    }
  }

  const selectedFramework =
    data?.frameworks.find(
      (framework) =>
        framework.id === frameworkId
    );

  const summary =
    selectedFramework?.summary ||
    data?.summary;

  const frameworkName =
    selectedFramework?.name ||
    "All Frameworks";

  const displayedFrameworks = selectedFramework
    ? [selectedFramework]
    : data?.frameworks || [];

  return (
    <div className="page-content">

      <section className="welcome-section">

        <div>
          <div className="eyebrow">
            COMPLIANCE REPORTING
          </div>

          <h1>Compliance Reports</h1>

          <p>
            Generate and download professional
            compliance readiness reports.
          </p>
        </div>

        <button
          type="button"
          className="secondary-button"
          onClick={refreshPreview}
          disabled={loading || downloading}
        >
          Refresh Preview
        </button>

      </section>

      {error && (
        <p className="controls-error" role="alert">
          {error}
        </p>
      )}

      {success && (
        <p className="controls-success" role="status">
          {success}
        </p>
      )}

      {loading ? (

        <p>Loading report preview...</p>

      ) : !data ? (

        <button
          className="primary-button"
          onClick={refreshPreview}
        >
          Try Again
        </button>

      ) : (
        <>

          {data.scope === "assigned_controls" && (
            <div className="control-notice">
              Reports generated by your account include
              only controls assigned to you.
            </div>
          )}

          <section className="report-generator-card">

            <div className="report-card-heading">

              <div className="report-file-icon">
                ▧
              </div>

              <div>
                <h2>
                  Compliance Readiness Report
                </h2>

                <p>
                  Professional PDF document
                </p>
              </div>

              <span className="report-format">
                PDF
              </span>

            </div>

            <div className="report-field">

              <label htmlFor="report-framework">
                Select Report Framework
              </label>

              <select
                id="report-framework"
                className="control-select"
                value={frameworkId}
                disabled={downloading}
                onChange={(event) => {
                  setFrameworkId(
                    event.target.value
                  );

                  setSuccess("");
                  setError("");
                }}
              >
                <option value="all">
                  All Frameworks
                </option>

                {data.frameworks.map((framework) => (
                  <option
                    key={framework.id}
                    value={framework.id}
                  >
                    {framework.name}
                  </option>
                ))}
              </select>

            </div>

            <div className="report-details">

              <div>
                <span>Prepared by</span>
                <strong>{user.name}</strong>
              </div>

              <div>
                <span>Selected framework</span>
                <strong>{frameworkName}</strong>
              </div>

              <div>
                <span>Report scope</span>

                <strong>
                  {data.scope === "assigned_controls"
                    ? "Assigned controls"
                    : "Organization-wide"}
                </strong>
              </div>

              <div>
                <span>Document format</span>
                <strong>A4 PDF</strong>
              </div>

            </div>

            <div className="report-download-area">

              <button
                type="button"
                className="primary-button report-download"
                disabled={downloading}
                onClick={downloadReport}
              >
                {downloading
                  ? "Generating PDF..."
                  : "Download PDF Report"}
              </button>

              <span>
                Generated from the latest database
                records at download time.
              </span>

            </div>

          </section>

          {/* Report preview */}
          <section className="section-heading">
            <div>
              <h2>Report Preview</h2>
              <p>{frameworkName}</p>
            </div>
          </section>

          <section className="stats-grid">

            <div className="stat-card">
              <div className="stat-top">
                Total Controls
              </div>

              <h2>{summary.total}</h2>

              <span className="stat-note">
                Controls in report
              </span>
            </div>

            <div className="stat-card">
              <div className="stat-top">
                Implementation
              </div>

              <h2>
                {formatPercent(
                  summary.implementationPercent
                )}
              </h2>

              <span className="stat-note">
                {summary.implemented} implemented
              </span>
            </div>

            <div className="stat-card">
              <div className="stat-top">
                Overall Readiness
              </div>

              <h2>
                {formatPercent(
                  summary.readinessPercent
                )}
              </h2>

              <span className="stat-note">
                {summary.ready} ready {summary.ready === 1 ? "control" : "controls"}
              </span>
            </div>

            <div className="stat-card">
              <div className="stat-top">
                Open Gaps
              </div>

              <h2>{summary.openGaps}</h2>

              <span className="stat-note">
                Controls requiring attention
              </span>
            </div>

          </section>

          {/* Framework statistics table */}
          <section className="table-card">

            <div className="table-toolbar">
              <h3>Framework Summary</h3>
            </div>

            <div className="table-scroll">
              <table>

                <thead>
                  <tr>
                    <th>FRAMEWORK</th>
                    <th>CONTROLS</th>
                    <th>IMPLEMENTATION</th>
                    <th>READINESS</th>
                    <th>OPEN GAPS</th>
                  </tr>
                </thead>

                <tbody>

                  {displayedFrameworks.map(
                    (framework) => (
                      <tr key={framework.id}>

                        <td className="control-name">
                          {framework.name}
                        </td>

                        <td>
                          {framework.summary.total}
                        </td>

                        <td>
                          {formatPercent(
                            framework.summary
                              .implementationPercent
                          )}
                        </td>

                        <td>
                          {formatPercent(
                            framework.summary
                              .readinessPercent
                          )}
                        </td>

                        <td>
                          {framework.summary.openGaps}
                        </td>

                      </tr>
                    )
                  )}

                  {displayedFrameworks.length === 0 && (
                    <tr>
                      <td
                        colSpan="5"
                        className="empty-state"
                      >
                        No frameworks available.
                      </td>
                    </tr>
                  )}

                </tbody>

              </table>
            </div>

          </section>

          {/* Contents of PDF */}
          <section className="report-contents-card">

            <h2>Included in your PDF</h2>

            <div className="report-contents-grid">

              {[
                "Executive summary",
                "Framework readiness statistics",
                "Evidence and gap summary",
                "Detailed control findings",
                "Recommended remediation actions",
                "Assessment methodology",
              ].map((item) => (
                <div
                  className="report-content-item"
                  key={item}
                >
                  <span>✓</span>
                  {item}
                </div>
              ))}

            </div>

          </section>

          <div className="readiness-footer">

            <p>
              Preview generated at{" "}
              {new Date(
                data.generatedAt
              ).toLocaleString()}
            </p>

            <p>
              The downloaded report is recalculated
              at the time of download.
            </p>

            <p>
              Reports represent internal demonstration
              assessments and do not establish
              regulatory compliance.
            </p>

          </div>

        </>
      )}

    </div>
  );
}

export default Reports;
