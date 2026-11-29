from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from typing import Any

from .config import OPENF1, JOLPICA, CURRENT_F1_YEAR, TEAM_ORDER_DEFAULT, TEAM_COLORS
from .http_client import safe_http_json
from .race_context import get_race_context, EVENT_DATES_2026
from .track_codes import normalize_track_code
from .utils import canonical_team_name, parse_iso_datetime
from .constants import CIRCUIT_ID_MAP, DRIVER_TEAM_MAP

logger = logging.getLogger("f1_app")

# Reverse map: track code → jolpica circuit id (for verification, not strictly needed)
_CIRCUIT_TO_TRACK: dict[str, str] = {v: k for k, v in CIRCUIT_ID_MAP.items()}

# Sprint weekend track codes (2026 season)
_SPRINT_WEEKENDS: set[str] = {"CHN", "MIA", "CAN", "GBR", "NED", "SGP"}

# Ordered session slots per weekend type. Each entry is (label, session_type_key).
# session_type_key maps to how we fetch from Jolpica.
_STANDARD_SESSION_ORDER = [
    ("FP1", "fp"),
    ("FP2", "fp"),
    ("FP3", "fp"),
    ("Qualifying", "qualifying"),
    ("Race", "race"),
]
_SPRINT_SESSION_ORDER = [
    ("FP1", "fp"),
    ("Sprint Qualifying", "qualifying"),
    ("Sprint", "sprint"),
    ("Qualifying", "qualifying"),
    ("Race", "race"),
]

# Approximate session durations in hours (used to estimate session end times)
_SESSION_DURATION_H: dict[str, float] = {
    "FP1": 1.0, "FP2": 1.0, "FP3": 1.0,
    "Sprint Qualifying": 0.75, "Sprint": 0.5,
    "Qualifying": 1.0, "Race": 2.0,
}

# Within-weekend day offsets from Fri (for standard) or Thu (for sprint) in days
_STANDARD_OFFSETS: dict[str, float] = {
    "FP1": 0, "FP2": 0.5, "FP3": 1, "Qualifying": 1.5, "Race": 2,
}
_SPRINT_OFFSETS: dict[str, float] = {
    "FP1": 0, "Sprint Qualifying": 0.5, "Sprint": 1, "Qualifying": 1.5, "Race": 2,
}

# Within-weekend start times in hours (approximate UTC, varies per race)
_SESSION_START_HOUR: dict[str, int] = {
    "FP1": 12, "FP2": 16, "FP3": 12,
    "Sprint Qualifying": 12, "Sprint": 15,
    "Qualifying": 15, "Race": 14,
}


def _estimate_session_times(track_code: str, weekend_start: datetime) -> list[dict[str, Any]]:
    """Return a list of dicts with session label, approx start and end datetimes."""
    is_sprint = track_code in _SPRINT_WEEKENDS
    order = _SPRINT_SESSION_ORDER if is_sprint else _STANDARD_SESSION_ORDER
    offsets = _SPRINT_OFFSETS if is_sprint else _STANDARD_OFFSETS

    sessions = []
    for (label, stype_key) in order:
        day_offset = offsets.get(label, 0)
        # day_offset is fractional: 0=Fri, 0.5=Fri afternoon, 1=Sat, etc.
        day_int = int(day_offset)
        hour = _SESSION_START_HOUR.get(label, 14)
        from datetime import timedelta
        start = weekend_start + timedelta(days=day_int, hours=hour)
        end = start + timedelta(hours=_SESSION_DURATION_H.get(label, 1.5))
        sessions.append({
            "label": label,
            "stype_key": stype_key,
            "start": start,
            "end": end,
        })
    return sessions


