"""Background job that keeps season-derived data current without anyone clicking.

Every 10 minutes:
  1. Reload the season (calendar, results, standings) from Jolpica.
  2. When new results, sprints or qualifying are published, rebuild career
     stats for every driver on the grid (career_stats.py, ~1 min).
  3. Write the "latest session update" for each driver when a new session
     has finished (same logic as the manual Update Bios button).

Set F1_DISABLE_BACKGROUND=1 to switch it off (the test suite does).
"""
from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any

logger = logging.getLogger("f1_app")

INTERVAL = float(os.getenv("F1_AUTO_REFRESH_SECONDS", "600"))
CAREER_MAX_AGE = 24 * 3600.0
MIN_GAP = 2 * 3600.0
_STATE: dict[str, Any] = {"thread": None, "lastRun": None, "lastCareer": None, "lastBio": None, "lastError": None}
_WAKE = threading.Event()


def results_marker(season: dict[str, Any]) -> str:
    """Changes whenever a race, sprint or qualifying result is published."""
    def rounds(key: str, rows_key: str) -> str:
        return ",".join(f"{r.get('round')}:{len(r.get(rows_key) or [])}" for r in season.get(key) or [])
    return f"{season.get('year')}|{rounds('results', 'Results')}|{rounds('sprints', 'SprintResults')}|{rounds('qualifying', 'QualifyingResults')}"


def run_once() -> dict[str, Any]:
    from . import career_stats
    from .bio_updates import run_bio_update
    from .season_data import driver_season_stats, load_season

    report: dict[str, Any] = {"at": time.time()}
    season = load_season(force=True)
    if not season.get("schedule") and not season.get("results"):
        report["skipped"] = "no season data"
        return report

    marker = results_marker(season)
    cache = career_stats.load_cache(season.get("year"))
    age = time.time() - (cache.get("updatedAt") or 0)
    built = str(cache.get("builtFor") or "")
    new_race = built.split("|")[1:2] != marker.split("|")[1:2]   # race results changed
    other_change = built != marker                              # sprint / qualifying changed
    # ~250 requests per rebuild and Jolpica allows ~500/hour: rebuild right away
    # for a new race, otherwise at most every 2 hours.
    outdated = cache.get("format") != career_stats.FORMAT
    if new_race or outdated or (other_change and age > MIN_GAP) or age > CAREER_MAX_AGE:
        stats = driver_season_stats(season)
        snapshot = {did: {k: s[k] for k in ("wins", "pod", "poles", "pts", "starts", "dnf", "fastestLaps")}
                    for did, s in stats.items()}
        career_stats.refresh(sorted(stats), built_for=marker, year=season.get("year"), season_snapshot=snapshot)
        report["career"] = f"refreshed {len(stats)} drivers"
        _STATE["lastCareer"] = time.time()

    try:
        bio = run_bio_update(force=False)
        report["bio"] = "skipped (already processed)" if bio.get("skipped") else (
            f"updated {bio.get('updatedDrivers', 0)} drivers from session {bio.get('sessionKey')}" if bio.get("ok") else bio.get("error"))
        if bio.get("ok") and not bio.get("skipped"):
            _STATE["lastBio"] = time.time()
    except Exception as exc:
        report["bio"] = f"failed: {exc}"
    return report


def _loop() -> None:
    _WAKE.wait(3.0)  # let the app finish starting, then warm the caches
    while True:
        try:
            report = run_once()
            _STATE.update({"lastRun": time.time(), "lastReport": report, "lastError": None})
            logger.info("Auto-refresh: %s", report)
        except Exception as exc:
            _STATE["lastError"] = str(exc)
            logger.warning("Auto-refresh failed: %s", exc, exc_info=True)
        _WAKE.clear()
        _WAKE.wait(INTERVAL)


def start() -> None:
    if os.getenv("F1_DISABLE_BACKGROUND", "0").strip().lower() in {"1", "true", "yes", "on"}:
        return
    t = _STATE.get("thread")
    if t and t.is_alive():
        return
    t = threading.Thread(target=_loop, name="auto-refresh", daemon=True)
    _STATE["thread"] = t
    t.start()


def trigger() -> None:
    """Run the next cycle now (used by the admin refresh endpoint)."""
    _WAKE.set()


def status() -> dict[str, Any]:
    return {k: v for k, v in _STATE.items() if k != "thread"} | {"running": bool(_STATE.get("thread") and _STATE["thread"].is_alive())}
