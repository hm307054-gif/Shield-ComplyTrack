const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { Pool } = require("pg");
const { createApp } = require("../server");

test("fresh installation and compliance workflows", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shield-test-"));
  const data = path.join(dir, "data");
  const password = randomBytes(24).toString("hex");
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));

  const pg = (cmd, ...args) => execFileSync(
    path.join(process.env.PG_BIN || "", cmd), args, { cwd: dir, windowsHide: true, stdio: args.includes("start") ? "ignore" : "pipe" }
  );
  let started = false;
  t.after(() => {
    if (started) pg("pg_ctl", "-D", data, "-m", "fast", "-w", "stop");
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  fs.writeFileSync(path.join(dir, "pw"), password, { mode: 0o600 });
  pg("initdb", "-D", data, "-U", "shield_test", "-A", "scram-sha-256",
    "--pwfile=pw", "--no-locale", "-E", "UTF8");
  pg("pg_ctl", "-D", data, "-l", "postgres.log", "-o",
    `-h 127.0.0.1 -p ${port}`, "-w", "start");
  started = true;

  // Run setup in an isolated directory, including its generated .env.
  const env = {
    ...process.env, NODE_PATH: path.resolve(__dirname, "../node_modules"),
    PGHOST: "127.0.0.1", PGPORT: String(port), PGDATABASE: "postgres",
    PGUSER: "shield_test", PGPASSWORD: password,
  };
  delete env.JWT_SECRET;
  fs.writeFileSync(path.join(dir, ".env"), "");
  for (const file of ["db", "helpers", "setup", "setup-controls", "setup-evidence", "setup-final"]) {
    fs.copyFileSync(path.resolve(__dirname, "../" + file + ".js"), path.join(dir, file + ".js"));
  }
  const run = (...args) => execFileSync(process.execPath, args, { cwd: dir, env });
  run("-e", `
    const answers = ["Admin", "admin@shield.test", process.env.PGPASSWORD, process.env.PGPASSWORD];
    require("./helpers").openPrompts = () => ({ ask: () => answers.shift(), close() {} });
    require("./setup");
  `);
  const pool = new Pool({ host: env.PGHOST, port, database: env.PGDATABASE, user: env.PGUSER, password });
  try {
    await t.test("initial schema accepts both owner and auditor roles", async () => {
      for (const role of ["control_owner", "external_auditor"]) {
        await pool.query("INSERT INTO users(name,email,password_hash,role) SELECT $1::text, $2, password_hash, $1::text FROM users WHERE role='admin'",
          [role, role + "@shield.test"]);
      }
    });
    for (const name of ["controls", "evidence", "final"]) run("setup-" + name + ".js");
    const jwtSecret = require("dotenv").parse(fs.readFileSync(path.join(dir, ".env"))).JWT_SECRET;
    const server = createApp({ pool, jwtSecret }).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      async function request(route, token, method = "GET", body, status = 200) {
        const headers = {};
        if (token) headers.Authorization = "Bearer " + token;
        if (body && !(body instanceof FormData)) {
          headers["Content-Type"] = "application/json";
          body = JSON.stringify(body);
        }
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, { method, headers, body });
        assert.equal(res.status, status, method + " " + route);
        return res.headers.get("content-type").includes("json") ? res.json() : Buffer.from(await res.arrayBuffer());
      }
      const login = role => request("auth/login", null, "POST", {email: role + "@shield.test", password});
      const {token: admin} = await login("admin");
      const {token: owner, user} = await login("control_owner");
      const {token: auditor} = await login("external_auditor");
      await t.test("user management requires an administrator", async () => {
        await request("users", null, "GET", null, 401);
        await request("users", auditor, "GET", null, 403);
        await request("users", admin);
      });
      const pdf = await request("reports/readiness.pdf", admin);
      assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
      await t.test("PDF downloads record the actor, framework and result in audit logs", async () => {
        const filtered = await request("reports/readiness.pdf?framework=soc2", auditor);
        assert.equal(filtered.subarray(0, 5).toString(), "%PDF-");
        // The audit middleware writes asynchronously after the response finishes.
        await t.waitFor(async () => {
          const { logs } = await request("audit-logs", admin);
          const downloads = logs.filter(log => log.action === "REPORT_DOWNLOAD");
          assert.deepEqual(downloads.map(log => [
            log.actor_role, log.target_type, log.target_id, log.http_status,
          ]).sort(), [
            ["admin", "framework", "all", 200],
            ["external_auditor", "framework", "soc2", 200],
          ]);
          return true;
        }, { timeout: 3000 });
      });
      const form = new FormData();
      form.append("file", new Blob([pdf], { type: "application/pdf" }), "report.pdf");
      const route = "controls/CTRL-001";
      const {evidence} = await request(route + "/evidence", admin, "POST", form, 201);
      await t.test("auditors can list and download evidence but cannot modify it", async () => {
        assert.deepEqual((await request("evidence", auditor)).evidence.map(e => e.id), [evidence.id]);
        assert.deepEqual(await request("evidence/" + evidence.id + "/download", auditor), pdf);
        await request(route + "/evidence", auditor, "POST", form, 403);
        await request("evidence/" + evidence.id, auditor, "DELETE", null, 403);
      });
      await t.test("owners see only assigned evidence", async () => {
        assert.equal((await request("evidence", owner)).evidence.length, 0);
        await request(route, admin, "PATCH", {owner_id: user.id});
        assert.equal((await request("evidence", owner)).evidence.length, 1);
      });
      await t.test("logout invalidates the session", async () => {
        await request("auth/me", admin);
        await request("auth/logout", admin, "POST");
        await request("auth/me", admin, "GET", null, 401);
      });
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  } finally {
    await pool.end();
  }
});

