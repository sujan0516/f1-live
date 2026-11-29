"""Exact championship maths for the rounds that are left.

No simulation: this is the arithmetic a broadcaster uses on "what does X need"
graphics. Late in a season it answers the title question exactly, where Monte
Carlo can only approximate it.

Rules assumed (2025+ regulations): race 25-18-15-12-10-8-6-4-2-1, sprint
8-7-6-5-4-3-2-1, no fastest-lap point. A points tie is decided on countback
(most wins, then most 2nds, ...), which this module flags but does not resolve.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .config import DATA_DIR
from .constants import PTS_TABLE, SPRINT_PTS

RACE_MAX = PTS_TABLE[0]
SPRINT_MAX = SPRINT_PTS[0]
OUT = 0  # "no points" finish


def remaining_events(schedule: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Flatten remaining weekends into individual point-scoring events, in order."""
    events = []
    for race in schedule:
        if race.get("done") or race.get("canc"):
            continue
        code = race.get("n")
        name = race.get("f") or code
        if race.get("sprint"):
            events.append({"code": code, "name": f"{name} Sprint", "type": "sprint", "max": SPRINT_MAX})
        events.append({"code": code, "name": name, "type": "race", "max": RACE_MAX})
    return events


def _points_for(position: int, event_type: str) -> int:
    table = SPRINT_PTS if event_type == "sprint" else PTS_TABLE
    return table[position - 1] if 1 <= position <= len(table) else 0


def title_status(entries: list[dict[str, Any]], max_remaining: int) -> list[dict[str, Any]]:
    """For each driver/team: still mathematically alive? Already champion?"""
    if not entries:
        return []
    ranked = sorted(entries, key=lambda e: -float(e.get("pts") or 0))
    leader_pts = float(ranked[0].get("pts") or 0)
    second_pts = float(ranked[1].get("pts") or 0) if len(ranked) > 1 else 0.0
    out = []
    for i, e in enumerate(ranked):
        pts = float(e.get("pts") or 0)
        ceiling = pts + max_remaining
        out.append({
            "name": e.get("name"),
            "team": e.get("team"),
            "pts": pts,
            "gapToLeader": leader_pts - pts,
            "maxPossible": ceiling,
            "alive": ceiling >= leader_pts,
            "tieOnlyViaCountback": ceiling == leader_pts and i > 0,
            "clinched": i == 0 and pts > second_pts + max_remaining,
        })
    return out


def next_event_matrix(leader: dict[str, Any], rival: dict[str, Any], event: dict[str, Any],
                      max_after: int) -> list[dict[str, Any]]:
    """For each leader finish, the worst rival finish that still eliminates the rival.

    Returns rows like {"leaderFinish": 3, "rivalEliminatedIfRivalFinishes": "P5 or lower"}.
    Finishing positions 1..N (N = number of scoring places) plus 0 = outside the points.
    """
    places = len(SPRINT_PTS if event["type"] == "sprint" else PTS_TABLE)
    lp0, rp0 = float(leader["pts"]), float(rival["pts"])
    rows = []
    for lpos in list(range(1, places + 1)) + [OUT]:
        lpts = lp0 + _points_for(lpos, event["type"])
        eliminated_at: list[int] = []
        countback_at: list[int] = []
        for rpos in list(range(1, places + 1)) + [OUT]:
            if rpos and rpos == lpos:
                continue  # two cars can't share a finishing position
            rpts = rp0 + _points_for(rpos, event["type"])
            margin = lpts - (rpts + max_after)
            if margin > 0:
                eliminated_at.append(rpos)
            elif margin == 0:
                countback_at.append(rpos)
        rows.append({
            "leaderFinish": "No points" if lpos == OUT else f"P{lpos}",
            "rivalEliminatedIf": _describe(eliminated_at, places, skip=lpos),
            "tieOnCountbackIf": _describe(countback_at, places, skip=lpos) if countback_at else None,
        })
    return rows


