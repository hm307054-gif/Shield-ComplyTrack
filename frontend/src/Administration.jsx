
import { useEffect, useState } from "react";
import { API_URL } from "./api.js";

const roleLabels = {
  admin: "Administrator",
  compliance_officer: "Compliance Manager",
  control_owner: "Control Owner",
  external_auditor: "Auditor",
};

function auditActor(log) {
  if (log.actor_id) return `User #${log.actor_id}`;
  return log.action === "DEADLINE_REMINDER"
    ? "System (Celery)"
    : "Unauthenticated / unknown";
}

const emptyForm = {
  name: "",
  email: "",
  password: "",
  confirmPassword: "",
  role: "control_owner",
};

async function apiRequest(route, token, options = {}) {
  const response = await fetch(API_URL + route, {
    ...options,

    signal:
      options.signal || AbortSignal.timeout(20000),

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

function formatDate(value) {
  return new Date(value).toLocaleString();
}

function Administration({
  token,
  mode = "users",
}) {
  const usersPage = mode === "users";

  const [records, setRecords] = useState([]);
  const [form, setForm] = useState(emptyForm);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");

  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [reload, setReload] = useState(0);

  // Load the user directory or audit register.
  useEffect(() => {
    const controller = new AbortController();

    async function loadRecords() {
      try {
        const data = await apiRequest(
          usersPage
            ? "/api/users"
            : "/api/audit-logs",

          token,

          {
            signal: controller.signal,
          }
        );

        if (!controller.signal.aborted) {
          setRecords(
            usersPage ? data.users : data.logs
          );

          setLoadError("");
        }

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

    loadRecords();

    return () => controller.abort();

  }, [token, usersPage, reload]);

  function refreshRecords() {
    setLoading(true);
    setLoadError("");
    setReload((previous) => previous + 1);
  }

  function updateField(event) {
    const { name, value } = event.target;

    setForm((previous) => ({
      ...previous,
      [name]: value,
    }));
  }

  // Create a new account.
  async function createUser(event) {
    event.preventDefault();

    if (busy) return;

    setError("");
    setSuccess("");

    if (form.password !== form.confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    if (form.password.length < 12) {
      setError(
        "Use a password of at least 12 characters."
      );
      return;
    }

    setBusy(true);

    try {
      const data = await apiRequest(
        "/api/users",
        token,

        {
          method: "POST",

          body: JSON.stringify({
            name: form.name.trim(),
            email: form.email.trim().toLowerCase(),
            password: form.password,
            role: form.role,
          }),
        }
      );

      setSuccess(
        `Account created for ${data.user.name}.`
      );

      setForm({ ...emptyForm });
      setShowForm(false);

      refreshRecords();

    } catch (problem) {
      setError(problem.message);

    } finally {
      setBusy(false);
    }
  }

  // Activate or deactivate an existing account.
  async function changeAccountStatus(account) {
    if (busy) return;

    const nextStatus = !account.is_active;

    const action = nextStatus
      ? "activate"
      : "deactivate";

    if (
      !window.confirm(
        `Are you sure you want to ${action} ${account.name}?`
      )
    ) {
      return;
    }

    setBusy(true);
    setError("");
    setSuccess("");

    try {
      const data = await apiRequest(
        `/api/users/${account.id}/active`,
        token,

        {
          method: "PATCH",

          body: JSON.stringify({
            is_active: nextStatus,
          }),
        }
      );

      setSuccess(data.message);

      refreshRecords();

    } catch (problem) {
      setError(problem.message);

    } finally {
      setBusy(false);
    }
  }

  const query = search.trim().toLowerCase();
  const filteredRecords = records.filter((item) => {
    if (usersPage) {
      const text =
        `${item.id} ${item.name} ${item.email} ${roleLabels[item.role] || item.role}`;

      return (
        text.toLowerCase().includes(query) &&
        (
          filter === "all" ||
          filter === item.role
        )
      );
    }

    const successful =
      item.http_status >= 200 &&
      item.http_status < 300;

    // Match both the raw event codes and the labels shown in the table.
    const text = [
      item.action.replaceAll("_", " "),
      `Event #${item.id}`,
      auditActor(item),
      roleLabels[item.actor_role] || item.actor_role,
      item.target_type,
      item.target_id,
      item.http_status,
      successful ? "Success" : "Not successful",
      item.action,
      item.actor_role,
    ].join(" ");

    return (
      text.toLowerCase().includes(query) &&
      (
        filter === "all" ||
        (filter === "success" && successful) ||
        (filter === "failed" && !successful)
      )
    );
  });

  const successfulCount = filteredRecords.filter(
    (item) =>
      usersPage
        ? item.is_active
        : item.http_status >= 200 &&
          item.http_status < 300
  ).length;

  if (loading) {
    return (
      <div className="page-content">
        <p>Loading administration data...</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="page-content">
        <p className="controls-error" role="alert">
          {loadError}
        </p>

        <button
          className="primary-button"
          onClick={refreshRecords}
        >
          Try Again
        </button>
      </div>
    );
  }

  return (
    <div className="page-content">

      <section className="welcome-section">
        <div>
          <div className="eyebrow">
            SECURITY ADMINISTRATION
          </div>

          <h1>
            {usersPage
              ? "User Management"
              : "Security Audit Logs"}
          </h1>

          <p>
            {usersPage
              ? "Manage authorized users and their access."
              : "Monitor recorded security-related API activity."}
          </p>
        </div>

        <div className="readiness-header-actions">

          <button
            className="secondary-button"
            disabled={busy}
            onClick={refreshRecords}
          >
            Refresh
          </button>

          {usersPage && (
            <button
              className="primary-button"
              disabled={busy}
              onClick={() => {
                setShowForm(!showForm);

                if (showForm) {
                  setForm({ ...emptyForm });
                }

                setError("");
              }}
            >
              {showForm
                ? "Cancel"
                : "+ Create User"}
            </button>
          )}

        </div>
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

      {/* Statistics */}
      <section className="stats-grid">

        <div className="stat-card">
          <div className="stat-top">
            {usersPage
              ? "Users"
              : "Recent Events"}
          </div>

          <h2>{filteredRecords.length}</h2>

          <span className="stat-note">
            Records in current view
          </span>
        </div>

        <div className="stat-card">
          <div className="stat-top">
            {usersPage
              ? "Active Accounts"
              : "Successful Requests"}
          </div>

          <h2>{successfulCount}</h2>

          <span className="stat-note">
            {usersPage
              ? "Accounts with active access"
              : "HTTP 2xx responses"}
          </span>
        </div>

        <div className="stat-card">
          <div className="stat-top">
            {usersPage
              ? "Inactive Accounts"
              : "Other Responses"}
          </div>

          <h2>
            {filteredRecords.length - successfulCount}
          </h2>

          <span className="stat-note">
            {usersPage
              ? "Access disabled"
              : "Non-2xx responses"}
          </span>
        </div>

      </section>

      {/* Create user form */}
      {usersPage && showForm && (
        <section className="admin-card">

          <h2>Create New User</h2>

          <p>
            Assign an appropriate role and
            create a private initial password.
          </p>

          <form
            className="admin-form"
            onSubmit={createUser}
          >

            <label>
              Full Name

              <input
                name="name"
                value={form.name}
                onChange={updateField}
                maxLength={120}
                required
                disabled={busy}
                placeholder="Enter full name"
              />
            </label>

            <label>
              Email Address

              <input
                type="email"
                name="email"
                value={form.email}
                onChange={updateField}
                maxLength={254}
                required
                disabled={busy}
                placeholder="user@shield.test"
              />
            </label>

            <label>
              Account Role

              <select
                name="role"
                value={form.role}
                onChange={updateField}
                disabled={busy}
              >
                {Object.entries(roleLabels).map(
                  ([value, label]) => (
                    <option
                      key={value}
                      value={value}
                    >
                      {label}
                    </option>
                  )
                )}
              </select>
            </label>

            <label>
              Password

              <input
                type="password"
                name="password"
                value={form.password}
                onChange={updateField}
                minLength={12}
                maxLength={72}
                autoComplete="new-password"
                required
                disabled={busy}
              />
            </label>

            <label>
              Confirm Password

              <input
                type="password"
                name="confirmPassword"
                value={form.confirmPassword}
                onChange={updateField}
                minLength={12}
                maxLength={72}
                autoComplete="new-password"
                required
                disabled={busy}
              />
            </label>

            <div className="admin-form-footer">

              <small>
                Use a unique password of at least
                12 characters. Administrator accounts
                cannot be deactivated from this interface.
              </small>

              <button
                type="submit"
                className="primary-button"
                disabled={busy}
              >
                {busy
                  ? "Creating Account..."
                  : "Create Account"}
              </button>

            </div>

          </form>
        </section>
      )}

      {/* User directory or audit register */}
      <section className="table-card">

        <div className="table-toolbar">

          <h3>
            {usersPage
              ? "User Directory"
              : "Audit Register"}
          </h3>

          <div className="control-filters">

            <select
              className="control-select"
              aria-label="Filter records"
              value={filter}
              onChange={(event) =>
                setFilter(event.target.value)
              }
            >
              <option value="all">
                {usersPage
                  ? "All Roles"
                  : "All Outcomes"}
              </option>

              {usersPage
                ? Object.entries(roleLabels).map(
                    ([value, label]) => (
                      <option
                        key={value}
                        value={value}
                      >
                        {label}
                      </option>
                    )
                  )

                : (
                  <>
                    <option value="success">
                      Successful
                    </option>

                    <option value="failed">
                      Other Responses
                    </option>
                  </>
                )
              }
            </select>

            <input
              className="search-input"
              type="search"
              aria-label="Search records"
              placeholder={
                usersPage
                  ? "Search users..."
                  : "Search audit events..."
              }
              value={search}
              onChange={(event) =>
                setSearch(event.target.value)
              }
            />

          </div>
        </div>

        <div className="table-scroll">

          {usersPage ? (
            <table>
              <thead>
                <tr>
                  <th>USER</th>
                  <th>ROLE</th>
                  <th>STATUS</th>
                  <th>CREATED</th>
                  <th>ACTION</th>
                </tr>
              </thead>

              <tbody>
                {filteredRecords.map((account) => (
                  <tr key={account.id}>

                    <td>
                      <div className="admin-user">
                        <div className="admin-avatar">
                          {account.name
                            .charAt(0)
                            .toUpperCase()}
                        </div>

                        <div>
                          <strong>{account.name}</strong>

                          <span className="evidence-meta">
                            #{account.id} · {account.email}
                          </span>
                        </div>
                      </div>
                    </td>

                    <td>
                      <span className="framework-tag">
                        {roleLabels[account.role]}
                      </span>
                    </td>

                    <td>
                      <span
                        className={
                          `live-status ${
                            account.is_active
                              ? "approved"
                              : "rejected"
                          }`
                        }
                      >
                        {account.is_active
                          ? "Active"
                          : "Inactive"}
                      </span>
                    </td>

                    <td>
                      {formatDate(account.created_at)}
                    </td>

                    <td>
                      {account.role === "admin" ? (
                        <span className="evidence-meta">
                          Protected account
                        </span>

                      ) : (
                        <button
                          className={
                            `evidence-action ${
                              account.is_active
                                ? "delete"
                                : "approve"
                            }`
                          }
                          disabled={busy}
                          onClick={() =>
                            changeAccountStatus(account)
                          }
                        >
                          {account.is_active
                            ? "Deactivate"
                            : "Activate"}
                        </button>
                      )}
                    </td>

                  </tr>
                ))}

                {filteredRecords.length === 0 && (
                  <tr>
                    <td
                      colSpan="5"
                      className="empty-state"
                    >
                      No matching users.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

          ) : (
            <table>
              <thead>
                <tr>
                  <th>EVENT</th>
                  <th>ACTOR</th>
                  <th>TARGET</th>
                  <th>HTTP RESULT</th>
                  <th>TIMESTAMP</th>
                </tr>
              </thead>

              <tbody>
                {filteredRecords.map((log) => {
                  const successful =
                    log.http_status >= 200 &&
                    log.http_status < 300;

                  return (
                    <tr key={log.id}>

                      <td>
                        <strong>
                          {log.action.replace(/_/g, " ")}
                        </strong>

                        <span className="evidence-meta">
                          Event #{log.id}
                        </span>
                      </td>

                      <td>
                        {auditActor(log)}

                        {log.actor_role && (
                          <span className="evidence-meta">
                            {roleLabels[log.actor_role] ||
                              log.actor_role}
                          </span>
                        )}
                      </td>

                      <td>
                        {log.target_type}

                        {log.target_id && (
                          <span className="evidence-meta">
                            {log.target_id}
                          </span>
                        )}
                      </td>

                      <td>
                        <span
                          className={
                            `live-status ${
                              successful
                                ? "approved"
                                : "rejected"
                            }`
                          }
                        >
                          {log.http_status}
                          {" "}
                          {successful
                            ? "Success"
                            : "Not successful"}
                        </span>
                      </td>

                      <td>
                        {formatDate(log.created_at)}
                      </td>

                    </tr>
                  );
                })}

                {filteredRecords.length === 0 && (
                  <tr>
                    <td
                      colSpan="5"
                      className="empty-state"
                    >
                      No matching audit events.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}

        </div>

        <div className="table-footer">
          Showing {filteredRecords.length} of
          {" "}{records.length} loaded {records.length === 1 ? "record" : "records"}
        </div>

      </section>

      <div className="disclaimer">
        {usersPage
          ? "Administrator-only user directory. Up to 100 accounts are displayed."
          : "Administrator-only activity register. Displays the latest 200 recorded events. Passwords, tokens and evidence contents are not recorded."}
      </div>

    </div>
  );
}

export default Administration;
