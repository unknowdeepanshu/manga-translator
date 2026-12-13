"""SQLite persistence for users, credits, jobs and job images."""
import json
import os
import sqlite3
import threading
import uuid
from datetime import datetime, timezone

_lock = threading.Lock()


def _db_path() -> str:
    path = os.environ.get("KOMA_DB_PATH", "./data/koma.db")
    parent = os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, exist_ok=True)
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
        CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            target_lang TEXT NOT NULL,
            source_lang TEXT,
            status TEXT NOT NULL,
            cost INTEGER NOT NULL DEFAULT 0,
            cost_per_image INTEGER NOT NULL DEFAULT 0,
            error TEXT,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS job_images (
            id TEXT PRIMARY KEY,
            job_id TEXT NOT NULL,
            idx INTEGER NOT NULL,
            status TEXT NOT NULL,
            progress INTEGER NOT NULL DEFAULT 0,
            error TEXT,
            regions_json TEXT,
            result_path TEXT,
            input_path TEXT
        );
        """
    )
    return conn


_conn: sqlite3.Connection | None = None


def db() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        _conn = connect()
    return _conn


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return uuid.uuid4().hex


# --- users -----------------------------------------------------------------

def create_user(email: str, password_hash: str, signup_credits: int, user_id: str | None = None) -> dict:
    uid = user_id or new_id()
    with _lock:
        db().execute(
            "INSERT INTO users (id,email,password_hash,credits,created_at) VALUES (?,?,?,?,?)",
            (uid, email, password_hash, signup_credits, now()),
        )
        db().commit()
    return get_user_by_id(uid)


def get_user_by_id(uid: str) -> dict | None:
    row = db().execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    return dict(row) if row else None


def get_user_by_email(email: str) -> dict | None:
    row = db().execute("SELECT * FROM users WHERE email=?", (email.lower(),)).fetchone()
    return dict(row) if row else None


def adjust_credits(user_id: str, delta: int) -> int:
    with _lock:
        db().execute("UPDATE users SET credits = credits + ? WHERE id=?", (delta, user_id))
        db().commit()
    return get_user_by_id(user_id)["credits"]


# --- jobs ------------------------------------------------------------------

def create_job(user_id: str, target_lang: str, cost: int, cost_per_image: int,
               images: list[dict], job_id: str | None = None) -> str:
    """images: [{input_path}] in upload order. Deducts cost atomically."""
    job_id = job_id or new_id()
    with _lock:
        conn = db()
        row = conn.execute("SELECT credits FROM users WHERE id=?", (user_id,)).fetchone()
        if row is None or row["credits"] < cost:
            raise ValueError("insufficient credits")
        conn.execute("UPDATE users SET credits = credits - ? WHERE id=?", (cost, user_id))
        conn.execute(
            "INSERT INTO jobs (id,user_id,target_lang,status,cost,cost_per_image,created_at) VALUES (?,?,?,?,?,?,?)",
            (job_id, user_id, target_lang, "queued", cost, cost_per_image, now()),
        )
        for i, im in enumerate(images):
            conn.execute(
                "INSERT INTO job_images (id,job_id,idx,status,input_path) VALUES (?,?,?,'queued',?)",
                (new_id(), job_id, i, im["input_path"]),
            )
        conn.commit()
    return job_id


def get_job(job_id: str) -> dict | None:
    row = db().execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
    return dict(row) if row else None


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
    sets = ", ".join(f"{k}=?" for k in fields)
    with _lock:
        db().execute(f"UPDATE job_images SET {sets} WHERE id=?", (*fields.values(), image_id))
        db().commit()
