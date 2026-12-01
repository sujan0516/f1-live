"""
Points progression endpoint: builds cumulative per-driver points series
from Jolpica historical results for the current season.
"""
from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Any

from .config import JOLPICA, CURRENT_F1_YEAR, TEAM_COLORS, DATA_DIR
from .season_data import as_payload as season_payload
from .http_client import safe_http_json
from .constants import CIRCUIT_ID_MAP
from .utils import display_driver_name

logger = logging.getLogger('f1_app')


def build_points_progression() -> dict[str, Any]:
    """
    Returns:
      {
        ok: True,
        series: [
          { name: "George Russell", team: "Mercedes", color: "#00d2be",
            points: [0, 25, 43, …],  # one entry per completed race
            maxPossiblePts: 518,
            eliminated: False },
          …
        ],
        races: ["AUS", "CHN", "JPN", …],   # race codes in order
        totalRemaining: 18,
        generatedAt: 1234567890.0
      }
    """
    results_json = season_payload('results')
    races_data = (
        ((results_json or {}).get('MRData') or {}).get('RaceTable') or {}
    ).get('Races') or []

    if not races_data:
        return {
            'ok': False,
            'error': 'No results data available from Jolpica',
            'series': [],
            'races': [],
            'generatedAt': time.time(),
        }

    # Build cumulative points per driver
    driver_cumulative: dict[str, list[int]] = {}
    driver_team: dict[str, str] = {}
    race_codes: list[str] = []

    for race in races_data:
        circuit = (race.get('Circuit') or {}).get('circuitId', '')
        # Try to map to our track code, fall back to round number
        from .season_data import track_code_for_race
        code = track_code_for_race(race, CIRCUIT_ID_MAP) or f"R{race.get('round', '?')}"
        race_codes.append(code)

        results = race.get('Results') or []
        seen_this_race: set[str] = set()
        for r in results:
            driver = r.get('Driver') or {}
            fname = (driver.get('givenName') or '').strip()
            lname = (driver.get('familyName') or '').strip()
            # Same display name as the standings ("Kimi Antonelli"), so the
            # sparkline and chart lines match up with the driver rows.
            full = display_driver_name(f"{fname} {lname}".strip()) if (fname or lname) else ''
            if not full:
                continue
            seen_this_race.add(full)
            try:
                pts = float(r.get('points') or 0)
            except (ValueError, TypeError):
                pts = 0.0

            # Map constructor name
            constructors = r.get('Constructors') or [{}]
            team_name = (constructors[0].get('name') or '') if constructors else ''

            if full not in driver_cumulative:
                driver_cumulative[full] = []
                driver_team[full] = team_name

            prev = driver_cumulative[full][-1] if driver_cumulative[full] else 0
            driver_cumulative[full].append(int(prev + pts))

        # For drivers who didn't participate in this race (DNS/absent), carry forward
        for name in list(driver_cumulative):
            if name not in seen_this_race:
                prev = driver_cumulative[name][-1] if driver_cumulative[name] else 0
                driver_cumulative[name].append(prev)

    # Points remaining: 25 pts/race × remaining races + bonus (fastest lap, sprint)
    n_races_done = len(races_data)
    # Total 2026 season races (non-cancelled): pull from bootstrap or default 22
    import json
    try:
        boot = json.loads((DATA_DIR / 'bootstrap_data.json').read_text())
        schedule = boot.get('RACE_SCHEDULE') or []
        total_races = sum(1 for r in schedule if not r.get('canc'))
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        total_races = 22
    remaining = max(total_races - n_races_done, 0)
    # Conservative max: 26 pts per race (25 + 1 fastest lap) + sprint races (8 pts ea)
    max_per_race = 26
    try:
        sprint_remaining = sum(
            1 for r in schedule
            if r.get('sprint') and not r.get('done') and not r.get('canc')
        )
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        sprint_remaining = 0
    max_extra = remaining * max_per_race + sprint_remaining * 8

    # Current leader points to determine elimination
    max_current = max(
        (pts[-1] for pts in driver_cumulative.values() if pts), default=0
    )

    series = []
    for name, pts_series in driver_cumulative.items():
        current = pts_series[-1] if pts_series else 0
        max_possible = current + max_extra
        eliminated = (max_possible < max_current)
        team = driver_team.get(name, '')
        color = TEAM_COLORS.get(team, '#888888')
        series.append({
            'name': name,
            'team': team,
            'color': color,
            'points': pts_series,
            'currentPts': current,
            'maxPossiblePts': max_possible,
            'eliminated': eliminated,
        })

    # Sort by current points descending
    series.sort(key=lambda x: -x['currentPts'])

    return {
        'ok': True,
        'series': series,
        'races': race_codes,
        'racesDone': n_races_done,
        'totalRemaining': remaining,
        'generatedAt': time.time(),
    }
