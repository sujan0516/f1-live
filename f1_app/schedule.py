"""Real session start/end times for the current season.

Sources, in order:
  1. OpenF1 (local proxy, then the public API) — exact start and end times.
  2. Jolpica/Ergast season schedule — exact start times for FP1-3, sprint
     qualifying, sprint, qualifying and race; end times are estimated from
     typical session lengths.
  3. A copy of the last good schedule saved in data/schedule_cache.json, so a
     restart on race day still knows the timetable if both APIs are down.

Everything is returned in OpenF1's row shape (session_name, date_start, ...)
so existing code that already understands OpenF1 sessions keeps working.
"""
from __future__ import annotations

import json
import logging
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .config import CURRENT_F1_YEAR, DATA_DIR, JOLPICA, OPENF1, OPENF1_PUBLIC
from .http_client import safe_http_json
from .utils import parse_iso_datetime

logger = logging.getLogger("f1_app")

CACHE_PATH = Path(DATA_DIR) / "schedule_cache.json"
_MEM: dict[str, Any] = {"ts": 0.0, "year": None, "rows": [], "source": None}
_MEM_TTL = 300.0
_LOCK = threading.Lock()

# Typical session lengths, used only when the source gives a start time but no end.
SESSION_LENGTH = {
    "Practice 1": timedelta(minutes=60),
    "Practice 2": timedelta(minutes=60),
    "Practice 3": timedelta(minutes=60),
    "Sprint Qualifying": timedelta(minutes=45),
    "Sprint": timedelta(minutes=60),
    "Qualifying": timedelta(minutes=60),
    "Race": timedelta(hours=2, minutes=15),
}

_JOLPICA_KEYS = [
    ("FirstPractice", "Practice 1", "Practice"),
    ("SecondPractice", "Practice 2", "Practice"),
    ("ThirdPractice", "Practice 3", "Practice"),
    ("SprintQualifying", "Sprint Qualifying", "Qualifying"),
    ("SprintShootout", "Sprint Qualifying", "Qualifying"),
    ("Sprint", "Sprint", "Race"),
    ("Qualifying", "Qualifying", "Qualifying"),
]


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _jolpica_dt(block: dict[str, Any] | None) -> datetime | None:
    if not block or not block.get("date"):
        return None
    t = str(block.get("time") or "00:00:00Z")
    if not t.endswith("Z") and "+" not in t:
        t += "Z"
    return parse_iso_datetime(f"{block['date']}T{t}")


def sessions_from_jolpica(payload: Any) -> list[dict[str, Any]]:
    """Convert a Jolpica season schedule into OpenF1-shaped session rows."""
    races = (((payload or {}).get("MRData") or {}).get("RaceTable") or {}).get("Races") or []
    rows: list[dict[str, Any]] = []
    for race in races:
        circuit = race.get("Circuit") or {}
        loc = circuit.get("Location") or {}
        meeting = {
            "meeting_key": f"jolpica-{race.get('season')}-{race.get('round')}",
            "meeting_name": race.get("raceName"),
            "location": loc.get("locality"),
            "country_name": loc.get("country"),
            "circuit_short_name": circuit.get("circuitName"),
            "year": int(race.get("season") or CURRENT_F1_YEAR),
            "round": int(race.get("round") or 0),
        }
        blocks = [(race.get(key), name, stype) for key, name, stype in _JOLPICA_KEYS]
        blocks.append(({"date": race.get("date"), "time": race.get("time")}, "Race", "Race"))
        for block, name, stype in blocks:
            start = _jolpica_dt(block)
            if not start:
                continue
            end = start + SESSION_LENGTH.get(name, timedelta(hours=1))
            rows.append({
                **meeting,
                "session_key": f"{meeting['meeting_key']}-{name.lower().replace(' ', '-')}",
                "session_name": name,
                "session_type": stype,
                "date_start": _iso(start),
                "date_end": _iso(end),
                "end_estimated": True,
                "source": "jolpica",
            })
    rows.sort(key=lambda r: r["date_start"])
    return rows


def _valid_openf1(rows: Any) -> bool:
    return isinstance(rows, list) and any(isinstance(r, dict) and r.get("date_start") for r in rows)


def _load_disk(year: int) -> list[dict[str, Any]]:
    try:
        data = json.loads(CACHE_PATH.read_text())
        if int(data.get("year") or 0) == year and isinstance(data.get("rows"), list):
            return data["rows"]
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        pass
    return []


def _save_disk(year: int, rows: list[dict[str, Any]], source: str) -> None:
    try:
        tmp = CACHE_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps({"year": year, "source": source, "savedAt": time.time(), "rows": rows}))
        tmp.replace(CACHE_PATH)
    except Exception as exc:  # read-only filesystem on some hosts
        logger.debug("Could not write schedule cache: %s", exc)


def fetch_season_sessions(year: int | None = None, force: bool = False) -> tuple[list[dict[str, Any]], str]:
    """Return (sessions, source) for the season. Never raises."""
    year = int(year or CURRENT_F1_YEAR)
    now = time.time()
    with _LOCK:
        if not force and _MEM["year"] == year and _MEM["rows"] and now - _MEM["ts"] < _MEM_TTL:
            return _MEM["rows"], _MEM["source"]

    rows: list[dict[str, Any]] = []
    source = "none"
    sources = [(OPENF1_PUBLIC, "openf1")] if OPENF1 == OPENF1_PUBLIC else [(OPENF1, "openf1-local"), (OPENF1_PUBLIC, "openf1")]
    for base, label in sources:
        data = safe_http_json(f"{base}/sessions?year={year}", timeout=4.0, ttl=300.0)
        if _valid_openf1(data):
            rows, source = data, label
            break
    if not rows:
        data = safe_http_json(f"{JOLPICA}/{year}.json?limit=100", timeout=6.0, ttl=3600.0)
        rows = sessions_from_jolpica(data)
        if rows:
            source = "jolpica"
    if rows:
        _save_disk(year, rows, source)
    else:
        rows = _load_disk(year)
        source = "disk-cache" if rows else "none"
        if not rows:
            logger.warning("No session timetable available for %s from any source", year)

    with _LOCK:
        _MEM.update({"ts": now, "year": year, "rows": rows, "source": source})
    return rows, source


def session_window(row: dict[str, Any]) -> tuple[datetime | None, datetime | None]:
    return parse_iso_datetime(row.get("date_start")), parse_iso_datetime(row.get("date_end"))


def current_session(rows: list[dict[str, Any]], now: datetime | None = None,
                    pre_buffer: timedelta = timedelta(0), post_buffer: timedelta = timedelta(0)) -> dict[str, Any] | None:
    """The session running at `now` (optionally widened by buffers)."""
    now = now or datetime.now(timezone.utc)
    live = []
    for r in rows:
        start, end = session_window(r)
        if start and end and start - pre_buffer <= now <= end + post_buffer:
            live.append((start, r))
    if not live:
        return None
    live.sort(key=lambda x: x[0])
    return live[-1][1]


def next_session(rows: list[dict[str, Any]], now: datetime | None = None) -> dict[str, Any] | None:
    now = now or datetime.now(timezone.utc)
    upcoming = [(s, r) for r in rows for s, _ in [session_window(r)] if s and s > now]
    upcoming.sort(key=lambda x: x[0])
    return upcoming[0][1] if upcoming else None
