"""Run with python -m shield.bootstrap from backend. No default user or password."""

import getpass
import os
import secrets

from dotenv import set_key

from .db import ROOT, connect, migrate
from .identity import hash_password, normal_email, signing_key


def main():
    if not os.getenv("JWT_SECRET"):
        path = ROOT.parent / ".env"
        path.touch(mode=0o600, exist_ok=True)
        os.environ["JWT_SECRET"] = secrets.token_hex(32)
        set_key(str(path), "JWT_SECRET", os.environ["JWT_SECRET"])
    signing_key()
    with connect() as db:
        migrate(db)
        if db.execute("SELECT 1 FROM users WHERE role='admin'").fetchone():
            print("Schema up to date. Existing administrator preserved.")
            return
        email = normal_email(input("Administrator email: "))
        password = getpass.getpass("New password (12+ characters): ")
        if password != getpass.getpass("Repeat password: "):
            raise SystemExit("The passwords did not match.")
        db.execute(
            "INSERT INTO users(name,email,password_hash,role) VALUES ('Administrator',%s,%s,'admin')",
            (email, hash_password(password)),
        )
    print("Workspace ready.")


if __name__ == "__main__":
    main()
