"""
Background daemon that pre-computes the Monte Carlo championship prediction
every 30 minutes (after standings refresh) and stores the result in memory.

The /api/monte-carlo endpoint checks this cache first and returns instantly
instead of blocking the HTTP request with a CPU-heavy simulation.
"""
from __future__ import annotations

import copy
import logging
import threading
import time
from typing import Any

logger = logging.getLogger('f1_app')

# ── Module-level cache ───────────────────────────────────────────────────────
_LOCK = threading.Lock()
_FORCE_REFRESH = threading.Event()
_CACHED_RESULT: dict[str, Any] = {}
_LAST_REFRESH: float = 0.0
_REFRESH_INTERVAL_SECONDS = 1800.0  # 30 minutes — stays in sync with standings

# Number of Monte Carlo runs for the background simulation.
# No HTTP timeout pressure here, so we can afford far more than the
# real-time cap (3 000). 15 000 gives solid accuracy on a shared free CPU
# and typically finishes in 60–120 seconds.
_BACKGROUND_RUNS = 50_000


def get_cached() -> dict[str, Any]:
    """Return a shallow copy of the latest cached prediction, or {} if none."""
    with _LOCK:
        return dict(_CACHED_RESULT)


def get_cache_age() -> float:
    """Seconds since the last successful background prediction."""
    with _LOCK:
        if _LAST_REFRESH == 0.0:
            return float('inf')
        return time.time() - _LAST_REFRESH


def is_ready() -> bool:
    """True once the first background prediction has completed."""
    with _LOCK:
        return bool(_CACHED_RESULT)


# ── Internal helpers ─────────────────────────────────────────────────────────

def _live_race_schedule(boot: dict[str, Any]) -> list[dict[str, Any]]:
    """Real calendar with done flags, so finished races aren't simulated again."""
    static = boot.get('RACE_SCHEDULE') or []
    try:
        from .season_data import calendar, load_season, merge_with_static_schedule
        live = calendar(load_season(), boot.get('CIRCUIT_ID_MAP') or {})
        return merge_with_static_schedule(live, static) if live else static
    except Exception:
        logger.debug("Live calendar unavailable for predictions", exc_info=True)
        return static


def _build_payload(static_boot: dict[str, Any]) -> dict[str, Any]:
    """
    Assemble the Monte Carlo payload using the latest live standings overlay
    (from standings_refresher) merged on top of the static bootstrap data.
    """
    from . import standings_refresher
    from .standings import get_standings_data

    boot = copy.deepcopy(static_boot)

    # Pull latest live standings for drivers / constructors
    try:
        standings = get_standings_data()
        live_drivers = standings.get('liveDrivers') or []
        live_constructors = standings.get('liveConstructors') or []
    except Exception as exc:
        logger.warning(f"[prediction_refresher] Could not fetch live standings: {exc}")
        live_drivers = []
        live_constructors = []

    drivers = live_drivers if live_drivers else (boot.get('FB_DRIVERS') or [])
    constructors = live_constructors if live_constructors else (boot.get('FB_CONSTRUCTORS') or [])

    # Merge live skill/pace/engine-tier overlay from the standings refresher daemon
    overlay = standings_refresher.get_overlay()
    driver_skill = {**boot.get('DRIVER_SKILL_PRIORS', {}), **overlay.get('DRIVER_SKILL_PRIORS', {})}
    team_pace    = {**boot.get('TEAM_PACE', {}),           **overlay.get('TEAM_PACE', {})}
    # ENGINE_TIER: dynamically blended from actual DNF/pts data; falls back to
    # the hardcoded constant inside monte_carlo() if not yet available.
    engine_tier  = overlay.get('ENGINE_TIER') or {}

    payload: dict[str, Any] = {
        'drivers':      drivers,
        'constructors': constructors,
        'runs':         _BACKGROUND_RUNS,
        'raceSchedule': _live_race_schedule(boot),
        'reliability':  boot.get('RELIABILITY_PRIORS') or {},
        'teamPace':     team_pace,
        'driverSkill':  driver_skill,
    }
    if engine_tier:
        payload['ENGINE_TIER'] = engine_tier
    return payload


def _do_refresh(static_boot: dict[str, Any]) -> None:
    """Run one Monte Carlo prediction and store the result in the cache."""
    try:
        from .predictions import monte_carlo
        from . import standings_refresher

        logger.info(f"[prediction_refresher] Starting background simulation "
                    f"({_BACKGROUND_RUNS:,} runs)…")
        t0 = time.time()

        payload = _build_payload(static_boot)
        result  = monte_carlo(payload)

        elapsed = round(time.time() - t0, 1)

        if result.get('ok'):
            result['cachedAt']        = time.time()
            result['cacheRunSeconds'] = elapsed
            result['priorsAgeSeconds'] = round(standings_refresher.get_last_refresh_age(), 0)
            result['fromCache']       = True

            with _LOCK:
                global _CACHED_RESULT, _LAST_REFRESH
                _CACHED_RESULT = result
                _LAST_REFRESH  = time.time()

            logger.info(
                f"[prediction_refresher] Cache updated in {elapsed}s — "
                f"champion: {result.get('champDriver', {}).get('name')} "
                f"({result.get('champDriverProb')}%)"
            )
        else:
            logger.warning(f"[prediction_refresher] Simulation returned error: "
                           f"{result.get('error')} — cache NOT updated.")

    except Exception as exc:
        logger.error(f"[prediction_refresher] Refresh failed: {exc}", exc_info=True)


def _refresh_loop(static_boot: dict[str, Any]) -> None:
    """Long-running background loop."""
    while True:
        _do_refresh(static_boot)
        start = time.time()
        # Wait for the interval OR until forced
        _FORCE_REFRESH.wait(timeout=_REFRESH_INTERVAL_SECONDS)
        _FORCE_REFRESH.clear()


def force_refresh() -> None:
    """Wake up the background thread to run immediately."""
    _FORCE_REFRESH.set()


def start(static_boot: dict[str, Any]) -> None:
    """
    Start the background prediction daemon.
    Call once at app startup, AFTER standings_refresher.start() so the first
    run benefits from the freshest available priors.
    We delay the first run by 45 seconds to let standings_refresher finish its
    own initial fetch first.
    """
    def _delayed_start():
        logger.info("[prediction_refresher] Waiting 45 s for standings to settle…")
        time.sleep(45)
        _refresh_loop(static_boot)

    t = threading.Thread(target=_delayed_start, args=(), daemon=True)
    t.name = 'f1-prediction-refresher'
    t.start()
    logger.info("[prediction_refresher] Background prediction daemon scheduled "
                "(first run in ~45 s, then every 30 min).")
