import Assessment from "./Assessment.jsx";
import ControlPager from "./ControlPager.jsx";
import { controlPage, matchesControl } from "./controlLibrary.js";

import { useEffect, useState } from "react";
import { API_URL } from "./api.js";

const statusLabels = {
  pending: "Pending",
  in_review: "In Review",
  implemented: "Implemented",
};

const frameworkColors = {
  iso27001: "blue",
  gdpr: "purple",
  soc2: "green",
};

function formatPercent(value) {
  return value === null
    ? "N/A"
    : `${value}%`;
}

// Reusable dashboard statistics card.
function StatCard({
  label,
  value,
  note,
  icon,
  color,
}) {
  return (
    <div className="stat-card">
      <div className="stat-top">
        <span>{label}</span>

        <div className={`stat-icon ${color}-icon`}>
          {icon}
        </div>
      </div>

      <h2>{value}</h2>

      <span className="stat-note">
        {note}
      </span>
    </div>
  );
}

// Display one framework's readiness.
function FrameworkCard({ framework }) {
  const summary = framework.summary;

  const color =
    frameworkColors[framework.id] || "blue";

  return (
    <div className="framework-card">
      <div className={`framework-symbol ${color}`}>
        {framework.name.charAt(0)}
      </div>

      <h3>{framework.name}</h3>

      <p>{framework.description}</p>

      <div className="progress-info">
        <span>Implementation</span>

        <strong>
          {formatPercent(
            summary.implementationPercent
          )}
        </strong>
      </div>

      <div className="progress-track">
        <div
          className={`progress-fill ${color}`}
          style={{
            width:
              `${summary.implementationPercent ?? 0}%`,
          }}
        />
      </div>

      <div className="progress-info">
        <span>Evidence-based readiness</span>

        <strong>
          {formatPercent(
            summary.readinessPercent
          )}
        </strong>
      </div>

      <div className="progress-track">
        <div
          className="progress-fill green"
          style={{
            width:
              `${summary.readinessPercent ?? 0}%`,
          }}
        />
      </div>

      <span className="framework-footer">
        {summary.ready} of {summary.total}
        {summary.total === 1 ? " control ready" : " controls ready"}
      </span>

      <span className="readiness-framework-gap">
        {summary.openGaps} {summary.openGaps === 1 ? "control" : "controls"} with gaps
      </span>
    </div>
  );
}

