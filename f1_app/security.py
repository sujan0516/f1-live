"""Lightweight protection for a single-instance deployment.

* Per-IP rate limiting (in-memory sliding window; fine for one gunicorn worker).
* Global cooldowns for expensive "refresh" actions anyone can click.
* An optional admin token for actions that should never be public.

Nothing here needs Redis or extra packages. If you scale to several workers or
instances, swap the in-memory dicts for Flask-Limiter + Redis.
"""
from __future__ import annotations

import hmac
import os
import threading
import time
from collections import defaultdict, deque
from functools import wraps
from typing import Any, Callable

from flask import jsonify, request

ADMIN_TOKEN = os.getenv("F1_ADMIN_TOKEN", "").strip()
GLOBAL_API_LIMIT_PER_MIN = int(os.getenv("F1_API_RATE_LIMIT_PER_MIN", "240"))

_lock = threading.Lock()
_hits: dict[str, deque[float]] = defaultdict(deque)
_cooldowns: dict[str, float] = {}
_LOCAL_ADDRS = {"127.0.0.1", "::1", "localhost"}


def client_ip() -> str:
    # Render/Fly put the real client first in X-Forwarded-For.
    fwd = request.headers.get("X-Forwarded-For", "")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.remote_addr or "unknown"


def _allow(bucket: str, limit: int, window: float) -> tuple[bool, float]:
    now = time.time()
    with _lock:
        q = _hits[bucket]
        while q and now - q[0] > window:
            q.popleft()
        if len(q) >= limit:
            return False, window - (now - q[0])
        q.append(now)
        # Keep memory bounded if many IPs show up.
        if len(_hits) > 5000:
            for k in [k for k, v in _hits.items() if not v][:2500]:
                _hits.pop(k, None)
        return True, 0.0


def _too_many(retry_after: float, message: str = "Too many requests") -> Any:
    resp = jsonify({"ok": False, "error": message, "retryAfterSeconds": round(retry_after, 1)})
    resp.status_code = 429
    resp.headers["Retry-After"] = str(max(1, int(retry_after)))
    return resp


def rate_limit(limit: int, per_seconds: float, name: str | None = None) -> Callable:
    """Per-IP limit for one endpoint."""
    def deco(fn: Callable) -> Callable:
        key = name or fn.__name__

        @wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            ok, retry = _allow(f"{key}:{client_ip()}", limit, per_seconds)
            if not ok:
                return _too_many(retry)
            return fn(*args, **kwargs)
        return wrapper
    return deco


def global_cooldown(name: str, seconds: float) -> tuple[bool, float]:
    """Return (allowed, seconds_remaining). Shared by every visitor."""
    now = time.time()
    with _lock:
        last = _cooldowns.get(name, 0.0)
        if now - last < seconds:
            return False, seconds - (now - last)
        _cooldowns[name] = now
        return True, 0.0


def is_admin() -> bool:
    """True if the request carries the admin token.

    With no F1_ADMIN_TOKEN configured, only requests from localhost count as
    admin, so local development works without setup but a public deploy is
    locked down by default.
    """
    supplied = request.headers.get("X-Admin-Token") or request.args.get("token") or ""
    if ADMIN_TOKEN:
        return bool(supplied) and hmac.compare_digest(supplied, ADMIN_TOKEN)
    return client_ip() in _LOCAL_ADDRS and not request.headers.get("X-Forwarded-For")


def require_admin(fn: Callable) -> Callable:
    @wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        if not is_admin():
            resp = jsonify({"ok": False, "error": "Admin token required"})
            resp.status_code = 403
            return resp
        return fn(*args, **kwargs)
    return wrapper


def install_global_limit(app: Any) -> None:
    """Coarse per-IP cap across all /api/ routes."""
    @app.before_request
    def _global_api_limit() -> Any:
        if not request.path.startswith("/api/") or app.config.get("TESTING"):
            return None
        ok, retry = _allow(f"global:{client_ip()}", GLOBAL_API_LIMIT_PER_MIN, 60.0)
        if not ok:
            return _too_many(retry)
        return None


def reset_for_tests() -> None:
    with _lock:
        _hits.clear()
        _cooldowns.clear()
