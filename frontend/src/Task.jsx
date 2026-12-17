import { useRef } from "react";

function TaskDialog({ control, owners, disabled, onSave, audit }) {
  const modal = useRef(null);
  const error = useRef(null);
  const title = audit ? "Review control" : control.owner_id ? "Edit task" : "Assign task";
  const due = new Date();
  due.setDate(due.getDate() + 7);
  const suggested = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

  async function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (!audit) values.owner_id = Number(values.owner_id);
    const problem = await onSave(values, audit);
    if (!modal.current) return;
    if (problem) error.current.textContent = problem;
    else modal.current.close();
  }

  return <>
    <button className="task-link" disabled={disabled} onClick={() => {
      error.current.textContent = "";
      modal.current.showModal();
    }}>{title}</button>
    <dialog className="task-dialog" aria-label={title} ref={modal}>
      <form onSubmit={submit}>
        <span className="eyebrow">{control.id}</span>
        <h2>{title}</h2>
        <p>{control.name}</p>
        {audit ? <>
          <p>{control.approved_evidence} approved · {control.pending_evidence} pending · {control.rejected_evidence} rejected</p>
          <label>Decision
            <select required name="status" defaultValue="">
              <option disabled value="">Select a decision</option>
              <option value="accepted">Accept control</option>
              <option value="changes_requested">Request changes</option>
            </select>
          </label>
          <label>Review note
            <textarea name="note" required maxLength={500} placeholder="Describe the result and any changes required." />
          </label>
        </> : <>
          <label>Control owner
            <select required name="owner_id" defaultValue={control.owner_valid ? control.owner_id : ""}>
              <option disabled value="">Choose an owner</option>
              {owners.map(o => <option key={o.id} value={o.id}>{o.name} (#{o.id})</option>)}
            </select>
          </label>
          {!owners.length && <p>Ask an administrator to create an active Control Owner in Users.</p>}
          <label>Due date<input type="date" name="due_date" defaultValue={control.due_date || suggested} required /></label>
          <label>Task instructions
            <textarea name="task_note" maxLength={500} defaultValue={control.task_note} placeholder="Describe the work and evidence needed." />
          </label>
        </>}
        <p role="alert" ref={error} />
        <div className="form-actions">
          <button type="button" className="secondary-button" disabled={disabled} onClick={() => modal.current.close()}>Cancel</button>
          <button className="primary-button" disabled={disabled}>{audit ? "Save review" : "Save task"}</button>
        </div>
      </form>
    </dialog>
  </>;
}

export default function Task({ control, owners, disabled, onSave, user, openEvidence }) {
  const audit = user.role === "external_auditor";
  const owner = user.role === "control_owner";
  const due = control.due_date && new Date(control.due_date + "T00:00:00");
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const awaitingReview = control.gaps.includes("Control review pending");
  const ownerActionNeeded = control.owner_valid && !control.ready && !awaitingReview;
  const overdue = ownerActionNeeded && due && due < today;
  return <div className="task-card">
    {due && <b className={overdue ? "late" : ""}>{overdue ? "Overdue" : "Due"} · {due.toLocaleDateString(undefined, { day:"numeric", month:"short", year:"numeric" })}</b>}
    {control.task_note && <p>{control.task_note}</p>}
    {control.last_reminder && ownerActionNeeded && <p className="reminder">Deadline reminder · {control.last_reminder}</p>}
    {awaitingReview && <p>Awaiting auditor acceptance</p>}
    {control.review_status && <p className={control.review_status === "accepted" ? "accepted" : "late"}>
      <strong>{control.review_status === "accepted" ? "Accepted" : "Changes requested"} · {control.reviewer}</strong><br />{control.review_note}
    </p>}
    <div className="task-links">
      {!owner && <TaskDialog key={control.updated_at + String(control.reviewed_at)} control={control}
        disabled={disabled} onSave={onSave} owners={owners} audit={audit} />}
      <button className="task-link" onClick={() => openEvidence(control.id)}>
        {owner ? "Upload evidence" : "Evidence"} ({control.total_evidence})
      </button>
      {!owner && !audit && control.owner_id && <button className="task-link" disabled={disabled}
        onClick={() => { if (window.confirm("Unassign " + control.id + " and clear its deadline?")) onSave({owner_id:null}); }}>Unassign</button>}
    </div>
  </div>;
}
