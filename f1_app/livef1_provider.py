from __future__ import annotations

import logging
import os
import threading
import time
from collections import deque
from copy import deepcopy
from typing import Any, Dict, Iterable, List, Optional

try:
    from .config import ENABLE_LIVEF1, LIVEF1_LOG_FILE, LIVEF1_STALE_SECONDS
except Exception:
    ENABLE_LIVEF1 = False
    LIVEF1_LOG_FILE = "livef1_stream.json"
    LIVEF1_STALE_SECONDS = 12.0

logger = logging.getLogger("f1_app.livef1")

MIN_BACKOFF = 5.0
MAX_BACKOFF = 120.0
# Connect this long before a session starts and stay until this long after it ends.
PRE_SESSION = float(os.getenv("F1_LIVEF1_PRE_SESSION_MIN", "30")) * 60
POST_SESSION = float(os.getenv("F1_LIVEF1_POST_SESSION_MIN", "30")) * 60
IDLE_CHECK_MAX = 15 * 60  # re-check the timetable at least every 15 min
ALWAYS_CONNECT = os.getenv("F1_LIVEF1_ALWAYS_CONNECT", "0").strip().lower() in {"1", "true", "yes", "on"}
_WAKE = threading.Event()


def _sleep_or_wake(seconds: float) -> None:
    _WAKE.wait(timeout=max(0.0, seconds))
    _WAKE.clear()


def wake() -> None:
    """Interrupt an idle wait (e.g. after the timetable is refreshed)."""
    _WAKE.set()


def seconds_until_connect_window(now: float | None = None) -> float:
    """0 if we should be connected now, otherwise how long to wait before re-checking."""
    if ALWAYS_CONNECT:
        return 0.0
    try:
        from .schedule import fetch_season_sessions, session_window
        rows, _source = fetch_season_sessions()
    except Exception as exc:  # never let schedule problems kill the thread
        logger.debug("LiveF1 schedule check failed: %s", exc)
        return 0.0
    if not rows:
        # No timetable at all: connect, but the backoff keeps it gentle.
        return 0.0
    now_ts = now if now is not None else time.time()
    soonest = None
    for r in rows:
        start, end = session_window(r)
        if not start or not end:
            continue
        s, e = start.timestamp() - PRE_SESSION, end.timestamp() + POST_SESSION
        if s <= now_ts <= e:
            return 0.0
        if s > now_ts and (soonest is None or s < soonest):
            soonest = s
    if soonest is None:
        return float(IDLE_CHECK_MAX)
    return float(min(soonest - now_ts, IDLE_CHECK_MAX))

LIVEF1_TOPICS = [
    "SessionInfo",
    "SessionData",
    "SessionStatus",
    "TimingData",
    "TimingAppData",
    "LapSeries",
    "CarData.z",
    "Position.z",
    "RaceControlMessages",
    "TrackStatus",
    "TyreStintSeries",
    "CurrentTyres",
    "WeatherData",
]

_STATE_LOCK = threading.RLock()
_STATE: Dict[str, Any] = {
    "enabled": bool(ENABLE_LIVEF1),
    "installed": None,
    "running": False,
    "startedAt": None,
    "lastDataAt": None,
    "lastError": None,
    "topics": LIVEF1_TOPICS,
    "records": deque(maxlen=900),
    "recordsByTopic": {},
    "latestByTopic": {},
    "thread": None,
}


def _now() -> float:
    return time.time()


def _truthy(value: Any) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "on", "livef1"}


def is_enabled() -> bool:
    return bool(ENABLE_LIVEF1) or _truthy(os.getenv("F1_ENABLE_LIVEF1")) or str(os.getenv("F1_LIVE_PROVIDER", "")).lower() == "livef1"


def _jsonable(value: Any) -> Any:
    if isinstance(value, dict):
        return {str(k): _jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set, deque)):
        return [_jsonable(v) for v in value]
    if hasattr(value, "to_dict"):
        try:
            return _jsonable(value.to_dict())
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            pass
    if hasattr(value, "__dict__") and not isinstance(value, type):
        try:
            return _jsonable(vars(value))
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            pass
    return value


