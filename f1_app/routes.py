import time
import json
from pathlib import Path
from typing import Any
from flask import Blueprint, jsonify, request, Response

from .cache import SOURCE_HEALTH, API_CACHE
from . import livef1_provider
from . import multiviewer_provider
from .tyres import build_tyre_strategy_backend
from .strategy import build_pit_predictor_backend, build_race_strategy_timeline
from .track_map import build_track_shape_backend, build_live_location_backend
from .race_context import get_race_context
from .practice import build_practice_live_timing_backend
from .session_results import build_last_ended_session_result_backend
from .weather import build_weather_backend
from .standings import get_standings_data, build_live_2026_stats_backend
from .timing import build_live_timing_backend, build_live_qualifying_backend
from .telemetry import build_live_speed_backend, build_live_pace_backend, build_live_pitstops_backend
from .predictions import monte_carlo
from .progression import build_points_progression
from .config import HEAVY_LIVE_REFRESH_SECONDS, SPEED_REFRESH_SECONDS, OPENF1_HEAVY_FETCH_TTL, LOCATION_REFRESH_SECONDS, DATA_DIR, JOLPICA, CURRENT_F1_YEAR, TEAM_COLORS
from . import standings_refresher
from .security import rate_limit, global_cooldown, is_admin, require_admin
import threading
import logging
logger = logging.getLogger("f1_app")

api = Blueprint("api", __name__)

# Only one synchronous Monte Carlo fallback may run at a time (RAM on free tier).
_MC_FALLBACK_LOCK = threading.Lock()

@api.post("/api/refresh-priors")
@rate_limit(3, 60)
def api_refresh_priors() -> Any:
    # Anyone may click the button, but the refresh itself runs at most once
    # every 5 minutes across all visitors (admins can bypass).
    if not is_admin():
        ok, remaining = global_cooldown("refresh-priors", 300)
        if not ok:
            return jsonify({"ok": False, "cooldown": True,
                            "error": f"Priors were refreshed recently. Try again in {int(remaining)}s.",
                            "retryAfterSeconds": int(remaining)})
    try:
        standings_refresher.force_refresh()
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)})

@api.get("/api/routes")
@require_admin
def api_routes() -> Any:
    from flask import current_app
    routes = []
    for rule in current_app.url_map.iter_rules():
        routes.append({"rule": str(rule), "methods": sorted(list(rule.methods))})
    return jsonify({"ok": True, "routes": routes})

