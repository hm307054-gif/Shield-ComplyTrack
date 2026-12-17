import hashlib
from datetime import date, timedelta

from fastapi.testclient import TestClient


def test_upgrade_preserves_custom_mappings_and_old_blobs(database):
    from shield.db import ROOT, migrate
    from shield.identity import hash_password
    from shield.main import app

    old = b"%PDF-1.4\nLegacy fixture"
    password = "temporary-local-test-password"
    with database() as db:
        for name in ("schema.sql", "starter.sql"):
            db.execute((ROOT / name).read_text(encoding="utf-8"))
        db.execute(
            "DELETE FROM control_frameworks WHERE control_id='CTRL-001' AND framework_id='soc2'"
        )
        db.execute(
            """INSERT INTO users(name,email,password_hash,role)
            VALUES ('Legacy','legacy@shield.test',%s,'admin')""",
            (hash_password(password),),
        )
        db.execute(
            """INSERT INTO evidence(control_id,original_name,mime_type,file_size,file_data,sha256)
            VALUES ('CTRL-001','old.pdf','application/pdf',%s,%s,%s)""",
            (len(old), old, hashlib.sha256(old).hexdigest()),
        )
        migrate(db)
        migrate(db)
        assert not db.execute(
            "SELECT 1 FROM control_frameworks WHERE control_id='CTRL-001' AND framework_id='soc2'"
        ).fetchone()
        assert db.execute("SELECT count(*) AS n FROM controls").fetchone()["n"] == 200
    with TestClient(app) as client:
        token = client.post(
            "/api/auth/login",
            json={"email": "legacy@shield.test", "password": password},
        ).json()["token"]
        assert (
            client.get(
                "/api/evidence/1/download", headers={"Authorization": "Bearer " + token}
            ).content
            == old
        )


def test_storage_integrity_and_failures(workspace, database, monkeypatch):
    from shield.evidence import storage

    client, login, _ = workspace
    admin = login("admin")
    file = {"file": ("a.pdf", b"%PDF-1.4\nexample", "application/pdf")}
    path = "/api/controls/CTRL-001/evidence"
    row = client.post(path, headers=admin, files=file).json()["evidence"]
    url = "/api/evidence/" + str(row["id"])
    objects, bucket = storage()
    with database() as db:
        item = db.execute("SELECT object_key,file_data FROM evidence").fetchone()
        assert item["file_data"] is None
        assert "a.pdf" not in item["object_key"]
        objects.put_object(Bucket=bucket, Key=item["object_key"], Body=b"wrong file")
    assert client.get(url + "/download", headers=admin).status_code == 409
    assert client.delete(url, headers=admin).status_code == 200
    assert objects.list_objects_v2(Bucket=bucket)["KeyCount"] == 0
    monkeypatch.setenv("S3_BUCKET", "missing-bucket")
    assert client.post(path, headers=admin, files=file).status_code == 503
    assert client.get("/api/evidence", headers=admin).json()["evidence"] == []
    too_big = {
        "file": ("big.pdf", b"%PDF-" + bytes(5 * 1024 * 1024), "application/pdf")
    }
    assert client.post(path, headers=admin, files=too_big).status_code == 413


def test_permissions_due_dates_and_invalidation(workspace):
    from shield.reminders import remind

    client, login, _ = workspace
    admin, mgr, owner = map(login, ["admin", "manager", "owner"])
    route = "/api/controls/CTRL-001"
    assert client.patch(route, headers=mgr, json={"owner_id": 5}).status_code == 400
    assert (
        client.patch(route, headers=mgr, json={"status": "implemented"}).status_code
        == 403
    )
    assert (
        client.patch(
            route,
            headers=mgr,
            json={"owner_id": 3, "due_date": str(date.today() + timedelta(days=6))},
        ).status_code
        == 200
    )
    assert remind.run() == 0
    assert (
        client.patch(
            route, headers=mgr, json={"due_date": str(date.today() - timedelta(days=1))}
        ).status_code
        == 200
    )
    assert remind.run() == 1
    assert remind.run() == 0
    assert (
        client.patch(
            "/api/users/3/active", headers=admin, json={"is_active": False}
        ).status_code
        == 200
    )
    assert client.get("/api/controls", headers=owner).status_code == 401
    assert (
        client.patch(
            "/api/users/3/active", headers=admin, json={"is_active": True}
        ).status_code
        == 200
    )
    assert client.get("/api/controls", headers=owner).status_code == 401
    assert (
        client.get(
            "/api/reports/readiness.pdf?framework=unknown", headers=mgr
        ).status_code
        == 404
    )
    assert client.get("/api/readiness", headers=mgr).json()["summary"]["total"] == 200
    assert client.post("/api/assessments/all", headers=mgr).status_code == 400
    assert (
        client.post(
            "/api/auth/login",
            json={"email": "manager@shield.test", "password": "incorrect"},
        ).status_code
        == 401
    )


def test_first_run_and_admin_provisioning(database, monkeypatch, tmp_path):
    import secrets

    from dotenv import dotenv_values
    from shield import bootstrap
    from shield.main import app

    password = secrets.token_hex(16)
    monkeypatch.delenv("JWT_SECRET")
    monkeypatch.setattr(bootstrap, "ROOT", tmp_path / "shield")
    monkeypatch.setattr("builtins.input", lambda prompt: "admin@shield.test")
    monkeypatch.setattr(bootstrap.getpass, "getpass", lambda prompt: password)
    bootstrap.main()
    key = dotenv_values(tmp_path / ".env")["JWT_SECRET"]
    assert len(key) == 64
    bootstrap.main()
    assert dotenv_values(tmp_path / ".env")["JWT_SECRET"] == key
    with TestClient(app) as client:
        assert client.get("/api/db-health").status_code == 200
        result = client.post(
            "/api/auth/login", json={"email": "admin@shield.test", "password": password}
        )
        admin = {"Authorization": "Bearer " + result.json()["token"]}
        for role in ("compliance_officer", "external_auditor", "control_owner"):
            data = {
                "role": role,
                "name": role,
                "email": role + "@shield.test",
                "password": secrets.token_hex(15),
            }
            response = client.post("/api/users", headers=admin, json=data)
            assert response.status_code == 201
            assert "password" not in response.text
        assert len(client.get("/api/users", headers=admin).json()["users"]) == 4
        assert client.post("/api/users", headers=admin, json=data).status_code == 409
        data["role"] = "admin"
        assert client.post("/api/users", headers=admin, json=data).status_code == 422
        for _ in range(10):
            assert (
                client.post(
                    "/api/auth/login",
                    json={"email": "admin@shield.test", "password": "wrong"},
                ).status_code
                == 401
            )
        assert (
            client.post(
                "/api/auth/login",
                json={"email": "admin@shield.test", "password": "wrong"},
            ).status_code
            == 429
        )
