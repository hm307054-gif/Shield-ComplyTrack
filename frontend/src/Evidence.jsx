
import { useEffect, useRef, useState } from "react";
import { API_URL } from "./api.js";

const MAX_SIZE = 5 * 1024 * 1024;

const statusLabels = {
  pending: "Pending Review",
  approved: "Approved",
  rejected: "Rejected",
};

async function apiRequest(route, token, options = {}) {
  const response = await fetch(API_URL + route, {
    ...options,

    signal:
      options.signal || AbortSignal.timeout(30000),

    headers: {
      Authorization: `Bearer ${token}`,
      ...options.headers,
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

function formatSize(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function Evidence({ token, user, initialControl = "" }) {
  const [controls, setControls] = useState([]);
  const [evidence, setEvidence] = useState([]);

  const [controlId, setControlId] = useState(initialControl);
  const [search, setSearch] = useState(initialControl);
  const [statusFilter, setStatusFilter] =
    useState("all");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  const fileInput = useRef(null);

  const canManage = user.role === "admin";
  const canReview = user.role === "external_auditor";
  const canUpload = canManage || user.role === "control_owner";

  // Load controls and evidence from the backend.
  useEffect(() => {
    const controller = new AbortController();

    async function loadData() {
      try {
        const options = {
          signal: controller.signal,
        };

        const [controlsData, evidenceData] =
          await Promise.all([
            apiRequest(
              "/api/controls",
              token,
              options
            ),

            apiRequest(
              "/api/evidence",
              token,
              options
            ),
          ]);

        if (controller.signal.aborted) return;

        setControls(controlsData.controls);
        setEvidence(evidenceData.evidence);

        setControlId((previous) =>
          controlsData.controls.some(
            (control) => control.id === previous
          )
            ? previous
            : controlsData.controls[0]?.id || ""
        );

        setLoadError("");

      } catch (problem) {
        if (!controller.signal.aborted) {
          setLoadError(problem.message);
        }

      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    loadData();

    return () => controller.abort();

  }, [token, reload]);

  // Refresh records after an update.
  function refreshData() {
    setLoading(true);
    setLoadError("");
    setReload((previous) => previous + 1);
  }

  // Run an evidence action and display its result.
  async function runAction(action, refresh = true) {
    setBusy(true);
    setError("");
    setSuccess("");

    try {
      const message = await action();

      setSuccess(message);

      if (refresh) {
        refreshData();
      }

    } catch (problem) {
      setError(
        problem.message || "The request failed."
      );

    } finally {
      setBusy(false);
    }
  }

  // Upload evidence.
  async function handleUpload(event) {
    event.preventDefault();

    if (busy || loading) return;

    setError("");
    setSuccess("");

    const file = fileInput.current?.files?.[0];

    if (!controlId || !file) {
      setError("Select a control and a file.");
      return;
    }

    if (file.size > MAX_SIZE || file.size === 0) {
      setError(
        "Choose a nonempty file no larger than 5 MB."
      );
      return;
    }

    if (!/\.(pdf|png|jpe?g)$/i.test(file.name)) {
      setError(
        "Only PDF, PNG and JPEG files are allowed."
      );
      return;
    }

    const formData = new FormData();

    formData.append("file", file);

    await runAction(async () => {
      const data = await apiRequest(
        `/api/controls/${encodeURIComponent(controlId)}/evidence`,

        token,

        {
          method: "POST",
          body: formData,
        }
      );

      if (fileInput.current) {
        fileInput.current.value = "";
      }

      // A previous search or status filter can hide the newly pending file.
      setSearch(controlId);
      setStatusFilter("all");
      return data.message;
    });
  }

  // Download evidence with the login token.
  async function downloadEvidence(item) {
    await runAction(async () => {
      const response = await fetch(
        `${API_URL}/api/evidence/${item.id}/download`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },

          signal: AbortSignal.timeout(30000),
        }
      );

      if (!response.ok) {
        const data =
          await response.json().catch(() => null);

        throw new Error(
          data?.message || "Download failed."
        );
      }

      const blob = await response.blob();

      const url = URL.createObjectURL(blob);

      const link = document.createElement("a");

      link.href = url;
      link.download = item.original_name;

      document.body.appendChild(link);
      link.click();
      link.remove();

      window.setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1000);

      return "Evidence download requested.";

    }, false);
  }

  // Approve or reject evidence.
  async function reviewEvidence(id, status) {
    const action =
      status === "approved" ? "approve" : "reject";

    if (
      !window.confirm(
        `Are you sure you want to ${action} this evidence?`
      )
    ) {
      return;
    }

    await runAction(async () => {
      const data = await apiRequest(
        `/api/evidence/${id}/review`,
        token,

        {
          method: "PATCH",

          headers: {
            "Content-Type": "application/json",
          },

          body: JSON.stringify({ status }),
        }
      );

      return data.message;
    });
  }

  // Permanently delete evidence.
  async function deleteEvidence(id) {
    if (
      !window.confirm(
        "Permanently delete this evidence file?"
      )
    ) {
      return;
    }

    await runAction(async () => {
      const data = await apiRequest(
        `/api/evidence/${id}`,
        token,

        {
          method: "DELETE",
        }
      );

      return data.message;
    });
  }

  // Calculate live evidence statistics.
  const approved = evidence.filter(
    (item) => item.status === "approved"
  ).length;

  const pending = evidence.filter(
    (item) => item.status === "pending"
  ).length;

  const rejected = evidence.filter(
    (item) => item.status === "rejected"
  ).length;

  // A full control ID scopes the list even if another control's filename mentions it.
  const query = search.trim().toLowerCase();
  const exactControl = controls.find(control => control.id.toLowerCase() === query);
  const filteredEvidence = evidence.filter((item) => {
    const matchesSearch = exactControl
      ? item.control_id === exactControl.id
      : `${item.original_name} ${item.control_name} ${item.control_id} ${item.uploader || ""}`
          .toLowerCase()
          .includes(query);

    const matchesStatus =
      statusFilter === "all" ||
      item.status === statusFilter;

    return matchesSearch && matchesStatus;
  });

  return (
    <div className="page-content">

      <section className="welcome-section">
        <div>
          <div className="eyebrow">
            COMPLIANCE MANAGEMENT
          </div>

          <h1>Evidence Management</h1>

          <p>
            {canManage
              ? "Upload files and manage pending submissions."
              : canUpload
                ? "Submit and track files for your assigned controls."
                : "View and download supporting compliance evidence."}
          </p>
        </div>

        <button
          type="button"
          className="primary-button"
          disabled={busy || loading}
          onClick={refreshData}
        >
          Refresh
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

      {!canManage && (
        <div className="control-notice">
          {user.role === "external_auditor"
      ? "Download each file and check it against its control before approving or rejecting it."
      : canUpload ? "You can submit and view evidence for your assigned controls only." : "Review progress here. Auditors record evidence decisions."}
          
        </div>
      )}

      {loading ? (
        <p>Loading evidence...</p>

      ) : loadError ? (
        <div>
          <p className="controls-error" role="alert">
            {loadError}
          </p>

          <button
            className="primary-button"
            onClick={refreshData}
          >
            Try Again
          </button>
        </div>

      ) : (
        <>

          {/* Statistics */}
          <section className="stats-grid">
            <div className="stat-card">
              <div className="stat-top">
                Total Evidence
                <div className="stat-icon blue-icon">
                  ▤
                </div>
              </div>

              <h2>{evidence.length}</h2>

              <span className="stat-note">
                Available files
              </span>
            </div>

            <div className="stat-card">
              <div className="stat-top">
                Approved
                <div className="stat-icon green-icon">
                  ✓
                </div>
              </div>

              <h2>{approved}</h2>

              <span className="stat-note">
                Reviewed and accepted
              </span>
            </div>

            <div className="stat-card">
              <div className="stat-top">
                Pending Review
                <div className="stat-icon orange-icon">
                  ◷
                </div>
              </div>

              <h2>{pending}</h2>

              <span className="stat-note">
                Awaiting review
              </span>
            </div>

            <div className="stat-card">
              <div className="stat-top">
                Rejected
                <div className="stat-icon purple-icon">
                  ×
                </div>
              </div>

              <h2>{rejected}</h2>

              <span className="stat-note">
                Evidence needs replacement
              </span>
            </div>
          </section>

          {/* Upload form */}
          {canUpload && (
          <section className="evidence-upload-card">

            <h2>Upload Evidence</h2>

            <p>
              Attach a supporting document or screenshot
              to a compliance control.
            </p>

            {controls.length === 0 ? (
              <div className="control-notice">
                No controls are available for upload.
                Contact your compliance officer.
              </div>

            ) : (
              <form onSubmit={handleUpload}>

                <label htmlFor="evidence-control">
                  Select Compliance Control
                </label>

                <select
                  id="evidence-control"
                  className="control-select"
                  value={controlId}
                  disabled={busy}
                  required
                  onChange={(event) => {
                    const next = event.target.value;
                    setControlId(next);
                    setSearch(next);
                  }}
                >
                  {controls.map((control) => (
                    <option
                      key={control.id}
                      value={control.id}
                    >
                      {control.id} — {control.name}
                    </option>
                  ))}
                </select>

                <div className="evidence-dropzone">

                  <div
                    className="evidence-upload-icon"
                    aria-hidden="true"
                  >
                    ↑
                  </div>

                  <strong>Choose supporting evidence</strong>

                  <p>
                    PDF, PNG, JPG or JPEG. Maximum 5 MB.
                  </p>

                  <input
                    ref={fileInput}
                    type="file"
                    aria-label="Choose evidence file"
                    accept=".pdf,.png,.jpg,.jpeg"
                    disabled={busy}
                    required
                  />

                </div>

                <button
                  className="primary-button evidence-submit"
                  type="submit"
                  disabled={busy}
                >
                  {busy
                    ? "Processing..."
                    : "Upload Evidence"}
                </button>

              </form>
            )}
          
          </section>
          )}

{/* Evidence register */}

          {/* Evidence register */}
          <section className="section-heading">
            <div>
              <h2>Evidence Register</h2>
              <p>Track submissions and review decisions.</p>
            </div>
          </section>

          <section className="table-card">

            <div className="table-toolbar">
              <h3>Uploaded Evidence</h3>

              <div className="control-filters">
                <select
                  className="control-select"
                  aria-label="Filter evidence by status"
                  value={statusFilter}
                  onChange={(event) =>
                    setStatusFilter(event.target.value)
                  }
                >
                  <option value="all">
                    All Statuses
                  </option>

                  <option value="pending">
                    Pending Review
                  </option>

                  <option value="approved">
                    Approved
                  </option>

                  <option value="rejected">
                    Rejected
                  </option>
                </select>

                <input
                  className="search-input"
                  type="search"
                  aria-label="Search evidence"
                  placeholder="Search evidence..."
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
                    <th>FILE</th>
                    <th>CONTROL</th>
                    <th>UPLOADED BY</th>
                    <th>STATUS</th>
                    <th>ACTIONS</th>
                  </tr>
                </thead>

                <tbody>

                  {filteredEvidence.map((item) => {
                    const canDelete =
                      canManage ||
                      (
                        user.role === "control_owner" &&
                        item.uploaded_by === user.id &&
                        item.status === "pending"
                      );

                    return (
                      <tr key={item.id}>

                        <td className="evidence-file-cell">
                          <strong>
                            {item.original_name}
                          </strong>

                          <span className="evidence-meta">
                            #{item.id} · {formatSize(item.file_size)}
                          </span>

                          <details className="evidence-hash">
                            <summary>SHA-256 fingerprint</summary>
                            <code>{item.sha256}</code>
                          </details>
                        </td>

                        <td>
                          <span className="control-id">
                            {item.control_id}
                          </span>

                          <span className="evidence-meta">
                            {item.control_name}
                          </span>
                        </td>

                        <td>
                          {item.uploader || "Unknown"}

                          <span className="evidence-meta">
                            {new Date(
                              item.uploaded_at
                            ).toLocaleString()}
                          </span>
                        </td>

                        <td>
                          <span
                            className={`live-status ${item.status}`}
                          >
                            {statusLabels[item.status]}
                          </span>

                          {item.reviewed_at && (
                            <span className="evidence-meta">
                              Reviewed by{" "}
                              {item.reviewer || "Unknown"}

                              <br />

                              {new Date(
                                item.reviewed_at
                              ).toLocaleString()}
                            </span>
                          )}
                        </td>

                        <td>
                          <div className="evidence-actions">

                            <button
                              className="evidence-action download"
                              disabled={busy}
                              onClick={() =>
                                downloadEvidence(item)
                              }
                            >
                              Download
                            </button>

                            {canReview &&
                              item.status === "pending" && (
                                <>
                                  <button
                                    className="evidence-action approve"
                                    disabled={busy}
                                    onClick={() =>
                                      reviewEvidence(
                                        item.id,
                                        "approved"
                                      )
                                    }
                                  >
                                    Approve
                                  </button>

                                  <button
                                    className="evidence-action reject"
                                    disabled={busy}
                                    onClick={() =>
                                      reviewEvidence(
                                        item.id,
                                        "rejected"
                                      )
                                    }
                                  >
                                    Reject
                                  </button>
                                </>
                              )}

                            {canDelete && item.status === "pending" && (
                              <button
                                className="evidence-action delete"
                                disabled={busy}
                                onClick={() =>
                                  deleteEvidence(item.id)
                                }
                              >
                                Delete
                              </button>
                            )}

                          </div>
                        </td>

                      </tr>
                    );
                  })}

                  {filteredEvidence.length === 0 && (
                    <tr>
                      <td
                        colSpan="5"
                        className="empty-state"
                      >
                        No matching evidence found.
                      </td>
                    </tr>
                  )}

                </tbody>
              </table>
            </div>

            <div className="table-footer">
              Showing {filteredEvidence.length} of
              {" "}{evidence.length} evidence {evidence.length === 1 ? "file" : "files"}
            </div>

          </section>

          <div className="disclaimer">
            Shield ComplyTrack · Evidence Management ·
            Use non-sensitive demonstration files.
          </div>

        </>
      )}

    </div>
  );
}

export default Evidence;