def _unwrap_record(record: Any) -> Dict[str, Any]:
    item = _jsonable(record)
    if not isinstance(item, dict):
        return {"raw": item}

    topic = (
        item.get("topic")
        or item.get("Topic")
        or item.get("name")
        or item.get("Name")
        or item.get("stream")
        or item.get("dataName")
        or item.get("DataName")
    )

    payload = item.get("data")
    if payload is None:
        payload = item.get("Data")
    if payload is None:
        payload = item.get("payload")
    if payload is None:
        payload = item.get("value")
    if payload is None:
        payload = item

    if isinstance(payload, dict):
        payload_topic = (
            payload.get("topic")
            or payload.get("Topic")
            or payload.get("name")
            or payload.get("Name")
            or payload.get("dataName")
            or payload.get("DataName")
        )
        topic = topic or payload_topic

    guessed = _guess_topic(str(topic or ""), payload)
    return {
        "topic": guessed,
        "payload": payload,
        "receivedAt": _now(),
    }


def _guess_topic(topic: str, payload: Any) -> str:
    t = topic.strip()
    if t:
        return t
    if isinstance(payload, dict):
        keys = {str(k) for k in payload.keys()}
        if {"X", "Y"}.issubset(keys) or {"x", "y"}.issubset(keys):
            return "Position.z"
        if "Lines" in keys or "lines" in keys:
            return "TimingData"
        if "Status" in keys and "Utc" in keys and ("DriverNo" in keys or "RacingNumber" in keys):
            return "Position.z"
        if "SessionStatus" in keys or "StatusSeries" in keys:
            return "SessionStatus"
        if "Meeting" in keys or "MeetingName" in keys or "SessionName" in keys:
            return "SessionInfo"
        if "Messages" in keys or "Message" in keys:
            return "RaceControlMessages"
        if "TrackStatus" in keys:
            return "TrackStatus"
        if "AirTemp" in keys or "TrackTemp" in keys:
            return "WeatherData"
    return "unknown"


def _record_many(records: Iterable[Any]) -> None:
    now = _now()
    normalized = [_unwrap_record(r) for r in records]
    with _STATE_LOCK:
        for item in normalized:
            topic = str(item.get("topic") or "unknown")
            _STATE["records"].append(item)
            topic_rows = _STATE["recordsByTopic"].setdefault(topic, deque(maxlen=450))
            topic_rows.append(item)
            _STATE["latestByTopic"][topic] = item
        if normalized:
            _STATE["lastDataAt"] = now
            _STATE["lastError"] = None


def _runner() -> None:
    with _STATE_LOCK:
        _STATE["running"] = True
        _STATE["startedAt"] = _now()
        _STATE["lastError"] = None

    # Verify install once before the loop
    try:
        from livef1.adapters import RealF1Client  # type: ignore  # noqa: F401
        with _STATE_LOCK:
            _STATE["installed"] = True
    except ImportError as exc:
        logger.error("livef1 package not installed: %s", exc)
        with _STATE_LOCK:
            _STATE["installed"] = False
            _STATE["running"] = False
            _STATE["lastError"] = str(exc)
        return

    backoff = MIN_BACKOFF
    while True:
        with _STATE_LOCK:
            if not _STATE.get("enabled", True):
                break

        # Only hold a SignalR connection open around real sessions. Outside a
        # session window the F1 feed has nothing to send, and reconnecting
        # every 30 s all week wastes CPU and spams the log.
        wait = seconds_until_connect_window()
        if wait > 0:
            with _STATE_LOCK:
                _STATE["waitingUntil"] = _now() + wait
            logger.info("LiveF1: no session in progress; next check in %.0f min", wait / 60)
            _sleep_or_wake(wait)
            continue
        with _STATE_LOCK:
            _STATE["waitingUntil"] = None

        connected_at = _now()
        try:
            from livef1.adapters import RealF1Client  # type: ignore

            client = RealF1Client(
                topics=LIVEF1_TOPICS,
                log_file_name=str(LIVEF1_LOG_FILE or "livef1_stream.json"),
            )

            @client.callback("f1_dashboard_bridge")
            async def handle_data(records: Any) -> None:
                try:
                    if records is None:
                        return
                    if isinstance(records, (list, tuple, set)):
                        _record_many(records)
                    else:
                        _record_many([records])
                except Exception as exc:
                    logger.exception("LiveF1 callback failed: %s", exc)
                    with _STATE_LOCK:
                        _STATE["lastError"] = str(exc)

            logger.info("LiveF1: connecting to F1 live timing stream…")
            client.run()  # blocks until stream ends or errors
            logger.info("LiveF1: stream ended")
        except Exception as exc:
            logger.warning("LiveF1 stream error: %s", exc)
            with _STATE_LOCK:
                _STATE["lastError"] = str(exc)

        # A connection that actually delivered data was healthy: start the
        # backoff again from the minimum. Otherwise back off exponentially.
        with _STATE_LOCK:
            got_data = (_STATE.get("lastDataAt") or 0) >= connected_at
        backoff = MIN_BACKOFF if got_data else min(backoff * 2, MAX_BACKOFF)
        logger.info("LiveF1: reconnecting in %.0fs", backoff)
        _sleep_or_wake(backoff)

    with _STATE_LOCK:
        _STATE["running"] = False


