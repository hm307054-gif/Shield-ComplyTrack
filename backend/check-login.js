const path = require("node:path");

require("dotenv").config({
  path: path.join(__dirname, ".env"),
  quiet: true,
});

const { openPrompts } = require("./helpers");

async function checkLogin() {
  const base =
    `http://127.0.0.1:${Number(process.env.PORT) || 5000}`;

  let prompts;

  try {
    async function request(route, options = {}) {
      const response = await fetch(base + route, {
        ...options,
        signal: AbortSignal.timeout(15000),
      });

      return {
        status: response.status,
        data: await response.json(),
      };
    }

    const health = await request("/api/db-health");

    if (
      health.status !== 200 ||
      health.data.database !== "connected"
    ) {
      throw new Error("Database check failed.");
    }

    console.log("PASS: Database connected.");

    const anonymous = await request("/api/auth/me");

    if (anonymous.status !== 401) {
      throw new Error(
        "Protected route should require a login."
      );
    }

    console.log(
      "PASS: Requests without a login token are blocked (401)."
    );

    prompts = openPrompts();

    const email =
      (
        await prompts.ask(
          "Login email [hamza@shield.test]: "
        )
      ).trim() || "hamza@shield.test";

    let password = await prompts.ask(
      "Password (hidden): ",
      true
    );

    const login = await request("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email,
        password,
      }),
    });

    password = "";

    if (login.status !== 200 || !login.data.token) {
      throw new Error(
        login.data.message || "Login failed."
      );
    }

    const headers = {
      Authorization: `Bearer ${login.data.token}`,
    };

    const me = await request("/api/auth/me", {
      headers,
    });

    if (me.status !== 200 || !me.data.user) {
      throw new Error("Current-user check failed.");
    }

    console.log(
      `PASS: Logged in as ${me.data.user.name}; role: ${me.data.user.role}.`
    );

    const users = await request("/api/users", {
      headers,
    });

    const isAdmin = me.data.user.role === "admin";

    if (users.status !== (isAdmin ? 200 : 403)) {
      throw new Error(
        "Role permission check failed."
      );
    }

    console.log(
      isAdmin
        ? "PASS: Administrator can list users."
        : "PASS: User management is blocked for this role (403)."
    );

    if (process.argv.includes("--add-user")) {
      if (!isAdmin) {
        throw new Error(
          "Log in with an administrator account to create users."
        );
      }

      const name =
        (await prompts.ask("New user's name: ")).trim();

      const newEmail =
        (await prompts.ask("New user's email: ")).trim();

      console.log(
        "1 = control owner; 2 = compliance officer; 3 = administrator"
      );

      const choice =
        (await prompts.ask("Choose role [1]: ")).trim() ||
        "1";

      const role = {
        "1": "control_owner",
        "2": "compliance_officer",
        "3": "admin",
      }[choice];

      if (!role) {
        throw new Error("Choose 1, 2, or 3.");
      }

      let newPassword = await prompts.ask(
        "New user's password (12+ characters; hidden): ",
        true
      );

      const confirmed = await prompts.ask(
        "Confirm new password (hidden): ",
        true
      );

      if (newPassword !== confirmed) {
        throw new Error(
          "Passwords did not match."
        );
      }

      const created = await request("/api/users", {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name,
          email: newEmail,
          password: newPassword,
          role,
        }),
      });

      newPassword = "";

      if (created.status !== 201) {
        throw new Error(
          created.data.message ||
          "Account creation failed."
        );
      }

      console.log(
        `Created ${created.data.user.name} with role ${created.data.user.role}.`
      );
    }

    console.log(
      "Checks complete. No passwords or tokens were printed."
    );
  } finally {
    if (prompts) {
      prompts.close();
    }
  }
}

checkLogin().catch((error) => {
  console.error("Check failed:", error.message);

  console.error(
    "Check the backend terminal; keep npm.cmd run dev running separately."
  );

  process.exitCode = 1;
});