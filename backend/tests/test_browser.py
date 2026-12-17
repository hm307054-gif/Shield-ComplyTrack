"""Optional browser test against a production React build, loopback API and isolated services."""

import multiprocessing
import os
import subprocess
import threading
import time
from datetime import date
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

import pytest
import uvicorn
from conftest import free_port, seeded_workspace
from playwright.sync_api import expect, sync_playwright
from pypdf import PdfReader

pytestmark = pytest.mark.skipif(
    os.getenv("SHIELD_BROWSER_TEST") != "1",
    reason="Set SHIELD_BROWSER_TEST=1 to run Chromium.",
)
ROOT = Path(__file__).resolve().parents[2]
REAL_SERVICES = os.getenv("SHIELD_REAL_SERVICES") == "1"


def celery_process(role, directory):
    # Spawn so neither child inherits Celery's singleton state from other tests.
    from shield.reminders import app

    if role == "beat":
        app.Beat(schedule=str(directory / "beat.db"), loglevel="WARNING").run()
    else:
        app.worker_main(
            [
                "worker",
                "--pool=solo",
                "--concurrency=1",
                "--without-mingle",
                "--without-gossip",
                "--loglevel=WARNING",
            ]
        )


@pytest.fixture
def browser_workspace(request, database, monkeypatch, tmp_path):
    if not REAL_SERVICES:
        yield request.getfixturevalue("workspace")
        return

    from shield.local_services import services

    with services(tmp_path / "services", free_port(), free_port()) as (settings, _):
        for key, value in settings.items():
            monkeypatch.setenv(key, value)
        monkeypatch.setenv("SHIELD_REMINDER_INTERVAL_SECONDS", "2")
        with seeded_workspace(database) as data:
            children = []
            try:
                for role in ("worker", "beat"):
                    child = multiprocessing.get_context("spawn").Process(
                        target=celery_process, args=(role, tmp_path)
                    )
                    child.start()
                    children.append(child)
                yield data
                assert all(child.is_alive() for child in children)
            finally:
                for child in reversed(children):
                    child.terminate()
                    child.join(10)
                    if child.is_alive():
                        child.kill()
                        child.join()


def check_reminders(database, target):
    if not REAL_SERVICES:
        from shield.reminders import remind

        assert remind.run() == 2
        assert remind.run() == 0
        return

    # Only Beat may enqueue these reminders. Wait for a second scan as well.
    from redis import Redis

    deadline = time.monotonic() + 40
    with Redis.from_url(os.environ["CELERY_BROKER_URL"]) as broker, database() as db:
        db.autocommit = True
        first_delivery = None
        while time.monotonic() < deadline:
            stats = broker.info("commandstats")
            pushed = stats.get("cmdstat_lpush", {}).get("calls", 0)
            rows = db.execute(
                "SELECT control_id FROM deadline_reminders ORDER BY control_id"
            ).fetchall()
            if [r["control_id"] for r in rows] == ["CTRL-002", target]:
                if first_delivery is None:
                    first_delivery = pushed
                if pushed >= first_delivery + 2:
                    events = db.execute(
                        "SELECT count(*) AS n FROM audit_logs WHERE action='DEADLINE_REMINDER'"
                    ).fetchone()
                    assert events["n"] == 2
                    return
            time.sleep(0.25)
    pytest.fail("No scheduled Redis delivery for both owner tasks")


CATALOG_CASES = [
    ("iso27001", "ISO 27001", "CTRL-094", "A.8.34", "Audit safeguards", 93),
    ("soc2", "SOC 2", "CTRL-101", "CC3.3", "Fraud scenarios", 61),
    ("pcidss", "PCI DSS", "CTRL-159", "Req. 11.6", "Payment page tamper alerts", 63),
    ("gdpr", "GDPR", "CTRL-191", "Art. 35", "Privacy impact assessment", 57),
]


