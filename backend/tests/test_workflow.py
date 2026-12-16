import hashlib
from datetime import date, timedelta
from io import BytesIO

from pypdf import PdfReader


def test_full_audit(workspace):
    client, login, password = workspace
    mgr, owner, other, auditor, admin = map(
        login, ("manager", "owner", "other", "auditor", "admin")
    )

    def get(route, headers=mgr):
        response = client.get("/api/" + route, headers=headers)
        assert response.status_code == 200, response.text
        return response.json()

    def patch(route, headers, changes, status=200):
        response = client.patch("/api/" + route, headers=headers, json=changes)
        assert response.status_code == status, response.text
        return response.json()

    assert client.get("/api/controls").status_code == 401
    assert client.get("/api/users", headers=mgr).status_code == 403
    assert {f["id"] for f in get("frameworks")["frameworks"]} >= {
        "iso27001",
        "soc2",
        "pcidss",
    }
    cid = "CTRL-007"
    route = "controls/" + cid
    path = "/api/assessments/pcidss"
    assert client.post(path, headers=auditor).status_code == 403
    assert client.post(path, headers=owner).status_code == 403
    saved = client.post(path, headers=mgr)
    assert saved.status_code == 201, saved.text
    before = saved.json()["assessment"]
    assert before["summary"]["gapScore"] == 100 and cid in [
        i["id"] for i in before["findings"]
    ]
    assert get("controls", owner)["controls"] == []
    task = {
        "owner_id": 3,
        "due_date": str(date.today() + timedelta(days=1)),
        "task_note": "Document payment flows",
    }
    patch(route, other, task, 403)
    patch(route, auditor, task, 403)
    patch(route, mgr, task)
    patch(route, owner, {"owner_id": 4}, 403)
    patch(route, other, {"status": "implemented"}, 404)
    patch(route, owner, {"status": "in_review"})
    assert get("controls", owner)["controls"][0]["gap_score"] == 60
    from celery.contrib.testing.worker import start_worker
    from shield.reminders import app, remind

    assert app.conf.broker_url == "memory://"
    with start_worker(app, perform_ping_check=False, pool="solo", concurrency=1):
        import time

        remind.delay()
        for _ in range(50):
            if get("controls", owner)["controls"][0]["last_reminder"]:
                break
            time.sleep(0.1)
        else:
            raise AssertionError("No reminder received")
    assert remind.run() == 0
    assert not get("controls", other)["controls"]
    pdf = client.get("/api/reports/readiness.pdf?framework=pcidss", headers=mgr).content
    assert pdf.startswith(b"%PDF")
    upload = "/api/" + route + "/evidence"
    file = {"file": ("flows.pdf", pdf, "application/pdf")}
    assert client.post(upload, headers=other, files=file).status_code == 404
    assert client.post(upload, headers=auditor, files=file).status_code == 403
    assert (
        client.post(
            upload,
            headers=owner,
            files={"file": ("bad.pdf", b"bad", "application/pdf")},
        ).status_code
        == 400
    )
    result = client.post(upload, headers=owner, files=file)
    assert result.status_code == 201, result.text
    item = result.json()["evidence"]
    assert (
        "object_key" not in item and item["sha256"] == hashlib.sha256(pdf).hexdigest()
    )
    assert not get("evidence", other)["evidence"]
    evidence = "evidence/" + str(item["id"])
    download = "/api/" + evidence + "/download"
    assert client.get(download, headers=other).status_code == 404
    assert client.get(download, headers=auditor).content == pdf
    patch(route, owner, {"status": "implemented"})
    accept = {"status": "accepted", "note": "Flow matches the approved inventory."}
    patch(route + "/review", auditor, accept, 409)
    patch(evidence + "/review", owner, {"status": "approved"}, 403)
    patch(evidence + "/review", auditor, {"status": "approved"})
    pending = get("controls", owner)["controls"][0]
    assert not pending["ready"] and pending["gap_score"] == 10
    patch(evidence + "/review", auditor, {"status": "rejected"}, 409)
    assert client.delete("/api/" + evidence, headers=owner).status_code == 409
    patch(route + "/review", mgr, accept, 403)
    patch(
        route + "/review",
        auditor,
        {"status": "changes_requested", "note": "Add system owner."},
    )
    assert not get("controls", owner)["controls"][0]["ready"]
    patch(route + "/review", auditor, accept)
    assert get("controls", owner)["controls"][0]["gap_score"] == 0
    assert remind.run() == 0
    assert (
        get("assessments/pcidss", auditor)["assessments"][0]["snapshot"]["summary"][
            "gapScore"
        ]
        == 100
    )
    assert client.get("/api/reports/readiness.pdf", headers=owner).status_code == 403
    report = client.get("/api/reports/readiness.pdf?framework=pcidss", headers=auditor)
    assert report.status_code == 200
    text = " ".join(p.extract_text() for p in PdfReader(BytesIO(report.content)).pages)
    for value in [
        "PCI DSS",
        "CTRL-007",
        "flows.pdf",
        "Flow matches",
        "Last saved assessment",
        "Auditor",
    ]:
        assert value in text
    assert "CTRL-009" not in text
    events = get("audit-logs", admin)["logs"]
    assert any(
        x["action"] == "REPORT_DOWNLOAD"
        and x["target_id"] == "pcidss"
        and x["actor_role"] == "external_auditor"
        for x in events
    )
    assert any(x["action"] == "DEADLINE_REMINDER" for x in events)
    assert password not in str(events)
    patch(route, mgr, {"owner_id": 4})
    assert client.get(download, headers=owner).status_code == 404
    assert not get("controls", other)["controls"][0]["review_status"]
    assert client.post("/api/auth/logout", headers=mgr).status_code == 200
    assert client.get("/api/auth/me", headers=mgr).status_code == 401