@api.get("/api/source-health")
def api_source_health() -> Any:
    import urllib.request, ssl, time as _time
    try:
        import certifi
        _ssl = ssl.create_default_context(cafile=certifi.where())
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        _ssl = ssl.create_default_context()

    def _probe(url: str, timeout: float = 4.0) -> dict:
        t0 = _time.time()
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "F1Dashboard/1.0"})
            with urllib.request.urlopen(req, timeout=timeout, context=_ssl) as r:
                latency = int((_time.time() - t0) * 1000)
                return {"status": "ok", "latency_ms": latency, "http": r.status}
        except Exception as exc:
            latency = int((_time.time() - t0) * 1000)
            code = getattr(getattr(exc, 'code', None), '__int__', lambda: None)() or getattr(exc, 'code', None)
            # 402/429/403 means the server is reachable but gating access — count as reachable
            if isinstance(code, int) and code in (402, 429, 403, 401):
                return {"status": "ok", "latency_ms": latency, "http": code, "note": "reachable (gated)"}
            return {"status": "error", "latency_ms": latency, "error": str(exc)[:120]}

    from .config import OPENF1, OPENF1_PUBLIC

    # Local OpenF1 proxy — optional, expected to be down unless user runs the full stack
    from .config import _LOCAL_OPENF1
    local_probe = _probe(f"{_LOCAL_OPENF1}/sessions?year=2025&limit=1", timeout=2.0)
    if local_probe["status"] == "error":
        # Down local proxy is expected/optional — show as "optional" not red
        local_probe["status"] = "optional"
        local_probe["note"] = "Local proxy not running (optional)"

    # Public OpenF1 REST API — always available, paywalled during live sessions
    public_probe = _probe(f"{OPENF1_PUBLIC}/sessions?year=2024", timeout=5.0)

    # Jolpica/Ergast
    jolpica_probe = _probe("https://api.jolpi.ca/ergast/f1/2025/results.json?limit=1", timeout=5.0)

    # Weather (open-meteo — free, no key)
    weather_probe = _probe("https://api.open-meteo.com/v1/forecast?latitude=25.95&longitude=55.60&current=temperature_2m", timeout=10.0)

    # LiveF1 — check module + thread status
    lf1_status = livef1_provider.status()
    if lf1_status.get("installed") is False:
        lf1_health = {"status": "error", "note": "livef1 package not installed", "latency_ms": 0}
    elif lf1_status.get("fresh"):
        lf1_health = {"status": "ok", "note": "live data flowing", "latency_ms": 0}
    elif lf1_status.get("running"):
        lf1_health = {"status": "ok", "note": "connected, waiting for session", "latency_ms": 0}
    elif lf1_status.get("lastError"):
        lf1_health = {"status": "error", "note": str(lf1_status["lastError"])[:80], "latency_ms": 0}
    else:
        lf1_health = {"status": "ok", "note": "starting up", "latency_ms": 0}

    # MultiViewer local app — best free live source
    mv_available = multiviewer_provider.is_available()
    mv_health = {
        "status": "ok" if mv_available else "optional",
        "latency_ms": 0,
        "note": "live data flowing" if mv_available else "Not running — open MultiViewer app for free live timing (https://multiviewer.app/)",
    }

    sources = {
        "multiviewer":   {**mv_health,     "label": "MultiViewer (Local)"},
        "openf1_local":  {**SOURCE_HEALTH.get("openf1", {}), **local_probe,  "label": "OpenF1 Local Proxy"},
        "openf1_public": {**public_probe,  "label": "OpenF1 Public API"},
        "jolpica":       {**jolpica_probe,  "label": "Jolpica / Ergast"},
        "weather":       {**weather_probe,  "label": "Open-Meteo Weather"},
        "livef1":        {**lf1_health,     "label": "LiveF1 SignalR"},
    }
    return jsonify({"ok": True, "sources": sources})

@api.get("/api/livef1/status")
def api_livef1_status() -> Any:
    return jsonify(livef1_provider.status())

@api.get("/api/livef1/snapshot")
def api_livef1_snapshot() -> Any:
    return jsonify(livef1_provider.snapshot())

@api.get("/api/race-context")
def api_race_context() -> Any:
    return jsonify(get_race_context())

@api.get("/api/standings")
def api_standings() -> Any:
    return jsonify(get_standings_data())

@api.post("/api/live-2026-stats")
def api_live_2026_stats() -> Any:
    payload = request.json or {}
    return jsonify(build_live_2026_stats_backend(payload))

@api.get("/api/live-timing")
def api_live_timing() -> Any:
    # Use simple caching wrapper
    return jsonify(get_heavy_live_timing_cached())

@api.get("/api/live-qualifying")
def api_live_qualifying() -> Any:
    return jsonify(build_live_qualifying_backend())

@api.get("/api/live-speed")
def api_live_speed() -> Any:
    return jsonify(build_live_speed_backend())

@api.post("/api/live-pace")
def api_live_pace() -> Any:
    payload = request.json or {}
    return jsonify(build_live_pace_backend(payload))

@api.get("/api/live-pitstops")
def api_live_pitstops() -> Any:
    return jsonify(build_live_pitstops_backend())

