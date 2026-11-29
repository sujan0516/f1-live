"""
openf1_public.py
~~~~~~~~~~~~~~~~
Free, zero-config live-timing workaround using the public OpenF1 REST API
(https://api.openf1.org/v1).  No API key, no local proxy, no MongoDB required.

This module is the primary live-data fallback when:
  - The local OpenF1 proxy (127.0.0.1:8080) is unreachable, AND
  - livef1 is not producing fresh data.

Usage in the rest of the app is transparent: just call the helper functions
exported from this module — they all return the same dict shapes the rest of
the app already expects.
"""
from __future__ import annotations

import json
import logging
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, List, Optional, Tuple

try:
    import certifi
    _SSL_CTX = ssl.create_default_context(cafile=certifi.where())
except Exception:
    _SSL_CTX = ssl.create_default_context()

from .config import OPENF1_API_KEY

logger = logging.getLogger("f1_app.openf1_public")

from .config import OPENF1_API_KEY, OPENF1, OPENF1_PUBLIC

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------
# Try the local proxy first for true live data, fallback to public
PUBLIC_BASE = OPENF1

# How long to cache each endpoint class (seconds)
_TTL_SESSIONS  = 300.0   # sessions don't change mid-weekend
_TTL_DRIVERS   = 300.0
_TTL_LAPS      = 8.0
_TTL_INTERVALS = 5.0
_TTL_STINTS    = 10.0
_TTL_POS       = 3.0
_TTL_CAR       = 2.0
_TTL_RC        = 10.0
_TTL_WEATHER   = 60.0

# Back-off when we get rate-limited
_BACKOFF_LOCK  = threading.Lock()
_BACKOFF_UNTIL: float = 0.0   # epoch-second at which we may resume

# Simple in-process cache: key → (expires_at, value)
_CACHE: Dict[str, Tuple[float, Any]] = {}
_CACHE_LOCK = threading.Lock()


# ---------------------------------------------------------------------------
# Low-level HTTP
# ---------------------------------------------------------------------------

def _cache_get(key: str) -> Optional[Any]:
    with _CACHE_LOCK:
        item = _CACHE.get(key)
        if item and time.time() < item[0]:
            return item[1]
    return None


def _cache_set(key: str, value: Any, ttl: float) -> None:
    with _CACHE_LOCK:
        _CACHE[key] = (time.time() + ttl, value)


def _get(path: str, ttl: float = 30.0, timeout: float = 10.0) -> Optional[Any]:
    """Fetch *path* from the public OpenF1 API with caching and rate-limit back-off."""
    global _BACKOFF_UNTIL

    url = f"{PUBLIC_BASE}{path}"

    # Serve from cache first
    cached = _cache_get(url)
    if cached is not None:
        return cached

    # Back-off guard
    with _BACKOFF_LOCK:
        if time.time() < _BACKOFF_UNTIL:
            logger.debug("openf1_public: back-off active, serving None for %s", path)
            return None

    try:
        headers = {"User-Agent": "F1Dashboard/1.0 (free-tier public API)"}
        if OPENF1_API_KEY:
            headers["Authorization"] = f"Bearer {OPENF1_API_KEY}"

        bases = [PUBLIC_BASE]
        if PUBLIC_BASE != OPENF1_PUBLIC:
            bases.append(OPENF1_PUBLIC)

        data = None
        for base in bases:
            url = f"{base}{path}"
            req = urllib.request.Request(url, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=timeout, context=_SSL_CTX) as response:
                    data = json.loads(response.read().decode("utf-8"))
                    break
            except urllib.error.HTTPError as exc:
                if base == bases[-1]:
                    raise exc
            except urllib.error.URLError as exc:
                if base == bases[-1]:
                    raise exc

        _cache_set(url, data, ttl)
        logger.debug("openf1_public: fetched %s (%d rows)", path, len(data) if isinstance(data, list) else 1)
        return data

    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            with _BACKOFF_LOCK:
                _BACKOFF_UNTIL = time.time() + 30.0
            logger.warning("openf1_public: 429 rate-limited — backing off 30 s")
        elif exc.code == 401:
            try:
                err_msg = json.loads(exc.read().decode("utf-8")).get("detail", "Unauthorized")
            except Exception:
                logger.debug("Suppressed error in %s", __name__, exc_info=True)
                err_msg = "Unauthorized"
            logger.warning("openf1_public: HTTP 401 for %s - %s", path, err_msg)
            with _BACKOFF_LOCK:
                _BACKOFF_UNTIL = time.time() + 60.0
        elif exc.code == 404:
            _cache_set(url, [], ttl)
        else:
            logger.warning("openf1_public: HTTP %s for %s", exc.code, path)
        return None
    except Exception as exc:
        logger.debug("openf1_public: fetch error for %s: %s", path, exc)
        return None


