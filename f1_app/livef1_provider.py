from __future__ import annotations

import logging
import os
import threading
import time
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

# ── State lives in f1_live (merged topics, positions, outline) ───────────────
from . import f1_live  # noqa: E402

_STATE_LOCK = threading.RLock()
_STATE: Dict[str, Any] = {"enabled": bool(ENABLE_LIVEF1), "running": False, "startedAt": None,
                          "thread": None, "waitingUntil": None, "lastError": None}


def _now() -> float:
    return time.time()


def _truthy(value: Any) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "on", "livef1"}


def is_enabled() -> bool:
    return bool(ENABLE_LIVEF1) or _truthy(os.getenv("F1_ENABLE_LIVEF1")) or str(os.getenv("F1_LIVE_PROVIDER", "")).lower() == "livef1"


def _runner() -> None:
    with _STATE_LOCK:
        _STATE.update({"running": True, "startedAt": _now(), "lastError": None})
    try:
        import livef1.adapters.signalrcore  # noqa: F401  (connection code we reuse)
    except Exception as exc:
        logger.error("livef1 package not available: %s", exc)
        with _STATE_LOCK:
            _STATE.update({"running": False, "lastError": f"livef1 not installed: {exc}"})
        return

    backoff = MIN_BACKOFF
    while True:
        with _STATE_LOCK:
            if not _STATE.get("enabled", True):
                break
        # A replay owns the state while it runs.
        if f1_live.replay_active():
            _sleep_or_wake(10)
            continue
        # Only hold a connection open around real sessions.
        wait = seconds_until_connect_window()
        if wait > 0:
            with _STATE_LOCK:
                _STATE["waitingUntil"] = _now() + wait
            logger.info("Live timing: no session in progress; next check in %.0f min", wait / 60)
            _sleep_or_wake(wait)
            continue
        with _STATE_LOCK:
            _STATE["waitingUntil"] = None

        connected_at = _now()
        stop = threading.Event()
        try:
            f1_live.run_live_once(stop)
            logger.info("Live timing: connection closed")
        except Exception as exc:
            msg = f1_live.status().get("lastError") or str(exc)
            logger.warning("Live timing connection failed: %s", msg)
            with _STATE_LOCK:
                _STATE["lastError"] = msg
            if f1_live.status().get("auth") == "required":
                # No anonymous access and no account: don't hammer the server.
                _sleep_or_wake(15 * 60)
                continue

        got_data = (f1_live.STATE.last_message_at or 0) >= connected_at
        backoff = MIN_BACKOFF if got_data else min(backoff * 2, MAX_BACKOFF)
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
        if thread and thread.is_alive():
            return
        thread = threading.Thread(target=_runner, name="f1-live", daemon=True)
        _STATE["thread"] = thread
        thread.start()


def status() -> Dict[str, Any]:
    ensure_started()
    live = f1_live.status()
    last = live.get("lastMessageAt")
    age = None if not last else max(0.0, _now() - float(last))
    fresh = bool(age is not None and age <= float(LIVEF1_STALE_SECONDS))
    with _STATE_LOCK:
        base = {k: v for k, v in _STATE.items() if k != "thread"}
    with f1_live.STATE.lock:
        topics_seen = sorted(f1_live.STATE.topics)
    return {
        "ok": True,
        "enabled": bool(base.get("enabled")),
        "installed": base.get("lastError") is None or "not installed" not in str(base.get("lastError")),
        "running": bool(base.get("running")),
        "startedAt": base.get("startedAt"),
        "lastDataAt": last,
        "ageSeconds": age,
        "fresh": fresh,
        "lastError": live.get("lastError") or base.get("lastError"),
        "topicsConfigured": live.get("topics") or [],
        "topicsSeen": topics_seen,
        "recordCount": live.get("messageCount", 0),
        "idleUntil": base.get("waitingUntil"),
        "auth": live.get("auth"),
        "connected": live.get("connected"),
        "positionsAvailable": live.get("positionsAvailable"),
        "replay": live.get("replay"),
        "feedMode": live.get("mode"),
        "mode": ("replay" if live.get("mode") == "replay" and fresh else "livef1_live" if fresh else "livef1_waiting"),
    }


def snapshot() -> Dict[str, Any]:
    st = status()
    with f1_live.STATE.lock:
        latest = {k: deepcopy(v) for k, v in f1_live.STATE.topics.items() if k != "CarData"}
    return {**st, "latestByTopic": latest}


def get_latest_payload(topic: str) -> Any:
    return f1_live.STATE.get(topic)


def is_fresh() -> bool:
    return bool(status().get("fresh"))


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
        return None


