"""
multiviewer_provider.py
~~~~~~~~~~~~~~~~~~~~~~~
Integration with the MultiViewer for F1 desktop app (https://multiviewer.app/).

MultiViewer is a free app that authenticates with F1 TV and exposes a local
GraphQL API at http://localhost:10101/api/graphql while it is running.

This module queries that local API for live timing data and converts it to the
same payload format the rest of the app expects — so it slots seamlessly into
the priority chain in timing.py as the #1 (highest fidelity, free) source.

Priority order in timing.py:
  1. MultiViewer local API  ← this module (best free live source)
  2. LiveF1 SignalR          (blocked by F1 paywall since 2025)
  3. OpenF1 public API       (paywalled during live sessions)
  4. Local OpenF1 proxy      (requires running full openf1 stack)

Usage:
  - Install MultiViewer from https://multiviewer.app/
  - Open it and start watching Live Timing
  - This module will auto-detect it and start serving data
"""
from __future__ import annotations

import json
import logging
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger("f1_app.multiviewer")

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

MV_PORT = 10101
MV_BASE = f"http://localhost:{MV_PORT}"
MV_GRAPHQL = f"{MV_BASE}/api/graphql"

_PROBE_TTL    = 5.0   # seconds between availability checks
_DATA_TTL     = 2.0   # cache timing data for 2 s
_DRIVER_TTL   = 30.0  # cache driver list longer

_LOCK = threading.Lock()
_CACHE: Dict[str, Tuple[float, Any]] = {}

# ---------------------------------------------------------------------------
# Cache helpers
# ---------------------------------------------------------------------------

def _cache_get(key: str) -> Optional[Any]:
    with _LOCK:
        item = _CACHE.get(key)
        if item and time.time() < item[0]:
            return item[1]
    return None


def _cache_set(key: str, value: Any, ttl: float) -> None:
    with _LOCK:
        _CACHE[key] = (time.time() + ttl, value)


# ---------------------------------------------------------------------------
# HTTP helpers (plain urllib — no extra deps)
# ---------------------------------------------------------------------------

