import Task from "./Task.jsx";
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

async function apiRequest(route, token, options = {}) {
  const response = await fetch(API_URL + route, {
    ...options,

    headers: {
      Authorization: `Bearer ${token}`,

      ...(options.body
        ? { "Content-Type": "application/json" }
        : {}),
    },
  });

  const data = await response.json().catch(() => null);

  if (!response.ok || data?.success !== true) {
    throw new Error(
      data?.message ||
      `Request failed (${response.status}).`
    );
  }

  return data;
}

// Framework mapping editor.
function MappingEditor({
  control,
  frameworks,
  disabled,
  onSave,
}) {
  const [selected, setSelected] = useState(
    control.framework_ids
  );

  function toggleFramework(id) {
    setSelected((previous) =>
      previous.includes(id)
        ? previous.filter((item) => item !== id)
        : [...previous, id]
    );
  }

  const changed =
    selected.length !== control.framework_ids.length ||
    selected.some(
      (id) => !control.framework_ids.includes(id)
    );

  return (
    <details className="mapping-editor">
      <summary>Edit mapping</summary>

      <fieldset
        className="mapping-fieldset"
        disabled={disabled}
      >
        <legend>Select frameworks</legend>

        {frameworks.map((framework) => (
          <label
            className="mapping-option"
            key={framework.id}
          >
            <input
              type="checkbox"
              checked={selected.includes(framework.id)}
              onChange={() =>
                toggleFramework(framework.id)
              }
            />

            {framework.name}
          </label>
        ))}

        <button
          type="button"
          className="primary-button"
          disabled={
            disabled ||
            !changed ||
            selected.length === 0
          }
          onClick={() => onSave(selected)}
        >
          Save Mapping
        </button>

        {selected.length === 0 && (
          <small>Select at least one framework.</small>
        )}
      </fieldset>
    </details>
  );
}

