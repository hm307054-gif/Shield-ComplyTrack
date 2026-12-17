
import { useLayoutEffect, useState } from "react";

import Policies from "./Policies.jsx";
import "./workflow.css";
import Controls from "./Controls.jsx";
import Evidence from "./Evidence.jsx";
import Readiness from "./Readiness.jsx";
import Reports from "./Reports.jsx";
import Administration from "./Administration.jsx";
const navigation = [
  { name: "Overview", icon: "▦" },
  { name: "Frameworks", icon: "▤" },
  { name: "Controls", icon: "☷" },
  { name: "Evidence", icon: "▣" },
  { name: "Gap Analysis", icon: "◉" },
  { name: "Reports", icon: "▧" },
  { name: "Policy Templates", icon: "▥" },

  {
    name: "Users",
    icon: "♙",
    adminOnly: true,
  },

  {
    name: "Audit Logs",
    icon: "≡",
    adminOnly: true,
  },
];

function Dashboard({
  user,
  token,
  onLogout,
}) {
  const [activePage, setActivePage] =
    useState(user.role === "control_owner" ? "Controls" : "Overview");
  const [framework, setFramework] = useState("all");
  const [focusId, setFocusId] = useState("");
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [activePage]);

  const scope = { framework, setFramework };
  function openEvidence(id) {
    setFocusId(id);
    setActivePage("Evidence");
  }

  const pageLabel = name => name === "Controls" && user.role === "control_owner" ? "My Tasks" : name;
  const roleName = {
    admin: "Administrator",
    compliance_officer: "Compliance Manager",
    control_owner: "Control Owner",
    external_auditor: "Auditor",
  }[user.role] || "User";

  const initials =
    user.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase() || "U";

  return (
    <div className="app-layout">

      {/* Sidebar */}
      <aside className="sidebar">

        <div className="brand">
          <div className="brand-icon">
            S
          </div>

          <div>
            <h2>Shield</h2>
            <span>COMPLYTRACK</span>
          </div>
        </div>

        <div className="workspace-label">
          WORKSPACE
        </div>

        <nav className="navigation">

          
          {navigation
            .filter(item => (!item.adminOnly || user.role === "admin") &&
              !(item.name === "Reports" && user.role === "control_owner"))
            .map((item) => (
            <button
              key={item.name}
              type="button"
              title={pageLabel(item.name)}
              aria-label={pageLabel(item.name)}
              aria-current={
                activePage === item.name
                  ? "page"
                  : undefined
              }
              className={
                `nav-link ${
                  activePage === item.name
                    ? "active"
                    : ""
                }`
              }
              onClick={() => { setFocusId(""); setActivePage(item.name); }}
            >
              <span
                className="nav-icon"
                aria-hidden="true"
              >
                {item.icon}
              </span>

              <span className="nav-text">{pageLabel(item.name)}</span>
            </button>
          ))}

        </nav>

        <div className="sidebar-bottom">

          <div className="security-card">
            <div className="security-symbol">
              ✦
            </div>

            <strong>Stay compliant</strong>

            <p>
              Monitor controls, supporting evidence
              and security readiness.
            </p>
          </div>

          <div className="profile">

            <div className="avatar">
              {initials}
            </div>

            <div>
              <strong>{user.name}</strong>
              <span>{roleName}</span>
            </div>

          </div>

        </div>

      </aside>

      {/* Main workspace */}
      <main className="main-content">

        <header className="topbar">

          <div className="breadcrumb">
            Workspace / <strong>{pageLabel(activePage)}</strong>
          </div>

          <div className="topbar-right">

            <span className="demo-label">
              LOCAL WORKSPACE
            </span>

            <div
              className="top-avatar"
              aria-label={user.name}
            >
              {initials}
            </div>

            <button
              type="button"
              className="auth-logout"
              onClick={onLogout}
            >
              Log out
            </button>

          </div>

        </header>

        {/* Overview */}
        {activePage === "Overview" ? (

          <Readiness
            key="overview"
            token={token}
            mode="overview"
            onNavigate={setActivePage}
          />

        ) : activePage === "Frameworks" ? (

          <Controls
            {...scope} openEvidence={openEvidence} onNavigate={setActivePage}
            key="frameworks"
            token={token}
            user={user}
            mode="frameworks"
          />

        ) : activePage === "Controls" ? (

          <Controls
            {...scope} openEvidence={openEvidence} onNavigate={setActivePage}
            key="controls"
            token={token}
            user={user}
            mode="controls"
          />

        ) : activePage === "Evidence" ? (

          <Evidence
            initialControl={focusId}
            token={token}
            user={user}
          />

        ) : activePage === "Gap Analysis" ? (

          <Readiness
            key="gaps" {...scope} user={user}
            token={token}
            mode="gaps"
            onNavigate={setActivePage}
          />

        ) : activePage === "Reports" ? (

          <Reports token={token} user={user} {...scope} />
        ) : activePage === "Policy Templates" ? (
          <Policies />

) : activePage === "Users" &&
    user.role === "admin" ? (

  <Administration
    key="users"
    token={token}
    mode="users"
  />

) : activePage === "Audit Logs" &&
    user.role === "admin" ? (

  <Administration
    key="audit"
    token={token}
    mode="audit"
  />

) : (

  <div className="page-content">
    <h1>Access Unavailable</h1>
    <p>You do not have permission to view this page.</p>
  </div>

)}

      </main>

    </div>
  );
}

export default Dashboard;