@api.post("/api/monte-carlo")
@rate_limit(20, 60)
def api_monte_carlo() -> Any:
    from . import prediction_refresher

    # ── 1. Serve from background cache if ready (instant response) ──────────
    # ?fresh=1 forces a new synchronous simulation; only admins may do that.
    force_fresh = str(request.args.get('fresh') or '').lower() in {'1', 'true'} and is_admin()
    if not force_fresh and prediction_refresher.is_ready():
        cached = prediction_refresher.get_cached()
        cached['servedFromCache'] = True
        cached['cacheAgeSeconds'] = round(prediction_refresher.get_cache_age(), 0)
        return jsonify(cached)

    # ── 2. Cache not ready yet — compute on-demand (fallback) ───────────────
    payload = request.json or {}
    
    # CRITICAL: Prevent OOM on Render free tier. Synchronous fallback should NOT run 50,000 runs 
    # simultaneously with the background thread. Clamp fallback to 2,000 runs.
    payload['runs'] = 2000

    overlay = standings_refresher.get_overlay()
    if overlay.get('DRIVER_SKILL_PRIORS'):
        base_skill = payload.get('driverSkill') or {}
        merged_skill = {**base_skill, **overlay['DRIVER_SKILL_PRIORS']}
        payload = {**payload, 'driverSkill': merged_skill}
    if overlay.get('TEAM_PACE'):
        base_pace = payload.get('teamPace') or {}
        merged_pace = {**base_pace, **overlay['TEAM_PACE']}
        payload = {**payload, 'teamPace': merged_pace}
    # Pass dynamically-updated engine tiers; monte_carlo() falls back to
    # its hardcoded constant if this key is missing.
    if overlay.get('ENGINE_TIER'):
        payload = {**payload, 'ENGINE_TIER': overlay['ENGINE_TIER']}
    if not _MC_FALLBACK_LOCK.acquire(blocking=False):
        resp = jsonify({"ok": False, "warmingUp": True,
                        "error": "Predictions are still being computed. Retry in a few seconds."})
        resp.status_code = 503
        resp.headers["Retry-After"] = "5"
        return resp
    try:
        result = monte_carlo(payload)
    finally:
        _MC_FALLBACK_LOCK.release()
    result['priorsAgeSeconds'] = round(standings_refresher.get_last_refresh_age(), 0)
    result['servedFromCache'] = False
    return jsonify(result)


@api.get("/api/tyre-strategy")
def api_tyre_strategy() -> Any:
    track_code = str(request.args.get("trackCode") or "MIA").upper()
    simulate_rain = str(request.args.get("simulateRain") or "").lower() in {"1", "true", "yes", "on"}
    return jsonify(build_tyre_strategy_backend(track_code=track_code, simulate_rain=simulate_rain))

@api.get("/api/pit-predictor")
def api_pit_predictor() -> Any:
    track_code = str(request.args.get("trackCode") or "MIA").upper()
    simulate_rain = str(request.args.get("simulateRain") or "").lower() in {"1", "true", "yes", "on"}
    return jsonify(build_pit_predictor_backend(track_code=track_code, simulate_rain=simulate_rain))

@api.get("/api/track-shape")
def api_track_shape() -> Any:
    track_code = str(request.args.get("trackCode") or "MIA").upper()
    return jsonify(build_track_shape_backend(track_code=track_code))

@api.get("/api/live-location")
def api_live_location() -> Any:
    track_code = str(request.args.get("trackCode") or "").upper() or None
    return jsonify(build_live_location_backend(track_code=track_code))

@api.get("/api/location-stream")
def api_location_stream() -> Any:
    """SSE stream for real-time car position updates. Frontend uses EventSource on this endpoint."""
    track_code = str(request.args.get("trackCode") or "").upper() or None
    def event_stream():
        while True:
            try:
                data = build_live_location_backend(track_code=track_code)
                yield f"data: {json.dumps(data, ensure_ascii=False)}\n\n"
            except GeneratorExit:
                break
            except Exception as e:
                payload = {
                    "ok": False,
                    "error": str(e),
                    "cars": [],
                    "generatedAt": time.time(),
                }
                yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
            # While a replay or live feed is running, send positions 4× a second
            # so the browser can animate cars smoothly between updates.
            time.sleep(0.25 if _feed_running() else LOCATION_REFRESH_SECONDS)

    return Response(event_stream(), mimetype="text/event-stream")


def _feed_running() -> bool:
    try:
        from . import f1_live
        last = f1_live.STATE.last_message_at
        return f1_live.replay_active() or bool(last and time.time() - last < 10)
    except Exception:
        return False

@api.get("/api/practice-live-timing")
def api_practice_live_timing() -> Any:
    return jsonify(build_practice_live_timing_backend())

@api.get("/api/last-ended-session")
def api_last_ended_session() -> Any:
    return jsonify(build_last_ended_session_result_backend())

@api.get("/api/race-strategy-timeline")
def api_race_strategy_timeline() -> Any:
    track_code = str(request.args.get("trackCode") or "MIA").upper()
    simulate_rain = str(request.args.get("simulateRain") or "").lower() in {"1", "true", "yes", "on"}
    return jsonify(build_race_strategy_timeline(track_code=track_code, simulate_rain=simulate_rain))

@api.get("/api/weather")
def api_weather() -> Any:
    track_code = str(request.args.get("trackCode") or "MIA").upper()
    return jsonify(build_weather_backend(track_code=track_code))

