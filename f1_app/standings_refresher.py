"""
Background daemon thread that refreshes dynamic bootstrap priors every 30 minutes.
The refreshed priors are stored in a module-level overlay dict that the Monte Carlo
endpoint consults ahead of the static bootstrap_data.json.
"""
from __future__ import annotations

import copy
import logging
import threading
import time
from typing import Any
from .http_client import safe_http_json
from .config import JOLPICA, CURRENT_F1_YEAR

logger = logging.getLogger('f1_app')

# Module-level overlay — updated by background thread
_LOCK = threading.Lock()
_OVERLAY: dict[str, Any] = {}
_LAST_REFRESH: float = 0.0
_REFRESH_INTERVAL_SECONDS = 1800.0  # 30 minutes


def get_overlay() -> dict[str, Any]:
    """Return a deep copy of the current dynamic override dict."""
    with _LOCK:
        return copy.deepcopy(_OVERLAY)


def get_last_refresh_age() -> float:
    """Return how many seconds ago the last successful refresh ran."""
    with _LOCK:
        if _LAST_REFRESH == 0.0:
            return float('inf')
        return time.time() - _LAST_REFRESH


def _do_refresh(static_boot: dict[str, Any]) -> None:
    try:
        from .standings import get_standings_data
        standings = get_standings_data()
        drivers = standings.get('liveDrivers') or []
        constructors = standings.get('liveConstructors') or []

        new_priors: dict[str, float] = {}
        new_pace: dict[str, float] = {}

        # Fetch race-by-race results for EMA momentum
        results_json = safe_http_json(f'{JOLPICA}/{CURRENT_F1_YEAR}/results.json?limit=500', timeout=7.0)
        races = (((results_json or {}).get('MRData') or {}).get('RaceTable') or {}).get('Races') or []

        driver_ema: dict[str, float] = {}
        team_ema: dict[str, float] = {}
        driver_teams = {d.get('name'): d.get('team') for d in drivers}
        alpha = 0.35  # Weight of the most recent race

        if races:
            for race in races:
                results = race.get('Results') or []
                team_race_pts = {}
                for r in results:
                    driver = r.get('Driver') or {}
                    first = driver.get('givenName', '').strip()
                    last = driver.get('familyName', '').strip()
                    name = f"{first} {last}".strip()
                    if name == 'Andrea Kimi Antonelli':
                        name = 'Kimi Antonelli'
                    
                    pts = float(r.get('points', 0))
                    
                    if name not in driver_ema:
                        driver_ema[name] = pts
                    else:
                        driver_ema[name] = (pts * alpha) + (driver_ema[name] * (1 - alpha))
                    
                    team = driver_teams.get(name)
                    if team:
                        team_race_pts[team] = team_race_pts.get(team, 0) + pts

                for team, pts in team_race_pts.items():
                    if team not in team_ema:
                        team_ema[team] = pts
                    else:
                        team_ema[team] = (pts * alpha) + (team_ema[team] * (1 - alpha))

        # Use EMA for priors if available, fallback to total pts
        if drivers:
            max_ema = max(driver_ema.values(), default=0.0)
            max_pts = max((d.get('pts', 0) for d in drivers), default=1) or 1
            
            for d in drivers:
                name = d.get('name') or ''
                if name == 'Andrea Kimi Antonelli':
                    name = 'Kimi Antonelli'
                
                if max_ema > 0 and name in driver_ema:
                    skill = 0.70 + 0.28 * (driver_ema[name] / max_ema)
                else:
                    pts = d.get('pts', 0)
                    skill = 0.70 + 0.28 * (pts / max_pts)
                new_priors[name] = round(skill, 3)
                
            # Fill priors for drivers not in standings
            for k, v in (static_boot.get('DRIVER_SKILL_PRIORS') or {}).items():
                if k not in new_priors:
                    new_priors[k] = v

        if constructors:
            max_team_ema = max(team_ema.values(), default=0.0)
            max_pts = max((c.get('pts', 0) for c in constructors), default=1) or 1
            
            for c in constructors:
                name = c.get('name') or ''
                if max_team_ema > 0 and name in team_ema:
                    pace = 0.60 + 0.40 * (team_ema[name] / max_team_ema)
                else:
                    pts = c.get('pts', 0)
                    pace = 0.60 + 0.40 * (pts / max_pts)
                new_pace[name] = round(pace, 3)
                
            for k, v in (static_boot.get('TEAM_PACE') or {}).items():
                if k not in new_pace:
                    new_pace[k] = v

        overlay: dict[str, Any] = {}
        if new_priors:
            overlay['DRIVER_SKILL_PRIORS'] = new_priors
        if new_pace:
            overlay['TEAM_PACE'] = new_pace

        # ── Dynamic engine tier update ──────────────────────────────────────────
        # Blend ENGINE_TIER priors with observed mechanical DNF rates and
        # pts-per-race deviations. Covers ALL 11 teams automatically.
        if races:
            try:
                from .predictions import compute_dynamic_engine_tiers
                race_schedule = static_boot.get('RACE_SCHEDULE') or []
                dynamic_tiers = compute_dynamic_engine_tiers(
                    races=races,
                    race_schedule=race_schedule,
                )
                overlay['ENGINE_TIER'] = dynamic_tiers
                logger.info(
                    '[standings_refresher] ENGINE_TIER updated from %d race results, '
                    '%d teams observed.',
                    len(races), len(dynamic_tiers),
                )
            except Exception as e_tier:
                logger.error('[standings_refresher] ENGINE_TIER update failed: %s', e_tier)

        with _LOCK:
            global _OVERLAY, _LAST_REFRESH
            _OVERLAY = overlay
            _LAST_REFRESH = time.time()

        logger.info(
            f"[standings_refresher] Dynamic priors updated: "
            f"{len(new_priors)} drivers, {len(new_pace)} teams."
        )
    except Exception as exc:
        logger.error(f"[standings_refresher] Refresh failed: {exc}")


def _refresh_loop(static_boot: dict[str, Any]) -> None:
    while True:
        _do_refresh(static_boot)
        start_t = time.time()
        # Sleep in short bursts so we can detect system wake from sleep via time.time() jumps
        while time.time() - start_t < _REFRESH_INTERVAL_SECONDS:
            time.sleep(5)


def start(static_boot: dict[str, Any]) -> None:
    """Start the background refresh daemon. Call once at app startup."""
    # Do an immediate first refresh on a short-lived thread so startup isn't blocked
    t_init = threading.Thread(target=_do_refresh, args=(static_boot,), daemon=True)
    t_init.start()

    # Start the long-running loop
    t = threading.Thread(target=_refresh_loop, args=(static_boot,), daemon=True)
    t.name = 'f1-standings-refresher'
    t.start()
    logger.info("[standings_refresher] Background refresh daemon started (30-min interval).")
