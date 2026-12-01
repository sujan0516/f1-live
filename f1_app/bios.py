import json
import time
import logging
from pathlib import Path
from datetime import datetime, timezone, timedelta
from typing import Any

from .http_client import safe_http_json
from .config import DATA_DIR, OPENF1, OPENF1_PUBLIC, CURRENT_F1_YEAR, TEAM_ORDER_DEFAULT
from .utils import normalize_driver_name, canonical_team_name, latest_by_key, parse_iso_datetime

logger = logging.getLogger('f1_app')

def default_dynamic_bios() -> dict[str, Any]:
    return {
        "lastProcessedSessionKey": None,
        "lastUpdated": None,
        "drivers": {},
        "teams": {}
    }

def load_dynamic_bios() -> dict[str, Any]:
    DYNAMIC_BIOS_PATH = Path(DATA_DIR) / 'dynamic_bios.json'
    if not DYNAMIC_BIOS_PATH.exists():
        data = default_dynamic_bios()
        save_dynamic_bios(data)
        return data

    try:
        data = json.loads(DYNAMIC_BIOS_PATH.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return default_dynamic_bios()

        data.setdefault("lastProcessedSessionKey", None)
        data.setdefault("lastUpdated", None)
        data.setdefault("drivers", {})
        data.setdefault("teams", {})
        return data

    except Exception as e:
        logger.warning(f"Could not read dynamic bios file: {e}")
        return default_dynamic_bios()

def save_dynamic_bios(data: dict[str, Any]) -> None:
    DYNAMIC_BIOS_PATH = Path(DATA_DIR) / 'dynamic_bios.json'
    try:
        DYNAMIC_BIOS_PATH.parent.mkdir(parents=True, exist_ok=True)
        DYNAMIC_BIOS_PATH.write_text(
            json.dumps(data, indent=2, ensure_ascii=False),
            encoding="utf-8"
        )
    except Exception as e:
        logger.warning(f"Could not save dynamic bios file: {e}")

def latest_completed_weekend_session() -> dict[str, Any] | None:
    sessions = safe_http_json(
        f"{OPENF1}/sessions?year={CURRENT_F1_YEAR}",
        timeout=8.0,
        ttl=300.0
    ) or []

    now = datetime.now(timezone.utc)
    completed: list[dict[str, Any]] = []

    for s in sessions:
        end = parse_iso_datetime(s.get("date_end"))
        if not end:
            continue
        # Wait 10 minutes after session end so OpenF1 data has time to settle.
        if end + timedelta(minutes=10) <= now:
            completed.append(s)

    if not completed:
        return None

    completed.sort(
        key=lambda x: parse_iso_datetime(x.get("date_end")) or datetime.min.replace(tzinfo=timezone.utc),
        reverse=True
    )
    return completed[0]

def session_type_label(session: dict[str, Any]) -> str:
    raw = str(session.get("session_name") or session.get("session_type") or "Session").strip()
    lower = raw.lower()

    if "practice" in lower or lower in {"fp1", "fp2", "fp3"}:
        return raw.upper() if raw.lower().startswith("fp") else raw
    if "sprint" in lower and "qualifying" in lower:
        return "Sprint Qualifying"
    if "qualifying" in lower:
        return "Qualifying"
    if "sprint" in lower:
        return "Sprint"
    if "race" in lower:
        return "Race"
    return raw or "Session"

def meeting_label(session: dict[str, Any]) -> str:
    return (
        session.get("meeting_name")
        or session.get("meeting_official_name")
        or session.get("location")
        or "Race Weekend"
    )

def best_lap_by_driver(laps: list[dict[str, Any]]) -> dict[Any, dict[str, Any]]:
    best: dict[Any, dict[str, Any]] = {}
    for lap in laps or []:
        dn = lap.get("driver_number")
        duration = lap.get("lap_duration")
        if dn is None or duration is None:
            continue
        try:
            dur = float(duration)
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            continue
        prev = best.get(dn)
        if prev is None:
            best[dn] = lap
            continue
        try:
            prev_dur = float(prev.get("lap_duration") or 999999)
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            prev_dur = 999999
        if dur < prev_dur:
            best[dn] = lap
    return best

def latest_position_by_driver(positions: list[dict[str, Any]]) -> dict[Any, dict[str, Any]]:
    return latest_by_key(positions, "driver_number")

def position_text(pos: Any) -> str:
    if pos is None:
        return "unclassified"
    try:
        return f"P{int(float(pos))}"
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        return str(pos)

def format_lap_time(value: Any) -> str | None:
    if value is None:
        return None
    try:
        seconds = float(value)
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        return None
    minutes = int(seconds // 60)
    rem = seconds - minutes * 60
    if minutes > 0:
        return f"{minutes}:{rem:06.3f}"
    return f"{seconds:.3f}s"

def build_session_bio_updates(session: dict[str, Any]) -> dict[str, Any]:
    sk = session.get("session_key")
    if not sk:
        return {"drivers": {}, "teams": {}}

    sess_name = session_type_label(session)
    meeting = meeting_label(session)

    BIO_TTL = 3600.0  # completed sessions don't change
    # Try local proxy first; fall back to public API if empty (local proxy only keeps live data)
    _api_base = OPENF1
    drivers = safe_http_json(f"{_api_base}/drivers?session_key={sk}", timeout=10.0, ttl=BIO_TTL) or []
    if not drivers and _api_base != OPENF1_PUBLIC:
        logger.info("build_session_bio_updates: local proxy empty for session %s, falling back to public API.", sk)
        _api_base = OPENF1_PUBLIC
        drivers = safe_http_json(f"{_api_base}/drivers?session_key={sk}", timeout=10.0, ttl=BIO_TTL) or []

    # Bail out early if we got no driver data from either source
    if not drivers:
        logger.warning("build_session_bio_updates: no driver data for session %s from any source — skipping.", sk)
        return {"drivers": {}, "teams": {}}

    # Official classification first (has DNF/DNS/DSQ); the live position feed
    # is only a fallback and is often incomplete for finished sessions.
    results = safe_http_json(f"{_api_base}/session_result?session_key={sk}", timeout=10.0, ttl=BIO_TTL) or []
    official = {r.get("driver_number"): r for r in results if isinstance(r, dict) and r.get("driver_number") is not None}
    positions = [] if official else (safe_http_json(f"{_api_base}/position?session_key={sk}", timeout=10.0, ttl=BIO_TTL) or [])
    laps = safe_http_json(f"{_api_base}/laps?session_key={sk}", timeout=10.0, ttl=BIO_TTL) or []

    sess_type_lower = (session.get("session_type") or session.get("session_name") or "").lower()

    driver_map: dict[Any, dict[str, Any]] = {}
    for d in drivers:
        dn = d.get("driver_number")
        if dn is None:
            continue
        full_name = normalize_driver_name(d.get("full_name") or d.get("name_acronym") or f"Driver {dn}")
        team_name = canonical_team_name(d.get("team_name") or "", TEAM_ORDER_DEFAULT)
        driver_map[dn] = {
            "driverNumber": dn,
            "name": full_name,
            "team": team_name,
            "acronym": d.get("name_acronym") or str(dn),
        }

    latest_pos = latest_position_by_driver(positions)
    best_lap = best_lap_by_driver(laps)

    driver_updates: dict[str, dict[str, Any]] = {}
    team_buckets: dict[str, list[dict[str, Any]]] = {}
    sess_lower = sess_name.lower()

    for dn, info in driver_map.items():
        pos_row = official.get(dn) or latest_pos.get(dn) or {}
        lap_row = best_lap.get(dn) or {}

        position = pos_row.get("position")
        outcome = next((label for flag, label in (("dsq", "was disqualified"), ("dns", "did not start"),
                                                   ("dnf", "did not finish")) if pos_row.get(flag)), None)

        lap_number = lap_row.get("lap_number")
        lap_duration = lap_row.get("lap_duration")
        lap_time = format_lap_time(lap_duration)

        name = info["name"]
        team = info["team"]
        pos_label = position_text(position)

        # Session-type-specific summary templates
        if "practice" in sess_lower or sess_lower.startswith("fp"):
            summary = f"After {meeting} {sess_name}, {name} completed running with a best available lap of {lap_time or 'no recorded time'}."
        elif sess_lower == "qualifying":
            if position is not None:
                summary = f"After {meeting} Qualifying, {name} was classified {pos_label}."
            else:
                summary = f"After {meeting} Qualifying, {name} appeared in the latest session feed."
        elif sess_lower == "sprint qualifying":
            if position is not None:
                summary = f"After {meeting} Sprint Qualifying, {name} was classified {pos_label}."
            else:
                summary = f"After {meeting} Sprint Qualifying, {name} appeared in the session feed."
        elif sess_lower == "sprint":
            if position is not None:
                summary = f"After {meeting} Sprint, {name} was classified {pos_label} in the sprint session."
            else:
                summary = f"After {meeting} Sprint, {name} appeared in the session feed."
        elif sess_lower in ("race", "sprint") and outcome:
            summary = f"After {meeting} {sess_name}, {name} {outcome}."
            position = None
        elif sess_lower == "race":
            if position is not None:
                summary = f"After {meeting} Race, {name} finished {pos_label}."
            else:
                summary = f"After {meeting} Race, {name} appeared in the latest session feed."
        else:
            if position is not None:
                summary = f"After {meeting} {sess_name}, {name} was classified {pos_label}."
            else:
                summary = f"After {meeting} {sess_name}, {name} appeared in the latest available session feed."

        if lap_number and "practice" not in sess_lower:
            summary += f" Best available lap came on lap {lap_number}."
        if lap_time and "practice" not in sess_lower:
            summary += f" Best available lap time: {lap_time}."

        if sess_lower == "race" and position is not None:
            try:
                p = int(float(position))
                if p == 1:
                    summary += " This was a race winning performance."
                elif p <= 3:
                    summary += " This was a podium finish."
                elif p <= 10:
                    summary += " This result scored championship points."
            except Exception:
                logger.debug("Suppressed error in %s", __name__, exc_info=True)
                pass

        driver_updates[name] = {
            "sessionKey": sk,
            "meeting": meeting,
            "sessionName": sess_name,
            "updatedAt": time.time(),
            "summary": summary,
            "position": position,
            "positionLabel": pos_label,
            "team": team,
            "lapNumber": lap_number,
            "lapDuration": lap_duration,
            "lapTime": lap_time,
        }

        team_buckets.setdefault(team, []).append({
            "name": name,
            "position": position,
            "positionLabel": pos_label,
            "lapDuration": lap_duration,
            "lapTime": lap_time,
        })

    team_updates: dict[str, dict[str, Any]] = {}

    for team, rows in team_buckets.items():
        valid_positions = []
        for r in rows:
            try:
                if r.get("position") is not None:
                    valid_positions.append(int(float(r["position"])))
            except Exception:
                logger.debug("Suppressed error in %s", __name__, exc_info=True)
                pass

        surnames = ", ".join(str(r["name"]).split()[-1] for r in rows if r.get("name"))

        if valid_positions:
            best_pos = min(valid_positions)
            if sess_lower == "qualifying":
                summary = f"After {meeting} Qualifying, {team}'s best classified car was P{best_pos}."
            elif sess_lower == "race":
                summary = f"After {meeting} Race, {team}'s best finisher was classified P{best_pos}."
            else:
                summary = (
                    f"After {meeting} {sess_name}, {team} had {surnames} recorded in the session feed. "
                    f"The team's best classified position was P{best_pos}."
                )
            if len(valid_positions) >= 2:
                avg_pos = sum(valid_positions) / len(valid_positions)
                summary += f" Average classified position: P{avg_pos:.1f}."
        else:
            summary = (
                f"After {meeting} {sess_name}, {team} had {surnames or 'its drivers'} recorded in the latest session feed."
            )

        team_updates[team] = {
            "sessionKey": sk,
            "meeting": meeting,
            "sessionName": sess_name,
            "updatedAt": time.time(),
            "summary": summary,
            "drivers": rows,
        }

    return {"drivers": driver_updates, "teams": team_updates}