def _find_last_ended_session_info(now: datetime) -> dict[str, Any] | None:
    """
    Determine the last ended session from the 2026 calendar using EVENT_DATES_2026.
    Returns a dict with: track_code, session_label, stype_key, meetingName, weekend_start.
    """
    last: dict[str, Any] | None = None
    last_end: datetime | None = None

    for code, (start_raw, end_raw) in EVENT_DATES_2026.items():
        weekend_start = parse_iso_datetime(start_raw)
        weekend_end = parse_iso_datetime(end_raw)
        if not weekend_start or not weekend_end:
            continue
        if weekend_end > now:
            continue  # weekend not fully over yet — check individual sessions

        # For weekends fully in the past, the last session is the Race
        sessions = _estimate_session_times(code, weekend_start)
        for sess in reversed(sessions):
            if sess["end"] <= now:
                if last_end is None or sess["end"] > last_end:
                    last_end = sess["end"]
                    last = {
                        "trackCode": code,
                        "sessionLabel": sess["label"],
                        "stypeKey": sess["stype_key"],
                        "sessionStart": sess["start"],
                        "sessionEnd": sess["end"],
                        "weekendStart": weekend_start,
                    }
                break  # found the last session for this weekend, no need to go earlier

    # Also check the current/upcoming weekend: some sessions may have ended
    for code, (start_raw, end_raw) in EVENT_DATES_2026.items():
        weekend_start = parse_iso_datetime(start_raw)
        weekend_end = parse_iso_datetime(end_raw)
        if not weekend_start or not weekend_end:
            continue
        # Only look at weekends where start is in the past but end is in the future (or just ended)
        if weekend_start > now:
            continue
        if weekend_end <= now:
            continue  # fully finished, already handled above

        sessions = _estimate_session_times(code, weekend_start)
        for sess in reversed(sessions):
            if sess["end"] <= now:
                if last_end is None or sess["end"] > last_end:
                    last_end = sess["end"]
                    last = {
                        "trackCode": code,
                        "sessionLabel": sess["label"],
                        "stypeKey": sess["stype_key"],
                        "sessionStart": sess["start"],
                        "sessionEnd": sess["end"],
                        "weekendStart": weekend_start,
                    }
                break

    return last


def _jolpica_race_round(track_code: str) -> int | None:
    """Return the Jolpica round number for a given track code (1-indexed)."""
    codes_in_order = [
        "AUS", "CHN", "JPN", "MIA", "CAN", "MON", "BCN", "AUT",
        "GBR", "BEL", "HUN", "NED", "ITA", "MAD", "AZE", "SGP",
        "USA", "MEX", "BRA", "LVS", "QAT", "ABU",
    ]
    # Remove cancelled races (BAH and SAU are cancelled in 2026)
    try:
        idx = codes_in_order.index(track_code)
        return idx + 1
    except ValueError:
        return None


def _team_color(team_name: str) -> str:
    for k, v in TEAM_COLORS.items():
        if k.lower() in (team_name or "").lower():
            return v
    return "#888888"


def _driver_team_from_id(driver_id: str) -> str:
    """Best-effort team lookup from Jolpica driver id."""
    key = (driver_id or "").lower().replace(" ", "_")
    # Try direct
    for did, team in DRIVER_TEAM_MAP.items():
        if did in key or key in did:
            return team
    return ""


def _build_jolpica_race_rows(track_code: str, round_num: int) -> list[dict[str, Any]]:
    """Fetch race results from Jolpica and return normalised rows."""
    url = f"{JOLPICA}/{CURRENT_F1_YEAR}/{round_num}/results.json"
    data = safe_http_json(url, timeout=8.0, ttl=300.0)
    races = (((data or {}).get("MRData") or {}).get("RaceTable") or {}).get("Races") or []
    if not races:
        return []
    results = (races[0] or {}).get("Results") or []
    rows = []
    for r in results:
        driver = r.get("Driver") or {}
        constructor = r.get("Constructor") or {}
        team = constructor.get("name") or ""
        pos_str = r.get("position") or r.get("positionText") or "—"
        try:
            pos = int(pos_str)
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            pos = 999
        given = (driver.get("givenName") or "").strip()
        family = (driver.get("familyName") or "").strip()
        name = f"{given} {family}".strip() or f"Driver {r.get('number', '?')}"
        abbr = (driver.get("code") or family[:3] or "???").upper()
        status = r.get("status") or "—"
        laps = r.get("laps") or "—"
        time_val = (r.get("Time") or {}).get("time") or ""
        if not time_val:
            time_val = r.get("positionText") or status
        rows.append({
            "position": pos,
            "driverNumber": r.get("number") or "?",
            "name": name,
            "abbr": abbr,
            "team": team,
            "teamColor": _team_color(team),
            "status": status,
            "laps": laps,
            "time": time_val,
        })
    rows.sort(key=lambda x: x.get("position") or 999)
    return rows


