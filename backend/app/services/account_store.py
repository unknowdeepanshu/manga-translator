"""SQLite persistence for accounts, credits, jobs and refresh tokens.

Adapted from the existing extension dev-backend store (koma/backend/app/store.py)
for the main FastAPI service, extended with a credit ledger (every balance
change is recorded once) and hashed, rotating refresh tokens. All balance
mutations happen under one lock together with their ledger row, so concurrent
job creation cannot double-spend or lose a deduction.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from app import config

_lock = threading.Lock()
_conn: sqlite3.Connection | None = None


def _db_path() -> Path:
    path = Path(config.ACCOUNTS_DB_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(_db_path(), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL DEFAULT '',
            credits INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS credit_ledger (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            delta INTEGER NOT NULL,
            kind TEXT NOT NULL,
            job_id TEXT,
            description TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS refresh_tokens (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            token_hash TEXT UNIQUE NOT NULL,
            expires_at TEXT NOT NULL,
            revoked_at TEXT,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            target_lang TEXT NOT NULL,
            source_lang TEXT,
            status TEXT NOT NULL,
            cost INTEGER NOT NULL DEFAULT 0,
            cost_per_image INTEGER NOT NULL DEFAULT 0,
            error TEXT,
            idempotency_key TEXT,
            created_at TEXT NOT NULL,
            finished_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_idempotency
            ON jobs(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
        CREATE TABLE IF NOT EXISTS job_images (
            id TEXT PRIMARY KEY,
            job_id TEXT NOT NULL,
            idx INTEGER NOT NULL,
            backend_image_id TEXT,
            status TEXT NOT NULL,
            progress INTEGER NOT NULL DEFAULT 0,
            error TEXT,
            regions_json TEXT,
            diagnostics_json TEXT,
            result_path TEXT
        );
        """
    )
    columns = {
        row[1] for row in conn.execute("PRAGMA table_info(job_images)").fetchall()
    }
    if "diagnostics_json" not in columns:
        # Existing databases created before per-image diagnostics existed.
        conn.execute("ALTER TABLE job_images ADD COLUMN diagnostics_json TEXT")
        conn.commit()
    return conn


def db() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        _conn = connect()
    return _conn


def reset_connection_for_tests() -> None:
    """Close the cached connection (tests point ACCOUNTS_DB_PATH at a temp file)."""
    global _conn
    with _lock:
        if _conn is not None:
            _conn.close()
            _conn = None


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return uuid.uuid4().hex


# --- users -------------------------------------------------------------------


def create_user(
    email: str, password_hash: str, signup_credits: int, user_id: str | None = None
) -> dict:
    uid = user_id or new_id()
    with _lock:
        conn = db()
        conn.execute(
            "INSERT INTO users (id,email,password_hash,credits,created_at) VALUES (?,?,?,?,?)",
            (uid, email, password_hash, signup_credits, now()),
        )
        if signup_credits:
            _ledger_locked(conn, uid, signup_credits, "signup_bonus", None, "Welcome credits")
        conn.commit()
    return get_user_by_id(uid)


def get_user_by_id(uid: str) -> dict | None:
    row = db().execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    return dict(row) if row else None


def get_user_by_email(email: str) -> dict | None:
    row = db().execute("SELECT * FROM users WHERE email=?", (email.lower(),)).fetchone()
    return dict(row) if row else None


def _ledger_locked(
    conn: sqlite3.Connection, user_id: str, delta: int, kind: str, job_id: str | None, description: str
) -> None:
    conn.execute(
        "INSERT INTO credit_ledger (id,user_id,delta,kind,job_id,description,created_at)"
        " VALUES (?,?,?,?,?,?,?)",
        (new_id(), user_id, delta, kind, job_id, description, now()),
    )


