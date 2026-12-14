import { useEffect, useState } from "react";
import Dashboard from "./Dashboard.jsx";
import Login from "./Login.jsx";
import { API_URL } from "./api.js";
import "./auth.css";

function App() {
  const [session, setSession] = useState(null);
  const [notice, setNotice] = useState("");

  function handleLogin(nextSession) {
    setNotice("");
    setSession(nextSession);
  }

  
async function handleLogout() {
  let message = "";

  try {
    if (session?.token) {
      const response = await fetch(
        `${API_URL}/api/auth/logout`,

        {
          method: "POST",

          headers: {
            Authorization: `Bearer ${session.token}`,
          },

          signal: AbortSignal.timeout(5000),
        }
      );

      if (!response.ok && response.status !== 401) {
        throw new Error("Server logout failed.");
      }
    }

  } catch {
    message =
      "Signed out locally. Server-side logout could not be confirmed.";

  } finally {
    setSession(null);
    setNotice(message);
  }
}

  

  useEffect(() => {
    if (!session) return;

    function expireSession() {
      setSession(null);
      setNotice("Your session has expired. Please sign in again.");
    }

    function checkExpiry() {
      if (Date.now() >= session.expiresAt) {
        expireSession();
      }
    }

    const timer = window.setTimeout(
      expireSession,
      Math.max(0, session.expiresAt - Date.now())
    );

    window.addEventListener("focus", checkExpiry);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", checkExpiry);
    };
  }, [session]);

  // This version keeps the session in memory.
  // Refreshing the page requires another login.
  return session ? (
    <Dashboard
      user={session.user}
      token={session.token}
      onLogout={handleLogout}
    />
  ) : (
    <Login onLogin={handleLogin} notice={notice} />
  );
}

export default App;
