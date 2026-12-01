from __future__ import annotations

import math
import time
import urllib.parse
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, List, Optional

from .cache import API_CACHE
from .config import OPENF1, OPENF1_API_KEY, ALLOW_OPENF1_LIVE_WITHOUT_KEY
from .http_client import safe_http_json
from .sessions import latest_race_session_backend
from .track_codes import get_track_code_from_session
from . import livef1_provider
from . import multiviewer_provider
import logging
logger = logging.getLogger("f1_app")


def iso_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def normalize_points_with_bounds(rows: List[Dict[str, Any]], bounds: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Normalize raw OpenF1 x/y coordinates to px/py pixel space."""
    min_x = float(bounds.get("minX") or 0)
    max_x = float(bounds.get("maxX") or 1)
    min_y = float(bounds.get("minY") or 0)
    max_y = float(bounds.get("maxY") or 1)
    width = float(bounds.get("width") or 1000)
    height = float(bounds.get("height") or 700)
    pad = float(bounds.get("pad") or 50)

    dx = max(max_x - min_x, 1.0)
    dy = max(max_y - min_y, 1.0)
    inner_w = max(width - pad * 2, 1.0)
    inner_h = max(height - pad * 2, 1.0)

    cars = []
    for row in rows:
        try:
            x = float(row.get("x"))
            y = float(row.get("y"))
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            continue

        px = pad + ((x - min_x) / dx) * inner_w
        py = pad + (1.0 - ((y - min_y) / dy)) * inner_h

        cars.append({
            "driverNumber": row.get("driver_number"),
            "x": x,
            "y": y,
            "px": round(max(0, min(width, px)), 2),
            "py": round(max(0, min(height, py)), 2),
            "date": row.get("date"),
        })
    return cars


def latest_location_by_driver(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    latest: Dict[Any, Dict[str, Any]] = {}
    for row in rows or []:
        dn = row.get("driver_number")
        if dn is None:
            continue
        prev = latest.get(dn)
        if prev is None or str(row.get("date") or "") > str(prev.get("date") or ""):
            latest[dn] = row
    return list(latest.values())


def normalize_track_points(
    rows: List[Dict[str, Any]], width: int = 1000, height: int = 700, pad: int = 50
) -> Dict[str, Any]:
    """Compute bounds from raw rows and return normalized px/py points."""
    raw = []
    for r in rows or []:
        try:
            x = float(r.get("x"))
            y = float(r.get("y"))
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            continue
        if math.isfinite(x) and math.isfinite(y):
            raw.append({
                "x": x,
                "y": y,
                "driver_number": r.get("driver_number"),
                "date": r.get("date"),
            })

    if not raw:
        return {"ok": False, "points": [], "bounds": None}

    xs = [p["x"] for p in raw]
    ys = [p["y"] for p in raw]
    bounds = {
        "minX": min(xs), "maxX": max(xs),
        "minY": min(ys), "maxY": max(ys),
        "width": width, "height": height, "pad": pad,
    }
    points = normalize_points_with_bounds(raw, bounds)
    return {"ok": True, "points": points, "bounds": bounds}


def sort_track_points_for_outline(points: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not points:
        return []
    cx = sum(float(p["px"]) for p in points) / len(points)
    cy = sum(float(p["py"]) for p in points) / len(points)
    return sorted(points, key=lambda p: math.atan2(float(p["py"]) - cy, float(p["px"]) - cx))


def simplify_track_points(points: List[Dict[str, Any]], max_points: int = 350) -> List[Dict[str, Any]]:
    if len(points) <= max_points:
        return points
    step = max(1, math.ceil(len(points) / max_points))
    return points[::step]


def build_track_shape_backend(track_code: Optional[str] = None) -> Dict[str, Any]:
    """Return static track metadata only.

    Do not try to reconstruct a circuit outline from recent OpenF1 location dots.
    Sorting car coordinates around a center creates fake ovals and distorted maps.
    The frontend should render /static/tracks/{code}.svg for the circuit outline,
    then overlay live cars only when a matching live session is active.
    """
    from .track_codes import normalize_track_code
    requested_track = normalize_track_code(track_code or "MIA")
    return {
        "ok": False,
        "trackCode": requested_track,
        "source": "static-svg-preferred",
        "points": [],
        "staticFallbackPath": f"/tracks/{requested_track}.svg",
        "generatedAt": time.time(),
    }

def build_live_location_backend(track_code: Optional[str] = None) -> Dict[str, Any]:
    from .track_codes import normalize_track_code
    requested_track = normalize_track_code(track_code or "") if track_code else None

    # 1. MultiViewer local API
    mv_rows = multiviewer_provider.build_location_payload()
    if mv_rows:
        norm = normalize_track_points(mv_rows)
        return {
            "ok": True,
            "isLive": True,
            "isAuthenticLive": True,
            "sessionKey": "multiviewer",
            "trackCode": requested_track or "LIVE",
            "source": "multiviewer-position",
            "mode": "multiviewer_live",
            "provider": "MultiViewer",
            "generatedAt": time.time(),
            "cachedFrame": False,
            "trackShapeAvailable": bool(norm.get("bounds")),
            "coordinateConfidence": "MULTIVIEWER_LIVE" if norm.get("points") else "NO_RECENT_LOCATION",
            "cars": norm.get("points") or [],
        }

    # 2. F1 live timing (or a replay): cars and outline share one scale, and
    #    the outline is drawn from the cars' own path, so they always line up.
    frame = livef1_provider.live_map_frame()
    if frame:
        st = livef1_provider.status()
        replay = st.get("mode") == "replay"
        return {
            "ok": True,
            "isLive": True,
            "isAuthenticLive": not replay,
            "isReplay": replay,
            "sessionKey": "replay" if replay else "f1-live",
            "trackCode": requested_track or "LIVE",
            "source": "f1-replay" if replay else "f1-live-position",
            "mode": st.get("mode"),
            "provider": "F1 Live Timing",
            "generatedAt": time.time(),
            "cachedFrame": False,
            "trackShapeAvailable": bool(frame.get("outline")),
            "outline": frame.get("outline") or [],
            "outlineVersion": frame.get("outlineVersion"),
            "outlineComplete": frame.get("outlineComplete"),
            "coordinateConfidence": "SHARED_SCALE",
            "cars": frame.get("cars") or [],
        }
    if livef1_provider.status().get("fresh") and livef1_provider.status().get("positionsAvailable") is False:
        # Timing is flowing but F1 only sends car positions to F1 TV subscribers.
        return {"ok": True, "isLive": True, "cars": [], "trackCode": requested_track or "LIVE",
                "source": "positions-need-f1tv", "positionsNeedF1TV": True,
                "trackShapeAvailable": False, "generatedAt": time.time()}

    session, is_live = latest_race_session_backend()

    if not session or not session.get("session_key"):
        return {"ok": False, "error": "No live or recent race session found", "trackCode": requested_track, "cars": [], "generatedAt": time.time()}

    sk = session.get("session_key")
    session_track = get_track_code_from_session(session)
    active_track = requested_track or session_track

    if not is_live:
        # No live session — do NOT return the completed race's track code.
        # The frontend will fall back to the RACE_SCHEDULE next-race flag.
        return {"ok": True, "isLive": False, "sessionKey": sk, "trackCode": None, "source": "no-live-session", "cars": [], "trackShapeAvailable": False, "coordinateConfidence": "NONE", "generatedAt": time.time()}

    if requested_track and requested_track != session_track:
        return {"ok": True, "isLive": False, "sessionKey": sk, "trackCode": requested_track, "source": "live-session-different-track", "cars": [], "trackShapeAvailable": False, "coordinateConfidence": "NONE", "generatedAt": time.time()}

    if not OPENF1_API_KEY and not ALLOW_OPENF1_LIVE_WITHOUT_KEY:
        return {"ok": True, "isLive": False, "isAuthenticLive": False, "sessionKey": sk, "trackCode": active_track, "source": "live-unavailable", "mode": "live_unavailable", "provider": "none", "cars": [], "trackShapeAvailable": False, "coordinateConfidence": "NONE", "generatedAt": time.time()}

    track_code = session_track

    cache_key = f"live-location:{sk}"
    cached = API_CACHE.get(cache_key)
    if cached is not None:
        cached["cachedFrame"] = True
        return cached

    lookback = datetime.now(timezone.utc) - timedelta(seconds=8)
    anchor_q = urllib.parse.quote(iso_utc(lookback), safe="")

    rows = safe_http_json(
        f"{OPENF1}/location?session_key={sk}&date>={anchor_q}",
        timeout=5.0,
        ttl=2.0,
    ) or []

    latest_rows = latest_location_by_driver(rows)

    norm = normalize_track_points(latest_rows)
    cars = norm.get("points") or []
    confidence = "LOW_FRAME_NORMALIZED" if cars else "NO_RECENT_LOCATION"
    bounds = norm.get("bounds")

    result = {
        "ok": True,
        "isLive": is_live,
        "sessionKey": sk,
        "trackCode": track_code,
        "source": "openf1-location",
        "generatedAt": time.time(),
        "cachedFrame": False,
        "trackShapeAvailable": bool(bounds),
        "coordinateConfidence": confidence,
        "cars": cars,
    }

    API_CACHE.set(cache_key, result, ttl=2.0)
    return result
