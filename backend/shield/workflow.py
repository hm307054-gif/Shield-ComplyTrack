from datetime import UTC, date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException
from psycopg.types.json import Jsonb
from pydantic import Field, PositiveInt

from .identity import AUDITOR, DB, MANAGERS, OWNER, Input, User, require

router = APIRouter(prefix="/api")


class Assignment(Input):
    status: Literal["pending", "in_review", "implemented"] | None = None
    owner_id: PositiveInt | None = None
    framework_ids: list[str] | None = Field(default=None, min_length=1, max_length=50)
    due_date: date | None = None
    task_note: str | None = Field(default=None, max_length=500)


class Decision(Input):
    status: Literal["accepted", "changes_requested"]
    note: str = Field(min_length=1, max_length=500)


def control_locked(db, user, cid):
    item = db.execute(
        "SELECT * FROM controls WHERE id=%s FOR UPDATE", (cid,)
    ).fetchone()
    if not item or (user["role"] == OWNER and item["owner_id"] != user["id"]):
        raise HTTPException(404, "Control not found.")
    return item


def score(item):
    gaps = []
    points = 0
    if not item["owner_valid"]:
        gaps.append("No active control owner")
        points += 20
    if item["status"] != "implemented":
        gaps.append(
            "Implementation in review"
            if item["status"] == "in_review"
            else "Control not implemented"
        )
        points += 20 if item["status"] == "in_review" else 40
    if not item["approved_evidence"]:
        gaps.append(
            "No approved evidence" if item["total_evidence"] else "No evidence uploaded"
        )
        points += 20 if item["pending_evidence"] else 40
    if item["review_status"] == "changes_requested":
        gaps.append("Auditor requested changes")
        points += 20
    elif not gaps and item["review_status"] != "accepted":
        gaps.append("Control review pending")
        points += 10
    item.update(gaps=gaps, gap_score=min(100, points), ready=not gaps)
    return item


def control_list(db, user):
    rows = db.execute(
        """
      SELECT c.*,o.name AS owner, r.name AS reviewer,
        COALESCE(o.is_active AND o.role='control_owner',false) AS owner_valid,
        m.framework_ids,m.frameworks,m.reference_codes,ev.*,
        (SELECT max(sent_on) FROM deadline_reminders d
         WHERE d.control_id=c.id AND d.owner_id=c.owner_id AND d.due_date=c.due_date) AS last_reminder
      FROM controls c
      LEFT JOIN users o ON o.id=c.owner_id LEFT JOIN users r ON r.id=c.reviewer_id
      CROSS JOIN LATERAL (
         SELECT COALESCE(array_agg(f.id ORDER BY f.id),'{}') AS framework_ids,
                COALESCE(array_agg(f.name ORDER BY f.id),'{}') AS frameworks,
                COALESCE(jsonb_object_agg(f.id,lr.reference)
                  FILTER (WHERE lr.reference IS NOT NULL),'{}') AS reference_codes
         FROM frameworks f JOIN control_frameworks cf ON f.id=cf.framework_id
         LEFT JOIN library_references lr USING (control_id,framework_id)
         WHERE cf.control_id=c.id
      ) m
      CROSS JOIN LATERAL (
        SELECT count(*) AS total_evidence,
               count(*) FILTER (WHERE status='approved') AS approved_evidence,
               count(*) FILTER (WHERE status='pending') AS pending_evidence,
               count(*) FILTER (WHERE status='rejected') AS rejected_evidence
        FROM evidence WHERE control_id=c.id
      ) ev
      WHERE %s OR c.owner_id=%s ORDER BY c.id""",
        (user["role"] != OWNER, user["id"]),
    ).fetchall()
    return [score(row) for row in rows]


def summarize(items):
    total = len(items)
    ready = sum(i["ready"] for i in items)
    implemented = sum(i["status"] == "implemented" for i in items)
    return {
        "total": total,
        "ready": ready,
        "implemented": implemented,
        "openGaps": total - ready,
        "readinessPercent": round(100 * ready / total) if total else None,
        "implementationPercent": round(100 * implemented / total) if total else None,
        "gapScore": round(sum(i["gap_score"] for i in items) / total, 1)
        if total
        else None,
        "missingEvidence": sum(not i["total_evidence"] for i in items),
        "missingOwner": sum(not i["owner_valid"] for i in items),
        "unapprovedEvidence": sum(
            i["total_evidence"] > 0 and not i["approved_evidence"] for i in items
        ),
        **{
            kind + "Evidence": sum(i[kind + "_evidence"] for i in items)
            for kind in ("total", "approved", "pending", "rejected")
        },
    }


@router.get("/frameworks")
def frameworks(user: User, db: DB):
    return {
        "success": True,
        "frameworks": db.execute("SELECT * FROM frameworks ORDER BY name").fetchall(),
    }


@router.get("/control-owners")
def owners(user: User, db: DB):
    require(user, MANAGERS)
    return {
        "success": True,
        "owners": db.execute(
            "SELECT id,name FROM users WHERE role='control_owner' AND is_active ORDER BY name,id"
        ).fetchall(),
    }


@router.get("/controls")
def controls(user: User, db: DB):
    return {"success": True, "controls": control_list(db, user)}