def adjust_credits(
    user_id: str, delta: int, kind: str = "purchase", job_id: str | None = None,
    description: str = "",
) -> int:
    with _lock:
        conn = db()
        conn.execute("UPDATE users SET credits = credits + ? WHERE id=?", (delta, user_id))
        _ledger_locked(conn, user_id, delta, kind, job_id, description or kind)
        conn.commit()
    return get_user_by_id(user_id)["credits"]


def list_ledger(user_id: str, limit: int = 100) -> list[dict]:
    rows = db().execute(
        "SELECT * FROM credit_ledger WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?",
        (user_id, limit),
    ).fetchall()
    return [dict(r) for r in rows]


# --- refresh tokens ------------------------------------------------------------


def create_refresh_token(user_id: str, token_hash: str) -> None:
    expires = (datetime.now(timezone.utc) + timedelta(days=config.AUTH_REFRESH_TTL_DAYS)).isoformat()
    with _lock:
        conn = db()
        conn.execute(
            "INSERT INTO refresh_tokens (id,user_id,token_hash,expires_at,created_at)"
            " VALUES (?,?,?,?,?)",
            (new_id(), user_id, token_hash, expires, now()),
        )
        conn.commit()


def rotate_refresh_token(old_hash: str, new_hash: str) -> str | None:
    """Atomically revoke the presented token and issue its replacement.

    Returns the owning user_id, or None if the token is unknown, revoked,
    or expired (the replacement is still stored only on success).
    """
    with _lock:
        conn = db()
        row = conn.execute(
            "SELECT * FROM refresh_tokens WHERE token_hash=?", (old_hash,)
        ).fetchone()
        if row is None or row["revoked_at"] is not None:
            return None
        if datetime.fromisoformat(row["expires_at"]) < datetime.now(timezone.utc):
            return None
        conn.execute(
            "UPDATE refresh_tokens SET revoked_at=? WHERE id=?", (now(), row["id"])
        )
        expires = (
            datetime.now(timezone.utc) + timedelta(days=config.AUTH_REFRESH_TTL_DAYS)
        ).isoformat()
        conn.execute(
            "INSERT INTO refresh_tokens (id,user_id,token_hash,expires_at,created_at)"
            " VALUES (?,?,?,?,?)",
            (new_id(), row["user_id"], new_hash, expires, now()),
        )
        conn.commit()
        return row["user_id"]


def revoke_refresh_token(token_hash: str) -> None:
    with _lock:
        conn = db()
        conn.execute(
            "UPDATE refresh_tokens SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL",
            (now(), token_hash),
        )
        conn.commit()


# --- jobs ----------------------------------------------------------------------


def get_job_by_idempotency(user_id: str, key: str) -> dict | None:
    row = db().execute(
        "SELECT * FROM jobs WHERE user_id=? AND idempotency_key=?", (user_id, key)
    ).fetchone()
    return dict(row) if row else None


def create_job(
    user_id: str,
    target_lang: str,
    cost: int,
    cost_per_image: int,
    images: list[dict],
    job_id: str | None = None,
    idempotency_key: str | None = None,
) -> str:
    """images: [{backend_image_id}] in upload order. Deducts cost atomically.

    Raises ValueError('insufficient credits') or returns the existing job id
    when the idempotency key was already used by this user.
    """
    job_id = job_id or new_id()
    with _lock:
        conn = db()
        if idempotency_key:
            existing = conn.execute(
                "SELECT id FROM jobs WHERE user_id=? AND idempotency_key=?",
                (user_id, idempotency_key),
            ).fetchone()
            if existing:
                return existing["id"]
        row = conn.execute("SELECT credits FROM users WHERE id=?", (user_id,)).fetchone()
        if row is None or row["credits"] < cost:
            raise ValueError("insufficient credits")
        conn.execute("UPDATE users SET credits = credits - ? WHERE id=?", (cost, user_id))
        _ledger_locked(
            conn, user_id, -cost, "job_charge", job_id,
            f"Translation job ({len(images)} image(s) to {target_lang})",
        )
        conn.execute(
            "INSERT INTO jobs (id,user_id,target_lang,status,cost,cost_per_image,idempotency_key,created_at)"
            " VALUES (?,?,?,?,?,?,?,?)",
            (job_id, user_id, target_lang, "queued", cost, cost_per_image, idempotency_key, now()),
        )
        for i, im in enumerate(images):
            conn.execute(
                "INSERT INTO job_images (id,job_id,idx,backend_image_id,status) VALUES (?,?,? ,?,'queued')",
                (new_id(), job_id, i, im.get("backend_image_id")),
            )
        conn.commit()
    return job_id


