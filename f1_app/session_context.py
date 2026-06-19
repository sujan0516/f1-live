"""
f1_app/session_context.py
=========================
Single source-of-truth for all session / calendar state.

Exposes:
    get_race_context() -> dict
        {
          currentSession:    dict | None   (live or most-recently-started)
          lastEndedSession:  dict | None   (most recently ended, any type)
          lastCompletedRace: dict | None   (most recently ended Race session)
          nextRace:          dict | None   (first future Race session)
          isLive:            bool
          activeTrackCode:   str           (3-letter code for the active event)
          generatedAt:       float
        }

All callers (routes, timing, tyres, track_map, predictions) should import
this instead of calling latest_race_session_backend / latest_any_session_backend
directly.  Results are cached for 60 s to keep OpenF1 load low.
"""
from __future__ import annotations

import time
import logging
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from .config import OPENF1, CURRENT_F1_YEAR
from .http_client import safe_http_json
from .cache import API_CACHE
from .track_codes import get_track_code_from_session, normalize_track_code
from .utils import parse_iso_datetime

logger = logging.getLogger("f1_app")

_CACHE_KEY = "race-context-v2"
_TTL = 60.0  # seconds


def _sort_sessions(sessions: list[dict]) -> list[dict]:
    """Sort sessions ascending by start time."""
    def _start(s: dict) -> datetime:
        dt = parse_iso_datetime(s.get("date_start"))
        return dt or datetime.min.replace(tzinfo=timezone.utc)
    return sorted(sessions, key=_start)


def _is_live(session: dict, now: datetime) -> bool:
    start = parse_iso_datetime(session.get("date_start"))
    end = parse_iso_datetime(session.get("date_end"))
    if not start or not end:
        return False
    return start <= now <= end


def get_race_context(force: bool = False) -> Dict[str, Any]:
    """Return the canonical race context, cached for 60 s."""
    if not force:
        cached = API_CACHE.get(_CACHE_KEY)
        if cached is not None:
            return cached

    now = datetime.now(timezone.utc)

    # 1. Fetch all sessions for this year
    sessions: list[dict] = (
        safe_http_json(f"{OPENF1}/sessions?year={CURRENT_F1_YEAR}", timeout=8.0, ttl=120.0) or []
    )

    if not sessions:
        result = _fallback_context(now)
        API_CACHE.set(_CACHE_KEY, result, ttl=_TTL)
        return result

    sorted_all = _sort_sessions(sessions)

    # 2. Current session (live right now, any type)
    current_session: Optional[dict] = None
    for s in sorted_all:
        if _is_live(s, now):
            current_session = s
            break  # take earliest live (usually only one)

    # 3. Last ended session (any type, most recent end before now)
    ended = [
        s for s in sorted_all
        if (parse_iso_datetime(s.get("date_end")) or datetime.max.replace(tzinfo=timezone.utc)) < now
    ]
    last_ended_session = ended[-1] if ended else None

    # 4. Last completed race
    race_sessions = [s for s in sorted_all if (s.get("session_type") or "").lower() == "race"
                     and (s.get("session_name") or "").lower() != "sprint"]
    past_races = [
        s for s in race_sessions
        if (parse_iso_datetime(s.get("date_end")) or datetime.max.replace(tzinfo=timezone.utc)) < now
    ]
    last_completed_race = past_races[-1] if past_races else None

    # 5. Next future race
    future_races = [
        s for s in race_sessions
        if (parse_iso_datetime(s.get("date_start")) or datetime.min.replace(tzinfo=timezone.utc)) > now
    ]
    next_race = future_races[0] if future_races else None

    # 6. Is anything live?
    is_live = current_session is not None

    # 7. Active track code — prefer live, then last ended, then next
    ref = current_session or last_ended_session or next_race or last_completed_race
    active_track = normalize_track_code(get_track_code_from_session(ref) if ref else "CAN")

    result: Dict[str, Any] = {
        "currentSession": current_session,
        "lastEndedSession": last_ended_session,
        "lastCompletedRace": last_completed_race,
        "nextRace": next_race,
        "isLive": is_live,
        "activeTrackCode": active_track,
        "generatedAt": time.time(),
    }
    API_CACHE.set(_CACHE_KEY, result, ttl=_TTL)
    return result


def _fallback_context(now: datetime) -> Dict[str, Any]:
    """Return a safe fallback when OpenF1 is unreachable."""
    return {
        "currentSession": None,
        "lastEndedSession": None,
        "lastCompletedRace": None,
        "nextRace": None,
        "isLive": False,
        "activeTrackCode": "CAN",   # correct next race as of 2026-05-08
        "generatedAt": time.time(),
        "error": "OpenF1 unavailable – using fallback",
    }
