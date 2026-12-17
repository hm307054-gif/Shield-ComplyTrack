"""Check that the local service launcher can stop and resume the same workspace."""

import os
from contextlib import closing

import pytest
from botocore.exceptions import ClientError
from conftest import free_port
from redis import AuthenticationError, Redis


@pytest.mark.skipif(
    os.getenv("SHIELD_REAL_SERVICES") != "1",
    reason="Set SHIELD_REAL_SERVICES=1 to start real MinIO and Redis.",
)
def test_local_storage_restart(tmp_path, monkeypatch):
    from shield.evidence import storage
    from shield.local_services import services

    ports = free_port(), free_port()
    key = "evidence/restart-check"
    payload = b"sample evidence for local restart"
    with services(tmp_path, *ports) as (settings, _):
        for name, value in settings.items():
            monkeypatch.setenv(name, value)
        with (
            Redis(host="127.0.0.1", port=ports[1], socket_timeout=3) as anonymous,
            pytest.raises(AuthenticationError),
        ):
            anonymous.ping()
        client, bucket = storage()
        with closing(client):
            client.put_object(Bucket=bucket, Key=key, Body=payload)
            with pytest.raises(ClientError) as denied:
                client.put_object(Bucket=bucket, Key="outside", Body=payload)
            assert denied.value.response["ResponseMetadata"]["HTTPStatusCode"] == 403
    with services(tmp_path, *ports) as (resumed, _):
        assert resumed == settings
        client, bucket = storage()
        with closing(client):
            with client.get_object(Bucket=bucket, Key=key)["Body"] as body:
                assert body.read() == payload
            client.delete_object(Bucket=bucket, Key=key)
