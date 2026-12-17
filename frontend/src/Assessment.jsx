import { useEffect, useState } from "react";
import { API_URL } from "./api.js";

async function assessmentRequest(token, framework, options) {
  const response = await fetch(API_URL + "/api/assessments/" + encodeURIComponent(framework), {
    ...options,
    headers: { Authorization: "Bearer " + token },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || "Assessment failed.");
  return result;
}

function History({ token, framework, canAssess, refresh }) {
  const [entries, setEntries] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [savedId, setSavedId] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    assessmentRequest(token, framework, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setEntries(result.assessments); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [token, framework, savedId]);

  async function run() {
    setBusy(true);
    setError("");
    try {
      const { assessment } = await assessmentRequest(token, framework, { method: "POST" });
      setSavedId(assessment.id);
      refresh();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    {canAssess && <button className="primary-button" type="button" disabled={busy}
      onClick={run}>{busy ? "Saving…" : "Run gap assessment"}</button>}
    {error && <p role="alert" className="controls-error wide">{error}</p>}
    {savedId && !busy && !error && <p role="status">Assessment #{savedId} saved.</p>}
    {entries?.length === 0 && <p className="wide">No saved assessments yet. The scores below reflect current records.</p>}
    {entries?.length > 0 && <div className="wide history">
      <p role="status">Latest assessment <strong>#{entries[0].id}</strong> · {entries[0].manager} · {new Date(entries[0].created_at).toLocaleString()} · {entries[0].snapshot.summary.total} controls · Gap score {entries[0].snapshot.summary.gapScore}/100</p>
      <details>
        <summary>View saved findings ({entries.length})</summary>
        {entries.map(({ id, created_at, manager, snapshot }) => (
          <details className="record" key={id}>
            <summary>#{id} · {new Date(created_at).toLocaleString()} · {manager} · {snapshot.summary.total} controls · {snapshot.summary.openGaps} open gaps · {snapshot.summary.gapScore}/100</summary>
            {snapshot.findings.map(f => <p key={f.id}><b>{f.id} · {f.reference && f.reference + " · "}{f.name} · {f.gap_score}/100</b> — {f.owner || "Unassigned"} · {f.gaps.join(", ") || "Ready"}</p>)}
          </details>
        ))}
      </details>
    </div>}
  </>;
}

export default function Assessment({ token, user, frameworks, framework, onSelect, summary, onNavigate, refresh }) {
  const manager = ["admin", "compliance_officer"].includes(user.role);
  return <section className="workflow-panel">
    <div className="assessment-tools">
      <label>Framework
        <select className="control-select" value={framework} onChange={e => onSelect(e.target.value)}>
          <option value="all">All Frameworks</option>
          {frameworks.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>
      <div className="score"><span>Live gap score</span><b>{summary.gapScore ?? "N/A"}{summary.total ? " / 100" : ""}</b></div>
      {manager && <button className="secondary-button" onClick={() => onNavigate("Controls")}>Assign tasks</button>}
      {framework !== "all" && user.role !== "control_owner" && <History key={framework} token={token} framework={framework} canAssess={manager && summary.total > 0} refresh={refresh} />}
    </div>
    {manager && framework === "all" && <p>Select a framework to run and save a gap assessment.</p>}
    <details className="scoring"><summary>How gap scores work</summary>
      <p>Lower scores indicate fewer gaps. Each control can receive 20 points for a missing owner, 40 for missing implementation (20 in review), 40 for missing approved evidence (20 pending review), and 20 for requested changes. An otherwise complete control has 10 points until the auditor accepts it. The maximum is 100. The scope score is the average across its controls.</p>
    </details>
  </section>;
}
