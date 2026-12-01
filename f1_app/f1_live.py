"""F1 live timing: connection, state and replay.

How F1's feed works (and what this module does about it)
--------------------------------------------------------
* Subscribing returns a full snapshot of every topic; after that each message
  only carries what changed, e.g. {"Lines": {"44": {"Sectors": {"1": {...}}}}}.
  `merge()` applies those changes to a full copy of each topic, so the rest of
  the app always sees complete tables.
* "...z" topics (CarData.z, Position.z) are base64 + raw-deflate compressed.
* Since the 2025 Dutch GP, car positions (the map) and car telemetry are only
  sent to F1 TV subscribers. Timing, gaps, tyres, race control, track status
  and weather stay public.

Connection
----------
Uses the SignalR Core client from the `livef1` package, but signs in only when
F1 account details are available (F1_USERNAME / F1_PASSWORD, or a token saved
earlier by `livef1.login()`); never prompts. Without them it subscribes to the
public topics.

Replay
------
`start_replay()` plays a past session from F1's public archive
(livetiming.formula1.com/static) through the same state at any speed, so the
live screen can be tested outside race weekends. If the archive refuses car
positions without an F1 TV token, positions come from OpenF1's free
historical /location data instead.
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import math
import os
import re
import threading
import time
import urllib.parse
import urllib.request
import zlib
from array import array
from bisect import bisect_right
from datetime import datetime, timedelta, timezone
from typing import Any

logger = logging.getLogger("f1_app.live")

HUB_URL = "https://livetiming.formula1.com/signalrcore"
ARCHIVE_URL = "https://livetiming.formula1.com/static"
USER_AGENT = "BestHTTP"

PUBLIC_TOPICS = [
    "Heartbeat", "SessionInfo", "SessionStatus", "SessionData", "TrackStatus", "LapCount",
    "ExtrapolatedClock", "TimingData", "TimingAppData", "TimingStats", "DriverList",
    "RaceControlMessages", "WeatherData", "TopThree",
]
AUTH_TOPICS = ["Position.z", "CarData.z", "TeamRadio"]

# Map outline: a car's path becomes the outline once it closes a lap.
_MIN_STEP = 40.0          # ignore moves smaller than this (feed units ≈ 0.1 m)
_CLOSE_DIST = 600.0       # back within this distance of the start → lap closed
_MIN_LAP_POINTS = 150


# ── Feed decoding ─────────────────────────────────────────────────────────────

def decode_z(value: Any) -> Any:
    """Decode a compressed '.z' payload (base64 + raw deflate JSON)."""
    if not isinstance(value, str):
        return value
    raw = base64.b64decode(value)
    return json.loads(zlib.decompress(raw, -zlib.MAX_WBITS))


def merge(dst: Any, src: Any) -> Any:
    """Apply an F1 change message to the current value and return the result.

    Dicts merge key by key; a dict applied to a list updates items by index
    ("0", "1", …) or appends; {"_deleted": [...]} removes keys.
    """
    if isinstance(src, dict) and isinstance(dst, dict):
        for key in src.get("_deleted") or []:
            dst.pop(str(key), None)
        for k, v in src.items():
            if k == "_deleted":
                continue
            dst[k] = merge(dst.get(k), v) if k in dst else _plain(v)
        return dst
    if isinstance(src, dict) and isinstance(dst, list):
        for k, v in src.items():
            if k == "_deleted":
                continue
            try:
                i = int(k)
            except (TypeError, ValueError):
                continue
            if 0 <= i < len(dst):
                dst[i] = merge(dst[i], v)
            else:
                while len(dst) < i:
                    dst.append(None)
                dst.append(_plain(v))
        return dst
    return _plain(src)


def _plain(v: Any) -> Any:
    """Copy a change into a fresh value (dicts that look like lists stay dicts)."""
    if isinstance(v, dict):
        return {k: _plain(x) for k, x in v.items() if k != "_deleted"}
    if isinstance(v, list):
        return [_plain(x) for x in v]
    return v


# ── State ─────────────────────────────────────────────────────────────────────

class LiveState:
    """Merged topics, latest car positions and the track outline."""

    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.reset()

    def reset(self, mode: str = "live") -> None:
        with self.lock:
            self.topics: dict[str, Any] = {}
            self.positions: dict[str, dict[str, Any]] = {}
            self.last_message_at: float | None = None
            self.message_count = 0
            self.mode = mode
            self.session_key: Any = None
            self._paths: dict[str, list[tuple[float, float]]] = {}
            self.outline: list[tuple[float, float]] = []
            self.outline_version = 0
            self.bounds: list[float] | None = None  # minX, minY, maxX, maxY

    def set_car_positions(self, pos: dict[str, tuple[float, float]]) -> None:
        """Replace every car's position (replay from the position store)."""
        with self.lock:
            self.positions = {dn: {"driver_number": dn, "x": x, "y": y, "date": None, "status": None}
                              for dn, (x, y) in pos.items()}
            for x, y in pos.values():
                if self.bounds is None:
                    self.bounds = [x, y, x, y]
                else:
                    b = self.bounds
                    b[0], b[1], b[2], b[3] = min(b[0], x), min(b[1], y), max(b[2], x), max(b[3], y)

    def set_outline(self, pts: list[tuple[float, float]]) -> None:
        with self.lock:
            self.outline = list(pts)
            self.outline_version += 1
            self._paths = {}

    def clear_timing(self) -> None:
        """Forget timing tables and car positions but keep the traced track
        (used when seeking backwards in a replay)."""
        with self.lock:
            self.topics = {}
            self.positions = {}

    # topics -------------------------------------------------------------
    def apply(self, topic: str, data: Any, received_at: float | None = None) -> None:
        if topic.endswith(".z"):
            try:
                data = decode_z(data)
            except Exception:
                logger.debug("Could not decode %s", topic, exc_info=True)
                return
            topic = topic[:-2]
        with self.lock:
            if topic == "SessionInfo" and isinstance(data, dict):
                key = data.get("Key") or (data.get("Meeting") or {}).get("Key")
                if key and self.session_key and key != self.session_key:
                    self._reset_map()
                self.session_key = key or self.session_key
            if topic == "Position":
                self._apply_positions(data)
            elif topic == "CarData":
                self.topics["CarData"] = data  # latest sample only; large
            else:
                self.topics[topic] = merge(self.topics.get(topic), data) if topic in self.topics else _plain(data)
            self.last_message_at = received_at or time.time()
            self.message_count += 1

    def get(self, topic: str) -> Any:
        with self.lock:
            return self.topics.get(topic)

    # positions & outline ------------------------------------------------
    def _reset_map(self) -> None:
        self.positions = {}
        self._paths = {}
        self.outline = []
        self.outline_version += 1
        self.bounds = None

    def _apply_positions(self, data: Any) -> None:
        frames = (data or {}).get("Position") if isinstance(data, dict) else None
        if not isinstance(frames, list):
            return
        for frame in frames:
            ts = frame.get("Timestamp")
            for dn, e in (frame.get("Entries") or {}).items():
                if not isinstance(e, dict) or e.get("X") is None or e.get("Y") is None:
                    continue
                x, y = float(e["X"]), float(e["Y"])
                if x == 0 and y == 0:
                    continue  # car not on track yet
                self.add_position(str(dn), x, y, ts, e.get("Status"))

    def add_position(self, dn: str, x: float, y: float, ts: Any = None, status: Any = None) -> None:
        with self.lock:
            self.positions[dn] = {"driver_number": dn, "x": x, "y": y, "date": ts, "status": status}
            if self.bounds is None:
                self.bounds = [x, y, x, y]
            else:
                b = self.bounds
                b[0], b[1], b[2], b[3] = min(b[0], x), min(b[1], y), max(b[2], x), max(b[3], y)
            if self.outline:
                return
            # Every car traces its own path; the first to complete a lap
            # becomes the outline (cars parked in the garage never do).
            path = self._paths.setdefault(dn, [])
            if path:
                px, py = path[-1]
                if math.hypot(x - px, y - py) < _MIN_STEP:
                    return
                sx, sy = path[0]
                if len(path) >= _MIN_LAP_POINTS and math.hypot(x - sx, y - sy) < _CLOSE_DIST:
                    self.outline = path + [path[0]]
                    self.outline_version += 1
                    self._paths = {}
                    return
            path.append((x, y))
            if len(path) > 4000:  # never closed (e.g. pit lane); start over
                path.clear()

    def _frame_bounds(self, outline: list, cars: list) -> list[float] | None:
        """Map extent. Once the track is traced it is fixed to the track itself,
        so a stray position (bad GPS sample, car parked off the circuit) can't
        stretch the map and shrink the track into a corner."""
        if self.outline:
            xs = [p[0] for p in outline]; ys = [p[1] for p in outline]
            mx = (max(xs) - min(xs)) * 0.03; my = (max(ys) - min(ys)) * 0.03
            return [min(xs) - mx, min(ys) - my, max(xs) + mx, max(ys) + my]
        pts = [(p[0], p[1]) for p in outline] + [(c["x"], c["y"]) for c in cars]
        if len(pts) >= 20:
            # While tracing: ignore the outermost 2% so one bad sample can't dominate.
            xs = sorted(p[0] for p in pts); ys = sorted(p[1] for p in pts)
            k = max(0, int(len(pts) * 0.02))
            return [xs[k], ys[k], xs[-1 - k], ys[-1 - k]]
        return list(self.bounds) if self.bounds else None

    def map_frame(self, width: int = 1000, height: int = 700, pad: int = 40) -> dict[str, Any]:
        """Cars and outline in screen space, sharing one uniform scale."""
        with self.lock:
            # Until a lap closes, preview the longest path traced so far.
            longest = max(self._paths.values(), key=len) if self._paths else []
            pts_outline = list(self.outline or longest)
            cars = list(self.positions.values())
            version = self.outline_version
            b = self._frame_bounds(pts_outline, cars)
        if not b:
            return {"cars": [], "outline": [], "outlineVersion": version, "outlineComplete": False}
        dx, dy = max(b[2] - b[0], 1.0), max(b[3] - b[1], 1.0)
        scale = min((width - 2 * pad) / dx, (height - 2 * pad) / dy)
        ox = (width - dx * scale) / 2
        oy = (height - dy * scale) / 2

        def to_px(x: float, y: float) -> tuple[float, float]:
            return round(ox + (x - b[0]) * scale, 1), round(height - (oy + (y - b[1]) * scale), 1)

        out_cars = []
        for c in cars:
            px, py = to_px(c["x"], c["y"])
            out_cars.append({"driverNumber": c["driver_number"], "x": c["x"], "y": c["y"],
                             "px": px, "py": py, "date": c.get("date")})
        outline = [{"px": p[0], "py": p[1]} for p in (to_px(x, y) for x, y in pts_outline)]
        version = f"{version}:{round(scale, 6)}:{round(b[0])}:{round(b[1])}"
        return {"cars": out_cars, "outline": outline, "outlineVersion": version,
                "outlineComplete": bool(self.outline), "bounds": b}


