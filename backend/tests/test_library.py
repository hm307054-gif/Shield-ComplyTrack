"""The library must work for both a new installation and an existing workspace."""

from io import BytesIO

from pypdf import PdfReader


def test_catalog_scope_and_references(workspace):
    client, login, _ = workspace
    manager = login("manager")
    result = client.get("/api/readiness", headers=manager).json()
    controls = result["controls"]
    assert result["summary"]["total"] == len(controls) == 200
    assert len({c["name"] for c in controls}) == 200
    assert all(c["description"] and c["evidence_example"] for c in controls)
    assert all(set(c["reference_codes"]) == set(c["framework_ids"]) for c in controls)
    totals = {"iso27001": 93, "soc2": 61, "pcidss": 63, "gdpr": 57}
    assert {f["id"]: f["summary"]["total"] for f in result["frameworks"]} == totals

    def codes(fid):
        return {
            c["reference_codes"][fid] for c in controls if fid in c["framework_ids"]
        }

    def sequence(prefix, sizes, start=1):
        return {
            f"{prefix}{group}.{number}"
            for group, size in enumerate(sizes, start)
            for number in range(1, size + 1)
        }

    assert codes("iso27001") == sequence("A.", [37, 8, 14, 34], 5)
    assert codes("soc2") == (
        sequence("CC", [5, 3, 4, 2, 3, 8, 5, 1, 2])
        | sequence("A", [3])
        | sequence("C", [2])
        | sequence("PI", [5])
        | sequence("P", [1, 1, 2, 3, 2, 7, 1, 1])
    )
    assert codes("pcidss") == sequence("Req. ", [5, 3, 7, 2, 4, 5, 3, 6, 5, 7, 6, 10])
    assert len(codes("gdpr")) == 57
    assert {"Art. 6", "Art. 17", "Art. 35", "Art. 49"} <= codes("gdpr")
    for fid, total in totals.items():
        response = client.post(f"/api/assessments/{fid}", headers=manager)
        snapshot = response.json()["assessment"]
        assert snapshot["summary"]["openGaps"] == total
        assert {i["reference"] for i in snapshot["findings"]} == codes(fid)

    # Large PDFs must include the last control, and not just the first UI page.
    pdf = client.get("/api/reports/readiness.pdf", headers=login("auditor"))
    pages = [p.extract_text() for p in PdfReader(BytesIO(pdf.content)).pages]
    assert all(p.count("CTRL-") == p.count("No evidence uploaded -") for p in pages)
    text = " ".join(pages)
    assert "0 of 200 controls ready" in text
    assert all(text.count(c["id"]) == 1 for c in controls)
    assert "GDPR Art. 49" in text and "Transfer exception review" in text


def test_remapping_a_shared_control(workspace):
    client, login, _ = workspace
    manager = login("manager")

    def remap(*ids):
        return client.patch(
            "/api/controls/CTRL-011", headers=manager, json={"framework_ids": ids}
        ).json()["control"]["reference_codes"]

    assert remap("gdpr", "soc2") == {"soc2": "CC1.3"}
    assert remap("iso27001", "soc2") == {"iso27001": "A.5.2", "soc2": "CC1.3"}


def test_upgrade_keeps_custom_controls_and_snapshots(database):
    from shield.db import ROOT, migrate

    with database() as db:
        db.execute("CREATE TABLE shield_migrations(name text PRIMARY KEY)")
        for name in ("schema.sql", "starter.sql", "upgrade.sql"):
            db.execute((ROOT / name).read_text(encoding="utf-8"))
            db.execute("INSERT INTO shield_migrations VALUES (%s)", (name,))
        db.execute("""
            INSERT INTO users(name,email,password_hash,role)
            VALUES ('Manager','manager@shield.test','unused','compliance_officer');
            INSERT INTO assessments(framework_id,manager_id,snapshot)
            VALUES ('gdpr',1,'{"summary":{"total":4},"findings":[]}');
            INSERT INTO controls (id,name,status) VALUES ('CTRL-011','Custom','implemented');
            INSERT INTO control_frameworks VALUES ('CTRL-011','gdpr');
            DELETE FROM control_frameworks WHERE control_id='CTRL-002' AND framework_id='iso27001';
        """)
        migrate(db)
        migrate(db)
        assert db.execute(
            "SELECT name,status,framework_id FROM controls c JOIN control_frameworks m "
            "ON c.id=m.control_id WHERE c.id='CTRL-011'"
        ).fetchall() == [
            {"name": "Custom", "status": "implemented", "framework_id": "gdpr"}
        ]
        assert not db.execute(
            "SELECT 1 FROM control_frameworks WHERE control_id='CTRL-002' AND framework_id='iso27001'"
        ).fetchone()
        assert db.execute("SELECT snapshot FROM assessments").fetchone()[
            "snapshot"
        ] == {"summary": {"total": 4}, "findings": []}
