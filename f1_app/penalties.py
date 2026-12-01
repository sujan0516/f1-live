"""Superlicence penalty points with automatic 12-month expiry.

No public feed publishes penalty points, so entries are written by hand:

  * the original entries in bootstrap_data.json → DRIVER_DB[name].penaltyDetail,
    keyed like "Dutch GP 2025 — collision w/ Leclerc": 2
  * new entries in data/penalty_points.json (see README), e.g.
      {"Kimi Antonelli": [{"event": "Qatar GP 2026", "points": 2,
                           "reason": "collision w/ Russell", "date": "2026-11-29"}]}

Points stay on the licence for 12 months from the day they were given — they
do not reset between seasons. Each entry's date is taken from "date" if given,
otherwise worked out from the event name and year using that season's calendar
(sprint entries use the sprint date). Expired entries are hidden and the
active total is recalculated on every page load, so nothing shown goes stale.
"""
from __future__ import annotations

import json
import logging
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .config import DATA_DIR, JOLPICA
from .http_client import safe_http_json

logger = logging.getLogger("f1_app")

MANUAL_FILE = Path(DATA_DIR) / "penalty_points.json"
BAN_THRESHOLD = 12
_YEAR = re.compile(r"\b(19|20)\d{2}\b")


def _fold(s: str) -> str:
    import unicodedata
    s = unicodedata.normalize("NFKD", str(s or ""))
    return "".join(ch for ch in s if not unicodedata.combining(ch)).lower()


def _season_races(year: int) -> list[dict[str, Any]]:
    data = safe_http_json(f"{JOLPICA}/{year}.json?limit=100", timeout=8.0, ttl=86400.0)
    return ((((data or {}).get("MRData") or {}).get("RaceTable") or {}).get("Races")) or []


def _race_keys(race: dict[str, Any]) -> list[str]:
    """Words an entry might use for this race: 'dutch', 'zandvoort', 'netherlands', 'abu dhabi'…"""
    circuit = race.get("Circuit") or {}
    loc = circuit.get("Location") or {}
    name = _fold(race.get("raceName") or "").replace(" grand prix", "").strip()
    keys = {name, name.split(" ")[0], _fold(loc.get("locality")), _fold(loc.get("country"))}
    extra = {"usa": ["us gp", "united states", "austin"], "uk": ["british", "silverstone"],
             "uae": ["abu dhabi"], "brazil": ["brazilian", "sao paulo", "interlagos"]}
    keys.update(extra.get(_fold(loc.get("country")), []))
    return sorted((k for k in keys if k and len(k) > 2), key=len, reverse=True)


def resolve_date(event: str, year: int, races: list[dict[str, Any]] | None = None) -> date | None:
    """Race (or sprint) date for an event label like 'Brazilian GP 2025 sprint'."""
    races = races if races is not None else _season_races(year)
    text = _fold(event)
    best, best_len = None, 0
    for race in races:
        for key in _race_keys(race):
            if key in text and len(key) > best_len:
                best, best_len = race, len(key)
                break
    if not best:
        return None
    block = best.get("Sprint") if "sprint" in text and best.get("Sprint") else best
    try:
        return date.fromisoformat(str(block.get("date")))
    except (TypeError, ValueError):
        return None


def _entries_for(name: str, d: dict[str, Any], manual: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for label, pts in (d.get("penaltyDetail") or {}).items():
        if not isinstance(pts, (int, float)) or label.strip().lower() == "note":
            continue
        event, _, reason = label.partition("—")
        out.append({"event": event.strip(), "reason": reason.strip(), "points": int(pts)})
    for e in manual.get(name) or []:
        if isinstance(e, dict) and e.get("points"):
            out.append({"event": str(e.get("event") or ""), "reason": str(e.get("reason") or ""),
                        "points": int(e["points"]), "date": e.get("date")})
    return out


def load_manual() -> dict[str, Any]:
    try:
        data = json.loads(MANUAL_FILE.read_text())
        return {k: v for k, v in data.items() if not k.startswith("_")}
    except FileNotFoundError:
        return {}
    except Exception:
        logger.warning("Could not read %s", MANUAL_FILE, exc_info=True)
        return {}


def active_points(name: str, d: dict[str, Any], manual: dict[str, Any] | None = None,
                  today: date | None = None) -> dict[str, Any]:
    """Active entries (not yet 12 months old), their total and how many expired."""
    today = today or datetime.now(timezone.utc).date()
    manual = manual if manual is not None else load_manual()
    calendars: dict[int, list[dict[str, Any]]] = {}
    active, expired = [], 0
    for e in _entries_for(name, d, manual):
        given = None
        if e.get("date"):
            try:
                given = date.fromisoformat(str(e["date"]))
            except ValueError:
                given = None
        m = _YEAR.search(e["event"])
        year = int(m.group(0)) if m else None
        if given is None and year:
            if year not in calendars:
                calendars[year] = _season_races(year)
            given = resolve_date(e["event"], year, calendars[year])
        if given is not None:
            expires = given + timedelta(days=365)
            if expires <= today:
                expired += 1
                continue
            active.append({**e, "date": given.isoformat(), "expires": expires.isoformat()})
        elif year is not None and year < today.year - 1:
            expired += 1  # undatable but certainly older than 12 months
        else:
            active.append({**e, "date": None, "expires": None})  # shown, flagged as unconfirmed
    active.sort(key=lambda e: e.get("expires") or "9999")
    total = sum(e["points"] for e in active)
    return {"active": active, "total": total, "expired": expired,
            "toBan": max(0, BAN_THRESHOLD - total), "asOf": today.isoformat()}


def apply_to_drivers(db: dict[str, Any], today: date | None = None) -> None:
    manual = load_manual()
    for name, d in db.items():
        if not isinstance(d, dict):
            continue
        res = active_points(name, d, manual, today)
        d["penaltyActive"] = res["active"]
        d["penaltyPts"] = res["total"]
        d["penaltyExpired"] = res["expired"]
        d["penaltyAsOf"] = res["asOf"]
