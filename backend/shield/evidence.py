"""Private S3-compatible storage, with read support for pre-upgrade PostgreSQL files."""

import hashlib
import logging
import os
from typing import Literal
from urllib.parse import quote
from uuid import uuid4

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, HTTPException, Response, UploadFile

from .identity import AUDITOR, DB, OWNER, Input, User, require
from .workflow import control_locked

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)
LIMIT = 5 * 1024 * 1024
TYPES = {
    ".pdf": ("application/pdf", b"%PDF-"),
    ".png": ("image/png", b"\x89PNG\r\n\x1a\n"),
    ".jpg": ("image/jpeg", b"\xff\xd8\xff"),
    ".jpeg": ("image/jpeg", b"\xff\xd8\xff"),
}
STORAGE_ERRORS = (ClientError, BotoCoreError, OSError)
FIELDS = """e.id, e.control_id, c.name AS control_name, e.uploaded_by, u.name AS uploader,
           e.original_name, e.mime_type, e.file_size, e.sha256, e.status, e.uploaded_at,
           e.reviewed_by, r.name AS reviewer, e.reviewed_at"""
JOINS = """FROM evidence e JOIN controls c ON c.id=e.control_id
           LEFT JOIN users u ON u.id=e.uploaded_by LEFT JOIN users r ON r.id=e.reviewed_by
           WHERE (%s OR c.owner_id=%s)"""


class Review(Input):
    status: Literal["approved", "rejected"]


def storage():
    endpoint = os.environ.get("S3_ENDPOINT_URL")
    bucket = os.environ.get("S3_BUCKET")
    if (
        not bucket
        or not endpoint
        or not os.getenv("S3_ACCESS_KEY")
        or not os.getenv("S3_SECRET_KEY")
    ):
        raise HTTPException(
            503, "Configure private object storage before using evidence files."
        )
    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        region_name=os.getenv("S3_REGION", "us-east-1"),
        aws_access_key_id=os.environ["S3_ACCESS_KEY"],
        aws_secret_access_key=os.environ["S3_SECRET_KEY"],
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            connect_timeout=3,
            read_timeout=10,
            retries={"max_attempts": 1},
        ),
    ), bucket


def record(db, user, eid, *, download=False):
    extra = ",e.object_key,e.file_data" if download else ""
    row = db.execute(
        f"SELECT {FIELDS}{extra} {JOINS} AND e.id=%s",
        (user["role"] != OWNER, user["id"], eid),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Evidence not found.")
    return row


@router.get("/evidence")
def listing(user: User, db: DB):
    rows = db.execute(
        f"SELECT {FIELDS} {JOINS} ORDER BY e.id DESC",
        (user["role"] != OWNER, user["id"]),
    ).fetchall()
    return {"success": True, "evidence": rows}


@router.post("/controls/{cid}/evidence", status_code=201)
def upload(cid: str, file: UploadFile, user: User, db: DB):
    require(user, {OWNER, "admin"})
    name = (file.filename or "").strip()
    info = TYPES.get(os.path.splitext(name)[1].lower())
    if not info or len(name) > 150 or any(ord(c) < 32 or c in "\\/:" for c in name):
        raise HTTPException(400, "Choose a PDF, PNG or JPEG with a valid filename.")
    data = file.file.read(LIMIT + 1)
    if not data or len(data) > LIMIT:
        raise HTTPException(413, "Provide a nonempty file of at most 5 MB.")
    if not data.startswith(info[1]) or file.content_type not in (
        info[0],
        "application/octet-stream",
    ):
        raise HTTPException(400, "File contents must match the selected file type.")
    control_locked(db, user, cid)
    key = "evidence/" + uuid4().hex
    digest = hashlib.sha256(data).hexdigest()
    client, bucket = storage()
    try:
        client.put_object(Bucket=bucket, Key=key, Body=data, ContentType=info[0])
    except STORAGE_ERRORS as err:
        raise HTTPException(
            503, "Upload failed. Check the private storage service."
        ) from err
    try:
        eid = db.execute(
            """INSERT INTO evidence(control_id,uploaded_by,original_name,mime_type,file_size,sha256,object_key)
              VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
            (cid, user["id"], name, info[0], len(data), digest, key),
        ).fetchone()["id"]
        invalidate_review(db, cid)
        result = record(db, user, eid)
        db.commit()
    except Exception:
        try:
            client.delete_object(Bucket=bucket, Key=key)
        except STORAGE_ERRORS:
            logger.error("Unreferenced evidence object after failed database write.")
        raise
    return {
        "success": True,
        "evidence": result,
        "message": "Evidence uploaded for audit review.",
    }


def invalidate_review(db, cid):
    db.execute(
        """UPDATE controls SET review_status=NULL,review_note=NULL,reviewer_id=NULL,reviewed_at=NULL
               WHERE id=%s AND review_status='accepted'""",
        (cid,),
    )


@router.get("/evidence/{eid}/download")
def download(eid: int, user: User, db: DB):
    row = record(db, user, eid, download=True)
    data = row["file_data"]
    if row["object_key"]:
        client, bucket = storage()
        try:
            stream = client.get_object(Bucket=bucket, Key=row["object_key"])["Body"]
            try:
                data = stream.read(LIMIT + 1)
            finally:
                stream.close()
        except STORAGE_ERRORS as err:
            raise HTTPException(503, "Evidence file unavailable.") from err
    if (
        len(data) != row["file_size"]
        or hashlib.sha256(data).hexdigest() != row["sha256"]
    ):
        raise HTTPException(
            409, "File integrity check failed. Contact your administrator."
        )
    return Response(
        data,
        media_type=row["mime_type"],
        headers={
            "Content-Disposition": "attachment; filename*=UTF-8''"
            + quote(row["original_name"], safe="")
        },
    )


def lock_file(db, user, eid):
    item = record(db, user, eid)
    control_locked(db, user, item["control_id"])
    locked = db.execute(
        "SELECT * FROM evidence WHERE id=%s FOR UPDATE", (eid,)
    ).fetchone()
    if not locked:
        raise HTTPException(404, "Evidence not found.")
    if locked["status"] != "pending":
        raise HTTPException(409, "Reviewed evidence is preserved in the audit record.")
    return locked


@router.patch("/evidence/{eid}/review")
def review(eid: int, body: Review, user: User, db: DB):
    require(user, {AUDITOR})
    row = lock_file(db, user, eid)
    if row["uploaded_by"] == user["id"]:
        raise HTTPException(403, "A different auditor must review this file.")
    db.execute(
        "UPDATE evidence SET status=%s,reviewed_by=%s,reviewed_at=NOW() WHERE id=%s",
        (body.status, user["id"], eid),
    )
    invalidate_review(db, row["control_id"])
    return {
        "success": True,
        "message": "Evidence " + body.status + ".",
        "evidence": record(db, user, eid),
    }


@router.delete("/evidence/{eid}")
def remove(eid: int, user: User, db: DB):
    require(user, {OWNER, "admin"})
    row = lock_file(db, user, eid)
    if user["role"] == OWNER and row["uploaded_by"] != user["id"]:
        raise HTTPException(403, "Only the submitter can remove this file.")
    db.execute("DELETE FROM evidence WHERE id=%s", (eid,))
    if row["object_key"]:
        client, bucket = storage()
        try:
            client.delete_object(Bucket=bucket, Key=row["object_key"])
        except STORAGE_ERRORS as err:
            raise HTTPException(
                503, "Could not remove the object. Please retry."
            ) from err
    return {"success": True, "message": "Pending evidence removed."}
