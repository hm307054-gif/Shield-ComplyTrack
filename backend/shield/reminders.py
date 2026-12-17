"""Beat schedules the scanner. Messages appear in each owner's private task list."""

import os

from celery import Celery
from celery.schedules import crontab

from .db import connect

app = Celery(
    "shield", broker=os.getenv("CELERY_BROKER_URL", "redis://127.0.0.1:6379/0")
)
interval = int(os.getenv("SHIELD_REMINDER_INTERVAL_SECONDS", "0"))
if interval < 0:
    raise ValueError("SHIELD_REMINDER_INTERVAL_SECONDS must be non-negative.")

app.conf.update(
    timezone="UTC",
    task_ignore_result=True,
    beat_schedule={
        "upcoming-deadlines": {
            "task": "shield.remind",
            "schedule": interval or crontab(minute=0),
        }
    },
)


@app.task(name="shield.remind")
def remind():
    """Deliver once per calendar day, even if two workers handle the same scan."""
    with connect() as db:
        deliveries = db.execute("""
            INSERT INTO deadline_reminders(control_id,owner_id,due_date)
            SELECT c.id,c.owner_id,c.due_date
            FROM controls c JOIN users u ON u.id=c.owner_id
            WHERE u.is_active AND u.role='control_owner' AND c.due_date<=CURRENT_DATE+3
              AND (c.status<>'implemented' OR c.review_status='changes_requested'
                   OR NOT EXISTS (
                       SELECT 1 FROM evidence e WHERE e.control_id=c.id AND e.status='approved'
                   ))
            ON CONFLICT DO NOTHING
            RETURNING control_id,owner_id
        """).fetchall()
        for row in deliveries:
            db.execute(
                """INSERT INTO audit_logs(action,target_type,target_id,http_status)
                          VALUES ('DEADLINE_REMINDER','control',%s,200)""",
                (row["control_id"],),
            )
        return len(deliveries)
