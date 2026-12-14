# Shield ComplyTrack

A React and Express compliance tracker backed by PostgreSQL. It includes control assignment, evidence review, readiness reports and audit logs.

## Local setup

Tested with Node.js 26 and PostgreSQL 19. Use a new PostgreSQL database owned by the application user. The setup scripts add example frameworks and controls.

1. In `backend`, run `npm ci` and copy `.env.example` to `.env`. Enter the connection settings for your database. Keep this file private.
2. Run `npm run setup` in an interactive terminal. It creates the signing key and prompts for the first administrator. It then sets up controls, evidence, roles and audit logs. An existing administrator is preserved.
3. Run `npm start` in `backend`. Keep port 5000 for the bundled frontend.
4. In another terminal, open `frontend`, run `npm ci`, then `npm run dev`. Open http://localhost:5173 and sign in with the administrator account.

For an existing installation with all four setup steps complete, the evidence list fix takes effect when you restart the backend. The final setup step already corrected the role constraint on those databases.

## Verification

Run `npm test` from `backend` as a non-root user. The test initializes a temporary PostgreSQL cluster on a free loopback port, runs the setup scripts and exercises the API. It requires the PostgreSQL server tools `initdb` and `pg_ctl` on PATH or the directory containing them in `PG_BIN`. For example, in PowerShell run the following commands from the backend folder.

```powershell
$env:PG_BIN = 'C:\Program Files\PostgreSQL\19\bin'
npm.cmd test
```

From `frontend`, run `npm run lint` and `npm run build`.