STATE = LiveState()
_STATUS: dict[str, Any] = {"auth": "none", "lastError": None, "connected": False, "topics": [],
                           "replay": None, "positionsAvailable": None}


def status() -> dict[str, Any]:
    with STATE.lock:
        return {**_STATUS, "mode": STATE.mode, "lastMessageAt": STATE.last_message_at,
                "messageCount": STATE.message_count, "carsWithPosition": len(STATE.positions),
                "outlineComplete": bool(STATE.outline)}


# ── Authentication (optional) ─────────────────────────────────────────────────

def auth_headers() -> dict[str, str]:
    """Bearer header if F1 TV access is configured, else {}. Never prompts."""
    try:
        from livef1 import auth as lf_auth  # type: ignore
    except Exception:
        return {}
    try:
        saved = lf_auth.auth_header()
        if saved:
            _STATUS["auth"] = "f1tv"
            return saved
        user, pw = os.getenv("F1_USERNAME"), os.getenv("F1_PASSWORD")
        if user and pw:
            token = lf_auth.login(user, pw)
            _STATUS["auth"] = "f1tv"
            return token.header
    except Exception as exc:
        _STATUS["auth"] = "failed"
        _STATUS["lastError"] = f"F1 account sign-in failed: {exc}"
        logger.warning("F1 account sign-in failed; continuing with public data: %s", exc)
        return {}
    _STATUS["auth"] = "none"
    return {}