def ensure_started() -> None:
    if not is_enabled():
        with _STATE_LOCK:
            _STATE["enabled"] = False
        return

    with _STATE_LOCK:
        _STATE["enabled"] = True
        thread = _STATE.get("thread")
        if thread and getattr(thread, "is_alive", lambda: False)():
            return
        thread = threading.Thread(target=_runner, name="livef1-stream", daemon=True)
        _STATE["thread"] = thread
        thread.start()


def status() -> Dict[str, Any]:
    ensure_started()
    with _STATE_LOCK:
        last_data_at = _STATE.get("lastDataAt")
        age = None if not last_data_at else max(0.0, _now() - float(last_data_at))
        topics_seen = sorted([k for k, v in _STATE.get("recordsByTopic", {}).items() if len(v)])
        return {
            "ok": True,
            "enabled": bool(_STATE.get("enabled")),
            "installed": _STATE.get("installed"),
            "running": bool(_STATE.get("running")),
            "startedAt": _STATE.get("startedAt"),
            "lastDataAt": last_data_at,
            "ageSeconds": age,
            "fresh": bool(age is not None and age <= float(LIVEF1_STALE_SECONDS)),
            "lastError": _STATE.get("lastError"),
            "topicsConfigured": list(_STATE.get("topics") or []),
            "topicsSeen": topics_seen,
            "recordCount": len(_STATE.get("records") or []),
            "idleUntil": _STATE.get("waitingUntil"),
            "mode": "livef1_live" if age is not None and age <= float(LIVEF1_STALE_SECONDS) else "livef1_waiting",
        }


def snapshot() -> Dict[str, Any]:
    ensure_started()
    with _STATE_LOCK:
        latest = deepcopy(_STATE.get("latestByTopic") or {})
        by_topic = {
            k: list(v)[-75:]
            for k, v in (_STATE.get("recordsByTopic") or {}).items()
        }
    st = status()
    return {
        **st,
        "latestByTopic": latest,
        "recordsByTopic": by_topic,
    }


def get_topic_records(topic: str, max_records: int = 100) -> List[Dict[str, Any]]:
    ensure_started()
    with _STATE_LOCK:
        rows = list((_STATE.get("recordsByTopic") or {}).get(topic, []))[-max_records:]
    return deepcopy(rows)


def get_latest_payload(topic: str) -> Any:
    ensure_started()
    with _STATE_LOCK:
        item = deepcopy((_STATE.get("latestByTopic") or {}).get(topic))
    if not item:
        return None
    return item.get("payload")


def is_fresh() -> bool:
    st = status()
    return bool(st.get("fresh"))


def _value_text(value: Any) -> str:
    if value is None:
        return "—"
    if isinstance(value, dict):
        for k in ("Value", "value", "Time", "time", "Display", "display"):
            if value.get(k) not in (None, ""):
                return str(value.get(k))
        return "—"
    return str(value)


def _as_number(value: Any) -> Optional[int]:
    try:
        return int(float(str(value).strip()))
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        return None