def extract_session_info() -> Dict[str, Any]:
    info = get_latest_payload("SessionInfo") or {}
    if not isinstance(info, dict):
        return {}
    meeting = info.get("Meeting") if isinstance(info.get("Meeting"), dict) else {}
    lap = get_latest_payload("LapCount") or {}
    track = get_latest_payload("TrackStatus") or {}
    sess_status = get_latest_payload("SessionStatus") or {}
    return {
        "sessionName": str(info.get("Name") or info.get("Type") or "Live Session"),
        "sessionType": str(info.get("Type") or info.get("Name") or ""),
        "meeting": str(meeting.get("Name") or meeting.get("OfficialName") or "Race Weekend"),
        "location": str(meeting.get("Location") or ""),
        "currentLap": lap.get("CurrentLap") if isinstance(lap, dict) else None,
        "totalLaps": lap.get("TotalLaps") if isinstance(lap, dict) else None,
        "trackStatus": track.get("Message") if isinstance(track, dict) else None,
        "sessionStatus": sess_status.get("Status") if isinstance(sess_status, dict) else None,
    }


def livef1_session_is_practice() -> bool:
    info = extract_session_info()
    text = f"{info.get('sessionName','')} {info.get('sessionType','')}".lower()
    return "practice" in text or "fp1" in text or "fp2" in text or "fp3" in text


def _current_tyre(app_line: Dict[str, Any]) -> Dict[str, Any]:
    stints = app_line.get("Stints") if isinstance(app_line, dict) else None
    if isinstance(stints, dict):
        stints = [stints[k] for k in sorted(stints, key=lambda k: int(k) if str(k).isdigit() else 0)]
    if not isinstance(stints, list) or not stints:
        return {}
    last = stints[-1] or {}
    return {"compound": last.get("Compound"), "age": last.get("TotalLaps"), "new": last.get("New")}


def timing_rows() -> List[Dict[str, Any]]:
    """Full timing table: merged TimingData + DriverList (names/teams) + TimingAppData (tyres)."""
    timing = get_latest_payload("TimingData") or {}
    lines = timing.get("Lines") if isinstance(timing, dict) else None
    if not isinstance(lines, dict):
        return []
    drivers = get_latest_payload("DriverList") or {}
    app_lines = (get_latest_payload("TimingAppData") or {}).get("Lines") or {}
    rows: List[Dict[str, Any]] = []
    for num, line in lines.items():
        if not isinstance(line, dict):
            continue
        meta = drivers.get(num) if isinstance(drivers, dict) else None
        meta = meta if isinstance(meta, dict) else {}
        sectors = line.get("Sectors")
        if isinstance(sectors, dict):
            sectors = [sectors.get(str(i)) for i in range(3)]
        sectors = sectors if isinstance(sectors, list) else []
        sector_vals = [_value_text(sectors[i]) if i < len(sectors) else "—" for i in range(3)]
        interval = line.get("IntervalToPositionAhead")
        gap = line.get("GapToLeader")
        if gap is None:  # practice / qualifying
            gap = line.get("TimeDiffToFastest")
            if isinstance(line.get("Stats"), list) and line["Stats"]:
                gap = gap or line["Stats"][-1].get("TimeDiffToFastest")
        tyre = _current_tyre(app_lines.get(num) or {})
        team = meta.get("TeamName") or "Unknown"
        name = meta.get("FullName") or meta.get("BroadcastName") or f"Driver {num}"
        try:
            from .utils import display_driver_name
            name = display_driver_name(name)
        except Exception:
            pass
        rows.append({
            "driverNumber": line.get("RacingNumber") or num,
            "position": _as_number(line.get("Position") or line.get("Line")) or 99,
            "name": name,
            "abbr": meta.get("Tla") or str(num),
            "team": team,
            "teamColour": ("#" + str(meta.get("TeamColour")).lstrip("#")) if meta.get("TeamColour") else None,
            "gapToBestText": _value_text(gap) if gap not in (None, "") else "—",
            "interval": _value_text(interval) if interval not in (None, "") else "—",
            "lastLap": _value_text(line.get("LastLapTime")),
            "bestLap": _value_text(line.get("BestLapTime")),
            "laps": line.get("NumberOfLaps"),
            "inPit": bool(line.get("InPit")),
            "pitStops": line.get("NumberOfPitStops"),
            "retired": bool(line.get("Retired") or line.get("Stopped")),
            "tyre": tyre.get("compound"),
            "tyreAge": tyre.get("age"),
            "sector1": sector_vals[0],
            "sector2": sector_vals[1],
            "sector3": sector_vals[2],
        })
    rows.sort(key=lambda r: int(r.get("position") or 99))
    for idx, row in enumerate(rows, 1):
        row["practiceRank"] = idx
    return rows