# ---------------------------------------------------------------------------
# Session helpers
# ---------------------------------------------------------------------------

def _parse_dt(value: Any) -> Optional[datetime]:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        return None


def get_sessions(year: int = 2025) -> List[Dict[str, Any]]:
    data = _get(f"/sessions?year={year}", ttl=_TTL_SESSIONS)
    return data if isinstance(data, list) else []


def find_current_session(year: int = 2025) -> Tuple[Optional[Dict[str, Any]], bool]:
    """Return (session_dict, is_live).  Tries current year, then previous year."""
    now = datetime.now(timezone.utc)

    for try_year in (year, year - 1):
        sessions = get_sessions(try_year)
        live: List[Dict[str, Any]] = []
        recent: List[Dict[str, Any]] = []
        for s in sessions:
            start = _parse_dt(s.get("date_start"))
            end = _parse_dt(s.get("date_end"))
            if not start:
                continue
            if end and start <= now <= end + timedelta(minutes=30):
                live.append(s)
            elif end and end < now and end > now - timedelta(hours=4):
                recent.append(s)

        if live:
            live.sort(key=lambda x: _parse_dt(x.get("date_start")) or datetime.min.replace(tzinfo=timezone.utc))
            return live[-1], True
        if recent:
            recent.sort(key=lambda x: _parse_dt(x.get("date_start")) or datetime.min.replace(tzinfo=timezone.utc))
            return recent[-1], False

    return None, False


def find_latest_session_of_type(
    session_type: str = "Race",
    year: int = 2025,
) -> Tuple[Optional[Dict[str, Any]], bool]:
    now = datetime.now(timezone.utc)
    sessions = get_sessions(year)
    candidates: List[Dict[str, Any]] = []
    for s in sessions:
        stype = str(s.get("session_type") or s.get("session_name") or "").lower()
        if session_type.lower() not in stype:
            continue
        start = _parse_dt(s.get("date_start"))
        if start and start <= now:
            candidates.append(s)
    if not candidates:
        return None, False
    candidates.sort(key=lambda x: _parse_dt(x.get("date_start")) or datetime.min.replace(tzinfo=timezone.utc))
    sess = candidates[-1]
    start = _parse_dt(sess.get("date_start"))
    end = _parse_dt(sess.get("date_end"))
    is_live = bool(start and end and start <= now <= end + timedelta(minutes=30))
    return sess, is_live


def find_latest_practice_session(year: int = 2025) -> Tuple[Optional[Dict[str, Any]], bool, str]:
    now = datetime.now(timezone.utc)
    sessions = get_sessions(year)
    practice_sessions: List[Dict[str, Any]] = []
    for s in sessions:
        stype = str(s.get("session_type") or s.get("session_name") or "").lower()
        if not any(k in stype for k in ("practice", "fp1", "fp2", "fp3")):
            continue
        start = _parse_dt(s.get("date_start"))
        if not start or start > now + timedelta(minutes=10):
            continue
        if start < now - timedelta(days=7):
            continue
        practice_sessions.append(s)

    if not practice_sessions:
        return None, False, "NO PRACTICE"

    practice_sessions.sort(
        key=lambda x: _parse_dt(x.get("date_start")) or datetime.min.replace(tzinfo=timezone.utc)
    )
    sess = practice_sessions[-1]
    start = _parse_dt(sess.get("date_start"))
    end = _parse_dt(sess.get("date_end"))
    is_live = bool(start and end and start <= now <= end + timedelta(minutes=30))
    return sess, is_live, "LIVE" if is_live else "RECENT PRACTICE"


