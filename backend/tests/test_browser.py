"""Optional browser test against a production React build, loopback API and isolated services."""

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
from conftest import free_port
from playwright.sync_api import expect, sync_playwright
from pypdf import PdfReader

pytestmark = pytest.mark.skipif(
    os.getenv("SHIELD_BROWSER_TEST") != "1",
    reason="Set SHIELD_BROWSER_TEST=1 to run Chromium.",
)
ROOT = Path(__file__).resolve().parents[2]


def test_manager_owner_auditor_in_browser(workspace, tmp_path):
    from shield.main import app
    from shield.reminders import remind

    _, _, password = workspace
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
            page.set_default_timeout(9000)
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

            def row():
                return page.get_by_role("row").filter(has_text="CTRL-007")

            try:
                signin("manager")
                button("Frameworks").click()
                page.locator(".live-framework-card", has_text="PCI DSS").click()
                button("Assess gaps").click()
                button("Run gap assessment").click()
                expect(page.locator(".history")).to_contain_text("100/100")
                check_view("assessment")
                button("Assign tasks").click()
                expect(page.get_by_label("Filter by framework")).to_have_value("pcidss")
                row().get_by_role("button", name="Assign task", exact=True).click()
                modal = page.get_by_role("dialog")
                modal.locator("select[name=owner_id]").select_option("3")
                modal.get_by_label("Due date").fill(date.today().isoformat())
                modal.get_by_label("Task instructions").fill(
                    "Document the payment flow"
                )
                button("Save task").click()
                expect(row()).to_contain_text("Document the payment flow")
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
                assert remind.run() == 1
                signin("owner")
                expect(row()).to_contain_text("Deadline reminder")
                page.get_by_label("Status for Cardholder Data Scope").select_option(
                    "implemented"
                )
                expect(page.locator(".controls-success")).to_be_visible()
                check_view("tasks")
                page.set_viewport_size({"width": 390, "height": 844})
                check_view("mobile")
                page.locator(".task-card").first.scroll_into_view_if_needed()
                check_view("mobile-task")
                page.set_viewport_size({"width": 1440, "height": 1000})
                row().get_by_text("Upload evidence", exact=False).click()
                expect(page.locator(".evidence-upload-card select")).to_have_value(
                    "CTRL-007"
                )
                from reportlab.pdfgen import canvas

                proof = tmp_path / "flow.pdf"
                document = canvas.Canvas(str(proof))
                document.drawString(80, 700, "Sample payment workflow")
                document.save()
                page.locator('input[type="file"]').set_input_files(proof)
                button("Upload Evidence").click()
                expect(page.locator("tbody")).to_contain_text("flow.pdf")
                button("Log out").click()
                signin("auditor")
                button("Evidence").click()
                with page.expect_download() as file:
                    button("Download").click()
                assert file.value.path().read_bytes() == proof.read_bytes()
                button("Approve").click()
                expect(page.locator("tbody")).to_contain_text("Approved")
                button("Controls").click()
                row().get_by_role("button", name="Review control", exact=True).click()
                modal.locator("select[name=status]").select_option("accepted")
                modal.get_by_label("Review note").fill("Verified sample flow")
                button("Save review").click()
                expect(row()).to_contain_text("Verified sample flow")
                button("Reports").click()
                page.locator("#report-framework").select_option("pcidss")
                with page.expect_download() as pdf:
                    button("Download PDF Report").click()
                content = " ".join(
                    p.extract_text() for p in PdfReader(pdf.value.path()).pages
                )
                assert "Verified sample flow" in content and "flow.pdf" in content
                if os.getenv("SHIELD_SCREENSHOTS"):
                    pdf.value.save_as(ROOT / "tmp" / "pdfs" / "audit.pdf")
                button("Log out").click()
                signin("admin")
                button("Users").click()
                expect(page.locator("tbody")).to_contain_text("Compliance Manager")
                button("Audit Logs").click()
                expect(page.locator("tbody")).to_contain_text("REPORT DOWNLOAD")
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