def _build_jolpica_sprint_rows(track_code: str, round_num: int) -> list[dict[str, Any]]:
    """Fetch sprint results from Jolpica and return normalised rows."""
    url = f"{JOLPICA}/{CURRENT_F1_YEAR}/{round_num}/sprint.json"
    data = safe_http_json(url, timeout=8.0, ttl=300.0)
    races = (((data or {}).get("MRData") or {}).get("RaceTable") or {}).get("Races") or []
    if not races:
        return []
    results = (races[0] or {}).get("SprintResults") or []
    rows = []
    for r in results:
        driver = r.get("Driver") or {}
        constructor = r.get("Constructor") or {}
        team = constructor.get("name") or ""
        pos_str = r.get("position") or r.get("positionText") or "—"
        try:
            pos = int(pos_str)
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            pos = 999
        given = (driver.get("givenName") or "").strip()
        family = (driver.get("familyName") or "").strip()
        name = f"{given} {family}".strip() or f"Driver {r.get('number', '?')}"
        abbr = (driver.get("code") or family[:3] or "???").upper()
        status = r.get("status") or "—"
        laps = r.get("laps") or "—"
        time_val = (r.get("Time") or {}).get("time") or ""
        if not time_val:
            time_val = r.get("positionText") or status
        rows.append({
            "position": pos,
            "driverNumber": r.get("number") or "?",
            "name": name,
            "abbr": abbr,
            "team": team,
            "teamColor": _team_color(team),
            "status": status,
            "laps": laps,
            "time": time_val,
        })
    rows.sort(key=lambda x: x.get("position") or 999)
    return rows


def _build_jolpica_qualifying_rows(track_code: str, round_num: int) -> list[dict[str, Any]]:
    """Fetch qualifying results from Jolpica and return normalised rows."""
    url = f"{JOLPICA}/{CURRENT_F1_YEAR}/{round_num}/qualifying.json"
    data = safe_http_json(url, timeout=8.0, ttl=300.0)
    races = (((data or {}).get("MRData") or {}).get("RaceTable") or {}).get("Races") or []
    if not races:
        return []
    results = (races[0] or {}).get("QualifyingResults") or []
    rows = []
    for r in results:
        driver = r.get("Driver") or {}
        constructor = r.get("Constructor") or {}
        team = constructor.get("name") or ""
        pos_str = r.get("position") or "—"
        try:
            pos = int(pos_str)
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            pos = 999
        given = (driver.get("givenName") or "").strip()
        family = (driver.get("familyName") or "").strip()
        name = f"{given} {family}".strip() or "Unknown"
        abbr = (driver.get("code") or family[:3] or "???").upper()
        # Best qualifying time: prefer Q3, then Q2, then Q1
        best_time = r.get("Q3") or r.get("Q2") or r.get("Q1") or "—"
        rows.append({
            "position": pos,
            "driverNumber": r.get("number") or "?",
            "name": name,
            "abbr": abbr,
            "team": team,
            "teamColor": _team_color(team),
            "status": "Classified",
            "laps": "—",
            "time": best_time,
        })
    rows.sort(key=lambda x: x.get("position") or 999)
    return rows


# ─── OpenF1 helpers (kept for when the proxy is up) ──────────────────────────