@api.get("/api/stream")
def api_stream() -> Any:
    def event_stream():
        while True:
            data = get_heavy_live_timing_cached()
            yield f"data: {json.dumps(data)}\n\n"
            time.sleep(HEAVY_LIVE_REFRESH_SECONDS)
    return Response(event_stream(), mimetype='text/event-stream')

@api.get("/api/speed-stream")
def api_speed_stream() -> Any:
    def event_stream():
        while True:
            data = build_live_speed_backend()
            yield f"data: {json.dumps(data)}\n\n"
            time.sleep(SPEED_REFRESH_SECONDS)
    return Response(event_stream(), mimetype='text/event-stream')

@api.get("/api/h2h-telemetry")
def api_h2h_telemetry() -> Any:
    """Live speed-trace overlay for two drivers. Delegates to legacy build_telemetry_h2h_backend."""
    d1 = str(request.args.get("d1") or "")
    d2 = str(request.args.get("d2") or "")
    if not d1 or not d2:
        return jsonify({"ok": False, "error": "d1 and d2 query params required"})
    from .live_race import build_telemetry_h2h_backend
    return jsonify(build_telemetry_h2h_backend(d1, d2))

@api.get("/api/points-progression")
def api_points_progression() -> Any:
    """Cumulative per-driver points series for the current season. Used by progression chart."""
    cached = API_CACHE.get("points-progression")
    if cached:
        return jsonify(cached)
    data = build_points_progression()
    if data.get("ok"):
        API_CACHE.set("points-progression", data, ttl=1800.0)  # 30-min cache
    return jsonify(data)

@api.get("/api/qualifying-analysis")
def api_qualifying_analysis() -> Any:
    """Qualifying lap-delta analysis for the current season from Jolpica."""
    from .season_data import as_payload
    from .utils import display_driver_name
    raw = as_payload("qualifying")  # full season (Jolpica pages at 100 rows)
    races = (((raw or {}).get("MRData") or {}).get("RaceTable") or {}).get("Races") or []
    if not races:
        return jsonify({"ok": False, "error": "No qualifying data from Jolpica"})

    # Aggregate across the season: build per-driver avg delta to pole
    driver_deltas: dict[str, list[float]] = {}
    driver_team: dict[str, str] = {}
    race_list = []
    for race in races:
        results = race.get("QualifyingResults") or []
        if not results:
            continue
        # Pole time from Q3 > Q2 > Q1
        def best_q(r: dict) -> float | None:
            for k in ("Q3", "Q2", "Q1"):
                v = r.get(k)
                if v and v != "None":
                    try:
                        parts = str(v).split(":")
                        if len(parts) == 2:
                            return float(parts[0]) * 60 + float(parts[1])
                        return float(parts[0])
                    except Exception:
                        logger.debug("Suppressed error in %s", __name__, exc_info=True)
                        pass
            return None

        pole_time = best_q(results[0]) if results else None
        if pole_time is None:
            continue
        race_list.append(race.get("raceName") or race.get("Circuit", {}).get("circuitId", ""))
        for r in results:
            driver = r.get("Driver") or {}
            fn = (driver.get("givenName") or "").strip()
            ln = (driver.get("familyName") or "").strip()
            full = display_driver_name(f"{fn} {ln}".strip()) if (fn or ln) else ""
            if not full:
                continue
            t = best_q(r)
            if t is None:
                continue
            delta = round(t - pole_time, 3)
            driver_deltas.setdefault(full, []).append(delta)
            constructors = r.get("Constructor") or {}
            driver_team[full] = constructors.get("name") or ""

    series = []
    for name, deltas in driver_deltas.items():
        avg_delta = round(sum(deltas) / len(deltas), 3)
        team = driver_team.get(name, "")
        series.append({
            "name": name,
            "team": team,
            "color": TEAM_COLORS.get(team, "#888888"),
            "avgDelta": avg_delta,
            "deltas": deltas,
            "races": len(deltas),
        })
    series.sort(key=lambda x: x["avgDelta"])

    return jsonify({
        "ok": True,
        "series": series,
        "races": race_list,
        "generatedAt": time.time(),
    })