def extract_session_info() -> Dict[str, Any]:
    payload = get_latest_payload("SessionInfo") or get_latest_payload("SessionData") or {}
    if not isinstance(payload, dict):
        return {}
    nested = payload.get("SessionInfo") if isinstance(payload.get("SessionInfo"), dict) else payload
    meeting = nested.get("Meeting") if isinstance(nested.get("Meeting"), dict) else {}
    session_name = (
        nested.get("Name")
        or nested.get("SessionName")
        or nested.get("SessionType")
        or payload.get("Name")
        or payload.get("SessionName")
        or "Live Session"
    )
    meeting_name = (
        meeting.get("Name")
        or meeting.get("OfficialName")
        or nested.get("MeetingName")
        or nested.get("MeetingOfficialName")
        or payload.get("MeetingName")
        or "Race Weekend"
    )
    return {
        "sessionName": str(session_name),
        "sessionType": str(nested.get("SessionType") or session_name),
        "meeting": str(meeting_name),
    }


def livef1_session_is_practice() -> bool:
    info = extract_session_info()
    text = f"{info.get('sessionName','')} {info.get('sessionType','')}".lower()
    return "practice" in text or "fp1" in text or "fp2" in text or "fp3" in text


def _extract_timing_lines_from_payload(payload: Any) -> Dict[str, Any]:
    if not isinstance(payload, dict):
        return {}
    if isinstance(payload.get("payload"), dict):
        return _extract_timing_lines_from_payload(payload.get("payload"))
    for key in ("Lines", "lines"):
        if isinstance(payload.get(key), dict):
            return payload.get(key) or {}
    if isinstance(payload.get("TimingData"), dict):
        return _extract_timing_lines_from_payload(payload.get("TimingData"))
    return {}


def _find_latest_timing_payload() -> Any:
    payload = get_latest_payload("TimingData")
    if payload:
        return payload
    # Some LiveF1 versions may not carry the topic name in the record object.
    for item in reversed(get_topic_records("unknown", 200)):
        payload = item.get("payload")
        if _extract_timing_lines_from_payload(payload):
            return payload
    return None


def timing_rows() -> List[Dict[str, Any]]:
    payload = _find_latest_timing_payload()
    lines = _extract_timing_lines_from_payload(payload)
    rows: List[Dict[str, Any]] = []
    for raw_num, raw_line in lines.items():
        if not isinstance(raw_line, dict):
            continue
        line = raw_line
        driver_no = line.get("RacingNumber") or line.get("DriverNo") or line.get("driver_number") or raw_num
        position = line.get("Position") or line.get("Line") or line.get("position")
        name = line.get("FullName") or line.get("BroadcastName") or line.get("Name") or f"Driver {driver_no}"
        abbr = line.get("Tla") or line.get("TLA") or line.get("ShortName") or str(driver_no)
        team = line.get("TeamName") or line.get("Team") or "Unknown"
        interval = _value_text(line.get("IntervalToPositionAhead") or line.get("Interval") or line.get("GapToCarAhead"))
        gap = _value_text(line.get("GapToLeader") or line.get("Gap") or line.get("TimeDiffToFastest"))
        last_lap = _value_text(line.get("LastLapTime") or line.get("LastLap") or line.get("LapTime"))
        best_lap = _value_text(line.get("BestLapTime") or line.get("BestLap") or line.get("BestLapTimeValue"))
        sectors = line.get("Sectors") if isinstance(line.get("Sectors"), list) else []
        sector_vals = []
        for idx in range(3):
            try:
                sector_vals.append(_value_text(sectors[idx]))
            except Exception:
                logger.debug("Suppressed error in %s", __name__, exc_info=True)
                sector_vals.append("—")
        rows.append({
            "driverNumber": driver_no,
            "position": _as_number(position) or len(rows) + 1,
            "name": str(name),
            "abbr": str(abbr),
            "team": str(team),
            "gapToBestText": gap if gap != "" else "—",
            "interval": interval,
            "lastLap": last_lap,
            "bestLap": best_lap,
            "sector1": sector_vals[0],
            "sector2": sector_vals[1],
            "sector3": sector_vals[2],
        })
    rows.sort(key=lambda r: int(r.get("position") or 99))
    for idx, row in enumerate(rows, 1):
        row["practiceRank"] = idx
    return rows


