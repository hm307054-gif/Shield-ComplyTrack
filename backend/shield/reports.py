from io import BytesIO
from xml.sax.saxutils import escape

from fastapi import APIRouter
from fastapi.responses import Response
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import (
    KeepTogether,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from .identity import AUDITOR, DB, MANAGERS, User, require
from .workflow import report_data

router = APIRouter(prefix="/api")

ACTIONS = {
    "Control not implemented": "Document implementation and update the control.",
    "Implementation in review": "Finish the implementation review.",
    "No active control owner": "Assign an active owner and a deadline.",
    "No evidence uploaded": "Upload a dated record of implementation.",
    "No approved evidence": "Review pending files or replace rejected evidence.",
    "Control review pending": "Ask the auditor to review and accept the control.",
    "Auditor requested changes": "Resolve the auditor's finding and request another review.",
}


def render(data, files, actor, title, latest):
    out = BytesIO()
    doc = SimpleDocTemplate(
        out,
        pagesize=A4,
        leftMargin=42,
        rightMargin=42,
        topMargin=64,
        bottomMargin=55,
        title="Shield ComplyTrack | " + title,
    )
    story = []

    def line(value, size=10, bold=False):
        style = ParagraphStyle(
            "text",
            fontName="Helvetica-Bold" if bold else "Helvetica",
            fontSize=size,
            leading=size * 1.36,
            textColor=colors.HexColor("#162f4c"),
            spaceAfter=6,
            keepWithNext=bold,
        )
        return Paragraph(escape(str(value)), style)

    def table(rows, widths):
        cells = [[line(cell, 8) for cell in row] for row in rows]
        grid = Table(cells, colWidths=widths, repeatRows=1, hAlign="LEFT", splitInRow=1)
        grid.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#d8e8fa")),
                    (
                        "ROWBACKGROUNDS",
                        (0, 1),
                        (-1, -1),
                        [colors.white, colors.HexColor("#f1f6fa")],
                    ),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 6),
                ]
            )
        )
        story.extend([grid, Spacer(1, 12)])

    def page(canvas, document):
        canvas.saveState()
        canvas.setFillColor(colors.HexColor("#1565b5"))
        canvas.setFont("Helvetica-Bold", 10)
        canvas.drawString(
            42,
            805,
            "SHIELD    /    COMPLYTRACK                                   READINESS REVIEW",
        )
        canvas.setFont("Helvetica", 9)
        canvas.drawString(42, 30, "Internal assessment  /  " + data["generatedAt"][:10])
        canvas.drawRightString(553, 30, "Page " + str(document.page))
        canvas.restoreState()

    s = data["summary"]
    scope = "Organization-wide"
    story.extend(
        [
            line(title, 22, True),
            line(
                f"{scope}   |   Prepared by {actor}   |   {data['generatedAt'][:19]} UTC"
            ),
            line("Executive summary", 14, True),
            line(
                f"{s['ready']} of {s['total']} controls ready. {s['openGaps']} with gaps. "
                f"{s['approvedEvidence']} approved, {s['pendingEvidence']} pending and {s['rejectedEvidence']} rejected files."
            ),
        ]
    )
    if latest:
        story.append(
            line(
                f"Last saved assessment #{latest['id']} on {latest['created_at']:%Y-%m-%d}: "
                f"gap score {latest['score']}/100 across {latest['total']} controls. "
                "The findings below reflect current records."
            )
        )
    table(
        [["Framework", "Controls", "Implemented", "Ready", "Open gaps", "Gap / 100"]]
        + [
            [
                f["name"],
                f["summary"]["total"],
                f["summary"]["implemented"],
                f["summary"]["ready"],
                f["summary"]["openGaps"],
                f["summary"]["gapScore"] if f["summary"]["total"] else "N/A",
            ]
            for f in data["frameworks"]
        ],
        [129, 66, 82, 60, 78, 75],
    )
    story.append(line("Control findings and remediation", 14, True))
    for c in data["controls"]:
        references = [
            f"{f['name']} {c['reference_codes'][f['id']]}"
            for f in data["frameworks"]
            if f["id"] in c["reference_codes"]
        ]
        finding = [
            line(f"{c['id']}   {c['name']}   /   Gap {c['gap_score']}/100", 11, True)
        ]
        if references:
            finding.append(line("   |   ".join(references), 9))
        finding.append(
            line(
                f"{c['status'].replace('_', ' ').title()}   |   {c['owner'] or 'Unassigned'}   |   Due {c['due_date'] or '-'}   |   "
                f"{c['approved_evidence']} of {c['total_evidence']} "
                f"{'file' if c['total_evidence'] == 1 else 'files'} approved"
            )
        )
        if c["task_note"]:
            finding.append(line("Task: " + c["task_note"]))
        if c["review_status"]:
            finding.append(
                line(
                    f"Review: {c['review_status'].replace('_', ' ')} by {c['reviewer']} on {c['reviewed_at']:%Y-%m-%d}. {c['review_note']}"
                )
            )
        if not c["approved_evidence"] and c["evidence_example"]:
            finding.append(line("Example evidence: " + c["evidence_example"], 9))
        for gap in c["gaps"]:
            finding.append(line(gap + " - " + ACTIONS[gap], 9))
        story.append(KeepTogether(finding + [Spacer(1, 7)]))
    story.append(line("Evidence register", 14, True))
    if files:
        table(
            [["Control / file", "Submitted by / date", "Review / date", "SHA-256"]]
            + [
                [
                    f"{e['control_id']} / {e['original_name']}",
                    f"{e['uploader']} / {e['uploaded_at']:%Y-%m-%d}",
                    e["status"]
                    + (
                        f" / {e['reviewer']} / {e['reviewed_at']:%Y-%m-%d}"
                        if e["reviewed_at"]
                        else ""
                    ),
                    e["sha256"],
                ]
                for e in files
            ],
            [120, 103, 115, 152],
        )
    else:
        story.append(line("No files in this scope."))
    story.extend(
        [
            line("Assessment methodology", 13, True),
            line(
                "Readiness requires an active owner, implementation, approved evidence and acceptance by an auditor. "
                "Each control starts at zero gap points. Add 20 for a missing owner, 40 for incomplete implementation "
                "(20 if in review), 40 for missing approval (20 if pending), and 20 for requested changes. "
                "An otherwise complete control awaiting auditor acceptance has 10 points. Cap at 100. Framework scores are means. Lower is better. Shared controls count once in the overall summary."
            ),
            line(
                "These illustrative mappings and findings do not establish certification or regulatory compliance.",
                9,
            ),
        ]
    )
    doc.build(story, onFirstPage=page, onLaterPages=page)
    return out.getvalue()


@router.get("/reports/readiness.pdf")
def report(user: User, db: DB, framework: str = "all"):
    require(user, MANAGERS | {AUDITOR})
    data = report_data(db, user, framework)
    title = "All frameworks" if framework == "all" else data["frameworks"][0]["name"]
    files = db.execute(
        """SELECT e.control_id,e.original_name,e.status,e.sha256,e.uploaded_at,e.reviewed_at,
        u.name AS uploader,r.name AS reviewer FROM evidence e LEFT JOIN users u ON u.id=e.uploaded_by
        LEFT JOIN users r ON r.id=e.reviewed_by WHERE e.control_id=ANY(%s) ORDER BY e.control_id,e.id""",
        ([c["id"] for c in data["controls"]],),
    ).fetchall()
    latest = None
    if framework != "all" and data["scope"] == "organization":
        latest = db.execute(
            """SELECT id,created_at,snapshot->'summary'->>'gapScore' AS score,
                      snapshot->'summary'->>'total' AS total FROM assessments
             WHERE framework_id=%s ORDER BY id DESC LIMIT 1""",
            (framework,),
        ).fetchone()
    return Response(
        render(data, files, user["name"], title, latest),
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="Shield-Readiness.pdf"'},
    )
