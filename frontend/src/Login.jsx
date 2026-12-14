import { useState } from "react";

const API_URL = "http://127.0.0.1:5000";

const roles = [
  "admin",
  "compliance_officer",
  "control_owner",
  "external_auditor",
];

async function apiRequest(route, options = {}) {
  const response = await fetch(API_URL + route, {
    ...options,
    signal: AbortSignal.timeout(15000),
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(
      data?.message || `Request failed (${response.status}).`
    );
  }

  if (data?.success !== true) {
    throw new Error("The server returned an unexpected response.");
  }

  return data;
}

// Read the expiry time for the screen timer.
// The backend verifies whether the token is valid.
function tokenExpiry(token) {
  try {
    const parts = token.split(".");

    if (parts.length !== 3) {
      throw new Error();
    }

    const base64 = parts[1]
      .replace(/-/g, "+")
      .replace(/_/g, "/");

    const padded = base64.padEnd(
      Math.ceil(base64.length / 4) * 4,
      "="
    );

    const bytes = Uint8Array.from(
      atob(padded),
      (character) => character.charCodeAt(0)
    );

    const claims = JSON.parse(
      new TextDecoder().decode(bytes)
    );

    const expiresAt = claims.exp * 1000;

    if (
      typeof claims.exp !== "number" ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now()
    ) {
      throw new Error();
    }

    return expiresAt;
  } catch {
    throw new Error(
      "The session is invalid or expired. Please sign in again."
    );
  }
}

function Login({ onLogin, notice }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();

    if (busy) return;

    setError("");
    setBusy(true);

    try {
      const login = await apiRequest("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: email.trim(),
          password,
        }),
      });

      if (
        typeof login.token !== "string" ||
        !login.token
      ) {
        throw new Error(
          "The server did not return a login token."
        );
      }

      const me = await apiRequest("/api/auth/me", {
        headers: {
          Authorization: `Bearer ${login.token}`,
        },
      });

      const user = me.user;

      if (
        !user ||
        !Number.isInteger(user.id) ||
        user.id < 1 ||
        typeof user.name !== "string" ||
        !user.name.trim() ||
        typeof user.email !== "string" ||
        !roles.includes(user.role) ||
        user.is_active !== true
      ) {
        throw new Error(
          "The server returned an invalid account. Please try again."
        );
      }

      const expiresAt = tokenExpiry(login.token);

      setPassword("");

      onLogin({
        token: login.token,
        user,
        expiresAt,
      });
    } catch (problem) {
      if (
        problem.name === "TimeoutError" ||
        problem.name === "AbortError"
      ) {
        setError(
          "The server took too long to respond. Please try again."
        );
      } else if (problem instanceof TypeError) {
        setError(
          "Could not reach the server. Check that the backend is running and open this app at http://localhost:5173."
        );
      } else {
        setError(
          problem.message || "Sign-in failed. Please try again."
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-screen">
      <aside
        className="auth-aside"
        aria-label="About Shield ComplyTrack"
      >
        <div className="auth-brand">
          <span
            className="auth-brand-icon"
            aria-hidden="true"
          >
            S
          </span>

          <div>
            <strong>Shield</strong>
            <span>COMPLYTRACK</span>
          </div>
        </div>

        <div className="auth-intro">
          <p className="auth-eyebrow">
            COMPLIANCE MANAGEMENT
          </p>

          <h2>Keep your compliance work organized.</h2>

          <p>
            Your workspace for security controls, evidence,
            and compliance readiness.
          </p>

          <div className="auth-frameworks">
            <span>ISO 27001</span>
            <span>GDPR</span>
            <span>SOC 2</span>
          </div>
        </div>

        <p className="auth-aside-footer">
          Shield ComplyTrack
        </p>
      </aside>

      <main
        className="auth-form-area"
        aria-labelledby="login-title"
      >
        <section className="auth-card">
          <p className="auth-form-eyebrow">
            YOUR WORKSPACE
          </p>

          <h1 id="login-title">Welcome back</h1>

          <p className="auth-subtitle">
            Sign in with your Shield ComplyTrack account.
          </p>

          {notice && (
            <p className="auth-notice" role="status">
              {notice}
            </p>
          )}

          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}

          <form
            onSubmit={handleSubmit}
            aria-busy={busy}
          >
            <label htmlFor="auth-email">
              Email address
            </label>

            <input
              id="auth-email"
              name="email"
              type="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              required
              disabled={busy}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
            />

            <label htmlFor="auth-password">
              Password
            </label>

            <input
              id="auth-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              disabled={busy}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Enter your password"
            />

            <button
              className="auth-submit"
              type="submit"
              disabled={busy}
            >
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </form>

          <p className="auth-form-footer">
            Shield ComplyTrack · Compliance workspace
          </p>
        </section>
      </main>
    </div>
  );
}

export default Login;