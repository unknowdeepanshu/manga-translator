"""Password hashing and token helpers (stdlib only, no new dependencies).

Access tokens are short-lived HS256 JWTs. Refresh tokens are opaque random
strings; only their SHA-256 hash is stored server-side, and they rotate on
every use (see app.services.account_store).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time

from app import config


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 200_000)
    return base64.b64encode(salt).decode() + "$" + base64.b64encode(dk).decode()


def check_password(password: str, stored: str) -> bool:
    try:
        salt_b64, dk_b64 = stored.split("$")
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(dk_b64)
    except Exception:  # noqa: BLE001 - malformed stored hash
        return False
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 200_000)
    return hmac.compare_digest(actual, expected)


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def make_access_token(user_id: str, email: str) -> str:
    now = int(time.time())
    header = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload = _b64(
        json.dumps(
            {
                "sub": user_id,
                "email": email,
                "typ": "access",
                "iat": now,
                "exp": now + config.AUTH_ACCESS_TTL_MINUTES * 60,
            }
        ).encode()
    )
    sig = _b64(
        hmac.new(config.AUTH_SECRET.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest()
    )
    return f"{header}.{payload}.{sig}"


def verify_access_token(token: str) -> dict:
    """Return claims or raise ValueError with a client-safe message."""
    parts = token.split(".")
    if len(parts) != 3:
        raise ValueError("Invalid token")
    header, payload, sig = parts
    expected = _b64(
        hmac.new(config.AUTH_SECRET.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest()
    )
    if not hmac.compare_digest(expected, sig):
        raise ValueError("Invalid token")
    try:
        data = json.loads(_unb64(payload))
    except Exception as exc:  # noqa: BLE001
        raise ValueError("Invalid token") from exc
    if data.get("typ") != "access":
        raise ValueError("Invalid token")
    if int(data.get("exp", 0)) < int(time.time()):
        raise ValueError("Session expired — sign in again")
    return data


def new_refresh_token() -> str:
    return secrets.token_urlsafe(48)


def hash_refresh_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()