@api.get("/api/data-freshness")
def api_data_freshness() -> Any:
    """Returns how stale each key data source is, in seconds."""
    refresh_age = standings_refresher.get_last_refresh_age()
    return jsonify({
        "ok": True,
        "priorsAgeSeconds": round(refresh_age) if refresh_age != float("inf") else None,
        "cacheKeys": [k for k in (API_CACHE._cache if hasattr(API_CACHE, "_cache") else {})],
        "generatedAt": time.time(),
    })

@api.get("/api/constructor-battle")
def api_constructor_battle() -> Any:
    """Constructor championship battle: intra-team splits, points gap, win probs."""
    from .http_client import safe_http_json
    standings = get_standings_data()
    constructors = standings.get("liveConstructors") or []
    drivers = standings.get("liveDrivers") or []

    # Per-team driver splits
    teams = []
    leader_pts = constructors[0].get("pts", 0) if constructors else 0
    for c in constructors:
        team = c.get("name") or ""
        team_drivers = [d for d in drivers if d.get("team") == team]
        team_drivers.sort(key=lambda d: -int(d.get("pts") or 0))
        gap = max(0, leader_pts - int(c.get("pts") or 0))
        teams.append({
            "name": team,
            "color": TEAM_COLORS.get(team, "#888888"),
            "pts": int(c.get("pts") or 0),
            "pos": int(c.get("pos") or 99),
            "ptsGap": gap,
            "drivers": [
                {"name": d.get("name"), "pts": int(d.get("pts") or 0)}
                for d in team_drivers
            ],
            "d1Pts": int(team_drivers[0].get("pts", 0)) if team_drivers else 0,
            "d2Pts": int(team_drivers[1].get("pts", 0)) if len(team_drivers) > 1 else 0,
            "intraTeamGap": (
                int(team_drivers[0].get("pts", 0)) - int(team_drivers[1].get("pts", 0))
                if len(team_drivers) > 1 else 0
            ),
        })
    return jsonify({
        "ok": True,
        "teams": teams,
        "generatedAt": time.time(),
    })

@api.get("/api/rookie-tracker")
def api_rookie_tracker() -> Any:
    """Rookie vs veteran comparison using 2026 season data."""
    ROOKIES_2026 = {
        "Kimi Antonelli", "Isack Hadjar", "Arvid Lindblad",
        "Gabriel Bortoleto", "Oliver Bearman",
    }
    standings = get_standings_data()
    drivers = standings.get("liveDrivers") or []

    # Load driver DB from bootstrap for performance indices
    try:
        import json as _json
        boot = _json.loads((DATA_DIR / "bootstrap_data.json").read_text())
        driver_db = boot.get("DRIVER_DB") or {}
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        driver_db = {}

    rookies = []
    veterans = []
    for d in drivers:
        name = d.get("name") or ""
        db_entry = driver_db.get(name) or {}
        season_2026 = next(
            (s for s in (db_entry.get("seasons") or []) if s.get("year") == CURRENT_F1_YEAR), {}
        )
        row = {
            "name": name,
            "team": d.get("team") or "",
            "color": TEAM_COLORS.get(d.get("team") or "", "#888888"),
            "pts": int(d.get("pts") or 0),
            "wins": int(season_2026.get("wins") or 0),
            "pods": int(season_2026.get("pod") or 0),
            "poles": int(season_2026.get("poles") or 0),
            "dnfs": int(season_2026.get("dnf") or 0),
            "bio": db_entry.get("bio") or "",
            "number": db_entry.get("number"),
            "flag": db_entry.get("flag") or "",
            "isRookie": name in ROOKIES_2026,
        }
        if name in ROOKIES_2026:
            rookies.append(row)
        else:
            veterans.append(row)

    # Find each rookie's teammate (veteran) for normalised comparison
    for rookie in rookies:
        teammate = next(
            (v for v in veterans if v.get("team") == rookie.get("team")), None
        )
        if teammate:
            teammate_pts = max(teammate.get("pts") or 1, 1)
            rookie["performanceIndex"] = round(
                (rookie.get("pts") or 0) / teammate_pts * 100, 1
            )
            rookie["teammateName"] = teammate.get("name")
            rookie["teammatePts"] = teammate.get("pts")
        else:
            rookie["performanceIndex"] = 0
            rookie["teammateName"] = None
            rookie["teammatePts"] = None

    rookies.sort(key=lambda r: -(r.get("pts") or 0))
    veterans.sort(key=lambda v: -(v.get("pts") or 0))

    return jsonify({
        "ok": True,
        "rookies": rookies,
        "veterans": veterans,
        "generatedAt": time.time(),
    })