def get_job(job_id: str) -> dict | None:
    row = db().execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
    return dict(row) if row else None


def list_recoverable_jobs(limit: int = 100) -> list[str]:
    """Jobs left queued/processing by a previous server process.

    Their credit charge already happened (ledger row exists), so recovery
    resubmits them on the bounded job pool rather than refunding; images
    already marked done are skipped by the runner, and the refund ledger
    guard still prevents any double refund.
    """
    rows = db().execute(
        "SELECT id FROM jobs WHERE status IN ('queued', 'processing') "
        "ORDER BY created_at ASC LIMIT ?",
        (limit,),
    ).fetchall()
    return [r["id"] for r in rows]


def list_jobs(user_id: str, limit: int = 50) -> list[dict]:
    rows = db().execute(
        "SELECT j.*, COUNT(i.id) AS image_count FROM jobs j LEFT JOIN job_images i ON i.job_id=j.id "
        "WHERE j.user_id=? GROUP BY j.id ORDER BY j.created_at DESC LIMIT ?",
        (user_id, limit),
    ).fetchall()
    return [dict(r) for r in rows]


def job_images(job_id: str) -> list[dict]:
    rows = db().execute("SELECT * FROM job_images WHERE job_id=? ORDER BY idx", (job_id,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["regions"] = json.loads(d.pop("regions_json") or "null")
        d["diagnostics"] = json.loads(d.pop("diagnostics_json") or "null")
        out.append(d)
    return out


def update_job(job_id: str, **fields) -> None:
    if not fields:
        return
    sets = ", ".join(f"{k}=?" for k in fields)
    with _lock:
        db().execute(f"UPDATE jobs SET {sets} WHERE id=?", (*fields.values(), job_id))
        db().commit()


def update_image(image_id: str, **fields) -> None:
    if not fields:
        return
    if "regions" in fields:
        fields["regions_json"] = json.dumps(fields.pop("regions"))
    if "diagnostics" in fields:
        fields["diagnostics_json"] = json.dumps(fields.pop("diagnostics"))
    sets = ", ".join(f"{k}=?" for k in fields)
    with _lock:
        db().execute(f"UPDATE job_images SET {sets} WHERE id=?", (*fields.values(), image_id))
        db().commit()


def refund_unfinished(job_id: str) -> int:
    """Refund credits for images that never completed. Runs at most once per job
    (guarded by the ledger itself, so it survives restarts). Returns credits refunded."""
    with _lock:
        conn = db()
        job_row = conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if job_row is None:
            return 0
        job = dict(job_row)
        already = conn.execute(
            "SELECT COUNT(*) AS c FROM credit_ledger WHERE job_id=? AND kind='job_refund'",
            (job_id,),
        ).fetchone()["c"]
        if already:
            return 0
        done = conn.execute(
            "SELECT COUNT(*) AS c FROM job_images WHERE job_id=? AND status='done'", (job_id,)
        ).fetchone()["c"]
        total = conn.execute(
            "SELECT COUNT(*) AS c FROM job_images WHERE job_id=?", (job_id,)
        ).fetchone()["c"]
        refund = (total - done) * job["cost_per_image"]
        if refund > 0:
            conn.execute(
                "UPDATE users SET credits = credits + ? WHERE id=?", (refund, job["user_id"])
            )
            _ledger_locked(
                conn, job["user_id"], refund, "job_refund", job_id,
                "Refund for unfinished images",
            )
            conn.commit()
        return refund
