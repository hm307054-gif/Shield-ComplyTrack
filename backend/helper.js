const readline = require("node:readline");
const { Writable } = require("node:stream");

function emailOf(value) {
  if (typeof value !== "string") return null;

  const email = value.trim().toLowerCase();

  return email.length <= 254 &&
    !email.includes("\0") &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? email
    : null;
}

function passwordOK(value, creating = false) {
  if (typeof value !== "string" || !value.length) {
    return false;
  }

  if (Buffer.byteLength(value, "utf8") > 72) {
    return false;
  }

  return !creating ||
    (Array.from(value).length >= 12 && value.trim().length > 0);
}

// Used by setup and login checks. Passwords stay hidden.
function openPrompts() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      "Run this command in an interactive PowerShell terminal."
    );
  }

  let hidden = false;

  const output = new Writable({
    write(chunk, encoding, done) {
      if (!hidden) {
        process.stdout.write(chunk, encoding);
      }
      done();
    },
  });

  const reader = readline.createInterface({
    input: process.stdin,
    output,
    terminal: true,
  });

  reader.on("SIGINT", () => {
    hidden = false;
    reader.close();
  });

  return {
    ask(question, secret = false) {
      if (reader.closed) {
        return Promise.reject(new Error("Input cancelled."));
      }

      return new Promise((resolve, reject) => {
        hidden = false;

        const cancelled = () => {
          reject(new Error("Input cancelled."));
        };

        reader.once("close", cancelled);

        reader.question(question, (answer) => {
          reader.removeListener("close", cancelled);
          hidden = false;

          if (secret) {
            process.stdout.write("\n");
          }

          resolve(answer);
        });

        hidden = secret;
      });
    },

    close() {
      hidden = false;
      reader.close();
      output.end();
    },
  };
}

module.exports = {
  emailOf,
  passwordOK,
  openPrompts,
};