def build_live_timing_payload() -> Optional[Dict[str, Any]]:
    st = status()
    if not st.get("fresh"):
        return None
    rows = timing_rows()
    if not rows:
        return None
    info = extract_session_info()
    rows_html = (
        '<div class="timing-row-header">'
        '<div>POS</div>'
        '<div>DRIVER</div>'
        '<div class="r">GAP TO AHEAD</div>'
        '<div class="r">GAP TO LEADER</div>'
        '<div class="r">LAST LAP</div>'
        '</div>'
    )
    for row in rows:
        rows_html += f"""
        <div class="timing-row">
            <div class="timing-pos">{row.get('position', '—')}</div>
            <div class="timing-driver">{_escape(row.get('abbr') or row.get('driverNumber') or '')}</div>
            <div class="timing-gap">{_escape(row.get('interval') or '—')}</div>
            <div class="timing-interval">{_escape(row.get('gapToBestText') or '—')}</div>
            <div class="timing-stint">LAST { _escape(row.get('lastLap') or '—') }</div>
        </div>
        """
    return {
        "ok": True,
        "isLive": True,
        "isAuthenticLive": True,
        "mode": "livef1_live",
        "provider": "LiveF1",
        "dataSourceLabel": "LIVEF1 LIVE",
        "sessionName": info.get("sessionName") or "Live Session",
        "meeting": info.get("meeting") or "Race Weekend",
        "contentHtml": rows_html,
        "drivers": rows,
        "generatedAt": time.time(),
        "cachedFrame": False,
        "confidencePct": 88,
    }


def build_practice_payload() -> Optional[Dict[str, Any]]:
    st = status()
    if not st.get("fresh"):
        return None
    if not livef1_session_is_practice():
        return None
    rows = timing_rows()
    if not rows:
        return None
    info = extract_session_info()
    return {
        "ok": True,
        "isLive": True,
        "isAuthenticLive": True,
        "mode": "livef1_live",
        "provider": "LiveF1",
        "dataAgeLabel": "LIVEF1 LIVE",
        "dataSourceLabel": "LIVEF1 LIVE",
        "sessionName": info.get("sessionName") or "Practice",
        "sessionType": info.get("sessionType") or "Practice",
        "meeting": info.get("meeting") or "Race Weekend",
        "trackCode": "LIVE",
        "bestOverall": rows[0].get("bestLap") or "—",
        "generatedAt": time.time(),
        "cachedFrame": False,
        "drivers": rows,
        "confidencePct": 88,
    }


def _position_payloads() -> List[Dict[str, Any]]:
    candidates: List[Any] = []
    latest = get_latest_payload("Position.z")
    if latest is not None:
        candidates.append(latest)
    for item in get_topic_records("Position.z", 75):
        candidates.append(item.get("payload"))
    for item in get_topic_records("unknown", 150):
        payload = item.get("payload")
        if isinstance(payload, dict) and ({"X", "Y"}.issubset(payload.keys()) or {"x", "y"}.issubset(payload.keys())):
            candidates.append(payload)

    rows: List[Dict[str, Any]] = []
    for payload in candidates:
        if isinstance(payload, list):
            iterable = payload
        elif isinstance(payload, dict) and isinstance(payload.get("Entries"), list):
            iterable = payload.get("Entries") or []
        elif isinstance(payload, dict):
            iterable = [payload]
        else:
            iterable = []
        for r in iterable:
            if not isinstance(r, dict):
                continue
            x = r.get("X", r.get("x"))
            y = r.get("Y", r.get("y"))
            dn = r.get("DriverNo") or r.get("RacingNumber") or r.get("driver_number") or r.get("DriverNumber")
            if x is None or y is None or dn is None:
                continue
            rows.append({
                "driver_number": dn,
                "x": x,
                "y": y,
                "date": r.get("Utc") or r.get("date") or r.get("timestamp"),
            })
    # Keep one latest row per driver by append order.
    latest_by_dn: Dict[Any, Dict[str, Any]] = {}
    for row in rows:
        latest_by_dn[row.get("driver_number")] = row
    return list(latest_by_dn.values())


def live_location_rows() -> List[Dict[str, Any]]:
    st = status()
    if not st.get("fresh"):
        return []
    return _position_payloads()


def _escape(value: Any) -> str:
    return str(value if value is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