// Main controls and frameworks component.
function Controls({
  token,
  user,
  mode = "controls",
  framework: selectedFramework, setFramework: setSelectedFramework, openEvidence, onNavigate,
}) {
  const [controls, setControls] = useState([]);
  const [frameworks, setFrameworks] = useState([]);
  const [owners, setOwners] = useState([]);

  const [search, setSearch] = useState("");
  const [pageNumber, setPageNumber] = useState(1);


  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [success, setSuccess] = useState("");
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  const isFrameworkPage = mode === "frameworks";

  const canManage = [
    "admin",
    "compliance_officer",
  ].includes(user.role);

  // Load all required data from PostgreSQL.
  useEffect(() => {
    const controller = new AbortController();

    async function loadData() {
      try {
        const options = {
          signal: controller.signal,
        };

        const [
          controlsData,
          frameworksData,
          ownersData,
        ] = await Promise.all([
          apiRequest(
            "/api/controls",
            token,
            options
          ),

          apiRequest(
            "/api/frameworks",
            token,
            options
          ),

          canManage
            ? apiRequest(
                "/api/control-owners",
                token,
                options
              )
            : Promise.resolve({ owners: [] }),
        ]);

        if (controller.signal.aborted) return;

        setControls(controlsData.controls);
        setFrameworks(frameworksData.frameworks);
        setOwners(ownersData.owners);
        setLoadError("");

      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(error.message);
        }

      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    loadData();

    return () => controller.abort();

  }, [token, canManage, reload]);

  // Save status, owner, or mapping changes.
  async function saveControl(id, changes, review = false) {
    setSaving(true);
    setSaveError("");
    setSuccess("");

    try {
      const data = await apiRequest(
        `/api/controls/${encodeURIComponent(id)}` + (review ? "/review" : ""),
        token,
        {
          method: "PATCH",
          body: JSON.stringify(changes),
        }
      );

      setControls((previous) =>
        previous.map((control) =>
          control.id === id
            ? data.control
            : control
        )
      );

      setSuccess(`${id} updated successfully.`);

    } catch (error) {
      setSaveError(error.message);
      return error.message;

    } finally {
      setSaving(false);
    }
  }

  function retryLoading() {
    setLoading(true);
    setLoadError("");
    setReload((previous) => previous + 1);
  }

  // Filter controls by framework.
  const scopedControls = controls.filter(
    (control) =>
      selectedFramework === "all" ||
      control.framework_ids.includes(
        selectedFramework
      )
  );

  // Calculate live statistics.
  const implemented = scopedControls.filter(
    (control) => control.status === "implemented"
  ).length;

  const openControls =
    scopedControls.length - implemented;

  const progress = scopedControls.length
    ? Math.round(
        (implemented / scopedControls.length) * 100
      )
    : 0;

  // Search controls.
  const filteredControls = scopedControls.filter(control => matchesControl(control, search));
  const page = controlPage(filteredControls, pageNumber);

  function selectFramework(id) {
    setSelectedFramework(id);
    setPageNumber(1);
    setSearch("");
  }

  const selectedFrameworkName =
    frameworks.find(
      (framework) =>
        framework.id === selectedFramework
    )?.name;

  return (
    <div className="page-content checklist">

      <section className="welcome-section">
        <div>
          <div className="eyebrow">
            COMPLIANCE MANAGEMENT
          </div>

          <h1>
            {isFrameworkPage
              ? "Compliance Frameworks"
              : user.role === "control_owner" ? "My Tasks" : "Compliance Controls"}
          </h1>

          <p>
            {isFrameworkPage
              ? "Track implementation across security and privacy frameworks."
              : canManage
                ? "Assign work, set deadlines and manage framework mappings."
                : "Track deadlines, implementation and supporting evidence."}
          </p>
        </div>
        {canManage && <button className="primary-button" onClick={() => onNavigate("Gap Analysis")}>Assess gaps</button>}
      </section>

      {!canManage && (
        <div className="control-notice">
          {user.role === "external_auditor"
           ? "Check the evidence before recording a decision on each control."
           : "Update your tasks and submit evidence here. Deadline reminders appear for open tasks starting three days before the due date."}
          
        </div>
      )}

      {saveError && (
        <p className="controls-error" role="alert">
          {saveError}
        </p>
      )}

      {success && (
        <p className="controls-success" role="status">
          {success}
        </p>
      )}

      {loading ? (
        <p>Loading compliance data...</p>

      ) : loadError ? (
        <div>
          <p className="controls-error" role="alert">
            {loadError}
          </p>

          <button
            className="primary-button"
            onClick={retryLoading}
          >
            Try Again
          </button>
        </div>

      ) : (
        <>

          {/* Framework cards */}
          {isFrameworkPage && (
            <section className="framework-grid">

              {frameworks.map((framework) => {
                const mapped = controls.filter(
                  (control) =>
                    control.framework_ids.includes(
                      framework.id
                    )
                );

                const completed = mapped.filter(
                  (control) =>
                    control.status === "implemented"
                ).length;

                const percentage = mapped.length
                  ? Math.round(
                      completed / mapped.length * 100
                    )
                  : 0;

                const color =
                  frameworkColors[framework.id] ||
                  "blue";

                return (
                  <button
                    type="button"
                    key={framework.id}
                    className={
                      `framework-card live-framework-card ${
                        selectedFramework === framework.id
                          ? "selected-framework"
                          : ""
                      }`
                    }
                    aria-pressed={
                      selectedFramework === framework.id
                    }
                    onClick={() => selectFramework(framework.id)}
                  >
                    <div
                      className={`framework-symbol ${color}`}
                    >
                      {framework.name.charAt(0)}
                    </div>

                    <h3>{framework.name}</h3>

                    <p>{framework.description}</p>

                    <div className="progress-info">
                      <span>Implementation progress</span>

                      <strong>
                        {mapped.length
                          ? `${percentage}%`
                          : "N/A"}
                      </strong>
                    </div>

                    <div className="progress-track">
                      <div
                        className={`progress-fill ${color}`}
                        style={{
                          width: `${percentage}%`,
                        }}
                      />
                    </div>

                    <span className="framework-footer">
                      {completed} of {mapped.length}
                      {mapped.length === 1 ? " control implemented" : " controls implemented"}
                    </span>

                    <span className="framework-action">
                      View Checklist →
                    </span>
                  </button>
                );
              })}
            </section>
          )}

          {/* Statistics */}
          <section className="stats-grid">

            <div className="stat-card">
              <div className="stat-top">
                Total Controls
              </div>
              <h2>{scopedControls.length}</h2>
              <span className="stat-note">
                Controls in selected scope
              </span>
            </div>

            <div className="stat-card">
              <div className="stat-top">
                Implemented
              </div>
              <h2>{implemented}</h2>
              <span className="stat-note">
                Marked as implemented
              </span>
            </div>

            <div className="stat-card">
              <div className="stat-top">
                Open Controls
              </div>
              <h2>{openControls}</h2>
              <span className="stat-note">
                Pending or in review
              </span>
            </div>

            <div className="stat-card">
              <div className="stat-top">
                Implementation Progress
              </div>
              <h2>
                {scopedControls.length
                  ? `${progress}%`
                  : "N/A"}
              </h2>
              <span className="stat-note">
                Self-assessed progress
              </span>
            </div>

          </section>

          {/* Controls table */}
          <section className="table-card">

            <div className="table-toolbar">

              <h3>
                {selectedFrameworkName
                  ? `${selectedFrameworkName} Checklist`
                  : user.role === "control_owner" ? "Assigned controls" : "All Controls"}
              </h3>

              <div className="control-filters">

                <select
                  className="control-select"
                  aria-label="Filter by framework"
                  value={selectedFramework}
                  onChange={event => selectFramework(event.target.value)}
                >
                  <option value="all">
                    All Frameworks
                  </option>

                  {frameworks.map((framework) => (
                    <option
                      key={framework.id}
                      value={framework.id}
                    >
                      {framework.name}
                    </option>
                  ))}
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
            </div>

            <ControlPager page={page} onChange={setPageNumber} />
            <div className="table-scroll">

              <table>
                <thead>
                  <tr>
                    <th>CONTROL ID</th>
                    <th>CONTROL NAME</th>
                    <th>FRAMEWORKS</th>
                    <th>OWNER &amp; TASK</th>
                    <th>STATUS</th>
                  </tr>
                </thead>

                <tbody>

                  {page.rows.map((control) => (
                    <tr key={control.id}>

                      <td className="control-id">
                        {control.id}
                      </td>

                      <td className="control-name">
                        {control.name}

                        <span className="control-description">
                          {control.description}
                        </span>
                        {control.evidence_example && <span className="control-description evidence-hint">
                          <b>Example evidence</b> · {control.evidence_example}
                        </span>}
                      </td>

                      <td className="mapping-cell">

                        {control.frameworks.map((name, index) => (
                          <span
                            key={name}
                            className="framework-tag"
                          >
                            {name} {control.reference_codes[control.framework_ids[index]]}
                          </span>
                        ))}

                        {canManage && (
                          <MappingEditor
                            key={
                              control.id +
                              control.framework_ids.join("|")
                            }
                            control={control}
                            frameworks={frameworks}
                            disabled={saving}
                            onSave={(ids) =>
                              saveControl(control.id, {
                                framework_ids: ids,
                              })
                            }
                          />
                        )}

                      </td>

                      <td>
                        <strong>{control.owner || "Unassigned"}{control.owner && !control.owner_valid ? " (inactive)" : ""}</strong>
                        <Task control={control} user={user} owners={owners} disabled={saving}
                          openEvidence={openEvidence} onSave={(changes, review) => saveControl(control.id, changes, review)} />
                      </td>
                      <td>
                        {["admin", "control_owner"].includes(user.role) ? (
                          <select
                            className="control-select"
                            aria-label={
                              `Status for ${control.name}`
                            }
                            value={control.status}
                            disabled={saving}
                            onChange={(event) =>
                              saveControl(control.id, {
                                status: event.target.value,
                              })
                            }
                          >
                            <option value="pending">
                              Pending
                            </option>

                            <option value="in_review">
                              In Review
                            </option>

                            <option value="implemented">
                              Implemented
                            </option>
                          </select>
                        ) : (
                          <span
                            className={
                              `live-status ${control.status}`
                            }
                          >
                            {statusLabels[control.status]}
                          </span>
                        )}
                      </td>

                    </tr>
                  ))}

                  {filteredControls.length === 0 && (
                    <tr>
                      <td
                        colSpan="5"
                        className="empty-state"
                      >
                        No matching controls found.
                      </td>
                    </tr>
                  )}

                </tbody>
              </table>

            </div>

            <div className="table-footer">
              Showing {page.rows.length} of
              {" "}{scopedControls.length} {scopedControls.length === 1 ? "control" : "controls"}
            </div>

          </section>

          <div className="disclaimer">
            Illustrative framework mappings.
            Implementation progress does not establish
            certification or regulatory compliance.
          </div>

        </>
      )}
    </div>
  );
}

export default Controls;
