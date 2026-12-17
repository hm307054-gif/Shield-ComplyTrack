import os
from pathlib import Path

import psycopg
from dotenv import load_dotenv
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT.parent / ".env")


def connect():
    if not all(os.environ.get(k) for k in ("PGHOST", "PGDATABASE", "PGUSER")):
        raise RuntimeError(
            "Set PGHOST, PGDATABASE and PGUSER for the application database."
        )
    return psycopg.connect(connect_timeout=8, row_factory=dict_row)


def get_db():
    with connect() as db:
        yield db


def migrate(db):
    # Advisory lock makes first boot safe even if multiple instances start together.
    db.execute("SELECT pg_advisory_xact_lock(748061)")
    db.execute("CREATE TABLE IF NOT EXISTS shield_migrations(name text PRIMARY KEY)")
    existing = db.execute(
        "SELECT to_regclass('public.control_frameworks') AS mapping"
    ).fetchone()["mapping"]
    for name in ("schema.sql", "starter.sql", "upgrade.sql", "library.sql"):
        if db.execute(
            "SELECT 1 FROM shield_migrations WHERE name=%s", (name,)
        ).fetchone():
            continue
        # Skip the starter library when upgrading a database with custom mappings.
        if name != "starter.sql" or not existing:
            db.execute((ROOT / name).read_text(encoding="utf-8"))
        db.execute("INSERT INTO shield_migrations(name) VALUES (%s)", (name,))