# ── Live connection ───────────────────────────────────────────────────────────

async def _stream_once(stop: threading.Event) -> None:
    from livef1.adapters.signalrcore import connect  # type: ignore
    from livef1.utils.exceptions import AuthenticationError  # type: ignore

    auth = auth_headers()
    topics = PUBLIC_TOPICS + (AUTH_TOPICS if auth else [])
    headers = {"User-Agent": USER_AGENT, **auth}
    try:
        conn = await connect(HUB_URL, headers)
    except AuthenticationError:
        if auth:
            raise
        _STATUS["lastError"] = ("F1 live timing refused an anonymous connection. "
                                "Set F1_USERNAME and F1_PASSWORD (F1 TV account) to connect.")
        _STATUS["auth"] = "required"
        raise
    async with conn:
        await conn.invoke("Subscribe", [topics])
        _STATUS.update({"connected": True, "topics": topics, "lastError": None,
                        "positionsAvailable": bool(auth)})
        if STATE.mode != "live":
            STATE.reset("live")
        logger.info("Live timing connected (%s); topics: %s", "F1 TV" if auth else "public", ", ".join(topics))
        async for frame in conn.messages():
            if stop.is_set():
                break
            if frame.get("type") == 3:  # Subscribe completion: snapshot of every topic
                for topic, data in (frame.get("result") or {}).items():
                    STATE.apply(topic, data)
            elif frame.get("target") == "feed":
                args = frame.get("arguments") or []
                if len(args) >= 2:
                    STATE.apply(args[0], args[1])
    _STATUS["connected"] = False


def run_live_once(stop: threading.Event) -> None:
    """Connect and stream until the server closes the connection or `stop` is set."""
    try:
        asyncio.run(_stream_once(stop))
    finally:
        _STATUS["connected"] = False


# ── Replay from F1's archive ──────────────────────────────────────────────────

_REPLAY: dict[str, Any] = {"thread": None, "stop": threading.Event()}

# Download/playback progress shown by the page's replay meter.
_PROGRESS: dict[str, Any] = {"stage": "idle"}


def _progress(**kw: Any) -> None:
    _PROGRESS.update(kw)
    if _PROGRESS.get("total"):
        _PROGRESS["percent"] = round(100.0 * _PROGRESS.get("step", 0) / _PROGRESS["total"])


def progress() -> dict[str, Any]:
    out = dict(_PROGRESS)
    if out.get("stage") in ("playing", "finished") and _STATUS.get("replay"):
        r = _STATUS["replay"]
        out.update({"positionSec": round(r.get("position") or 0), "durationSec": round(r.get("duration") or 0),
                    "speed": _REPLAY.get("speed", r.get("speed")), "paused": bool(_REPLAY.get("paused")), "meeting": r.get("meeting"), "session": r.get("session"),
                    "source": r.get("source")})
        if r.get("duration"):
            out["playPercent"] = round(100.0 * (r.get("position") or 0) / r["duration"])
        store = _REPLAY.get("store")
        if store is not None:
            out["positionsPercent"] = store.percent()
            out["buffered"] = [[round(a), round(b)] for a, b in store.loaded_ranges()]
    return out
_TIME_RE = re.compile(r"^(\d+):(\d+):(\d+(?:\.\d+)?)")


def _get(url: str, headers: dict[str, str] | None = None, timeout: float = 30.0) -> tuple[int, bytes]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
    try:
        import ssl
        try:
            import certifi
            ctx = ssl.create_default_context(cafile=certifi.where())
        except Exception:
            ctx = ssl.create_default_context()
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, b""


def _fold(s: Any) -> str:
    import unicodedata
    s = unicodedata.normalize("NFKD", str(s or ""))
    return "".join(ch for ch in s if not unicodedata.combining(ch)).lower()


def find_archive_session(year: int, meeting: str, session: str, headers: dict[str, str]) -> dict[str, Any]:
    code, body = _get(f"{ARCHIVE_URL}/{year}/Index.json", headers)
    if code != 200:
        raise RuntimeError(f"Archive index for {year} unavailable (HTTP {code})")
    index = json.loads(body.decode("utf-8-sig"))
    want_m, want_s = _fold(meeting), _fold(session)
    for m in index.get("Meetings") or []:
        names = " ".join(_fold(m.get(k)) for k in ("Name", "OfficialName", "Location"))
        names += " " + _fold((m.get("Country") or {}).get("Name"))
        if want_m not in names:
            continue
        for s in m.get("Sessions") or []:
            if _fold(s.get("Name")) == want_s and s.get("Path"):
                return {"meeting": m.get("Name"), "session": s.get("Name"), "path": s["Path"],
                        "start": s.get("StartDate"), "gmtOffset": s.get("GmtOffset"), "location": m.get("Location")}
    raise RuntimeError(f"No '{session}' session found for '{meeting}' in {year}")