@router.patch("/controls/{cid}")
def edit_control(cid: str, body: Assignment, user: User, db: DB):
    fields = body.model_fields_set
    require(user, MANAGERS | {OWNER})
    if user["role"] == "compliance_officer" and "status" in fields:
        raise HTTPException(403, "The assigned owner updates implementation status.")
    if user["role"] == OWNER and fields != {"status"}:
        raise HTTPException(
            403, "Owners may only change the status of assigned controls."
        )
    if not fields or any(getattr(body, f) is None for f in fields - {"owner_id"}):
        raise HTTPException(400, "Supply a valid change.")
    old = control_locked(db, user, cid)
    owner = body.owner_id if "owner_id" in fields else old["owner_id"]
    changed = owner != old["owner_id"]
    if (
        "owner_id" in fields
        and owner
        and not db.execute(
            "SELECT 1 FROM users WHERE id=%s AND role='control_owner' AND is_active FOR SHARE",
            (owner,),
        ).fetchone()
    ):
        raise HTTPException(400, "Select an active control owner.")
    if body.task_note and "\0" in body.task_note:
        raise HTTPException(400, "Invalid task description.")
    if not owner and fields.intersection({"due_date", "task_note"}):
        raise HTTPException(400, "Assign an owner before adding a task.")
    due = (
        body.due_date
        or (None if changed else old["due_date"])
        or date.today() + timedelta(days=7)
    )
    note = (
        body.task_note
        if "task_note" in fields
        else ("" if changed else old["task_note"])
    )
    if body.framework_ids:
        if any("\0" in f for f in body.framework_ids):
            raise HTTPException(400, "Unknown framework.")
        ids = sorted(set(body.framework_ids))
        if (
            len(ids)
            != db.execute(
                "SELECT count(*) AS n FROM frameworks WHERE id=ANY(%s)", (ids,)
            ).fetchone()["n"]
        ):
            raise HTTPException(400, "Unknown framework.")
        db.execute("DELETE FROM control_frameworks WHERE control_id=%s", (cid,))
        db.execute(
            "INSERT INTO control_frameworks(control_id,framework_id) SELECT %s,unnest(%s::text[])",
            (cid, ids),
        )
    # Acceptances become stale on material edits. An outstanding finding needs an auditor to close it.
    if old["review_status"] == "accepted" and (
        changed or body.framework_ids or (body.status and body.status != old["status"])
    ):
        db.execute(
            "UPDATE controls SET review_status=NULL,review_note=NULL,reviewed_at=NULL,reviewer_id=NULL WHERE id=%s",
            (cid,),
        )
    db.execute(
        """UPDATE controls SET status=%s,owner_id=%s,due_date=%s,task_note=%s,updated_at=NOW()
                  WHERE id=%s""",
        (
            body.status or old["status"],
            owner,
            due if owner else None,
            note.strip(),
            cid,
        ),
    )
    return {
        "success": True,
        "control": next(c for c in control_list(db, user) if c["id"] == cid),
    }


@router.patch("/controls/{cid}/review")
def review_control(cid: str, body: Decision, user: User, db: DB):
    require(user, {AUDITOR})
    control_locked(db, user, cid)
    if not body.note.strip() or "\0" in body.note:
        raise HTTPException(400, "Add a review note.")
    if body.status == "accepted":
        item = next(c for c in control_list(db, user) if c["id"] == cid)
        if (
            not item["owner_valid"]
            or item["status"] != "implemented"
            or not item["approved_evidence"]
        ):
            raise HTTPException(
                409,
                "Acceptance needs an active owner, implementation and approved evidence.",
            )
    db.execute(
        """UPDATE controls SET review_status=%s,review_note=%s,reviewer_id=%s,reviewed_at=NOW()
               WHERE id=%s""",
        (body.status, body.note.strip(), user["id"], cid),
    )
    return {
        "success": True,
        "message": "Review recorded.",
        "control": next(c for c in control_list(db, user) if c["id"] == cid),
    }


def report_data(db, user, framework="all"):
    items = control_list(db, user)
    library = frameworks(user, db)["frameworks"]
    if framework != "all":
        library = [f for f in library if f["id"] == framework]
        if not library:
            raise HTTPException(404, "Unknown framework.")
        items = [c for c in items if framework in c["framework_ids"]]
    for f in library:
        f["summary"] = summarize([c for c in items if f["id"] in c["framework_ids"]])
    return {
        "success": True,
        "controls": items,
        "summary": summarize(items),
        "frameworks": library,
        "scope": "assigned_controls" if user["role"] == OWNER else "organization",
        "generatedAt": datetime.now(UTC).isoformat(),
    }


@router.get("/readiness")
def readiness(user: User, db: DB):
    return report_data(db, user)


@router.post("/assessments/{framework}", status_code=201)
def assess(framework: str, user: User, db: DB):
    require(user, MANAGERS)
    if framework == "all":
        raise HTTPException(400, "Choose one framework to assess.")
    data = report_data(db, user, framework)
    if not data["controls"]:
        raise HTTPException(409, "Map controls to this framework before assessing it.")
    snapshot = {
        "summary": data["summary"],
        "findings": [
            {
                "id": i["id"],
                "name": i["name"],
                "reference": i["reference_codes"].get(framework),
                "gap_score": i["gap_score"],
                "gaps": i["gaps"],
                "status": i["status"],
                "owner": i["owner"],
            }
            for i in data["controls"]
        ],
    }
    row = db.execute(
        """INSERT INTO assessments(framework_id,manager_id,snapshot)
        VALUES(%s,%s,%s) RETURNING id,created_at""",
        (framework, user["id"], Jsonb(snapshot)),
    ).fetchone()
    return {"success": True, "assessment": {**row, **snapshot}}


@router.get("/assessments/{framework}")
def recent(framework: str, user: User, db: DB):
    require(user, MANAGERS | {AUDITOR})
    rows = db.execute(
        """SELECT a.id,a.created_at,u.name AS manager,a.snapshot FROM assessments a
        JOIN users u ON a.manager_id=u.id WHERE framework_id=%s ORDER BY a.id DESC LIMIT 10""",
        (framework,),
    ).fetchall()
    return {"success": True, "assessments": rows}