def _describe(positions: list[int], places: int, skip: int = OUT) -> str:
    if not positions:
        return "never (rival stays in contention)"
    scoring = sorted(p for p in positions if p)
    possible = set(range(1, places + 1)) - {skip}
    if OUT in positions and possible <= set(scoring):
        return "always"
    # The leader's own position is impossible for the rival, so it doesn't break a run.
    filled = sorted(set(scoring) | ({skip} if skip and scoring and skip > scoring[0] else set()))
    if scoring and filled == list(range(scoring[0], places + 1)) and OUT in positions:
        return f"rival finishes P{scoring[0]} or lower"
    if positions == [OUT]:
        return "rival scores no points"
    return ", ".join("no points" if p == OUT else f"P{p}" for p in sorted(positions, key=lambda x: x or 99))


def build_clinch_scenarios(drivers: list[dict[str, Any]] | None = None,
                           constructors: list[dict[str, Any]] | None = None,
                           schedule: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    if drivers is None or constructors is None or schedule is None:
        drivers, constructors, schedule = _load_current()
    events = remaining_events(schedule)
    max_remaining = sum(e["max"] for e in events)
    # Constructors score with two cars per event.
    max_remaining_team = sum(e["max"] + (_points_for(2, e["type"])) for e in events)

    d_status = title_status(drivers, max_remaining)
    c_status = title_status(constructors, max_remaining_team)

    next_event = events[0] if events else None
    matrices = []
    if next_event and d_status and not d_status[0]["clinched"]:
        max_after = max_remaining - next_event["max"]
        leader = d_status[0]
        for rival in [d for d in d_status[1:] if d["alive"]]:
            matrices.append({
                "rival": rival["name"],
                "rows": next_event_matrix(leader, rival, next_event, max_after),
            })

    alive = [d["name"] for d in d_status if d["alive"]]
    if not events:
        headline = "Season complete."
    elif d_status and d_status[0]["clinched"]:
        headline = f"{d_status[0]['name']} has clinched the drivers' title."
    elif len(alive) == 1:
        headline = f"Only {alive[0]} can still win the title."
    else:
        headline = (f"{len(alive)} drivers can still win: {', '.join(alive)}. "
                    f"{max_remaining} points left across {len(events)} events.")

    return {
        "ok": True,
        "headline": headline,
        "eventsRemaining": events,
        "maxPointsRemaining": max_remaining,
        "maxTeamPointsRemaining": max_remaining_team,
        "drivers": d_status,
        "constructors": c_status,
        "nextEvent": next_event,
        "leaderNextEventScenarios": matrices,
        "notes": [
            "Exact arithmetic, not a simulation.",
            "Ties are decided on countback (most wins, then 2nds, ...) and are flagged, not resolved.",
        ],
    }


def _load_current() -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    from .race_context import get_race_context
    from .standings import get_standings_data

    ctx = get_race_context()
    schedule = ctx.get("schedule") or []
    st = get_standings_data()
    drivers = st.get("liveDrivers") or []
    constructors = st.get("liveConstructors") or []
    if not drivers or not constructors:
        # Live season standings (cached) before the static file's early-season table.
        from .season_data import canonical_team, driver_season_stats, load_season, team_season_stats
        season = load_season()
        if not drivers and season.get("driverStandings"):
            drivers = [{"name": s["fullName"], "team": canonical_team(s["team"]), "pts": s["pts"]}
                       for s in driver_season_stats(season).values() if s["pos"]]
        if not constructors and season.get("constructorStandings"):
            constructors = [{"name": canonical_team(s["name"]), "pts": s["pts"]}
                            for s in team_season_stats(season).values() if s["pos"]]
    if not drivers or not constructors:
        boot = json.loads((Path(DATA_DIR) / "bootstrap_data.json").read_text())
        drivers = drivers or boot.get("FB_DRIVERS") or []
        constructors = constructors or boot.get("FB_CONSTRUCTORS") or []
    return drivers, constructors, schedule