def _post_graphql(query: str, timeout: float = 4.0) -> Optional[Dict[str, Any]]:
    """POST a GraphQL query to the local MultiViewer API."""
    body = json.dumps({"query": query}).encode("utf-8")
    req = urllib.request.Request(
        MV_GRAPHQL,
        data=body,
        headers={
            "Content-Type": "application/json",
            "User-Agent": "F1Dashboard/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.URLError:
        return None  # MultiViewer not running — silently ignore
    except Exception as exc:
        logger.debug("multiviewer: graphql error: %s", exc)
        return None


# ---------------------------------------------------------------------------
# Availability probe
# ---------------------------------------------------------------------------

def is_available() -> bool:
    """Return True if MultiViewer is reachable on localhost."""
    cached = _cache_get("__available__")
    if cached is not None:
        return bool(cached)
    result = _post_graphql("{ __typename }", timeout=1.5)
    ok = result is not None and "data" in result
    _cache_set("__available__", ok, _PROBE_TTL)
    return ok


# ---------------------------------------------------------------------------
# GraphQL queries
# ---------------------------------------------------------------------------

# This query fetches the full live-timing state MultiViewer holds in memory.
# All sub-fields are JSONObject scalars — no further sub-selections allowed.
# Root field is f1LiveTimingState (verified via schema introspection).
_TIMING_QUERY = """
{
  f1LiveTimingState {
    TimingData
    DriverList
    TimingAppData
    SessionInfo
    TrackStatus
    RaceControlMessages
    LapCount
  }
}
"""

_POSITION_QUERY = """
{
  f1LiveTimingState {
    Position
  }
}
"""


def _fetch_timing_state() -> Optional[Dict[str, Any]]:
    """Fetch f1LiveTimingState from MultiViewer, cached for DATA_TTL seconds."""
    cached = _cache_get("timing_state")
    if cached is not None:
        return cached
    result = _post_graphql(_TIMING_QUERY, timeout=4.0)
    if not result:
        return None
    state = (result.get("data") or {}).get("f1LiveTimingState")
    if not state:
        return None
    _cache_set("timing_state", state, _DATA_TTL)
    return state


def _fetch_positions() -> Optional[List[Dict[str, Any]]]:
    """Fetch latest car positions from MultiViewer, cached for 2 s."""
    cached = _cache_get("positions")
    if cached is not None:
        return cached
    result = _post_graphql(_POSITION_QUERY, timeout=3.0)
    if not result:
        return None
    # f1LiveTimingState.Position is a JSONObject: {"Position": [{"Timestamp": ..., "Entries": {...}}]}
    pos_data = (result.get("data") or {}).get("f1LiveTimingState", {}).get("Position") or {}
    rows: List[Dict[str, Any]] = []
    if isinstance(pos_data, dict):
        entries = pos_data.get("Position") or []
        if isinstance(entries, list):
            rows = entries
    elif isinstance(pos_data, list):
        rows = pos_data
    _cache_set("positions", rows, 2.0)
    return rows


# ---------------------------------------------------------------------------
# Data extraction helpers
# ---------------------------------------------------------------------------

def _val_text(val: Any) -> str:
    """Extract a display string from a timing value (may be dict or scalar)."""
    if val is None:
        return "—"
    if isinstance(val, dict):
        for k in ("Value", "value", "Display", "display", "Time", "time"):
            v = val.get(k)
            if v not in (None, ""):
                return str(v)
        return "—"
    s = str(val).strip()
    return s if s else "—"


def _as_int(val: Any) -> Optional[int]:
    try:
        return int(float(str(val).strip()))
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        return None


def _esc(val: Any) -> str:
    return str(val if val is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _extract_timing_rows(state: Dict[str, Any]) -> List[Dict[str, Any]]:
    """
    Parse the TimingData.Lines dict and DriverList from the MultiViewer state
    into a normalized list of driver rows.
    """
    timing_data = state.get("TimingData") or {}
    driver_list = state.get("DriverList") or {}
    timing_app = state.get("TimingAppData") or {}

    # Lines can be a dict keyed by driver racing number
    lines: Dict[str, Any] = {}
    if isinstance(timing_data, dict):
        raw_lines = timing_data.get("Lines") or {}
        if isinstance(raw_lines, dict):
            lines = raw_lines
        elif isinstance(raw_lines, str):
            try:
                lines = json.loads(raw_lines)
            except Exception:
                logger.debug("Suppressed error in %s", __name__, exc_info=True)
                lines = {}
    
    # DriverList can be a dict keyed by racing number
    dl: Dict[str, Any] = {}
    if isinstance(driver_list, dict):
        dl = driver_list
    elif isinstance(driver_list, str):
        try:
            dl = json.loads(driver_list)
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            dl = {}

    # TimingAppData stints
    app_lines: Dict[str, Any] = {}
    if isinstance(timing_app, dict):
        raw_app = timing_app.get("Lines") or {}
        if isinstance(raw_app, dict):
            app_lines = raw_app
        elif isinstance(raw_app, str):
            try:
                app_lines = json.loads(raw_app)
            except Exception:
                logger.debug("Suppressed error in %s", __name__, exc_info=True)
                pass

    rows: List[Dict[str, Any]] = []
    for racing_number, line in lines.items():
        if not isinstance(line, dict):
            continue

        # Look up driver info from DriverList
        d_info = dl.get(str(racing_number)) or dl.get(racing_number) or {}

        position = _as_int(line.get("Position") or line.get("Line"))
        name = (
            d_info.get("FullName") or d_info.get("BroadcastName")
            or line.get("FullName") or line.get("BroadcastName")
            or f"Car {racing_number}"
        )
        abbr = (
            d_info.get("Tla") or d_info.get("TLA")
            or line.get("Tla") or line.get("TLA")
            or str(racing_number)
        )
        team = d_info.get("TeamName") or line.get("TeamName") or "Unknown"
        team_colour = d_info.get("TeamColour") or d_info.get("TeamColor") or line.get("TeamColour") or ""
        if team_colour and not team_colour.startswith("#"):
            team_colour = "#" + team_colour

        gap_ahead = _val_text(
            line.get("IntervalToPositionAhead") or line.get("Interval") or line.get("GapToCarAhead")
        )
        gap_leader = _val_text(
            line.get("GapToLeader") or line.get("Gap") or line.get("TimeDiffToFastest")
        )
        last_lap = _val_text(line.get("LastLapTime") or line.get("LastLap"))
        best_lap = _val_text(line.get("BestLapTime") or line.get("BestLap"))

        # Sectors
        sectors_raw = line.get("Sectors") or []
        sector_vals: List[str] = []
        if isinstance(sectors_raw, (list, tuple)):
            for s in sectors_raw[:3]:
                sector_vals.append(_val_text(s))
        elif isinstance(sectors_raw, dict):
            for i in range(3):
                sector_vals.append(_val_text(sectors_raw.get(str(i))))
        while len(sector_vals) < 3:
            sector_vals.append("—")

        # Stints from TimingAppData
        app_line = app_lines.get(str(racing_number)) or {}
        stints = app_line.get("Stints") or []
        current_compound = "—"
        tyre_laps = "—"
        if isinstance(stints, list) and stints:
            last_stint = stints[-1]
            if isinstance(last_stint, dict):
                current_compound = last_stint.get("Compound") or "—"
                tyre_laps = str(last_stint.get("TotalLaps") or last_stint.get("New") or "—")
        elif isinstance(stints, dict):
            # Keyed by stint number
            keys = sorted(stints.keys(), key=lambda k: int(k) if str(k).isdigit() else 0)
            if keys:
                last_stint = stints[keys[-1]]
                if isinstance(last_stint, dict):
                    current_compound = last_stint.get("Compound") or "—"
                    tyre_laps = str(last_stint.get("TotalLaps") or "—")

        in_pit = bool(line.get("InPit") or line.get("PitOut"))
        retired = bool(line.get("Retired") or line.get("Stopped"))
        status_flag = "PIT" if in_pit else ("OUT" if retired else "")

        rows.append({
            "driverNumber": str(racing_number),
            "position": position or 99,
            "name": str(name),
            "abbr": str(abbr),
            "team": str(team),
            "teamColour": team_colour,
            "gapToBestText": gap_leader,
            "interval": gap_ahead,
            "lastLap": last_lap,
            "bestLap": best_lap,
            "sector1": sector_vals[0],
            "sector2": sector_vals[1],
            "sector3": sector_vals[2],
            "compound": current_compound,
            "tyreLaps": tyre_laps,
            "statusFlag": status_flag,
        })

    rows.sort(key=lambda r: int(r.get("position") or 99))
    for idx, row in enumerate(rows, 1):
        row["practiceRank"] = idx
    return rows


def _extract_session_info(state: Dict[str, Any]) -> Dict[str, str]:
    si = state.get("SessionInfo") or {}
    if isinstance(si, str):
        try:
            si = json.loads(si)
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            si = {}
    meeting = si.get("Meeting") or {}
    if isinstance(meeting, str):
        try:
            meeting = json.loads(meeting)
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            meeting = {}
    return {
        "sessionName": str(si.get("Name") or si.get("Type") or "Live Session"),
        "sessionType": str(si.get("Type") or "Race"),
        "meeting": str(
            meeting.get("OfficialName") or meeting.get("Name") or "Race Weekend"
        ),
    }


def _extract_rc_messages(state: Dict[str, Any]) -> List[Dict[str, Any]]:
    rc = state.get("RaceControlMessages") or {}
    if isinstance(rc, str):
        try:
            rc = json.loads(rc)
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            return []
    msgs = rc.get("Messages") or []
    if isinstance(msgs, dict):
        msgs = list(msgs.values())
    return msgs if isinstance(msgs, list) else []


def _extract_lap_count(state: Dict[str, Any]) -> Tuple[Optional[int], Optional[int]]:
    lc = state.get("LapCount") or {}
    if isinstance(lc, str):
        try:
            lc = json.loads(lc)
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            return None, None
    current = _as_int(lc.get("CurrentLap"))
    total = _as_int(lc.get("TotalLaps"))
    return current, total


# ---------------------------------------------------------------------------
# Public payload builders
# ---------------------------------------------------------------------------

def build_live_timing_payload() -> Optional[Dict[str, Any]]:
    """
    Build a live-timing payload from MultiViewer's local GraphQL API.
    Returns None if MultiViewer is not running or has no data.
    """
    if not is_available():
        return None

    state = _fetch_timing_state()
    if not state:
        return None

    rows = _extract_timing_rows(state)
    if not rows:
        return None

    info = _extract_session_info(state)
    rc_msgs = _extract_rc_messages(state)
    current_lap, total_laps = _extract_lap_count(state)

    lap_label = ""
    if current_lap and total_laps:
        lap_label = f"LAP {current_lap}/{total_laps}"
    elif current_lap:
        lap_label = f"LAP {current_lap}"

    # Build HTML table
    rows_html = (
        '<div class="timing-row-header">'
        '<div>POS</div>'
        '<div>DRIVER</div>'
        '<div class="r">INTERVAL</div>'
        '<div class="r">GAP TO LEAD</div>'
        '<div class="r">LAST LAP</div>'
        '<div class="r">TYRE</div>'
        '</div>'
    )
    for row in rows:
        colour = row.get("teamColour") or "#ffffff"
        status = row.get("statusFlag") or ""
        status_html = f' <span class="mv-status">{_esc(status)}</span>' if status else ""
        rows_html += (
            f'<div class="timing-row">'
            f'<div class="timing-pos">{_esc(row["position"])}</div>'
            f'<div class="timing-driver" style="border-left:3px solid {_esc(colour)}">'
            f'{_esc(row["abbr"])}{status_html}</div>'
            f'<div class="timing-gap">{_esc(row["interval"])}</div>'
            f'<div class="timing-interval">{_esc(row["gapToBestText"])}</div>'
            f'<div class="timing-stint">{_esc(row["lastLap"])}</div>'
            f'<div class="timing-stint">{_esc(row["compound"])}</div>'
            f'</div>'
        )

    # Race Control
    rc_html = ""
    sorted_msgs = sorted(rc_msgs, key=lambda m: str(m.get("Utc") or m.get("Date") or ""), reverse=True)[:5]
    for msg in sorted_msgs:
        text = str(msg.get("Message") or "")
        utc = str(msg.get("Utc") or msg.get("Date") or "")
        time_str = ""
        if utc:
            try:
                from datetime import datetime
                dt = datetime.fromisoformat(utc.replace("Z", "+00:00"))
                time_str = dt.strftime("%H:%M:%S")
            except Exception:
                logger.debug("Suppressed error in %s", __name__, exc_info=True)
                time_str = utc[:8]
        rc_html += f'<div class="rc-msg"><span class="rc-time">{_esc(time_str)}</span> {_esc(text)}</div>'

    content_html = rows_html
    if rc_html:
        content_html += f'<div class="rc-wrap">{rc_html}</div>'

    return {
        "ok": True,
        "isLive": True,
        "isAuthenticLive": True,
        "mode": "multiviewer_live",
        "provider": "MultiViewer",
        "dataSourceLabel": "MULTIVIEWER LIVE",
        "sessionName": info["sessionName"],
        "sessionType": info["sessionType"],
        "meeting": info["meeting"],
        "lapLabel": lap_label,
        "contentHtml": content_html,
        "drivers": rows,
        "generatedAt": time.time(),
        "cachedFrame": False,
        "confidencePct": 95,
    }


def build_practice_payload() -> Optional[Dict[str, Any]]:
    """
    Build a practice live-timing payload from MultiViewer.
    Returns None if MultiViewer is not running or session is not practice.
    """
    if not is_available():
        return None

    state = _fetch_timing_state()
    if not state:
        return None

    info = _extract_session_info(state)
    session_type = info.get("sessionType", "").lower()
    session_name = info.get("sessionName", "").lower()
    is_practice = any(k in session_type or k in session_name for k in ("practice", "fp1", "fp2", "fp3"))
    if not is_practice:
        return None

    rows = _extract_timing_rows(state)
    if not rows:
        return None

    # Sort by best lap for practice
    def best_lap_sort(r: Dict[str, Any]) -> Tuple[bool, str]:
        bl = r.get("bestLap") or "—"
        return (bl == "—", bl)

    rows.sort(key=best_lap_sort)
    for idx, row in enumerate(rows, 1):
        row["practiceRank"] = idx

    return {
        "ok": True,
        "isLive": True,
        "isAuthenticLive": True,
        "mode": "multiviewer_live",
        "provider": "MultiViewer",
        "dataAgeLabel": "MULTIVIEWER LIVE",
        "dataSourceLabel": "MULTIVIEWER LIVE",
        "sessionName": info["sessionName"],
        "sessionType": info["sessionType"],
        "meeting": info["meeting"],
        "trackCode": "LIVE",
        "bestOverall": rows[0].get("bestLap") or "—" if rows else "—",
        "generatedAt": time.time(),
        "cachedFrame": False,
        "drivers": rows,
        "confidencePct": 95,
    }


def build_location_payload() -> List[Dict[str, Any]]:
    """Return latest car positions from MultiViewer."""
    if not is_available():
        return []
    positions = _fetch_positions()
    if not positions:
        return []
    latest: Dict[str, Dict[str, Any]] = {}
    for entry in positions:
        if not isinstance(entry, dict):
            continue
        entries = entry.get("Entries") or entry.get("entries") or [entry]
        for r in (entries if isinstance(entries, list) else []):
            if not isinstance(r, dict):
                continue
            dn = str(r.get("RacingNumber") or r.get("DriverNo") or r.get("driver_number") or "")
            x = r.get("X") or r.get("x")
            y = r.get("Y") or r.get("y")
            if dn and x is not None and y is not None:
                latest[dn] = {
                    "driver_number": dn,
                    "x": x,
                    "y": y,
                    "date": r.get("Utc") or r.get("date"),
                }
    return list(latest.values())