def get_heavy_live_timing_cached() -> dict[str, Any]:
    # Cache only authentic live frames. Do not cache unavailable, historical, or placeholder states.
    data = build_live_timing_backend()
    if data.get('mode') == 'livef1_live':
        return data

    cache_key = 'heavy-live-timing-frame'
    cached = API_CACHE.get(cache_key)
    if cached and cached.get('isAuthenticLive'):
        cached['cachedFrame'] = True
        return cached

    if data.get('ok') and data.get('isLive') and data.get('isAuthenticLive'):
        API_CACHE.set(cache_key, data, ttl=OPENF1_HEAVY_FETCH_TTL)
    return data

from .config import STATIC_DIR, TRACK_CODES

def count_track_svgs() -> dict:
    folder = STATIC_DIR / "tracks"
    return {code: (folder / f"{code}.svg").exists() for code in TRACK_CODES}

@api.get("/api/feature-health")
def api_feature_health():
    return jsonify({
        "ok": True,
        "checks": {
            "routes": {
                "tyreStrategy": True,
                "pitPredictor": True,
                "raceStrategyTimeline": True,
                "trackShape": True,
                "liveLocation": True,
                "locationStream": True,
                "practiceLiveTiming": True,
                "weather": True,
                "standings": True,
                "monteCarlo": True,
                "liveTiming": True,
                "appHealth": True
            },
            "assets": {
                "trackSvgs": count_track_svgs(),
            },
            "sources": SOURCE_HEALTH,
        }
    })


def panel_check(name: str, payload: dict[str, Any], required: list[str]) -> dict[str, Any]:
    missing = [key for key in required if key not in payload]
    return {
        "ok": bool(payload.get("ok")) and not missing,
        "name": name,
        "missing": missing,
        "mode": payload.get("mode") or payload.get("dataSourceLabel"),
        "count": len(payload.get("events") or payload.get("recommendations") or payload.get("drivers") or []),
    }


@api.get("/api/app-health")
def api_app_health() -> Any:
    track_code = str(request.args.get("trackCode") or "MIA").upper()
    checks = []

    weather = build_weather_backend(track_code)
    tyres = build_tyre_strategy_backend(track_code=track_code)
    timeline = build_race_strategy_timeline(track_code=track_code)
    pit = build_pit_predictor_backend(track_code=track_code)
    practice = build_practice_live_timing_backend()

    checks.append(panel_check("weather", weather, ["ok", "weather", "trackCode"]))
    checks.append(panel_check("tyres", tyres, ["ok", "recommendations", "mode", "trackCode"]))
    checks.append(panel_check("raceStrategyTimeline", timeline, ["ok", "events", "mode", "trackCode"]))
    checks.append(panel_check("pitPredictor", pit, ["ok", "recommendations", "mode", "trackCode"]))
    checks.append(panel_check("practice", practice, ["ok", "drivers", "dataAgeLabel"]))

    prediction_ok = True
    prediction_missing: list[str] = []
    try:
        boot_path = Path(DATA_DIR) / "bootstrap_data.json"
        if not boot_path.exists():
            raise FileNotFoundError("bootstrap_data.json not found")
        boot = json.loads(boot_path.read_text())
        # Check structure only — do NOT run a full simulation on every health check
        required_boot_keys = ["FB_DRIVERS", "FB_CONSTRUCTORS", "RACE_SCHEDULE", "RELIABILITY_PRIORS", "TEAM_PACE", "DRIVER_SKILL_PRIORS"]
        prediction_missing = [k for k in required_boot_keys if not boot.get(k)]
        prediction_ok = not prediction_missing and bool(boot.get("FB_DRIVERS"))
        # Verify the prediction cache is warm (non-blocking)
        from . import prediction_refresher
        if prediction_refresher.is_ready():
            cached = prediction_refresher.get_cached()
            expected_keys = ["ok", "champDriver", "champConstructor", "driverProbabilities", "constructorProbabilities"]
            missing_from_cache = [k for k in expected_keys if k not in cached]
            if missing_from_cache:
                prediction_missing.extend([f"cache:{k}" for k in missing_from_cache])
                prediction_ok = False
    except Exception as e:
        prediction_ok = False
        prediction_missing = [str(e)]

    checks.append({
        "ok": prediction_ok,
        "name": "championshipPrediction",
        "missing": prediction_missing,
        "mode": "SIMULATION",
        "count": 0,
    })

    return jsonify({
        "ok": all(item["ok"] for item in checks),
        "trackCode": track_code,
        "checks": checks,
        "generatedAt": time.time(),
    })


