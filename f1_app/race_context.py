from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from .config import DATA_DIR, CURRENT_F1_YEAR
from .schedule import fetch_season_sessions, next_session
from .track_codes import normalize_track_code, get_track_code_from_session
from .utils import parse_iso_datetime
import logging
logger = logging.getLogger("f1_app")

# Static fallback dates are used only when the live session API has no useful data.
# They prevent the UI from getting stuck on bootstrap_data.json after a race weekend ends.
EVENT_DATES_2026: Dict[str, tuple[str, str]] = {
    "AUS": ("2026-03-06T00:00:00Z", "2026-03-08T23:59:59Z"),
    "CHN": ("2026-03-13T00:00:00Z", "2026-03-15T23:59:59Z"),
    "JPN": ("2026-03-27T00:00:00Z", "2026-03-29T23:59:59Z"),
    "MIA": ("2026-05-01T00:00:00Z", "2026-05-03T23:59:59Z"),
    "CAN": ("2026-05-22T00:00:00Z", "2026-05-24T23:59:59Z"),
    "MON": ("2026-06-05T00:00:00Z", "2026-06-07T23:59:59Z"),
    "BCN": ("2026-06-12T00:00:00Z", "2026-06-14T23:59:59Z"),
    "AUT": ("2026-06-26T00:00:00Z", "2026-06-28T23:59:59Z"),
    "GBR": ("2026-07-03T00:00:00Z", "2026-07-05T23:59:59Z"),
    "BEL": ("2026-07-17T00:00:00Z", "2026-07-19T23:59:59Z"),
    "HUN": ("2026-07-24T00:00:00Z", "2026-07-26T23:59:59Z"),
    "NED": ("2026-08-21T00:00:00Z", "2026-08-23T23:59:59Z"),
    "ITA": ("2026-09-04T00:00:00Z", "2026-09-06T23:59:59Z"),
    "MAD": ("2026-09-11T00:00:00Z", "2026-09-13T23:59:59Z"),
    "AZE": ("2026-09-24T00:00:00Z", "2026-09-26T23:59:59Z"),
    "SGP": ("2026-10-09T00:00:00Z", "2026-10-11T23:59:59Z"),
    "USA": ("2026-10-23T00:00:00Z", "2026-10-25T23:59:59Z"),
    "MEX": ("2026-10-30T00:00:00Z", "2026-11-01T23:59:59Z"),
    "BRA": ("2026-11-06T00:00:00Z", "2026-11-08T23:59:59Z"),
    "LVS": ("2026-11-19T00:00:00Z", "2026-11-21T23:59:59Z"),
    "QAT": ("2026-11-27T00:00:00Z", "2026-11-29T23:59:59Z"),
    "ABU": ("2026-12-04T00:00:00Z", "2026-12-06T23:59:59Z"),
}


def _load_bootstrap() -> dict[str, Any]:
    try:
        return json.loads((Path(DATA_DIR) / "bootstrap_data.json").read_text())
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        return {}


def _feed_active() -> bool:
    try:
        from .livef1_provider import status as live_status
        return bool(live_status().get("fresh"))
    except Exception:
        return False


def _live_schedule(static_schedule: list[dict[str, Any]], cid_map: dict[str, str]) -> list[dict[str, Any]]:
    """Real calendar from Jolpica (adds rounds the static file lacks, e.g. Malaysia 2026)."""
    try:
        from .season_data import calendar, load_season, merge_with_static_schedule
        live = calendar(load_season(), cid_map)
        return merge_with_static_schedule(live, static_schedule) if live else static_schedule
    except Exception:
        logger.debug("Live calendar unavailable", exc_info=True)
        return static_schedule


