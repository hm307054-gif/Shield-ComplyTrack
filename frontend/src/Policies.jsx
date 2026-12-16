import { useState } from "react";

const templates = [
  {
    name: "Access management",
    id: "CTRL-002",
    purpose: "Limit access to systems and data to authorized people.",
    rules: [
      "The system owner records the business need, approver and end date for each access request.",
      "Grant only the permissions the role requires. Require multi-factor authentication for privileged access.",
      "Review access every [interval]. Revoke access after a role change or departure within [time limit].",
    ],
    records: "Access request, approval, review log and revocation record",
  },
  {
    name: "Incident response",
    id: "CTRL-004",
    purpose: "Coordinate response to suspected security incidents and document decisions.",
    rules: [
      "Report suspected incidents to [contact] through [channel]. Record the time, affected systems and initial observations.",
      "The incident lead assesses impact, assigns response tasks and preserves evidence in [restricted location].",
      "The designated lead reviews notification obligations and records recovery checks, lessons and corrective work.",
    ],
    records: "Incident timeline, decision log, recovery checks and follow-up actions",
  },
  {
    name: "Cardholder data handling",
    id: "CTRL-007",
    purpose: "Define where payment information may be collected, processed and retained.",
    rules: [
      "Maintain an inventory of payment flows and authorized systems. Review it after each material change.",
      "Restrict access to approved roles and mask payment details in displays, logs and exported records.",
      "Use approved encryption and follow [retention schedule]. Keep real card numbers and authentication data out of audit examples.",
    ],
    records: "Redacted flow diagram, system inventory, access review and disposal records",
  },
];

function draft(template) {
  return [
    "# " + template.name + " policy", "",
    "Organization — [name]", "Policy owner — [name and role]", "Approved by — [name and date]",
    "Effective date — [date]", "Next review — [date]", "Version — [number]", "",
    "## Purpose", template.purpose, "", "## Scope", "[Teams, processes, systems and exclusions]", "",
    "## Requirements", ...template.rules.map((rule, i) => (i + 1) + ". " + rule), "",
    "## Records", template.records + ". Retain these in [repository] for [period].", "",
    "## Exceptions", "Document each exception, its risk, mitigating controls, approver and expiry date.",
    "", "## Review", "The owner reviews the policy on the date above and after major changes.",
  ].join("\n");
}

function Editor({ template }) {
  const [text, setText] = useState(() => draft(template));
  return <details className="workflow-panel policy">
    <summary>{template.name} <span>{template.id}</span></summary>
    <textarea aria-label={template.name + " draft"} spellCheck value={text} onChange={e => setText(e.target.value)} />
    {text.trim() && <a className="primary-button" download={template.id + "-policy.md"}
      href={"data:text/markdown;charset=utf-8," + encodeURIComponent(text)}>Download editable policy</a>}
  </details>;
}

export default function Policies() {
  return <div className="page-content">
    <section className="welcome-section"><div>
      <div className="eyebrow">CONTROL LIBRARY</div>
      <h1>Policy Templates</h1>
      <p>Replace the bracketed fields, adapt each requirement and download the draft for review.</p>
    </div></section>
    <div className="control-notice">Drafts stay in this tab. Download your edits before leaving this page. Have the policy owner approve the final document.</div>
    {templates.map(t => <Editor key={t.id} template={t} />)}
  </div>;
}