@pytest.mark.parametrize(
    "fid,framework,target,reference,title,total",
    CATALOG_CASES
    if REAL_SERVICES
    else [("pcidss", "PCI DSS", "CTRL-007", "Req. 12.5", "Cardholder Data Scope", 63)],
)
def test_four_role_workflow_in_browser(
    browser_workspace,
    database,
    tmp_path,
    fid,
    framework,
    target,
    reference,
    title,
    total,
):
    from shield.main import app

    _, _, password = browser_workspace
    origin = os.environ["CLIENT_ORIGIN"]
    api_port = free_port()
    directory = tmp_path / "dist"
    if os.getenv("SHIELD_SCREENSHOTS"):
        (ROOT / "tmp" / "pdfs").mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["node", "node_modules/vite/bin/vite.js", "build", "--outDir", str(directory)],
        cwd=ROOT / "frontend",
        env={**os.environ, "VITE_API_URL": f"http://127.0.0.1:{api_port}"},
        check=True,
    )
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=api_port, log_level="warning")
    )
    files = ThreadingHTTPServer(
        ("127.0.0.1", urlparse(origin).port),
        partial(SimpleHTTPRequestHandler, directory=directory),
    )
    api = threading.Thread(target=server.run, daemon=True)
    web = threading.Thread(target=files.serve_forever, daemon=True)
    api.start()
    web.start()
    try:
        for _ in range(100):
            if server.started:
                break
            time.sleep(0.05)
        assert server.started
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                channel=os.getenv("SHIELD_CHROME_CHANNEL") or None
            )
            page = browser.new_page(
                viewport={"width": 1440, "height": 1000}, accept_downloads=True
            )
            page.set_default_timeout(20000)
            problems = []
            page.on("pageerror", lambda err: problems.append(str(err)))
            page.on(
                "response",
                lambda r: (
                    problems.append(f"{r.url} {r.status}") if r.status >= 400 else None
                ),
            )
            page.on("dialog", lambda d: d.accept())

            def button(name):
                return page.get_by_role("button", name=name, exact=True)

            def signin(role):
                page.goto(origin)
                page.locator("#auth-email").fill(role + "@shield.test")
                page.locator("#auth-password").fill(password)
                button("Sign in").click()
                expect(button("Log out")).to_be_visible()

            def check_view(name):
                assert page.evaluate(
                    "document.documentElement.scrollWidth <= window.innerWidth + 1"
                ), name
                if os.getenv("SHIELD_SCREENSHOTS"):
                    page.screenshot(path=ROOT / "tmp" / (name + ".png"))

            def row(control=target):
                return page.get_by_role("row").filter(has_text=control)

            try:
                signin("manager")
                button("Frameworks").click()
                page.locator(".live-framework-card", has_text=framework).click()
                expect(page.locator(".selected-framework")).to_contain_text(
                    f"0 of {total} controls implemented"
                )
                pager = page.get_by_label("Control page", exact=True)
                pager.select_option(str((total + 19) // 20))
                expect(page.locator("tbody tr")).to_have_count(total % 20)
                page.get_by_label("Search controls").fill(reference)
                expect(row()).to_contain_text("Example evidence")
                expect(row()).to_contain_text(reference)
                check_view("library-" + fid)
                button("Assess gaps").click()
                button("Run gap assessment").click()
                expect(page.locator(".history")).to_contain_text("100/100")
                expect(
                    page.get_by_text("Assessment #1 saved.", exact=True)
                ).to_be_visible()
                check_view("assessment")
                button("Assign tasks").click()
                expect(page.get_by_label("Filter by framework")).to_have_value(fid)
                modal = page.get_by_role("dialog")
                for cid, note in [
                    ("CTRL-002", "Review access permissions"),
                    (target, "Document the control test"),
                ]:
                    page.get_by_label("Search controls").fill(cid)
                    row(cid).get_by_role(
                        "button", name="Assign task", exact=True
                    ).click()
                    modal.locator("select[name=owner_id]").select_option("3")
                    modal.get_by_label("Due date").fill(date.today().isoformat())
                    modal.get_by_label("Task instructions").fill(note)
                    button("Save task").click()
                    expect(row(cid)).to_contain_text(note)
                button("Policy Templates").click()
                page.locator("summary", has_text="Cardholder data handling").click()
                draft = page.get_by_label("Cardholder data handling draft")
                draft.fill("Policy draft for browser testing")
                with page.expect_download() as policy:
                    page.get_by_role("link", name="Download editable policy").click()
                assert (
                    policy.value.path().read_text()
                    == "Policy draft for browser testing"
                )
                button("Log out").click()
                check_reminders(database, target)
                signin("owner")
                expect(row()).to_contain_text("Deadline reminder")
                status = page.get_by_label("Status for " + title)
                status.select_option("in_review")
                expect(page.locator(".controls-success")).to_be_visible()
                check_view("tasks")
                page.set_viewport_size({"width": 390, "height": 844})
                check_view("mobile")
                page.locator(".task-card").first.scroll_into_view_if_needed()
                check_view("mobile-task")
                page.set_viewport_size({"width": 1280, "height": 550})
                row("CTRL-002").get_by_text("Upload evidence", exact=False).click()
                control = page.locator("#evidence-control")
                expect(control).to_have_value("CTRL-002")
                expect(
                    page.get_by_role("heading", name="Evidence Management")
                ).to_be_in_viewport()
                search = page.get_by_label("Search evidence")
                expect(search).to_have_value("CTRL-002")
                control.select_option(target)
                expect(search).to_have_value(target)
                search.fill("previous search")
                file_filter = page.get_by_label("Filter evidence by status")
                file_filter.select_option("approved")
                from reportlab.pdfgen import canvas

                # A filename mentioning another control must not leak into its task view.
                proof = tmp_path / "CTRL-002-flow.pdf"
                document = canvas.Canvas(str(proof))
                document.drawString(80, 700, "Sample review for " + title)
                document.save()
                page.locator('input[type="file"]').set_input_files(proof)
                button("Upload Evidence").click()
                expect(page.locator("tbody")).to_contain_text("flow.pdf")
                expect(file_filter).to_have_value("all")
                expect(search).to_have_value(target)
                expect(row()).to_contain_text("Pending Review")
                if REAL_SERVICES:
                    verify_private_object(database, proof)
                expect(page.locator(".controls-success")).to_be_in_viewport()
                search.fill("ctrl-002")
                expect(page.locator("tbody")).not_to_contain_text(proof.name)
                search.fill("flow.pdf")
                expect(row()).to_contain_text(proof.name)
                page.set_viewport_size({"width": 1440, "height": 1000})
                button("My Tasks").click()
                expect(status).to_have_value("in_review")
                expect(row()).to_contain_text("Upload evidence (1)")
                status.select_option("implemented")
                expect(page.locator(".controls-success")).to_be_visible()
                expect(row()).to_contain_text("Deadline reminder")
                button("Log out").click()
                signin("auditor")
                button("Evidence").click()
                with page.expect_download() as file:
                    button("Download").click()
                assert file.value.path().read_bytes() == proof.read_bytes()
                button("Approve").click()
                expect(page.locator("tbody")).to_contain_text("Approved")
                button("Controls").click()
                expect(row("CTRL-002")).to_contain_text("Deadline reminder")
                page.get_by_label("Search controls").fill(reference)
                expect(row()).to_contain_text("Awaiting auditor acceptance")
                expect(row()).not_to_contain_text("Deadline reminder")
                row().get_by_role("button", name="Review control", exact=True).click()
                modal.locator("select[name=status]").select_option("accepted")
                modal.get_by_label("Review note").fill("Verified sample flow")
                button("Save review").click()
                expect(row()).to_contain_text("Verified sample flow")
                button("Gap Analysis").click()
                page.locator(".assessment-tools select").select_option(fid)
                page.get_by_label("Search controls").fill(reference)
                page.get_by_label("Filter gap type").select_option("ready")
                expect(row()).to_contain_text("0/100")
                expect(row().locator(".readiness-ready")).to_contain_text("Ready")
                expect(row().locator(".readiness-file-count strong")).to_have_text(
                    "1 file"
                )
                button("Reports").click()
                expect(page.locator("#report-framework")).to_have_value(fid)
                with page.expect_download() as pdf:
                    button("Download PDF Report").click()
                content = " ".join(
                    p.extract_text() for p in PdfReader(pdf.value.path()).pages
                )
                assert "Verified sample flow" in content and "flow.pdf" in content
                assert (
                    "1 of 1 file approved" in content
                    and f"1 of {total} controls ready" in content
                    and f"{framework} {reference}" in content
                    and target in content
                )
                if os.getenv("SHIELD_SCREENSHOTS"):
                    pdf.value.save_as(ROOT / "tmp" / "pdfs" / f"audit-{fid}.pdf")
                button("Log out").click()
                signin("manager")
                button("Gap Analysis").click()
                page.locator(".assessment-tools select").select_option(fid)
                button("Run gap assessment").click()
                history = page.locator(".history")
                expect(history.locator(".record")).to_have_count(2)
                expect(history.locator(".record").first).to_contain_text(
                    f"{total - 1} open gaps"
                )
                expect(history.locator(".record").last).to_contain_text(
                    f"{total} open gaps"
                )
                button("Log out").click()
                signin("admin")
                button("Users").click()
                expect(page.locator("tbody")).to_contain_text("Compliance Manager")
                button("Audit Logs").click()
                for event in [
                    "ASSESSMENT RUN",
                    "CONTROL UPDATE",
                    "DEADLINE REMINDER",
                    "EVIDENCE UPLOAD",
                    "EVIDENCE DOWNLOAD",
                    "EVIDENCE REVIEW",
                    "CONTROL REVIEW",
                    "REPORT DOWNLOAD",
                ]:
                    expect(page.locator("tbody")).to_contain_text(event)
                page.get_by_placeholder("Search audit events...").fill("Celery")
                expect(row()).to_contain_text("System (Celery)")
                assert not problems
            except Exception:
                print("Browser failures", problems)
                print(ascii(page.locator("body").inner_text()[:900]))
                if os.getenv("SHIELD_SCREENSHOTS"):
                    page.screenshot(path=ROOT / "tmp" / "issue.png")
                raise
            finally:
                browser.close()
    finally:
        server.should_exit = True
        files.shutdown()
        files.server_close()
        api.join(timeout=8)
        web.join(timeout=8)


def verify_private_object(database, proof):
    from urllib.error import HTTPError
    from urllib.request import urlopen

    from botocore.exceptions import ClientError
    from shield.evidence import storage

    with database() as db:
        row = db.execute("SELECT object_key, file_data FROM evidence").fetchone()
    assert row["file_data"] is None
    key = row["object_key"]
    assert key.startswith("evidence/")
    client, bucket = storage()
    with client.get_object(Bucket=bucket, Key=key)["Body"] as body:
        assert body.read() == proof.read_bytes()
    with pytest.raises(HTTPError) as anonymous:
        urlopen(f"{client.meta.endpoint_url}/{bucket}/{key}", timeout=5).close()
    assert anonymous.value.code == 403
    with pytest.raises(ClientError) as denied:
        client.list_objects_v2(Bucket=bucket)
    assert denied.value.response["ResponseMetadata"]["HTTPStatusCode"] == 403