def parse_stream(text: str, topic: str) -> list[tuple[float, str, Any]]:
    """Lines like '00:01:02.345{...}' → (seconds, topic, data)."""
    out = []
    for line in text.lstrip("﻿").splitlines():
        m = _TIME_RE.match(line)
        if not m:
            continue
        t = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
        payload = line[m.end():].strip()
        if not payload:
            continue
        try:
            data = json.loads(payload)
        except json.JSONDecodeError:
            continue
        out.append((t, topic, data))
    return out


def _session_start_utc(info: dict[str, Any]) -> datetime | None:
    try:
        local = datetime.fromisoformat(str(info.get("start")))
        h, m, *_ = str(info.get("gmtOffset") or "00:00:00").lstrip("+").split(":")
        sign = -1 if str(info.get("gmtOffset") or "").startswith("-") else 1
        return (local - sign * timedelta(hours=int(h), minutes=int(m))).replace(tzinfo=timezone.utc)
    except Exception:
        return None


def _archive_events(year: int, meeting: str, session: str, headers: dict[str, str]
                    ) -> tuple[dict[str, Any], list[tuple[float, str, Any]], list[str]]:
    topics = PUBLIC_TOPICS + ["Position.z"]
    _progress(source="F1 archive", step=0, total=len(topics) + 1, label="Finding the session", rows=0, bytes=0)
    info = find_archive_session(year, meeting, session, headers)
    base = f"{ARCHIVE_URL}/{info['path']}"
    events: list[tuple[float, str, Any]] = []
    skipped: list[str] = []
    for k, topic in enumerate(topics, start=1):
        _progress(step=k, label=topic)
        code, body = _get(f"{base}{topic}.jsonStream", headers)
        if code == 200 and body:
            parsed = parse_stream(body.decode("utf-8-sig", errors="replace"), topic)
            events += parsed
            _progress(rows=_PROGRESS.get("rows", 0) + len(parsed), bytes=_PROGRESS.get("bytes", 0) + len(body))
        else:
            skipped.append(f"{topic} (HTTP {code})")
    if not events:
        raise RuntimeError("The archive returned no data for this session")
    return info, events, skipped


def start_replay(year: int, meeting: str, session: str = "Race", speed: float = 10.0,
                 start_minute: float = 0.0, background: bool = False, session_key: Any = None) -> dict[str, Any]:
    """Load a past session and start playing it into STATE.

    Source: F1's archive when it's accessible (it needs an F1 TV token since
    2026), otherwise OpenF1's free historical data converted to the same
    format. Car positions for the map come from OpenF1 while playing if the
    archive didn't provide them.

    With background=True the download runs in a thread and this returns at
    once; follow it with progress().
    """
    stop_replay()
    _PROGRESS.clear()
    _progress(stage="downloading", step=0, total=1, label="Starting", rows=0, bytes=0,
              meeting=meeting, session=session, startedAt=time.time())
    if background:
        def job() -> None:
            try:
                _prepare_and_play(year, meeting, session, speed, start_minute, session_key)
            except Exception as exc:
                logger.warning("Replay failed: %s", exc)
                _progress(stage="error", error=str(exc))
        th = threading.Thread(target=job, name="f1-replay-download", daemon=True)
        _REPLAY["thread"] = th
        th.start()
        return progress()
    try:
        return _prepare_and_play(year, meeting, session, speed, start_minute, session_key)
    except Exception as exc:
        _progress(stage="error", error=str(exc))
        raise


def _prepare_and_play(year: int, meeting: str, session: str, speed: float, start_minute: float,
                      session_key: Any = None) -> dict[str, Any]:
    headers = auth_headers()
    skipped: list[str] = []
    source = "f1-archive"
    try:
        info, events, skipped = _archive_events(year, meeting, session, headers)
    except Exception as exc:
        logger.info("F1 archive unavailable (%s); replaying from OpenF1", exc)
        info, events = openf1_events(year, meeting, session, session_key)
        source = "openf1"
        skipped = [f"F1 archive: {exc}"]
    events.sort(key=lambda e: e[0])
    has_positions = any(t == "Position.z" for _, t, _ in events)
    openf1_key = None if has_positions else (info.get("openf1Key") or _openf1_session_key(year, info))
    start_utc = info.get("startUtc") or _session_start_utc(info)

    # Last download steps: a clean lap for the track outline, then the car
    # positions where playback starts (the rest loads in the background).
    store: PositionStore | None = None
    outline: list[tuple[float, float]] = []
    if openf1_key and start_utc:
        _progress(step=_PROGRESS.get("total", 1), label="Track outline")
        outline = _lap_outline(openf1_key, start_utc, info.get("cleanLap"))
        _progress(label="Car positions")
        store = PositionStore(openf1_key, start_utc, events[-1][0] if events else 0.0)
        t_start = max(start_minute * 60, events[0][0] if events else 0.0)
        store.focus = t_start
        first = store.next_slot()
        if first is not None:
            store.load_slot(first)
        _progress(rows=_PROGRESS.get("rows", 0) + store.samples)
    _progress(step=_PROGRESS.get("total", 1))

    stop = threading.Event()
    _REPLAY["stop"] = stop
    STATE.reset("replay")
    _STATUS["replay"] = {"meeting": info["meeting"], "session": info["session"], "speed": speed,
                         "source": source, "events": len(events), "skipped": skipped,
                         "positionsFrom": "f1-archive" if has_positions else ("openf1" if openf1_key else "none"),
                         "startedAt": time.time(), "position": 0.0, "duration": events[-1][0]}
    _STATUS["positionsAvailable"] = has_positions or bool(openf1_key)
    _REPLAY["store"] = store
    if outline:
        STATE.set_outline(outline)
    _progress(stage="playing", meeting=info["meeting"], session=info["session"])
    t = threading.Thread(target=_play, args=(events, speed, start_minute * 60, stop, store),
                         name="f1-replay", daemon=True)
    _REPLAY["play_thread"] = t
    t.start()
    return dict(_STATUS["replay"])


