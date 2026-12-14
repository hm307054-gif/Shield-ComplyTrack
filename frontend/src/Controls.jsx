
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
}) {
  const [controls, setControls] = useState([]);
  const [frameworks, setFrameworks] = useState([]);
  const [owners, setOwners] = useState([]);

  const [search, setSearch] = useState("");
  const [selectedFramework, setSelectedFramework] =
    useState("all");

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
  async function saveControl(id, changes) {
    setSaving(true);
    setSaveError("");
    setSuccess("");

    try {
      const data = await apiRequest(
        `/api/controls/${encodeURIComponent(id)}`,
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
  const filteredControls = scopedControls.filter(
    (control) =>
      `${control.id} ${control.name} ${control.description || ""} ${control.owner || ""}`
        .toLowerCase()
        .includes(search.toLowerCase())
  );

  const selectedFrameworkName =
    frameworks.find(
      (framework) =>
        framework.id === selectedFramework
    )?.name;

  return (
    <div className="page-content">

      <section className="welcome-section">
        <div>
          <div className="eyebrow">
            COMPLIANCE MANAGEMENT
          </div>

          <h1>
            {isFrameworkPage
              ? "Compliance Frameworks"
              : "Compliance Controls"}
          </h1>

          <p>
            {isFrameworkPage
              ? "Track implementation across security and privacy frameworks."
              : canManage
                ? "Manage control ownership, implementation and framework mappings."
                : "View control ownership, implementation and framework mappings."}
          </p>
        </div>
      </section>

      {!canManage && (
        <div className="control-notice">
          {user.role === "external_auditor"
           ? "External auditor access: you can review all controls, but cannot modify them."
           : "You are viewing your assigned controls. Contact a compliance officer to request changes."}
          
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
                    onClick={() => {
                      setSelectedFramework(framework.id);
                      setSearch("");
                    }}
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
                  : "All Controls"}
              </h3>

              <div className="control-filters">

                <select
                  className="control-select"
                  aria-label="Filter by framework"
                  value={selectedFramework}
                  onChange={(event) =>
                    setSelectedFramework(
                      event.target.value
                    )
                  }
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
                  placeholder="Search controls..."
                  aria-label="Search controls"
                  value={search}
                  onChange={(event) =>
                    setSearch(event.target.value)
                  }
                />

              </div>
            </div>

            <div className="table-scroll">

              <table>
                <thead>
                  <tr>
                    <th>CONTROL ID</th>
                    <th>CONTROL NAME</th>
                    <th>FRAMEWORKS</th>
                    <th>CONTROL OWNER</th>
                    <th>STATUS</th>
                  </tr>
                </thead>

                <tbody>

                  {filteredControls.map((control) => (
                    <tr key={control.id}>

                      <td className="control-id">
                        {control.id}
                      </td>

                      <td className="control-name">
                        {control.name}

                        <span className="control-description">
                          {control.description}
                        </span>
                      </td>

                      <td className="mapping-cell">

                        {control.frameworks.map((name) => (
                          <span
                            key={name}
                            className="framework-tag"
                          >
                            {name}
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
                        {canManage ? (
                          <select
                            className="control-select"
                            aria-label={
                              `Owner for ${control.name}`
                            }
                            value={control.owner_id ?? ""}
                            disabled={saving}
                            onChange={(event) =>
                              saveControl(control.id, {
                                owner_id:
                                  event.target.value === ""
                                    ? null
                                    : Number(
                                        event.target.value
                                      ),
                              })
                            }
                          >
                            <option value="">
                              Unassigned
                            </option>

                            {control.owner_id !== null &&
                              !owners.some(
                                (owner) =>
                                  owner.id === control.owner_id
                              ) && (
                                <option
                                  value={control.owner_id}
                                  disabled
                                >
                                  {control.owner || "Owner"}
                                  {" "}(unavailable)
                                </option>
                              )}

                            {owners.map((owner) => (
                              <option
                                key={owner.id}
                                value={owner.id}
                              >
                                {owner.name} (#{owner.id})
                              </option>
                            ))}
                          </select>
                        ) : (
                          control.owner || "Unassigned"
                        )}
                      </td>

                      <td>
                        {canManage ? (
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
              Showing {filteredControls.length} of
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