def _session_payload(sess: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not sess:
        return None
    return {
        "sessionKey": sess.get("session_key"),
        "meetingKey": sess.get("meeting_key"),
        "trackCode": get_track_code_from_session(sess),
        "sessionName": sess.get("session_name") or sess.get("session_type"),
        "meetingName": sess.get("meeting_name") or sess.get("meeting_official_name"),
        "dateStart": sess.get("date_start"),
        "dateEnd": sess.get("date_end"),
        "source": sess.get("source") or "openf1",
        "endEstimated": bool(sess.get("end_estimated")),
        "synthetic": False,
    }


def _local_session_payload(race: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """Return a local session marker when OpenF1 has no real 2026 session rows.

    The app's 2026 season data is a project dataset. OpenF1 will not always have
    a matching real session_key, so the Last Ended panel needs an honest local
    fallback instead of pretending a live OpenF1 session exists.
    """
    if not race:
        return None
    code = normalize_track_code(race.get("n") or race.get("code"))
    start_raw, end_raw = EVENT_DATES_2026.get(code, (None, None))
    return {
        "sessionKey": f"LOCAL-{code}-RACE",
        "meetingKey": None,
        "trackCode": code,
        "sessionName": "Race",
        "meetingName": race.get("f") or race.get("name") or f"{code} GP",
        "dateStart": start_raw,
        "dateEnd": end_raw,
        "source": "local_2026_schedule",
        "synthetic": True,
    }


def _fetch_sessions() -> list[dict[str, Any]]:
    rows, _ = fetch_season_sessions(CURRENT_F1_YEAR)
    return rows


def get_race_context() -> dict[str, Any]:
    boot = _load_bootstrap()
    schedule = [dict(r) for r in _live_schedule(boot.get("RACE_SCHEDULE") or [], boot.get("CIRCUIT_ID_MAP") or {})]
    live_done = {normalize_track_code(r.get("n")) for r in schedule if r.get("done") and r.get("round")}
    now = datetime.now(timezone.utc)

    sessions = _fetch_sessions()
    current_session = None
    last_ended_session = None
    latest_race_session = None

    for sess in sessions:
        start = parse_iso_datetime(sess.get("date_start"))
        end = parse_iso_datetime(sess.get("date_end"))
        if start and end and start <= now <= end:
            if current_session is None or (start, end) > (
                parse_iso_datetime(current_session.get("date_start")) or datetime.min.replace(tzinfo=timezone.utc),
                parse_iso_datetime(current_session.get("date_end")) or datetime.min.replace(tzinfo=timezone.utc),
            ):
                current_session = sess
        if end and end < now:
            if last_ended_session is None or end > (parse_iso_datetime(last_ended_session.get("date_end")) or datetime.min.replace(tzinfo=timezone.utc)):
                last_ended_session = sess
        if str(sess.get("session_type") or sess.get("session_name") or "").lower() == "race":
            start = parse_iso_datetime(sess.get("date_start"))
            if start and start <= now:
                if latest_race_session is None or start > (parse_iso_datetime(latest_race_session.get("date_start")) or datetime.min.replace(tzinfo=timezone.utc)):
                    latest_race_session = sess

    completed_codes = set()
    current_code = get_track_code_from_session(current_session) if current_session else None

    # Prefer actual completed race sessions where available.
    for sess in sessions:
        name = str(sess.get("session_type") or sess.get("session_name") or "").lower()
        end = parse_iso_datetime(sess.get("date_end"))
        if "race" in name and end and end < now:
            completed_codes.add(get_track_code_from_session(sess))

    # Fallback static rollover, only for weekends we have no real race time for.
    # This keeps the app moving even when every schedule source is down.
    codes_with_real_race = {
        get_track_code_from_session(s) for s in sessions
        if "race" == str(s.get("session_name") or "").lower()
    }
    for code, (_, end_raw) in EVENT_DATES_2026.items():
        if code in codes_with_real_race:
            continue
        end = parse_iso_datetime(end_raw)
        if end and end < now:
            completed_codes.add(code)

    sessions_by_code: dict[str, list[dict[str, Any]]] = {}
    for s in sessions:
        sessions_by_code.setdefault(get_track_code_from_session(s), []).append({
            "name": s.get("session_name"),
            "dateStart": s.get("date_start"),
            "dateEnd": s.get("date_end"),
        })

    # Rounds with published results are done even if they aren't in the static dates.
    completed_codes |= live_done

    # Keep cancelled races cancelled, never counted done.
    cancelled = {normalize_track_code(r.get("n")) for r in schedule if r.get("canc")}
    completed_codes -= cancelled

    next_race = None
    active_race = None
    last_completed = None
    enriched_schedule = []
    for race in schedule:
        code = normalize_track_code(race.get("n"))
        item = dict(race)
        start_raw, end_raw = EVENT_DATES_2026.get(code, (None, None))
        real = sorted(sessions_by_code.get(code) or [], key=lambda s: s.get("dateStart") or "")
        if real:
            item["sessions"] = real
            start_raw = real[0].get("dateStart") or start_raw
            end_raw = real[-1].get("dateEnd") or end_raw
        item["dateStart"] = start_raw
        item["dateEnd"] = end_raw
        item.pop("next", None)
        if item.get("canc"):
            pass
        elif code == current_code:
            active_race = item
            item["active"] = True
        elif code in completed_codes:
            item["done"] = True
            last_completed = item
        else:
            item.pop("done", None)
            if next_race is None:
                item["next"] = True
                next_race = item
        enriched_schedule.append(item)

    if active_race and next_race is None:
        next_race = active_race
    if next_race is None:
        next_race = next((r for r in enriched_schedule if not r.get("done") and not r.get("canc")), None)
    if next_race:
        next_race["next"] = True

    active_track = normalize_track_code((active_race or next_race or last_completed or {}).get("n") or "MIA")
    done_count = len([r for r in enriched_schedule if r.get("done")])
    total_count = len([r for r in enriched_schedule if not r.get("canc")])

    upcoming = next_session(sessions, now)
    names = {normalize_track_code(r.get("n")): r.get("f") for r in enriched_schedule}

    def _named(payload: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
        if payload and not payload.get("meetingName"):
            payload["meetingName"] = names.get(payload.get("trackCode"))
        return payload

    _, timetable_source = fetch_season_sessions(CURRENT_F1_YEAR)
    return {
        "ok": True,
        "isLive": current_session is not None,
        # The live feed (or a replay) is delivering data right now.
        "feedActive": _feed_active(),
        "liveSession": _named(_session_payload(current_session)),
        "nextSession": _named(_session_payload(upcoming)),
        "timetableSource": timetable_source,
        "generatedAt": time.time(),
        "nowUtc": now.isoformat().replace("+00:00", "Z"),
        "schedule": enriched_schedule,
        "completedCodes": [normalize_track_code(r.get("n")) for r in enriched_schedule if r.get("done")],
        "doneCount": done_count,
        "totalRaces": total_count,
        "activeTrackCode": active_track,
        "currentSession": _named(_session_payload(current_session)),
        "lastEndedSession": _named(_session_payload(last_ended_session) or _local_session_payload(last_completed)),
        "latestRaceSession": _named(_session_payload(latest_race_session) or _local_session_payload(last_completed)),
        "lastCompletedRace": {"code": normalize_track_code(last_completed.get("n")), "name": last_completed.get("f")} if last_completed else None,
        "nextRace": {"code": normalize_track_code(next_race.get("n")), "name": next_race.get("f")} if next_race else None,
    }