# ---------------------------------------------------------------------------
# Data fetchers
# ---------------------------------------------------------------------------

def get_drivers(session_key: Any) -> List[Dict[str, Any]]:
    data = _get(f"/drivers?session_key={session_key}", ttl=_TTL_DRIVERS)
    return data if isinstance(data, list) else []


def get_intervals(session_key: Any) -> List[Dict[str, Any]]:
    data = _get(f"/intervals?session_key={session_key}", ttl=_TTL_INTERVALS)
    return data if isinstance(data, list) else []


def get_stints(session_key: Any) -> List[Dict[str, Any]]:
    data = _get(f"/stints?session_key={session_key}", ttl=_TTL_STINTS)
    return data if isinstance(data, list) else []


def get_laps(session_key: Any) -> List[Dict[str, Any]]:
    data = _get(f"/laps?session_key={session_key}", ttl=_TTL_LAPS)
    return data if isinstance(data, list) else []


def get_positions(session_key: Any) -> List[Dict[str, Any]]:
    data = _get(f"/position?session_key={session_key}", ttl=_TTL_POS)
    return data if isinstance(data, list) else []


def get_car_data_recent(session_key: Any, lookback_minutes: int = 5) -> List[Dict[str, Any]]:
    now = datetime.now(timezone.utc)
    lookback = now - timedelta(minutes=lookback_minutes)
    anchor_q = urllib.parse.quote(lookback.isoformat().replace("+00:00", "Z"), safe="")
    data = _get(f"/car_data?session_key={session_key}&date>={anchor_q}", ttl=_TTL_CAR)
    return data if isinstance(data, list) else []


def get_race_control(session_key: Any) -> List[Dict[str, Any]]:
    data = _get(f"/race_control?session_key={session_key}", ttl=_TTL_RC)
    return data if isinstance(data, list) else []


def get_weather(session_key: Any) -> List[Dict[str, Any]]:
    data = _get(f"/weather?session_key={session_key}", ttl=_TTL_WEATHER)
    return data if isinstance(data, list) else []


def get_location_recent(session_key: Any, lookback_minutes: int = 2) -> List[Dict[str, Any]]:
    now = datetime.now(timezone.utc)
    lookback = now - timedelta(minutes=lookback_minutes)
    anchor_q = urllib.parse.quote(lookback.isoformat().replace("+00:00", "Z"), safe="")
    data = _get(f"/location?session_key={session_key}&date>={anchor_q}", ttl=_TTL_POS)
    return data if isinstance(data, list) else []


# ---------------------------------------------------------------------------
# Latest-by-driver helper
# ---------------------------------------------------------------------------

def _latest_by_driver(rows: List[Dict[str, Any]]) -> Dict[Any, Dict[str, Any]]:
    result: Dict[Any, Dict[str, Any]] = {}
    for row in rows or []:
        dn = row.get("driver_number")
        if dn is None:
            continue
        prev = result.get(dn)
        if prev is None or str(row.get("date") or "") >= str(prev.get("date") or ""):
            result[dn] = row
    return result


# ---------------------------------------------------------------------------
# Lap-time formatting helpers
# ---------------------------------------------------------------------------

def _float_or_none(value: Any) -> Optional[float]:
    try:
        import math
        v = float(value)
        return v if math.isfinite(v) and v > 0 else None
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        return None