def _driver_map(session_key: Any) -> dict[Any, dict[str, Any]]:
    drivers = safe_http_json(f"{OPENF1}/drivers?session_key={session_key}", timeout=6.0, ttl=300.0) or []
    out: dict[Any, dict[str, Any]] = {}
    for d in drivers if isinstance(drivers, list) else []:
        dn = d.get("driver_number")
        if dn is None:
            continue
        team = canonical_team_name(str(d.get("team_name") or ""), TEAM_ORDER_DEFAULT)
        out[dn] = {
            "driverNumber": dn,
            "name": d.get("full_name") or d.get("broadcast_name") or d.get("name_acronym") or f"Driver {dn}",
            "abbr": d.get("name_acronym") or str(dn),
            "team": team or d.get("team_name") or "Unknown",
            "teamColor": ("#" + str(d.get("team_colour")).lstrip("#")) if d.get("team_colour") else "#888888",
        }
    return out


def _fmt_gap(row: dict[str, Any]) -> str:
    for key in ("gap_to_leader", "gap", "time", "duration", "result"):
        v = row.get(key)
        if v not in (None, ""):
            return str(v)
    return "—"


def _position_value(row: dict[str, Any]) -> int:
    for key in ("position", "position_order", "classified_position"):
        try:
            return int(float(row.get(key)))
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            pass
    return 999


def _empty_official_payload(sess: dict[str, Any] | None, message: str) -> dict[str, Any]:
    sess = sess or {}
    return {
        "ok": True,
        "hasResults": False,
        "official": True,
        "officialOnly": True,
        "sourceMode": "openf1_session_result",
        "sourceLabel": "OFFICIAL OPENF1 SESSION_RESULT ONLY",
        "message": message,
        "confidencePct": 0,
        "sessionKey": sess.get("sessionKey"),
        "meetingName": sess.get("meetingName") or "Race Weekend",
        "sessionName": sess.get("sessionName") or "Session",
        "trackCode": normalize_track_code(sess.get("trackCode") or ""),
        "dateStart": sess.get("dateStart"),
        "dateEnd": sess.get("dateEnd"),
        "generatedAt": time.time(),
        "rows": [],
    }