def race_control_messages(limit: int = 8) -> List[Dict[str, Any]]:
    rc = get_latest_payload("RaceControlMessages") or {}
    msgs = rc.get("Messages") if isinstance(rc, dict) else None
    if isinstance(msgs, dict):
        msgs = [msgs[k] for k in sorted(msgs, key=lambda k: int(k) if str(k).isdigit() else 0)]
    return [m for m in (msgs or []) if isinstance(m, dict)][-limit:][::-1]


def _source_label() -> str:
    st = f1_live.status()
    return "REPLAY" if st.get("mode") == "replay" else ("F1 LIVE TIMING · F1 TV" if st.get("auth") == "f1tv" else "F1 LIVE TIMING")


def build_live_timing_payload() -> Optional[Dict[str, Any]]:
    st = status()
    if not st.get("fresh"):
        return None
    rows = timing_rows()
    if not rows:
        return None
    info = extract_session_info()
    tyre_col = {"SOFT": "#e8002d", "MEDIUM": "#f5c842", "HARD": "#d0d0d0", "INTERMEDIATE": "#00d47e", "WET": "#0077ff"}
    rows_html = (
        '<div class="timing-row-header">'
        '<div>POS</div><div>DRIVER</div><div class="r">INTERVAL</div>'
        '<div class="r">GAP / TO BEST</div><div class="r">LAST LAP · TYRE</div>'
        '</div>'
    )
    for row in rows:
        tyre = str(row.get("tyre") or "")
        tyre_html = (f' <span style="color:{tyre_col.get(tyre.upper(), "var(--muted)")};font-weight:700;">'
                     f'{_escape(tyre[:1])}{_escape(row.get("tyreAge") or "")}</span>') if tyre else ""
        flag = " · PIT" if row.get("inPit") else (" · OUT" if row.get("retired") else "")
        colour = row.get("teamColour") or "var(--border)"
        rows_html += f"""
        <div class="timing-row">
            <div class="timing-pos">{_escape(row.get('position', '—'))}</div>
            <div class="timing-driver" style="border-left:3px solid {_escape(colour)};padding-left:6px;">{_escape(row.get('abbr'))}<span style="color:var(--muted);font-size:10px;">{_escape(flag)}</span></div>
            <div class="timing-gap">{_escape(row.get('interval') or '—')}</div>
            <div class="timing-interval">{_escape(row.get('gapToBestText') or '—')}</div>
            <div class="timing-stint">{_escape(row.get('lastLap') or '—')}{tyre_html}</div>
        </div>
        """
    rc = race_control_messages(6)
    if rc:
        rows_html += '<div class="rc-feed" style="margin-top:14px;"><div class="timing-row-header"><div>RACE CONTROL</div></div>'
        for m in rc:
            rows_html += f'<div class="rc-msg"><span class="rc-time">{_escape(str(m.get("Utc", ""))[11:19])}</span> {_escape(m.get("Message", ""))}</div>'
        rows_html += '</div>'
    lap = f"LAP {info.get('currentLap')}/{info.get('totalLaps')}" if info.get("currentLap") else ""
    return {
        "ok": True,
        "isLive": True,
        "isAuthenticLive": st.get("mode") != "replay",
        "isReplay": st.get("mode") == "replay",
        "mode": st.get("mode"),
        "provider": "F1 Live Timing",
        "dataSourceLabel": " · ".join(x for x in (_source_label(), lap, info.get("trackStatus") or "") if x),
        "sessionName": info.get("sessionName") or "Live Session",
        "meeting": info.get("meeting") or "Race Weekend",
        "contentHtml": rows_html,
        "drivers": rows,
        "raceControl": rc,
        "generatedAt": time.time(),
        "cachedFrame": False,
        "confidencePct": 90,
    }


def build_practice_payload() -> Optional[Dict[str, Any]]:
    st = status()
    if not st.get("fresh") or not livef1_session_is_practice():
        return None
    rows = timing_rows()
    if not rows:
        return None
    info = extract_session_info()
    return {
        "ok": True,
        "isLive": True,
        "isAuthenticLive": st.get("mode") != "replay",
        "mode": st.get("mode"),
        "provider": "F1 Live Timing",
        "dataAgeLabel": _source_label(),
        "dataSourceLabel": _source_label(),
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


def live_location_rows() -> List[Dict[str, Any]]:
    if not status().get("fresh"):
        return []
    with f1_live.STATE.lock:
        return [dict(v) for v in f1_live.STATE.positions.values()]


def live_map_frame() -> Optional[Dict[str, Any]]:
    """Cars + outline in one shared scale, or None when no positions."""
    if not status().get("fresh"):
        return None
    frame = f1_live.STATE.map_frame()
    return frame if frame.get("cars") else None


def _escape(value: Any) -> str:
    return (str(value if value is not None else "").replace("&", "&amp;").replace("<", "&lt;")
            .replace(">", "&gt;").replace('"', "&quot;"))
