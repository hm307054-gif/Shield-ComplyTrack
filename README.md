# Shield ComplyTrack

Shield ComplyTrack helps a team find gaps in security controls, assign work, collect evidence and document an audit review. The starter library contains 10 example controls mapped to ISO 27001, SOC 2, PCI DSS and the existing GDPR framework. A single control can apply to several frameworks. Replace or extend the mappings for your organization before relying on a report. These examples do not constitute certification.

## Roles and use cases

```mermaid
flowchart LR
  M[Compliance Manager] --> F([Select framework])
  M --> G([Run gap assessment])
  M --> T([Assign owners and deadlines])
  M --> D([View compliance dashboard])
  M --> P([Export audit report])
  O[Control Owner] --> S([Update assigned control status])
  O --> U([Upload evidence])
  A[Auditor] --> D
  A --> R([Review evidence and controls])
  A --> P
```

The administrator creates individual logins, manages access and reads the audit log. The administrator also has manager privileges and can assist with implementation and uploads. Only an auditor can record the review decisions. The existing database role identifiers remain compatible with older installs.

## Assessment workflow

```mermaid
flowchart TD
  A[1. Manager selects a framework] --> B[2. Load its control checklist]
  B --> C[3. Score gaps and save an assessment]
  C --> D[4. Assign owners, instructions and due dates]
  D --> E[5. Owners update status and upload evidence]
  E --> F[6. Celery checks deadlines and reminds owners]
  F --> G[7. Auditor reviews files and controls]
  G -->|Changes requested| E
  G --> H[8. Auditor or manager exports the PDF]
```

1. In **Frameworks**, select a checklist and choose **Assess gaps**. In **Gap Analysis**, run an assessment to save a point-in-time record. The latest ten records for each framework are available under **View saved findings**.
2. Choose **Assign tasks**. Use **Assign task** on a control to set its owner, deadline and instructions. Shared controls use one assignment across all their mappings.
3. In **My Tasks**, the owner updates status and uploads a PDF, PNG or JPEG up to 5 MiB. Owners can only access controls assigned to them. **Policy Templates** provides editable Markdown drafts for access management, incident response and cardholder data handling.
4. Celery Beat queues a scan hourly. The worker adds an in-app reminder once per day for an active owner's outstanding work from three days before the deadline through overdue dates. Reopen **My Tasks** to see reminders. No email service is required.
5. An auditor downloads and checks a file in **Evidence**, then approves or rejects it. Reviewed files remain in the register. In **Controls**, the auditor accepts the control or requests changes with a note. Reassignment, implementation changes, mapping edits and new evidence invalidate prior acceptance.
6. **Reports** exports current results for one framework or all frameworks. The PDF includes ownership, findings, remediation, review notes, evidence hashes and the scoring method. A framework report also identifies its latest saved assessment when available. Reports may be exported with open gaps.

### How to read the dashboard

Readiness requires an active owner, implemented status, approved evidence and auditor acceptance. A lower gap score means fewer outstanding issues. The following points are added per control and capped at 100.

| Condition | Points |
| --- | ---: |
| No active owner | 20 |
| Pending implementation / in review | 40 / 20 |
| No approved evidence / evidence pending | 40 / 20 |
| Auditor requests changes | 20 |
| Otherwise complete, awaiting auditor acceptance | 10 |

Framework scores are averages. The overall dashboard counts a shared control once. Readiness percentages use the number of fully ready controls divided by the number in scope.

## Run locally