def build_last_ended_session_result_backend() -> dict[str, Any]:
    """Return results for the last ended session.

    Priority:
    1. Official OpenF1 session_result rows (when proxy is up)
    2. Jolpica/Ergast fallback for Race, Sprint, Qualifying
    3. Empty state for FP sessions (no Jolpica data for practice)
    """
    now = datetime.now(timezone.utc)
    ctx = get_race_context()
    sess = ctx.get("lastEndedSession") or ctx.get("latestRaceSession")

    # ── Path 1: OpenF1 proxy is live ──────────────────────────────────────────
    if sess and sess.get("sessionKey") and not str(sess.get("sessionKey", "")).startswith("LOCAL-") and not sess.get("synthetic"):
        sk = sess.get("sessionKey")
        drivers = _driver_map(sk)
        rows_raw = safe_http_json(f"{OPENF1}/session_result?session_key={sk}", timeout=8.0, ttl=120.0) or []
        if not isinstance(rows_raw, list):
            rows_raw = []

        rows = []
        for r in rows_raw:
            dn = r.get("driver_number")
            info = drivers.get(dn, {})
            rows.append({
                "position": _position_value(r),
                "driverNumber": dn,
                "name": info.get("name") or r.get("full_name") or r.get("broadcast_name") or r.get("name") or f"Driver {dn}",
                "abbr": info.get("abbr") or str(dn or ""),
                "team": info.get("team") or r.get("team_name") or "Unknown",
                "teamColor": info.get("teamColor") or "#888888",
                "status": r.get("classified") or r.get("status") or r.get("status_name") or "—",
                "laps": r.get("number_of_laps") or r.get("laps") or "—",
                "time": _fmt_gap(r),
            })
        rows.sort(key=lambda x: x.get("position") or 999)

        if rows:
            return {
                "ok": True,
                "hasResults": True,
                "official": True,
                "officialOnly": True,
                "sourceMode": "openf1_session_result",
                "sourceLabel": "OFFICIAL OPENF1 SESSION_RESULT",
                "message": None,
                "confidencePct": 94,
                "sessionKey": sk,
                "meetingName": sess.get("meetingName") or "Race Weekend",
                "sessionName": sess.get("sessionName") or "Session",
                "trackCode": normalize_track_code(sess.get("trackCode")),
                "dateStart": sess.get("dateStart"),
                "dateEnd": sess.get("dateEnd"),
                "generatedAt": time.time(),
                "rows": rows,
            }

    # ── Path 2: Jolpica fallback ──────────────────────────────────────────────
    sess_info = _find_last_ended_session_info(now)

    if not sess_info:
        return _empty_official_payload(
            None,
            "No completed sessions found in the 2026 calendar yet.",
        )

    track_code = sess_info["trackCode"]
    session_label = sess_info["sessionLabel"]
    stype_key = sess_info["stypeKey"]
    round_num = _jolpica_race_round(track_code)

    # Look up the meeting name from the race context schedule
    meeting_name = f"{track_code} Grand Prix"
    for race in (ctx.get("schedule") or []):
        if normalize_track_code(race.get("n")) == track_code:
            meeting_name = race.get("f") or meeting_name
            break

    # FP sessions: Jolpica has no practice timing data — show informative state
    if stype_key == "fp":
        return {
            "ok": True,
            "hasResults": False,
            "official": True,
            "officialOnly": False,
            "sourceMode": "calendar_estimate",
            "sourceLabel": "CALENDAR ESTIMATE",
            "message": (
                f"The last ended session is estimated to be {session_label} at {track_code}. "
                "Free practice timing data is not available via the public API."
            ),
            "confidencePct": 0,
            "sessionKey": None,
            "meetingName": meeting_name,
            "sessionName": session_label,
            "trackCode": track_code,
            "dateStart": sess_info["sessionStart"].isoformat(),
            "dateEnd": sess_info["sessionEnd"].isoformat(),
            "generatedAt": time.time(),
            "rows": [],
        }

    if round_num is None:
        return _empty_official_payload(
            None,
            f"Could not determine round number for {track_code}.",
        )

    # Fetch results based on session type
    rows: list[dict[str, Any]] = []
    source_label = "JOLPICA / ERGAST"

    if stype_key == "race":
        rows = _build_jolpica_race_rows(track_code, round_num)
    elif stype_key == "sprint":
        rows = _build_jolpica_sprint_rows(track_code, round_num)
        if not rows:
            # Jolpica may not have sprint data yet; fall back to race
            rows = _build_jolpica_race_rows(track_code, round_num)
            if rows:
                session_label = "Race (sprint data unavailable)"
    elif stype_key == "qualifying":
        rows = _build_jolpica_qualifying_rows(track_code, round_num)
        if not rows and session_label == "Sprint Qualifying":
            # No sprint qualifying data; try regular qualifying
            rows = _build_jolpica_qualifying_rows(track_code, round_num)

    if not rows:
        return {
            "ok": True,
            "hasResults": False,
            "official": True,
            "officialOnly": False,
            "sourceMode": "jolpica_pending",
            "sourceLabel": source_label,
            "message": (
                f"{session_label} at {meeting_name} has ended but results are not yet "
                "published on Jolpica/Ergast. Check back in a few minutes."
            ),
            "confidencePct": 0,
            "sessionKey": None,
            "meetingName": meeting_name,
            "sessionName": session_label,
            "trackCode": track_code,
            "dateStart": sess_info["sessionStart"].isoformat(),
            "dateEnd": sess_info["sessionEnd"].isoformat(),
            "generatedAt": time.time(),
            "rows": [],
        }

    return {
        "ok": True,
        "hasResults": True,
        "official": True,
        "officialOnly": False,
        "sourceMode": "jolpica",
        "sourceLabel": source_label,
        "message": None,
        "confidencePct": 90,
        "sessionKey": None,
        "meetingName": meeting_name,
        "sessionName": session_label,
        "trackCode": track_code,
        "dateStart": sess_info["sessionStart"].isoformat(),
        "dateEnd": sess_info["sessionEnd"].isoformat(),
        "generatedAt": time.time(),
        "rows": rows,
    }