function Readiness({
  token,
  mode = "overview",
  onNavigate, user, framework: frameworkFilter = "all", setFramework,
}) {
  const [data, setData] = useState(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  const [search, setSearch] = useState("");
  const [pageNumber, setPageNumber] = useState(1);


  const [gapFilter, setGapFilter] =
    useState("open");

  const isGapPage = mode === "gaps";

  // Retrieve live readiness information.
  useEffect(() => {
    const controller = new AbortController();

    async function loadReadiness() {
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
            "Could not load readiness data."
          );
        }

        if (!controller.signal.aborted) {
          setData(result);
          setError("");
        }

      } catch (problem) {
        if (!controller.signal.aborted) {
          setError(
            problem instanceof TypeError
              ? "Could not reach the backend. Check that both servers are running."
              : problem.message
          );
        }

      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    loadReadiness();

    return () => controller.abort();

  }, [token, reload]);

  // Keep the assessment history mounted while its confirmation is visible.
  function reloadStatistics() {
    setReload((previous) => previous + 1);
  }

  function refreshData() {
    setLoading(true);
    setError("");
    reloadStatistics();
  }

  if (loading) {
    return (
      <div className="page-content">
        <p>Loading compliance statistics...</p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page-content">

        <p className="controls-error" role="alert">
          {error || "No readiness data available."}
        </p>

        <button
          className="primary-button"
          onClick={refreshData}
        >
          Try Again
        </button>

      </div>
    );
  }

  const selectedFramework =
    data.frameworks.find(
      (framework) =>
        framework.id === frameworkFilter
    );

  // Calculate the displayed scope.
  const summary =
    isGapPage && selectedFramework
      ? selectedFramework.summary
      : data.summary;

  const scopedControls = data.controls.filter(
    (control) =>
      !isGapPage ||
      frameworkFilter === "all" ||
      control.framework_ids.includes(
        frameworkFilter
      )
  );

  // Filter by gap type and search text.
  const filteredControls = scopedControls.filter(
    (control) => {
      if (!matchesControl(control, search)) return false;

      if (!isGapPage) {
        return !control.ready;
      }

      switch (gapFilter) {
        case "open":
          return !control.ready;

        case "awaiting_acceptance":
          return control.gaps.includes("Control review pending");
        case "ready":
          return control.ready;

        case "missing_evidence":
          return control.total_evidence === 0;

        case "unapproved":
          return (
            control.total_evidence > 0 &&
            control.approved_evidence === 0
          );

        case "missing_owner":
          return !control.owner_valid;

        case "pending_review":
          return control.pending_evidence > 0;

        case "not_implemented":
          return control.status !== "implemented";

        default:
          return true;
      }
    }
  );

  const page = controlPage(filteredControls, pageNumber);
  const displayedControls = isGapPage
    ? page.rows
    : filteredControls.slice(0, 5);

  return (
    <div className="page-content">

      {/* Page heading */}
      <section className="welcome-section">
        <div>
          <div className="eyebrow">
            LIVE COMPLIANCE MONITORING
          </div>

          <h1>
            {isGapPage
              ? "Compliance Gap Analysis"
              : "Compliance Overview"}
          </h1>

          <p>
            {isGapPage
              ? "Identify missing requirements, evidence and control ownership."
              : "Monitor security implementation and evidence-based readiness."}
          </p>
        </div>

        <div className="readiness-header-actions">

          <button
            className="primary-button"
            onClick={refreshData}
          >
            Refresh Data
          </button>

          {!isGapPage && (
            <button
              className="secondary-button"
              onClick={() =>
                onNavigate("Gap Analysis")
              }
            >
              View Gap Analysis
            </button>
          )}

        </div>
      </section>

      {data.scope === "assigned_controls" && (
        <div className="control-notice">
          These statistics include only your
          assigned controls, not the entire organization.
        </div>
      )}

      {isGapPage && <Assessment token={token} user={user} frameworks={data.frameworks}
          framework={frameworkFilter} onSelect={id => {
            setFramework(id);
            setSearch("");
            setPageNumber(1);
          }} summary={summary}
        onNavigate={onNavigate} refresh={reloadStatistics} />}
      {/* Main dashboard statistics */}
      <section className="stats-grid">

        <StatCard
          label="Total Controls"
          value={summary.total}
          note="Unique controls in this scope"
          icon="☷"
          color="blue"
        />

        <StatCard
          label="Implementation"
          value={formatPercent(
            summary.implementationPercent
          )}
          note={`${summary.implemented} ${summary.implemented === 1 ? "control" : "controls"} implemented`}
          icon="✓"
          color="purple"
        />

        <StatCard
          label="Overall Readiness"
          value={formatPercent(
            summary.readinessPercent
          )}
          note={`${summary.ready} ${summary.ready === 1 ? "control" : "controls"} fully ready`}
          icon="◇"
          color="green"
        />

        <StatCard
          label="Open Gaps"
          value={summary.openGaps}
          note="Controls missing requirements"
          icon="!"
          color="orange"
        />

        <StatCard
          label="Missing Evidence"
          value={summary.missingEvidence}
          note="Controls without any uploaded file"
          icon="▤"
          color="orange"
        />

        <StatCard
          label="Unapproved Evidence"
          value={summary.unapprovedEvidence}
          note="Controls with files but none approved"
          icon="◷"
          color="purple"
        />

        <StatCard
          label="Missing Owners"
          value={summary.missingOwner}
          note="Controls without active owners"
          icon="○"
          color="orange"
        />

        <StatCard
          label="Pending Evidence Review"
          value={summary.pendingEvidence}
          note="Evidence files awaiting review"
          icon="◷"
          color="blue"
        />

      </section>

      {/* Framework readiness */}
      {!isGapPage && (
        <>
          <section className="section-heading">
            <div>
              <h2>Framework Readiness</h2>

              <p>
                Calculated from mapped controls
                and approved evidence.
              </p>
            </div>

            <button
              className="text-button"
              onClick={() =>
                onNavigate("Frameworks")
              }
            >
              View Frameworks →
            </button>
          </section>

          <section className="framework-grid">
            {data.frameworks.map((framework) => (
              <FrameworkCard
                key={framework.id}
                framework={framework}
              />
            ))}
          </section>
        </>
      )}

      {/* Evidence summary */}
      <section className="readiness-evidence-summary">

        <div>
          <span>Total Evidence Files</span>
          <strong>{summary.totalEvidence}</strong>
        </div>

        <div>
          <span>Approved Files</span>
          <strong className="readiness-green">
            {summary.approvedEvidence}
          </strong>
        </div>

        <div>
          <span>Pending Files</span>
          <strong className="readiness-orange">
            {summary.pendingEvidence}
          </strong>
        </div>

        <div>
          <span>Rejected Files</span>
          <strong className="readiness-red">
            {summary.rejectedEvidence}
          </strong>
        </div>

      </section>

      {/* Gap analysis table */}
      <section className="section-heading">
        <div>
          <h2>
            {isGapPage
              ? "Control Gap Register"
              : "Open Compliance Gaps"}
          </h2>

          <p>
            A control may have multiple missing
            requirements.
          </p>
        </div>

        {!isGapPage && (
          <button
            className="text-button"
            onClick={() =>
              onNavigate("Gap Analysis")
            }
          >
            View All Gaps →
          </button>
        )}
      </section>

      <section className="table-card">

        <div className="table-toolbar">

          <h3>
            {isGapPage && selectedFramework
              ? `${selectedFramework.name} Controls`
              : "Readiness Register"}
          </h3>

          {isGapPage && (
            <div className="control-filters">



              <select
                className="control-select"
                aria-label="Filter gap type"
                value={gapFilter}
                  onChange={event => {
                    setGapFilter(event.target.value);
                    setPageNumber(1);
                  }}
              >
                <option value="open">
                  Open Gaps
                </option>

                <option value="all">
                  All Controls
                </option>

                <option value="awaiting_acceptance">Awaiting auditor acceptance</option>
                <option value="ready">
                  Ready Controls
                </option>

                <option value="missing_evidence">
                  Missing Evidence
                </option>

                <option value="unapproved">
                  No Approved Evidence
                </option>

                <option value="missing_owner">
                  Missing Owners
                </option>

                <option value="pending_review">
                  Pending Evidence Review
                </option>

                <option value="not_implemented">
                  Not Implemented
                </option>
              </select>

              <input
                type="search"
                className="search-input"
                  placeholder="ID, reference or keyword"
                aria-label="Search controls"
                value={search}
                  onChange={event => {
                    setSearch(event.target.value);
                    setPageNumber(1);
                  }}
              />

            </div>
          )}
        </div>

        {isGapPage && <ControlPager page={page} onChange={setPageNumber} />}
        <div className="table-scroll">

          <table>
            <thead>
              <tr>
                <th>CONTROL</th>
                <th>IMPLEMENTATION</th>
                <th>OWNER</th>
                <th>EVIDENCE</th>
                <th>GAP SCORE</th>
                <th>GAPS / READINESS</th>
              </tr>
            </thead>

            <tbody>

              {displayedControls.map((control) => (
                <tr key={control.id}>

                  <td className="readiness-control-cell">

                    <span className="control-id">
                      {control.id}
                    </span>

                    <span className="control-description">
                      {control.name}
                    </span>

                    <div className="readiness-tags">
                      {data.frameworks
                        .filter((framework) =>
                          control.framework_ids.includes(
                            framework.id
                          )
                        )
                        .map((framework) => (
                          <span
                            key={framework.id}
                            className="framework-tag"
                          >
                            {framework.name} {control.reference_codes[framework.id]}
                          </span>
                        ))}
                    </div>

                  </td>

                  <td>
                    <span
                      className={
                        `live-status ${control.status}`
                      }
                    >
                      {statusLabels[control.status]}
                    </span>
                  </td>

                  <td>
                    {control.owner_valid
                      ? control.owner
                      : control.owner
                        ? `${control.owner} (Unavailable)`
                        : "Unassigned"}
                  </td>

                  <td>
                    <div className="readiness-file-count">
                      <strong>
                        {control.total_evidence} {control.total_evidence === 1 ? "file" : "files"}
                      </strong>

                      <span className="readiness-green">
                        {control.approved_evidence} approved
                      </span>

                      <span className="readiness-orange">
                        {control.pending_evidence} pending
                      </span>

                      <span className="readiness-red">
                        {control.rejected_evidence} rejected
                      </span>
                    </div>
                  </td>

                  <td><b>{control.gap_score}/100</b></td>
                  <td className="readiness-gap-cell">

                    {control.ready ? (
                      <span className="readiness-ready">
                        ✓ Ready
                      </span>

                    ) : (
                      <div className="readiness-gap-list">
                        {control.gaps.map((gap) => (
                          <span
                            key={gap}
                            className="readiness-gap-tag"
                          >
                            ! {gap}
                          </span>
                        ))}
                      </div>
                    )}

                  </td>

                </tr>
              ))}

              {displayedControls.length === 0 && (
                <tr>
                  <td
                    colSpan="6"
                    className="empty-state"
                  >
                    No controls match this view.
                  </td>
                </tr>
              )}

            </tbody>

          </table>

        </div>

        <div className="table-footer">
          Showing {displayedControls.length} of
          {" "}{filteredControls.length} matching {filteredControls.length === 1 ? "control" : "controls"}
        </div>

      </section>

      <div className="readiness-footer">
        <p>
          Last updated:{" "}
          {new Date(
            data.generatedAt
          ).toLocaleString()}
        </p>

        <p>
          Readiness requires implementation,
          approved evidence, an active owner and auditor acceptance.
          This is a demonstration assessment,
          not proof of regulatory compliance.
        </p>
      </div>

    </div>
  );
}

export default Readiness;
