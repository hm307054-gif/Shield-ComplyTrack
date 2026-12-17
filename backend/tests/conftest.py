"""Disposable loopback PostgreSQL and isolated storage and reminder fixtures."""

import os
import secrets
import shutil
import socket
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from moto import mock_aws


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="session")
def postgres():
    pg_bin = Path(
        os.getenv("PG_BIN") or Path(shutil.which("pg_ctl") or "pg_ctl").parent
    )
    with (
        tempfile.TemporaryDirectory(prefix="shield-check-") as folder,
        pytest.MonkeyPatch.context() as mp,
    ):
        root = Path(folder)
        data = root / "data"

        def pg(program, *args):
            subprocess.run(
                [str(pg_bin / program), *args],
                cwd=root,
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL if "start" in args else None,
            )

        port = free_port()
        password = secrets.token_hex(24)
        (root / "password").write_text(password, encoding="ascii")
        pg(
            "initdb",
            "-D",
            data,
            "-U",
            "shield_test",
            "--no-locale",
            "-E",
            "UTF8",
            "-A",
            "scram-sha-256",
            "--pwfile=password",
        )
        pg(
            "pg_ctl",
            "-D",
            data,
            "-l",
            root / "server.log",
            "-o",
            f"-h 127.0.0.1 -p {port}",
            "-w",
            "start",
        )
        try:
            for key, value in {
                "PGHOST": "127.0.0.1",
                "PGPORT": str(port),
                "PGDATABASE": "postgres",
                "PGUSER": "shield_test",
                "PGPASSWORD": password,
                "JWT_SECRET": secrets.token_hex(32),
                "S3_ENDPOINT_URL": "https://s3.amazonaws.com",
                "S3_REGION": "us-east-1",
                "S3_BUCKET": "shield-test",
                "S3_ACCESS_KEY": "testing",
                "S3_SECRET_KEY": "testing",
                "CELERY_BROKER_URL": "memory://",
                "AWS_EC2_METADATA_DISABLED": "true",
                "CLIENT_ORIGIN": f"http://127.0.0.1:{free_port()}",
            }.items():
                mp.setenv(key, value)
            mp.delenv("PGHOSTADDR", raising=False)
            mp.delenv("PGSERVICE", raising=False)
            mp.setenv("PYTHON_DOTENV_DISABLED", "1")
            from shield.db import connect

            yield connect
        finally:
            pg("pg_ctl", "-D", data, "-m", "fast", "-w", "stop")


@pytest.fixture
def database(postgres, monkeypatch):
    # A fresh database within the temporary cluster per test. Never reset a shared schema.
    from psycopg import sql

    name = "test_" + secrets.token_hex(8)
    with postgres() as db:
        db.autocommit = True
        db.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    monkeypatch.setenv("PGDATABASE", name)
    return postgres


@contextmanager
def seeded_workspace(database):
    from shield.identity import hash_password
    from shield.main import app

    password = secrets.token_hex(15)
    from shield.db import migrate

    with database() as db:
        migrate(db)
        encoded = hash_password(password)
        for name, role in [
            ("Admin", "admin"),
            ("Manager", "compliance_officer"),
            ("Owner", "control_owner"),
            ("Other", "control_owner"),
            ("Auditor", "external_auditor"),
        ]:
            db.execute(
                "INSERT INTO users(name,email,password_hash,role) VALUES (%s,%s,%s,%s)",
                (name, name.lower() + "@shield.test", encoded, role),
            )
    with TestClient(app) as client:

        def login(name):
            result = client.post(
                "/api/auth/login",
                json={"email": name + "@shield.test", "password": password},
            )
            assert result.status_code == 200, result.text
            return {"Authorization": "Bearer " + result.json()["token"]}

        yield client, login, password


@pytest.fixture
def workspace(database):
    from shield.evidence import storage

    with mock_aws(), seeded_workspace(database) as data:
        objects, bucket = storage()
        objects.create_bucket(Bucket=bucket)
        yield data