# ── Routes moved from the old legacy.py blueprint ────────────────────────────
from .team_analysis import CIRCUIT_TECH_BRIEFS, calculate_driver_radar, build_team_analysis  # noqa: E402
from .live_race import build_live_race_prediction_backend  # noqa: E402
from .headshots import build_driver_headshots  # noqa: E402
from .bio_updates import run_bio_update  # noqa: E402
from .bios import load_dynamic_bios  # noqa: E402
from .sessions import latest_race_session_backend  # noqa: E402
from .transcription import transcribe_audio_url  # noqa: E402
from .backtest import run_backtest  # noqa: E402
from .clinch import build_clinch_scenarios  # noqa: E402


@api.get('/api/circuit-brief')
def api_circuit_brief() -> Any:
    name = request.args.get('name', 'BAH')
    brief = CIRCUIT_TECH_BRIEFS.get(name, CIRCUIT_TECH_BRIEFS.get('BAH'))
    return jsonify({'ok': True, 'brief': brief})


@api.get('/api/driver-radar')
def api_driver_radar() -> Any:
    d1 = request.args.get('d1', '')
    d2 = request.args.get('d2', '')
    return jsonify({
        'ok': True,
        'radar1': calculate_driver_radar(d1),
        'radar2': calculate_driver_radar(d2) if d2 else None,
    })


@api.post('/api/team-analysis')
def api_team_analysis() -> Any:
    payload = request.get_json(silent=True) or {}
    return jsonify(build_team_analysis(payload))


@api.get('/api/load-standings')
def api_load_standings() -> Any:
    # Same data as /api/standings (the old legacy copy was a near-duplicate).
    return jsonify(get_standings_data())


@api.post('/api/live-race-prediction')
def api_live_race_prediction() -> Any:
    payload = request.get_json(silent=True) or {}
    return jsonify(build_live_race_prediction_backend(payload))


@api.get('/api/live-session')
def api_live_session() -> Any:
    sess, is_live = latest_race_session_backend()
    if not sess:
        return jsonify({'ok': False, 'isLive': False, 'session': None, 'error': 'No race session found'})
    return jsonify({'ok': True, 'isLive': is_live, 'session': sess})


@api.get('/api/current-race-session')
def api_current_race_session() -> Any:
    return api_live_session()


@api.get('/api/driver-headshots')
def api_driver_headshots() -> Any:
    resp = jsonify(build_driver_headshots())
    resp.headers['Cache-Control'] = 'public, max-age=3600'
    return resp


@api.post('/api/transcribe-radio')
@rate_limit(6, 60)
def api_transcribe_radio() -> Any:
    payload = request.get_json(silent=True) or {}
    audio_url = str(payload.get('url') or '').strip()
    force = bool(payload.get('force')) and is_admin()
    return jsonify(transcribe_audio_url(audio_url, force=force))


@api.get('/api/dynamic-bios')
def api_dynamic_bios() -> Any:
    return jsonify({"ok": True, "data": load_dynamic_bios()})


@api.post('/api/update-bios')
@rate_limit(3, 60)
def api_update_bios() -> Any:
    payload = request.get_json(silent=True) or {}
    force = bool(payload.get("force"))
    if not is_admin():
        ok, remaining = global_cooldown("update-bios", 600)
        if not ok:
            return jsonify({"ok": False, "cooldown": True,
                            "error": f"Bios were updated recently. Try again in {int(remaining)}s."})
    return jsonify(run_bio_update(force=force))


@api.get('/api/backtest')
@rate_limit(4, 60)
def api_backtest() -> Any:
    """Calibration report: how well the model's pre-race win probabilities
    matched real results. ?year=2025&runs=2000 (admin may pass larger runs)."""
    year = int(request.args.get('year') or (CURRENT_F1_YEAR - 1))
    runs = int(request.args.get('runs') or 1000)
    runs = min(runs, 20000 if is_admin() else 2000)
    refresh = str(request.args.get('refresh') or '') in {'1', 'true'} and is_admin()
    return jsonify(run_backtest(year=year, runs=runs, refresh=refresh, allow_compute=is_admin()))