# ── OpenF1 historical data → the live feed's format ───────────────────────────

def _parse_dt(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _fmt_lap(sec: Any) -> str:
    try:
        s = float(sec)
    except (TypeError, ValueError):
        return ""
    m, r = divmod(s, 60)
    return f"{int(m)}:{r:06.3f}" if m else f"{r:.3f}"


def _fmt_gap(v: Any) -> str:
    if v in (None, "", 0, 0.0):
        return ""
    if isinstance(v, (int, float)):
        return f"+{v:.3f}"
    return str(v)


def openf1_events(year: int, meeting: str, session: str, session_key: Any = None
                  ) -> tuple[dict[str, Any], list[tuple[float, str, Any]]]:
    """Build a replay timeline from OpenF1's free historical endpoints."""
    from .config import OPENF1_PUBLIC as O
    from .http_client import safe_http_json

    labels = {"sessions": "Session list", "meetings": "Event details", "drivers": "Drivers & teams",
              "position": "Running order", "intervals": "Gaps & intervals", "laps": "Lap & sector times",
              "stints": "Tyres", "race_control": "Race control messages"}
    _progress(source="OpenF1 history", step=0, total=len(labels) + 1, label="Starting", rows=0, bytes=0)

    def get(path: str) -> list[dict[str, Any]]:
        name = path.split("?")[0]
        _progress(step=_PROGRESS.get("step", 0) + 1, label=labels.get(name, name))
        rows = safe_http_json(f"{O}/{path}", timeout=60.0, ttl=3600.0)
        rows = rows if isinstance(rows, list) else []
        _progress(rows=_PROGRESS.get("rows", 0) + len(rows))
        return rows

    want_m, want_s = _fold(meeting), _fold(session)
    sess = None
    for r in get(f"sessions?year={year}"):
        if session_key is not None:
            if str(r.get("session_key")) == str(session_key):
                sess = r
            continue
        names = " ".join(_fold(r.get(k)) for k in ("location", "country_name", "circuit_short_name", "meeting_name"))
        if want_m in names and _fold(r.get("session_name")) == want_s:
            sess = r  # keep the last match (latest)
    if not sess:
        raise RuntimeError(f"No '{session}' session for '{meeting}' {year} in OpenF1 either")
    sk = sess["session_key"]
    t0 = _parse_dt(sess.get("date_start"))
    if not t0:
        raise RuntimeError("OpenF1 session has no start time")
    meeting_rows = get(f"meetings?meeting_key={sess.get('meeting_key')}")
    meeting_name = (meeting_rows[0].get("meeting_name") if meeting_rows else None) or f"{sess.get('location')} Grand Prix"

    def at(value: Any) -> float | None:
        dt = _parse_dt(value)
        return (dt - t0).total_seconds() if dt else None

    events: list[tuple[float, str, Any]] = []
    events.append((0.0, "SessionInfo", {"Key": sk, "Name": sess.get("session_name"), "Type": sess.get("session_type"),
                                        "Meeting": {"Name": meeting_name, "Location": sess.get("location")}}))
    drivers = {}
    for d in get(f"drivers?session_key={sk}"):
        n = str(d.get("driver_number"))
        drivers[n] = {"RacingNumber": n, "Tla": d.get("name_acronym"), "FullName": d.get("full_name"),
                      "BroadcastName": d.get("broadcast_name"), "TeamName": d.get("team_name"),
                      "TeamColour": d.get("team_colour")}
    events.append((0.0, "DriverList", drivers))
    events.append((0.0, "TimingData", {"Lines": {n: {"RacingNumber": n} for n in drivers}}))
    events.append((0.0, "TimingAppData", {"Lines": {n: {"RacingNumber": n, "Stints": []} for n in drivers}}))
    events.append((0.0, "RaceControlMessages", {"Messages": []}))
    events.append((0.0, "TrackStatus", {"Status": "1", "Message": "AllClear"}))

    for r in get(f"position?session_key={sk}"):
        t = at(r.get("date"))
        if t is not None and r.get("position"):
            events.append((t, "TimingData", {"Lines": {str(r["driver_number"]): {"Position": str(r["position"])}}}))

    for r in get(f"intervals?session_key={sk}"):
        t = at(r.get("date"))
        if t is None:
            continue
        events.append((t, "TimingData", {"Lines": {str(r["driver_number"]): {
            "GapToLeader": _fmt_gap(r.get("gap_to_leader")),
            "IntervalToPositionAhead": {"Value": _fmt_gap(r.get("interval"))}}}}))

    laps = get(f"laps?session_key={sk}")
    stints_by_driver: dict[str, list[dict[str, Any]]] = {}
    for s in get(f"stints?session_key={sk}"):
        stints_by_driver.setdefault(str(s.get("driver_number")), []).append(s)
    for v in stints_by_driver.values():
        v.sort(key=lambda s: s.get("stint_number") or 0)
    leader_lap = 0
    for r in sorted(laps, key=lambda r: str(r.get("date_start") or "")):
        n = str(r.get("driver_number"))
        start = at(r.get("date_start"))
        if start is None:
            continue
        end = start + float(r.get("lap_duration") or 0)
        lap_no = int(r.get("lap_number") or 0)
        line: dict[str, Any] = {"NumberOfLaps": lap_no}
        if r.get("lap_duration"):
            line["LastLapTime"] = {"Value": _fmt_lap(r["lap_duration"])}
        sectors = [r.get("duration_sector_1"), r.get("duration_sector_2"), r.get("duration_sector_3")]
        if any(sectors):
            line["Sectors"] = {str(i): {"Value": _fmt_lap(v) if v else ""} for i, v in enumerate(sectors)}
        events.append((end, "TimingData", {"Lines": {n: line}}))
        # Tyres: current stint and its age at this lap.
        for idx, s in enumerate(stints_by_driver.get(n, [])):
            if (s.get("lap_start") or 0) <= lap_no <= (s.get("lap_end") or 10**6):
                age = int(s.get("tyre_age_at_start") or 0) + lap_no - int(s.get("lap_start") or lap_no)
                events.append((start, "TimingAppData", {"Lines": {n: {"Stints": {str(idx): {
                    "Compound": s.get("compound"), "TotalLaps": age}}}}}))
                break
        if lap_no > leader_lap:
            leader_lap = lap_no
            events.append((start, "LapCount", {"CurrentLap": lap_no}))

    for i, r in enumerate(sorted(get(f"race_control?session_key={sk}"), key=lambda r: str(r.get("date") or ""))):
        t = at(r.get("date"))
        if t is None:
            continue
        msg = str(r.get("message") or "")
        events.append((t, "RaceControlMessages", {"Messages": {str(i): {
            "Utc": r.get("date"), "Message": msg, "Category": r.get("category"), "Flag": r.get("flag")}}}))
        up = msg.upper()
        status = ("SCDeployed" if "SAFETY CAR DEPLOYED" in up and "VIRTUAL" not in up else
                  "VSCDeployed" if "VIRTUAL SAFETY CAR DEPLOYED" in up else
                  "Red" if "RED FLAG" in up else
                  "AllClear" if ("TRACK CLEAR" in up or "GREEN LIGHT" in up) else None)
        if status:
            events.append((t, "TrackStatus", {"Message": status}))

    # Drop stray rows dated outside the session (they'd stretch the replay to days).
    end = _parse_dt(sess.get("date_end"))
    limit = (end - t0).total_seconds() + 1800 if end else 5 * 3600
    events = [e for e in events if -600 <= e[0] <= limit]
    if len(events) < 10:
        raise RuntimeError("OpenF1 has no timing data for this session yet")
    info = {"meeting": meeting_name, "session": sess.get("session_name"), "location": sess.get("location"),
            "openf1Key": sk, "startUtc": t0, "cleanLap": _pick_clean_lap(laps)}
    return info, events


FIRST_REPLAY_YEAR = 2023  # OpenF1's history starts here


def replay_catalog(year: int) -> dict[str, Any]:
    """Every finished session of a season that can be replayed, grouped by event."""
    from .config import OPENF1_PUBLIC
    from .http_client import safe_http_json
    sessions = safe_http_json(f"{OPENF1_PUBLIC}/sessions?year={year}", timeout=15.0, ttl=1800.0)
    meetings = safe_http_json(f"{OPENF1_PUBLIC}/meetings?year={year}", timeout=15.0, ttl=1800.0)
    if not isinstance(sessions, list):
        return {"ok": False, "year": year, "meetings": [], "error": "Could not load the session list from OpenF1"}
    names = {m.get("meeting_key"): m.get("meeting_name") for m in meetings or [] if isinstance(m, dict)}
    now = datetime.now(timezone.utc)
    by_meeting: dict[Any, dict[str, Any]] = {}
    for r in sorted(sessions, key=lambda r: str(r.get("date_start") or "")):
        end = _parse_dt(r.get("date_end")) or _parse_dt(r.get("date_start"))
        if not end or end > now:
            continue  # not finished yet
        mk = r.get("meeting_key")
        name = names.get(mk) or f"{r.get('location')} Grand Prix"
        if "test" in _fold(name):
            continue  # pre-season testing
        m = by_meeting.setdefault(mk, {"meetingKey": mk, "name": name, "location": r.get("location"),
                                       "country": r.get("country_name"), "date": str(r.get("date_start") or "")[:10],
                                       "sessions": []})
        m["sessions"].append({"sessionKey": r.get("session_key"), "name": r.get("session_name"),
                              "date": str(r.get("date_start") or "")[:10]})
    return {"ok": True, "year": year, "meetings": list(by_meeting.values())}


def _pick_clean_lap(laps: list[dict[str, Any]]) -> dict[str, Any] | None:
    """A representative racing lap: not lap 1, not a pit-out lap, close to the
    median lap time (so no safety-car or pit laps)."""
    cand = []
    for r in laps:
        d, st = r.get("lap_duration"), _parse_dt(r.get("date_start"))
        if not d or not st or (r.get("lap_number") or 0) < 2 or r.get("is_pit_out_lap"):
            continue
        cand.append((float(d), str(r.get("driver_number")), st))
    if not cand:
        return None
    durs = sorted(c[0] for c in cand)
    median = durs[len(durs) // 2]
    ok = [c for c in cand if c[0] <= median * 1.03] or cand
    d, dn, st = min(ok, key=lambda c: abs(c[0] - median))
    return {"driver": dn, "start": st, "duration": d}


def _openf1_session_key(year: int, info: dict[str, Any]) -> Any:
    from .config import OPENF1_PUBLIC
    from .http_client import safe_http_json
    rows = safe_http_json(f"{OPENF1_PUBLIC}/sessions?year={year}", timeout=8.0, ttl=3600.0) or []
    loc, name = _fold(info.get("location")), _fold(info.get("session"))
    for r in rows if isinstance(rows, list) else []:
        if _fold(r.get("session_name")) == name and (loc in _fold(r.get("location")) or _fold(r.get("location")) in loc):
            return r.get("session_key")
    return None


POS_SLOT = 300.0  # seconds of session time per OpenF1 /location download


class PositionStore:
    """Every car's position for the whole session, kept compactly in memory.

    Filled in the background in 5-minute slots, starting where the replay is
    playing; once loaded, any point in the race can be shown instantly."""

    def __init__(self, session_key: Any, start_utc: datetime, duration: float) -> None:
        self.session_key, self.start_utc, self.duration = session_key, start_utc, max(duration, 1.0)
        self.n_slots = max(1, math.ceil(self.duration / POS_SLOT))
        self.slots: dict[int, dict[str, tuple[array, array, array]]] = {}
        self.failed: dict[int, int] = {}
        self.focus = 0.0        # session second the loader should prioritise
        self.samples = 0

    # loading ------------------------------------------------------------
    def load_slot(self, s: int) -> bool:
        t0 = s * POS_SLOT
        rows = _openf1_position_chunk(self.session_key, self.start_utc, t0, t0 + POS_SLOT)
        if rows is None:
            self.failed[s] = self.failed.get(s, 0) + 1
            return False
        per: dict[str, tuple[array, array, array]] = {}
        for ts, dn, x, y, _ in sorted(rows, key=lambda r: r[0]):
            a = per.get(dn)
            if a is None:
                a = per[dn] = (array("d"), array("f"), array("f"))
            a[0].append(ts); a[1].append(x); a[2].append(y)
        self.slots[s] = per
        self.samples += len(rows)
        return True

    def next_slot(self) -> int | None:
        """Unloaded slot to fetch next: where playback is, then ahead, then behind."""
        here = min(int(self.focus // POS_SLOT), self.n_slots - 1)
        order = list(range(here, self.n_slots)) + list(range(here - 1, -1, -1))
        for s in order:
            if s not in self.slots and self.failed.get(s, 0) < 3:
                return s
        return None

    def loaded_ranges(self) -> list[list[float]]:
        out: list[list[float]] = []
        for s in sorted(self.slots):
            a, b = s * POS_SLOT, min((s + 1) * POS_SLOT, self.duration)
            if out and abs(out[-1][1] - a) < 1e-6:
                out[-1][1] = b
            else:
                out.append([a, b])
        return out

    def percent(self) -> int:
        return round(100.0 * len(self.slots) / self.n_slots)

    # lookup -------------------------------------------------------------
    def _edge(self, s: int, dn: str, last: bool) -> tuple[float, float, float] | None:
        a = self.slots.get(s, {}).get(dn)
        if not a or not len(a[0]):
            return None
        i = -1 if last else 0
        return a[0][i], a[1][i], a[2][i]

    def at(self, t: float) -> dict[str, tuple[float, float]]:
        """Every car's position at session time t (interpolated between samples)."""
        s = min(int(t // POS_SLOT), self.n_slots - 1)
        here = self.slots.get(s)
        if here is None:
            return {}
        out: dict[str, tuple[float, float]] = {}
        for dn in set(here) | set(self.slots.get(s - 1, {})):
            prev = nxt = None
            a = here.get(dn)
            if a is not None and len(a[0]):
                i = bisect_right(a[0], t)
                if i > 0:
                    prev = (a[0][i - 1], a[1][i - 1], a[2][i - 1])
                if i < len(a[0]):
                    nxt = (a[0][i], a[1][i], a[2][i])
            if prev is None:
                prev = self._edge(s - 1, dn, last=True)
            if nxt is None:
                nxt = self._edge(s + 1, dn, last=False)
            if prev is None or t - prev[0] > 10:     # no recent sample (car gone)
                continue
            if nxt is not None and 0 < nxt[0] - prev[0] <= 3:
                k = (t - prev[0]) / (nxt[0] - prev[0])
                out[dn] = (prev[1] + (nxt[1] - prev[1]) * k, prev[2] + (nxt[2] - prev[2]) * k)
            else:
                out[dn] = (prev[1], prev[2])
        return out


def _position_loader(store: PositionStore, stop: threading.Event) -> None:
    while not stop.is_set():
        s = store.next_slot()
        if s is None:
            return
        if not store.load_slot(s):
            stop.wait(2.0)


def _play(events: list[tuple[float, str, Any]], speed: float, skip_to: float, stop: threading.Event,
          store: PositionStore | None = None) -> None:
    i = 0
    # Apply everything before the start point instantly (builds full tables).
    while i < len(events) and events[i][0] < skip_to:
        _, topic, data = events[i]
        if topic != "Position.z":
            STATE.apply(topic, data)
        i += 1
    clock0 = events[i][0] if i < len(events) else skip_to
    real0 = time.time()
    _REPLAY["speed"] = speed
    _REPLAY["paused"] = False
    cur_speed, cur_paused = speed, False
    duration = events[-1][0] if events else 0.0
    if store is not None:
        store.focus = clock0
        threading.Thread(target=_position_loader, args=(store, stop), name="f1-positions", daemon=True).start()
    while not stop.is_set():
        if i >= len(events) and "seek" not in _REPLAY:
            # Reached the end: stay ready so the bar can be dragged back.
            if _STATUS.get("replay") and not _STATUS["replay"].get("finished"):
                _STATUS["replay"]["finished"] = True
                _STATUS["replay"]["position"] = duration
                _progress(stage="finished")
            stop.wait(0.2)
            continue
        # Seek requested from the page (dragging the progress bar).
        target = _REPLAY.pop("seek", None)
        if target is not None:
            target = max(0.0, min(float(target), duration))
            now_clock = clock0 + (0.0 if cur_paused else (time.time() - real0) * cur_speed)
            if target < now_clock:
                STATE.clear_timing()   # rebuild tables from the start; keep the track outline
                i = 0
            # Jump: apply timing instantly; only the last few seconds of car positions matter.
            while i < len(events) and events[i][0] <= target:
                ts_, topic, data = events[i]
                if topic != "Position.z" or ts_ >= target - 5:
                    STATE.apply(topic, data)
                i += 1
            clock0, real0 = target, time.time()
            if store is not None:
                store.focus = target   # load positions around here first
            if _STATUS.get("replay"):
                _STATUS["replay"]["position"] = target
                if _STATUS["replay"].get("finished"):
                    _STATUS["replay"]["finished"] = False
                    _progress(stage="playing")
        # Speed or pause changed from the page: continue from the current point.
        if _REPLAY.get("speed") != cur_speed or _REPLAY.get("paused") != cur_paused:
            clock0 = clock0 + (0.0 if cur_paused else (time.time() - real0) * cur_speed)
            real0 = time.time()
            cur_speed, cur_paused = _REPLAY.get("speed", cur_speed), _REPLAY.get("paused", False)
            if _STATUS.get("replay"):
                _STATUS["replay"]["speed"] = cur_speed
                _STATUS["replay"]["paused"] = cur_paused
        now_clock = clock0 + (0.0 if cur_paused else (time.time() - real0) * cur_speed)
        while i < len(events) and events[i][0] <= now_clock:
            _, topic, data = events[i]
            STATE.apply(topic, data)
            i += 1
        if store is not None:
            store.focus = now_clock
            STATE.set_car_positions(store.at(now_clock))
        if _STATUS.get("replay"):
            _STATUS["replay"]["position"] = now_clock
        STATE.last_message_at = time.time()  # keep the feed "fresh" between sparse messages
        stop.wait(0.2)


def _openf1_position_chunk(session_key: Any, start_utc: datetime, t0: float, t1: float
                           ) -> list[tuple[float, str, float, float, Any]] | None:
    """Car positions between t0 and t1 seconds into the session; None if the download failed."""
    from .config import OPENF1_PUBLIC
    from .http_client import safe_http_json
    a = (start_utc + timedelta(seconds=t0)).isoformat()
    b = (start_utc + timedelta(seconds=t1)).isoformat()
    url = (f"{OPENF1_PUBLIC}/location?session_key={session_key}"
           f"&date>={urllib.parse.quote(a)}&date<{urllib.parse.quote(b)}")
    # Not cached: the store keeps a compact copy; caching the raw JSON would use ~10× the memory.
    rows = safe_http_json(url, timeout=60.0, use_cache=False)
    if rows is None:
        return None
    out = []
    for r in rows if isinstance(rows, list) else []:
        if r.get("x") in (None, 0) and r.get("y") in (None, 0):
            continue
        dt = _parse_dt(r.get("date"))
        if dt is None:
            continue
        out.append(((dt - start_utc).total_seconds(), str(r.get("driver_number")), float(r["x"]), float(r["y"]), r.get("date")))
    return out


def _lap_outline(session_key: Any, start_utc: datetime, lap: dict[str, Any] | None) -> list[tuple[float, float]]:
    """The track outline from one clean lap of one car (no pit stop, no traffic gaps)."""
    if not lap:
        return []
    from .config import OPENF1_PUBLIC
    from .http_client import safe_http_json
    a = lap["start"].isoformat()
    b = (lap["start"] + timedelta(seconds=lap["duration"] + 0.5)).isoformat()
    url = (f"{OPENF1_PUBLIC}/location?session_key={session_key}&driver_number={lap['driver']}"
           f"&date>={urllib.parse.quote(a)}&date<{urllib.parse.quote(b)}")
    rows = safe_http_json(url, timeout=30.0, ttl=3600.0) or []
    pts: list[tuple[float, float]] = []
    for r in sorted(rows if isinstance(rows, list) else [], key=lambda r: str(r.get("date") or "")):
        if r.get("x") in (None, 0) and r.get("y") in (None, 0):
            continue
        p = (float(r["x"]), float(r["y"]))
        if not pts or math.hypot(p[0] - pts[-1][0], p[1] - pts[-1][1]) >= 20:
            pts.append(p)
    if len(pts) < 30:
        return []
    return pts + [pts[0]]


def set_replay_speed(speed: float | None = None, paused: bool | None = None) -> dict[str, Any]:
    """Change playback speed (1–60×) or pause/resume a running replay."""
    if speed is not None:
        _REPLAY["speed"] = max(1.0, min(float(speed), 60.0))
    if paused is not None:
        _REPLAY["paused"] = bool(paused)
    return {"speed": _REPLAY.get("speed"), "paused": _REPLAY.get("paused", False)}


def seek_replay(seconds: float) -> dict[str, Any]:
    """Jump a running replay to `seconds` into the session (forwards or backwards)."""
    if not replay_active():
        return {"ok": False, "error": "No replay running"}
    _REPLAY["seek"] = max(0.0, float(seconds))
    return {"ok": True, "seek": _REPLAY["seek"]}


def stop_replay() -> None:
    _REPLAY["stop"].set()
    for key in ("play_thread", "thread"):
        t = _REPLAY.get(key)
        if t and t.is_alive() and t is not threading.current_thread():
            t.join(timeout=2.0)
        _REPLAY[key] = None
    _REPLAY["store"] = None   # free the position data
    if _PROGRESS.get("stage") in ("playing", "finished"):
        _PROGRESS.clear()
        _PROGRESS["stage"] = "idle"
    if _STATUS.get("replay"):
        _STATUS["replay"]["stopped"] = True
    if STATE.mode == "replay":
        STATE.reset("live")
    _STATUS["replay"] = None


def replay_active() -> bool:
    return any(bool(t and t.is_alive()) for t in (_REPLAY.get("thread"), _REPLAY.get("play_thread")))