def _format_lap(seconds: Any) -> str:
    s = _float_or_none(seconds)
    if s is None:
        return "—"
    m = int(s // 60)
    r = s - m * 60
    return f"{m}:{r:06.3f}" if m > 0 else f"{s:.3f}"


def _best_last_lap_by_driver(laps: List[Dict[str, Any]]) -> Dict[Any, Dict[str, Any]]:
    by_driver: Dict[Any, Dict[str, Any]] = {}
    for lap in laps or []:
        dn = lap.get("driver_number")
        if dn is None:
            continue
        try:
            lap_number = int(float(lap.get("lap_number") or 0))
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            lap_number = 0
        lap_duration = _float_or_none(lap.get("lap_duration"))
        info = by_driver.setdefault(dn, {
            "bestLap": None, "bestLapRaw": None, "bestLapNumber": None,
            "lastLap": None,  "lastLapRaw": None,  "lastLapNumber": None,
            "sector1": None, "sector2": None, "sector3": None,
        })
        if lap_number >= int(info.get("lastLapNumber") or 0):
            info["lastLap"] = _format_lap(lap_duration)
            info["lastLapRaw"] = lap_duration
            info["lastLapNumber"] = lap_number
            info["sector1"] = _format_lap(lap.get("duration_sector_1"))
            info["sector2"] = _format_lap(lap.get("duration_sector_2"))
            info["sector3"] = _format_lap(lap.get("duration_sector_3"))
        if lap_duration is not None:
            prev = info.get("bestLapRaw")
            if prev is None or lap_duration < float(prev):
                info["bestLap"] = _format_lap(lap_duration)
                info["bestLapRaw"] = lap_duration
                info["bestLapNumber"] = lap_number
    return by_driver


# ---------------------------------------------------------------------------
# HTML escape
# ---------------------------------------------------------------------------

def _esc(value: Any) -> str:
    return str(value if value is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


# ---------------------------------------------------------------------------
# High-level payload builders
# ---------------------------------------------------------------------------

def build_live_timing_payload(year: int = 2025) -> Optional[Dict[str, Any]]:
    """Build a live-timing payload from the public OpenF1 API.
    Returns None when no usable session is found or data is unavailable.
    """
    sess, is_live = find_current_session(year=year)
    if not sess:
        # Fallback to last race if no current session
        sess, is_live = find_latest_session_of_type("Race", year=year)
        if not sess:
            return None

    sk = sess.get("session_key")
    if not sk:
        return None

    drivers  = get_drivers(sk)
    intervals = get_intervals(sk)
    stints   = get_stints(sk)
    rc       = get_race_control(sk)

    if not drivers:
        return None

    driver_map: Dict[Any, Dict[str, Any]] = {
        d.get("driver_number"): {
            "name":    d.get("full_name") or d.get("name_acronym") or f"#{d.get('driver_number')}",
            "acronym": d.get("name_acronym") or str(d.get("driver_number")),
            "team":    d.get("team_name") or "Unknown",
            "color":   ("#" + str(d.get("team_colour") or "").lstrip("#")) if d.get("team_colour") else "#ffffff",
        }
        for d in drivers if d.get("driver_number") is not None
    }

    latest_intervals = _latest_by_driver(intervals)
    latest_stints    = _latest_by_driver(stints)

    def _gap_key(x: Dict[str, Any]) -> float:
        raw = x.get("gap_to_leader")
        if isinstance(raw, str) and raw.lower() in ("leader", "0", ""):
            return 0.0
        try:
            return float(str(raw or "999").replace("+", "").strip())
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            return 999.0

    sorted_drivers = sorted(latest_intervals.values(), key=_gap_key)
    if not sorted_drivers:
        # Fallback: list all drivers without gap data
        sorted_drivers = [{"driver_number": d.get("driver_number")} for d in drivers]

    rows_html = (
        '<div class="timing-row-header">'
        '<div>POS</div>'
        '<div>DRIVER</div>'
        '<div class="r">GAP TO AHEAD</div>'
        '<div class="r">GAP TO LEADER</div>'
        '<div class="r">TYRE STINT</div>'
        '</div>'
    )
    for idx, interval in enumerate(sorted_drivers):
        dn = interval.get("driver_number")
        d_info = driver_map.get(dn, {"name": f"#{dn}", "team": "Unknown", "acronym": str(dn), "color": "#fff"})
        stint  = latest_stints.get(dn, {})
        gap    = interval.get("gap_to_car_ahead") or "—"
        lead   = interval.get("gap_to_leader") or "—"
        rows_html += (
            f'<div class="timing-row">'
            f'<div class="timing-pos">{idx + 1}</div>'
            f'<div class="timing-driver" style="border-left:3px solid {_esc(d_info["color"])}">'
            f'{_esc(d_info["acronym"])}</div>'
            f'<div class="timing-gap">{_esc(gap)}</div>'
            f'<div class="timing-interval">{_esc(lead)}</div>'
            f'<div class="timing-stint">{_esc(stint.get("compound","—"))} ({_esc(stint.get("tyre_age_at_start","0"))})</div>'
            f'</div>'
        )

    # Race Control messages
    rc_html = ""
    for msg in sorted(rc, key=lambda x: x.get("date", ""), reverse=True)[:5]:
        m_text = msg.get("message") or ""
        m_date_str = str(msg.get("date") or "")
        time_str = ""
        try:
            dt = datetime.fromisoformat(m_date_str.replace("Z", "+00:00"))
            time_str = dt.strftime("%H:%M:%S")
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            pass
        rc_html += f'<div class="rc-msg"><span class="rc-time">{time_str}</span> {_esc(m_text)}</div>'

    if not is_live:
        content_html = (
            '<div class="ai-box" style="margin-top:20px;">'
            '<div class="ai-box-hdr"><div class="ai-dot">📡</div>NO LIVE SESSION ACTIVE</div>'
            '<div class="ai-txt"><p>LiveF1 is running and listening. Data will appear automatically when a session goes live.</p>'
            '<p>To view the final results of the most recent session, check the <strong>Last Ended</strong> tab.</p></div>'
            '</div>'
        )
    else:
        content_html = rows_html + (f'<div class="rc-wrap">{rc_html}</div>' if rc_html else "")

    return {
        "ok":              True,
        "isLive":          is_live,
        "isAuthenticLive": True,
        "mode":            "openf1_public_live" if is_live else "openf1_public_recent",
        "provider":        "OpenF1 Public API",
        "dataSourceLabel": "OPENF1 LIVE" if is_live else "OPENF1 RECENT",
        "sessionName":     sess.get("session_name") or "Race",
        "meeting":         sess.get("meeting_name") or sess.get("meeting_official_name") or "Race Weekend",
        "contentHtml":     content_html,
        "drivers":         [
            {
                "driverNumber": d.get("driver_number"),
                "position":     idx + 1,
                "name":         driver_map.get(d.get("driver_number"), {}).get("name", ""),
                "abbr":         driver_map.get(d.get("driver_number"), {}).get("acronym", ""),
                "team":         driver_map.get(d.get("driver_number"), {}).get("team", ""),
                "gapToBestText": _latest_by_driver(intervals).get(d.get("driver_number"), {}).get("gap_to_leader") or "—",
                "interval":     _latest_by_driver(intervals).get(d.get("driver_number"), {}).get("gap_to_car_ahead") or "—",
            }
            for idx, d in enumerate(drivers)
        ],
        "generatedAt":     time.time(),
        "cachedFrame":     False,
        "confidencePct":   90 if is_live else 70,
    }


def build_live_qualifying_payload(year: int = 2025) -> Optional[Dict[str, Any]]:
    """Build a qualifying AI predictor payload from public OpenF1 API."""
    sess, is_live = find_current_session(year=year)
    if not sess:
        sess, is_live = find_latest_session_of_type("Qualifying", year=year)
        if not sess:
            return None

    sk = sess.get("session_key")
    if not sk:
        return None

    drivers = get_drivers(sk)
    laps = get_laps(sk)
    
    if not drivers:
        return None

    driver_map: Dict[Any, Dict[str, Any]] = {
        d.get("driver_number"): {
            "name": d.get("full_name") or d.get("name_acronym") or f"#{d.get('driver_number')}",
            "acronym": d.get("name_acronym") or str(d.get("driver_number")),
            "team": d.get("team_name") or "Unknown",
            "color": ("#" + str(d.get("team_colour") or "").lstrip("#")) if d.get("team_colour") else "#ffffff",
        }
        for d in drivers if d.get("driver_number") is not None
    }
    
    best_s1, best_s2, best_s3 = 999.0, 999.0, 999.0
    s1_dn, s2_dn, s3_dn = None, None, None

    driver_bests: Dict[Any, float] = {}
    
    for lap in laps:
        dn = lap.get("driver_number")
        if dn is None: continue
        
        s1 = _float_or_none(lap.get("duration_sector_1"))
        s2 = _float_or_none(lap.get("duration_sector_2"))
        s3 = _float_or_none(lap.get("duration_sector_3"))
        
        if s1 and s1 < best_s1:
            best_s1, s1_dn = s1, dn
        if s2 and s2 < best_s2:
            best_s2, s2_dn = s2, dn
        if s3 and s3 < best_s3:
            best_s3, s3_dn = s3, dn
            
        lap_dur = _float_or_none(lap.get("lap_duration"))
        if lap_dur:
            if dn not in driver_bests or lap_dur < driver_bests[dn]:
                driver_bests[dn] = lap_dur
        
    ideal_lap_raw = 0.0
    if best_s1 < 999: ideal_lap_raw += best_s1
    if best_s2 < 999: ideal_lap_raw += best_s2
    if best_s3 < 999: ideal_lap_raw += best_s3
    
    ideal_lap_fmt = _format_lap(ideal_lap_raw) if ideal_lap_raw > 0 else "—"

    sector_colors = [
        {
            "s1": "purple" if s1_dn else "yellow",
            "s2": "purple" if s2_dn else "yellow",
            "s3": "purple" if s3_dn else "yellow",
        }
    ]

    sorted_dns = sorted([dn for dn in driver_bests.keys()], key=lambda x: driver_bests[x])
    
    top3 = []
    for dn in sorted_dns[:3]:
        d_info = driver_map.get(dn, {})
        gap_val = driver_bests[dn] - driver_bests[sorted_dns[0]]
        gap_str = f"+{gap_val:.3f}s" if gap_val > 0 else "LEADER"
        top3.append({
            "name": d_info.get("name", f"#{dn}"),
            "color": d_info.get("color", "#fff"),
            "bestLapFmt": _format_lap(driver_bests[dn]),
            "gap": gap_str
        })

    grid = []
    for idx, dn in enumerate(sorted_dns):
        d_info = driver_map.get(dn, {})
        gap_val = driver_bests[dn] - driver_bests[sorted_dns[0]]
        gap_str = f"+{gap_val:.3f}s" if gap_val > 0 else "LEADER"
        grid.append({
            "position": idx + 1,
            "name": d_info.get("name", f"#{dn}"),
            "color": d_info.get("color", "#fff"),
            "bestLap": _format_lap(driver_bests[dn]),
            "gap": gap_str
        })

    return {
        "ok": True,
        "isLive": is_live,
        "circuitId": sess.get("circuit_key") or "unknown",
        "circuitShort": sess.get("circuit_short_name") or "Circuit",
        "sessionName": sess.get("session_name") or "Qualifying",
        "idealLapFmt": ideal_lap_fmt,
        "sectorColors": sector_colors,
        "top3": top3,
        "grid": grid,
        "classified": grid
    }


def build_practice_payload(year: int = 2025) -> Optional[Dict[str, Any]]:
    """Build a practice live-timing payload from the public OpenF1 API."""
    sess, is_live, age_label = find_latest_practice_session(year=year)
    if not sess:
        return None

    sk = sess.get("session_key")
    if not sk:
        return None

    drivers   = get_drivers(sk)
    laps      = get_laps(sk)
    positions = get_positions(sk)
    car_data  = get_car_data_recent(sk)

    if not drivers:
        return None

    latest_pos = _latest_by_driver(positions)
    latest_car = _latest_by_driver(car_data)
    lap_info   = _best_last_lap_by_driver(laps)

    driver_map: Dict[Any, Dict[str, Any]] = {}
    for d in drivers:
        dn = d.get("driver_number")
        if dn is None:
            continue
        driver_map[dn] = {
            "driverNumber": dn,
            "name":         d.get("full_name") or d.get("broadcast_name") or d.get("name_acronym") or f"Driver {dn}",
            "abbr":         d.get("name_acronym") or str(dn),
            "team":         d.get("team_name") or "Unknown",
            "teamColor":    d.get("team_colour"),
            "headshot":     d.get("headshot_url"),
        }

    best_overall: Optional[float] = None
    for info in lap_info.values():
        raw = info.get("bestLapRaw")
        if raw is not None:
            if best_overall is None or float(raw) < float(best_overall):
                best_overall = float(raw)

    rows = []
    for dn, info in driver_map.items():
        pos_row = latest_pos.get(dn) or {}
        lap     = lap_info.get(dn) or {}
        car_row = latest_car.get(dn) or {}
        best_raw = lap.get("bestLapRaw")
        gap_to_best: Optional[float] = None
        if best_raw is not None and best_overall is not None:
            gap_to_best = float(best_raw) - float(best_overall)

        rows.append({
            "driverNumber":  dn,
            "name":          info["name"],
            "abbr":          info["abbr"],
            "team":          info["team"],
            "teamColor":     info.get("teamColor"),
            "headshot":      info.get("headshot"),
            "position":      pos_row.get("position"),
            "bestLap":       lap.get("bestLap") or "—",
            "bestLapRaw":    best_raw,
            "bestLapNumber": lap.get("bestLapNumber"),
            "lastLap":       lap.get("lastLap") or "—",
            "lastLapRaw":    lap.get("lastLapRaw"),
            "lastLapNumber": lap.get("lastLapNumber"),
            "sector1":       lap.get("sector1") or "—",
            "sector2":       lap.get("sector2") or "—",
            "sector3":       lap.get("sector3") or "—",
            "speed":         car_row.get("speed"),
            "throttle":      car_row.get("throttle"),
            "brake":         car_row.get("brake"),
            "drs":           car_row.get("drs"),
            "gapToBest":     gap_to_best,
            "gapToBestText": "—" if gap_to_best is None else f"+{gap_to_best:.3f}",
            "dataTimestamp": car_row.get("date") or pos_row.get("date"),
        })

    rows.sort(key=lambda r: (
        r["bestLapRaw"] is None,
        float(r["bestLapRaw"] or 999999),
        int(float(r["position"] or 99)),
        str(r["name"]),
    ))
    for idx, row in enumerate(rows, start=1):
        row["practiceRank"] = idx

    return {
        "ok":              True,
        "isLive":          is_live,
        "isAuthenticLive": True,
        "mode":            "openf1_public_live" if is_live else "openf1_public_recent",
        "provider":        "OpenF1 Public API",
        "dataAgeLabel":    age_label,
        "dataSourceLabel": "OPENF1 LIVE" if is_live else "OPENF1 RECENT",
        "sessionKey":      sk,
        "trackCode":       "LIVE",
        "meeting":         sess.get("meeting_name") or sess.get("meeting_official_name") or "Race Weekend",
        "sessionName":     sess.get("session_name") or "Practice",
        "sessionType":     sess.get("session_type") or "Practice",
        "dateStart":       sess.get("date_start"),
        "dateEnd":         sess.get("date_end"),
        "generatedAt":     time.time(),
        "cachedFrame":     False,
        "drivers":         rows,
        "bestOverall":     _format_lap(best_overall),
        "confidencePct":   90 if is_live else 70,
    }


def build_location_payload(year: int = 2025) -> List[Dict[str, Any]]:
    """Return latest car positions from the public OpenF1 API."""
    sess, is_live = find_current_session(year=year)
    if not sess:
        return []
    sk = sess.get("session_key")
    if not sk:
        return []
    rows = get_location_recent(sk)
    latest: Dict[Any, Dict[str, Any]] = {}
    for r in rows:
        dn = r.get("driver_number")
        if dn is None:
            continue
        latest[dn] = r
    return list(latest.values())