The React frontend uses a Python FastAPI service, PostgreSQL, private MinIO or S3-compatible storage, Celery with Redis and ReportLab PDF generation. Development was tested with Python 3.12, Node.js 26 and PostgreSQL 19. The commands below use PowerShell and [uv](https://docs.astral.sh/uv/).

### 1. Prepare the services

- Use a PostgreSQL database owned by the application user. For a new install, set up a database such as `shield_complytrack` and a dedicated login.
- For the built-in local launcher, put the [MinIO Community server](https://github.com/minio/minio), [MinIO client](https://github.com/minio/mc) and Redis server executables on `PATH` as `minio`, `mc` and `redis-server`. Use a local development machine. The MinIO Community repository is archived. Keep this setup on loopback.
- Alternatively, supply an existing private MinIO bucket and Redis broker. Grant the application permission to put, get and delete only objects under `evidence/` in the bucket. Skip the launcher when using existing services.

From the repository root run the following commands.

```powershell
uv venv --python 3.12 .venv
uv pip install --python .venv/Scripts/python.exe -r backend/requirements-dev.txt
npm.cmd ci --prefix frontend
if (-not (Test-Path backend/.env)) { Copy-Item backend/.env.example backend/.env }
```

To start local MinIO and Redis, run the following in a dedicated terminal and leave it running.

```powershell
Set-Location backend
..\.venv\Scripts\python.exe -m shield.local_services
```

The launcher binds to `127.0.0.1`, uses ports 9000 and 6379, disables the MinIO console, enables Redis authentication and append-only persistence, and provisions a private bucket with a restricted application key. Use `--minio-port` and `--redis-port` to change ports. Press Ctrl+C to stop both processes. Reuse the same state directory on subsequent starts to preserve evidence and credentials.

Copy the six connection settings from `$HOME/.shield-local/connection.env` into `backend/.env`, replacing the corresponding example lines. The state directory contains private keys and evidence. Keep it outside the checkout and never share its contents. With external services, fill in the same settings manually.

Edit `backend/.env` with your PostgreSQL connection. Set `CLIENT_ORIGIN` to the exact address used to open the frontend, including scheme and port. No cloud enrollment is required for local MinIO. The runtime dependencies alone are in `backend/requirements.txt`.

### 2. Initialize or upgrade the database

Back up any existing database before upgrading. Stop the old Express service first. Preserve your existing PostgreSQL settings and signing key. Add the new storage and broker variables from `.env.example`.

```powershell
Set-Location backend
..\.venv\Scripts\python.exe -m shield.bootstrap
..\.venv\Scripts\python.exe -m shield
```

The bootstrap command creates a signing key when needed, applies migrations and prompts for the first administrator. Subsequent runs preserve the administrator. Old evidence remains readable from PostgreSQL. New files go to the private object store with a random key and SHA-256 integrity check. Reviewed evidence is retained. Avoid running the legacy JavaScript service against the upgraded database.

The local API listens at `http://127.0.0.1:5000`. Check `/api/health` and `/api/db-health`. To use a different port, change `PORT` in `backend/.env` and set `VITE_API_URL` in `frontend/.env.local` to the matching base URL without `/api`. Restart both processes.

### 3. Run reminders and the frontend

In separate terminals from the repository root, start a worker, a single scheduler and the React app.

```powershell
Set-Location backend
..\.venv\Scripts\python.exe -m celery -A shield.reminders:app worker --pool=solo --loglevel=INFO
```

```powershell
Set-Location backend
..\.venv\Scripts\python.exe -m celery -A shield.reminders:app beat --loglevel=INFO
```

```powershell
npm.cmd run dev --prefix frontend
```

Open `http://localhost:5173`. Sign in and create a Compliance Manager, Control Owner and Auditor in **Users** with different credentials. The **Audit Logs** page is administrator-only. Use synthetic or redacted files when demonstrating the app.

## Verification

The tests start a disposable PostgreSQL cluster on loopback. The default suite uses Moto and an in-memory broker. The browser test builds the production React app and drives the four roles through a local FastAPI server. Set the Chrome channel as shown for installed Chrome, or install Playwright Chromium and omit that variable.

```powershell
npm.cmd run lint --prefix frontend
npm.cmd run build --prefix frontend
.venv\Scripts\ruff.exe check backend/shield backend/tests
$env:PG_BIN = 'C:\Program Files\PostgreSQL\19\bin'
$env:SHIELD_BROWSER_TEST = '1'
$env:SHIELD_CHROME_CHANNEL = 'chrome'
Set-Location backend
..\.venv\Scripts\python.exe -m pytest tests -q
```

To test only the API and migration, omit `SHIELD_BROWSER_TEST`. Run as a non-root user with the PostgreSQL server tools installed. The backend npm shortcuts run Python and require an activated environment. The earlier Express source and its separate `test:legacy` regression suite remain for reference.

### Four-role test with real services

With the three executables on `PATH`, run from the repository root.

```powershell
$env:PG_BIN = 'C:\Program Files\PostgreSQL\19\bin'
$env:SHIELD_BROWSER_TEST = '1'
$env:SHIELD_CHROME_CHANNEL = 'chrome'
$env:SHIELD_REAL_SERVICES = '1'
Set-Location backend
..\.venv\Scripts\python.exe -m pytest tests/test_local_services.py tests/test_browser.py -v
```

This mode starts isolated MinIO and Redis processes on temporary ports plus a separate Celery Beat scheduler and worker. It uses generated credentials and its own PostgreSQL database. It checks that evidence survives a restart, verifies scheduled reminders, checks that the uploaded bytes are in MinIO, checks anonymous access is denied and verifies the auditor's download and PDF. The tests stop their processes on exit. Other API tests continue to use their isolated fixtures.

The test sets `SHIELD_REMINDER_INTERVAL_SECONDS=2` in its child processes. Normal installations run hourly at minute zero. Shorter intervals are useful for a local demonstration. The delivery limit remains one reminder per owner, control and deadline per calendar day.