@api.get('/api/clinch-scenarios')
def api_clinch_scenarios() -> Any:
    """Exact (non-simulated) title maths for the remaining rounds."""
    return jsonify(build_clinch_scenarios())


@api.get('/api/season-signature')
def api_season_signature() -> Any:
    """Fingerprint of calendar/results/teams; the page reloads when it changes."""
    from .season_data import load_season, season_signature
    season = load_season()
    return jsonify({"ok": True, "signature": season_signature(season), "source": season.get("source"),
                    "fetchedAt": season.get("fetchedAt")})


@api.get('/api/auto-refresh')
def api_auto_refresh_status() -> Any:
    """When career stats and session updates were last refreshed."""
    from . import auto_refresh, career_stats
    cache = career_stats.load_cache()
    return jsonify({"ok": True, **auto_refresh.status(),
                    "careerBuiltFor": cache.get("builtFor"), "careerUpdatedAt": cache.get("updatedAt"),
                    "careerDrivers": len(cache.get("drivers") or {})})


@api.post('/api/auto-refresh')
@require_admin
def api_auto_refresh_trigger() -> Any:
    """Admin: run the background refresh now instead of waiting up to 10 minutes."""
    from . import auto_refresh
    auto_refresh.trigger()
    return jsonify({"ok": True, "triggered": True})


# ── Replay a past session through the live screen (admin) ─────────────────────
@api.post('/api/replay/start')
@require_admin
def api_replay_start() -> Any:
    """Body/query: year, meeting (e.g. "Qatar"), session ("Race"), speed (default 10), startMinute."""
    from . import f1_live
    p = {**request.args.to_dict(), **(request.get_json(silent=True) or {})}
    try:
        info = f1_live.start_replay(
            year=int(p.get("year") or CURRENT_F1_YEAR),
            meeting=str(p.get("meeting") or ""),
            session=str(p.get("session") or "Race"),
            speed=max(1.0, min(float(p.get("speed") or 10), 60.0)),
            start_minute=float(p.get("startMinute") or 0),
            background=True,
            session_key=p.get("sessionKey") or None,
        )
        return jsonify({"ok": True, "progress": info})
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)})


@api.get('/api/replay/catalog')
def api_replay_catalog() -> Any:
    """Past sessions that can be replayed: ?year=2025 (OpenF1 history starts in 2023)."""
    from . import f1_live
    try:
        year = int(request.args.get("year") or CURRENT_F1_YEAR)
    except ValueError:
        return jsonify({"ok": False, "error": "year must be a number"}), 400
    years = list(range(CURRENT_F1_YEAR, f1_live.FIRST_REPLAY_YEAR - 1, -1))
    if year not in years:
        return jsonify({"ok": False, "error": f"Replays are available for {years[-1]}–{years[0]}", "years": years}), 400
    return jsonify({**f1_live.replay_catalog(year), "years": years})


@api.post('/api/replay/control')
@require_admin
def api_replay_control() -> Any:
    """Body: {"speed": 1-60}, {"paused": true|false} and/or {"seek": seconds}."""
    from . import f1_live
    p = request.get_json(silent=True) or {}
    if p.get("seek") is not None:
        try:
            seek = float(p["seek"])
        except (TypeError, ValueError):
            return jsonify({"ok": False, "error": "seek must be a number of seconds"}), 400
        res = f1_live.seek_replay(seek)
        if not res.get("ok"):
            return jsonify(res), 409
        if p.get("speed") is None and p.get("paused") is None:
            return jsonify({**res, **f1_live.set_replay_speed()})
    speed = p.get("speed")
    paused = p.get("paused")
    return jsonify({"ok": True, **f1_live.set_replay_speed(
        float(speed) if speed is not None else None, bool(paused) if paused is not None else None)})


@api.post('/api/replay/stop')
@require_admin
def api_replay_stop() -> Any:
    from . import f1_live
    f1_live.stop_replay()
    return jsonify({"ok": True})


@api.get('/api/replay/status')
def api_replay_status() -> Any:
    from . import f1_live
    return jsonify({"ok": True, "active": f1_live.replay_active(), "progress": f1_live.progress(),
                    "replay": f1_live.status().get("replay")})
