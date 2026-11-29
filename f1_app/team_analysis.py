"""Team analysis, driver radar and circuit briefs (moved from legacy.py)."""
from __future__ import annotations


from typing import Any

import json
import logging



logger = logging.getLogger('f1_app')


from pathlib import Path

from .config import DATA_DIR





from .utils import canonical_team_name, get_tc, normalize_driver_standings, normalize_constructors_standings





_bootstrap_path = Path(DATA_DIR) / 'bootstrap_data.json'
BOOTSTRAP_DATA: dict[str, Any] = {}
try:
    BOOTSTRAP_DATA = json.loads(_bootstrap_path.read_text())
except Exception:
    logger.debug("Suppressed error in %s", __name__, exc_info=True)
    pass


CIRCUIT_TECH_BRIEFS = {
    'BAH': {'brake': 'High', 'aero': 'Medium-Low', 'overtake': 'High', 'stress': 'Thermal'},
    'SAU': {'brake': 'Medium', 'aero': 'Low', 'overtake': 'Medium', 'stress': 'G-Force'},
    'AUS': {'brake': 'High', 'aero': 'Medium', 'overtake': 'Medium', 'stress': 'Engine'},
    'JPN': {'brake': 'Low', 'aero': 'High', 'overtake': 'Low', 'stress': 'Tyre Lateral'},
    'CHN': {'brake': 'High', 'aero': 'Medium', 'overtake': 'High', 'stress': 'Front-Left'},
    'MIA': {'brake': 'High', 'aero': 'Medium-Low', 'overtake': 'Medium', 'stress': 'Heat'},
    'EMI': {'brake': 'High', 'aero': 'High', 'overtake': 'Low', 'stress': 'Kerbs'},
    'MON': {'brake': 'Extreme', 'aero': 'Max', 'overtake': 'Impossible', 'stress': 'Driver'},
    'ESP': {'brake': 'Medium', 'aero': 'High', 'overtake': 'Low', 'stress': 'Tyre wear'},
    'CAN': {'brake': 'Extreme', 'aero': 'Low', 'overtake': 'High', 'stress': 'Kerbs'},
    'AUT': {'brake': 'High', 'aero': 'Medium-Low', 'overtake': 'High', 'stress': 'Engine'},
    'GBR': {'brake': 'Low', 'aero': 'High', 'overtake': 'Medium', 'stress': 'Suspension'},
    'HUN': {'brake': 'High', 'aero': 'Max', 'overtake': 'Low', 'stress': 'Thermal'},
    'BEL': {'brake': 'Medium', 'aero': 'Low', 'overtake': 'High', 'stress': 'Compression'},
    'NED': {'brake': 'Medium', 'aero': 'High', 'overtake': 'Low', 'stress': 'Banked loads'},
    'ITA': {'brake': 'Extreme', 'aero': 'Min', 'overtake': 'High', 'stress': 'Engine'},
    'AZE': {'brake': 'Extreme', 'aero': 'Min', 'overtake': 'High', 'stress': 'Hybrid system'},
    'SIN': {'brake': 'Extreme', 'aero': 'Max', 'overtake': 'Low', 'stress': 'Humidity'},
    'USA': {'brake': 'High', 'aero': 'Medium', 'overtake': 'High', 'stress': 'Bumps'},
    'MEX': {'brake': 'Extreme', 'aero': 'Max', 'overtake': 'Medium', 'stress': 'Altitude'},
    'BRA': {'brake': 'High', 'aero': 'Medium', 'overtake': 'High', 'stress': 'Engine'},
    'LVG': {'brake': 'Extreme', 'aero': 'Min', 'overtake': 'High', 'stress': 'Cold tyres'},
    'QAT': {'brake': 'Low', 'aero': 'High', 'overtake': 'Low', 'stress': 'Dust'},
    'ABU': {'brake': 'High', 'aero': 'Medium', 'overtake': 'Medium', 'stress': 'Brake cooling'}
}




def calculate_driver_radar(driver_name: str) -> dict[str, int]:
    """Generates professional performance scores (0-100) based on 2026 form and traits."""
    # Deterministic noise based on name for trait variety
    h = sum(ord(c) for c in driver_name)
    
    # Base trait modifiers (subjective professional assessment)
    TRAITS = {
        'Max Verstappen': {'pace': 98, 'craft': 95, 'cons': 96, 'tyre': 92, 'def': 94},
        'Lewis Hamilton': {'pace': 95, 'craft': 98, 'cons': 94, 'tyre': 97, 'def': 93},
        'Charles Leclerc': {'pace': 99, 'craft': 92, 'cons': 90, 'tyre': 88, 'def': 90},
        'Lando Norris': {'pace': 94, 'craft': 93, 'cons': 95, 'tyre': 94, 'def': 92},
        'George Russell': {'pace': 96, 'craft': 90, 'cons': 92, 'tyre': 90, 'def': 91},
        'Kimi Antonelli': {'pace': 97, 'craft': 88, 'cons': 85, 'tyre': 84, 'def': 86},
    }
    
    base = TRAITS.get(driver_name, {
        'pace': 85 + (h % 10),
        'craft': 82 + ((h*7) % 12),
        'cons': 80 + ((h*3) % 15),
        'tyre': 78 + ((h*2) % 18),
        'def': 80 + ((h*5) % 14)
    })
    
    # Adjust slightly based on 2026 team points for "live form"
    # (Simplified for now, in a real app would use the standing DB)
    return base



def find_constructor_entry(team_name: str, constructors: list[dict[str, Any]], team_order: list[str]) -> dict[str, Any] | None:
    target = canonical_team_name(team_name, team_order)
    for c in constructors or []:
        if canonical_team_name(c.get('name') or c.get('team_name') or '', team_order) == target:
            return c
    return None

def team_drivers_for(team_name: str, drivers: list[dict[str, Any]], team_order: list[str]) -> list[dict[str, Any]]:
    target = canonical_team_name(team_name, team_order)
    return [d for d in drivers or [] if canonical_team_name(d.get('team') or d.get('team_name') or '', team_order) == target]


def generate_team_insights(drivers: list[dict[str, Any]], constructors: list[dict[str, Any]], race_schedule: list[dict[str, Any]], reliability: dict[str, float], team_pace: dict[str, float], live_pitstops: dict[str, float], team_metrics: dict[str, dict[str, Any]], team_order: list[str]) -> dict[str, dict[str, Any]]:
    done = max(sum(1 for r in race_schedule if r.get('done')), 1)
    engineering = {}
    for team_name in team_order:
        metrics = dict(team_metrics.get(team_name) or {})
        live = find_constructor_entry(team_name, constructors, team_order) or {'pts': 0, 'pos': 11, 'name': team_name}
        pace = float(team_pace.get(team_name, 0.50))
        team_drivers = team_drivers_for(team_name, drivers, team_order)
        team_pts = int(live.get('pts', 0))
        pts_per_race = f"{(team_pts / done):.1f}" if done > 0 else '0'
        avg_rel = sum(float(reliability.get(d.get('name'), 0.93)) for d in team_drivers) / max(len(team_drivers), 1) if team_drivers else 0.93
        pit_score = int(round(float(live_pitstops.get(team_name) or metrics.get('pitstop') or 78)))
        strengths = []
        if int(live.get('pos', 11)) <= 3:
            strengths.append(f"P{live.get('pos')} in constructors — {team_pts} points from {done} race{'s' if done > 1 else ''}")
        if pace >= 0.90:
            strengths.append(f"Top-tier car pace ({round(pace * 100)}/100)")
        if avg_rel >= 0.95:
            strengths.append(f"Excellent reliability ({round(avg_rel * 100)}%)")
        if pit_score >= 88:
            strengths.append(f"Elite pit stop execution ({pit_score}/100)")
        if float(pts_per_race) >= 20:
            strengths.append(f"{pts_per_race} points per race — championship pace")
        for d in team_drivers:
            if int(d.get('pts', 0)) >= team_pts * 0.6 and int(d.get('pts', 0)) > 10:
                strengths.append(f"{str(d.get('name', '')).split(' ')[-1]} carrying the team with {d.get('pts', 0)} points")
        if int(live.get('pos', 11)) <= 5 and pace < 0.75:
            strengths.append('Overperforming vs car pace — extracting maximum')
        if not strengths:
            strengths.append('Competitive midfield package')
        weaknesses = []
        if avg_rel < 0.88:
            weaknesses.append(f"Reliability concern — {round((1 - avg_rel) * 100)}% DNF rate")
        if pit_score < 78:
            weaknesses.append(f"Pit stops below average ({pit_score}/100)")
        if int(live.get('pos', 11)) > 7 and pace > 0.60:
            weaknesses.append(f"P{live.get('pos')} in standings — underperforming vs car potential")
        if pace < 0.55:
            weaknesses.append(f"Lowest car pace in the field ({round(pace * 100)}/100)")
        leader = constructors[0] if constructors else None
        if leader and int(leader.get('pts', 0)) - team_pts > 50:
            weaknesses.append(f"{int(leader.get('pts', 0)) - team_pts} points behind {leader.get('name') or 'P1'}")
        for d in team_drivers:
            if int(d.get('pts', 0)) == 0 and done >= 2:
                weaknesses.append(f"{str(d.get('name', '')).split(' ')[-1]} yet to score in {done} races")
        if not weaknesses:
            weaknesses.append('No major weaknesses identified')
        improvements = []
        if avg_rel < 0.90:
            improvements.append({'tag': 'engine', 'advice': f"Reliability at {round(avg_rel * 100)}% needs immediate attention — target {round(min(avg_rel + 0.05, 0.98) * 100)}% by mid-season through PU conservation modes."})
        if pit_score < 82:
            improvements.append({'tag': 'pit', 'advice': f"Pit stops averaging {pit_score}/100 — dedicated pit crew drills and equipment audit needed before next race."})
        if pace < 0.70 and int(live.get('pos', 11)) > 6:
            improvements.append({'tag': 'aero', 'advice': f"Car pace deficit significant ({round(pace * 100)}/100) — prioritise aerodynamic development, consider bold setup experiments at upcoming races."})
        if float(pts_per_race) < 5 and pace > 0.55:
            improvements.append({'tag': 'strat', 'advice': f"Only {pts_per_race} pts/race despite decent pace — review race strategy and qualifying preparation for missed opportunities."})
        if not improvements:
            improvements.append({'tag': 'strat', 'advice': f"Maintain current trajectory — {pts_per_race} pts/race is on target. Focus on consistency and development for second half of season."})
        metrics['strengths'] = strengths
        metrics['weaknesses'] = weaknesses
        metrics['improvements'] = improvements
        engineering[team_name] = metrics
    return engineering

def build_team_analysis(payload: dict[str, Any]) -> dict[str, Any]:
    live_drivers = payload.get('liveDrivers') or []
    live_constructors = payload.get('liveConstructors') or []
    fallback_drivers = payload.get('fallbackDrivers') or []
    fallback_constructors = payload.get('fallbackConstructors') or []
    race_schedule = payload.get('raceSchedule') or []
    latest_mc = payload.get('latestMonteCarloResult') or {}
    reliability = payload.get('reliability') or {}
    team_pace = payload.get('teamPace') or {}
    live_pitstops = payload.get('livePitstops') or {}
    team_metrics = payload.get('teamMetrics') or {}
    team_order = payload.get('teamOrder') or []
    constructors = normalize_constructors_standings(live_constructors or fallback_constructors, team_order)
    drivers = normalize_driver_standings(live_drivers or fallback_drivers, team_order)
    engineering = generate_team_insights(drivers, constructors, race_schedule, reliability, team_pace, live_pitstops, team_metrics, team_order)
    done = max(sum(1 for r in race_schedule if r.get('done')), 1)
    total = max(sum(1 for r in race_schedule if not r.get('canc')), done)
    remaining = max(total - done, 0)
    mc_projection = {}
    for name, pts in (latest_mc.get('constructorMedianPts') or {}).items():
        key = canonical_team_name(name, team_order)
        if not key:
            continue
        val = int(round(float(pts or 0)))
        mc_projection[key] = max(mc_projection.get(key, 0), val)
    has_mc = bool(mc_projection)
    teams = []
    for team_name in team_order:
        eng = engineering.get(team_name, {})
        live = find_constructor_entry(team_name, constructors, team_order) or {'name': team_name, 'pts': 0, 'pos': 11}
        pace_model = float(team_pace.get(team_name, (eng.get('pace', 50) / 100)))
        pace_score = round(pace_model * 100)
        team_drivers = team_drivers_for(team_name, drivers, team_order)
        team_pts = int(live.get('pts', 0))
        pts_per_race_num = team_pts / done if done > 0 else 0.0
        pts_per_race = f"{pts_per_race_num:.1f}" if done > 0 else '—'
        reliability_using_fallback = not bool(team_drivers)
        avg_rel = sum(float(reliability.get(d.get('name'), 0.93)) for d in team_drivers) / max(len(team_drivers), 1) if team_drivers else (float(eng.get('reliability', 93)) / 100)
        rel_score = round(avg_rel * 100)
        pitstop_using_fallback = not (float(live_pitstops.get(team_name, 0)) > 0)
        pit_stop = round(float(live_pitstops.get(team_name) or eng.get('pitstop') or (team_metrics.get(team_name) or {}).get('pitstop') or 78))
        driver_count = min(len(team_drivers) or 2, 2)
        estimated_pts_per_race = pace_model * 0.55 * 25 * avg_rel * driver_count
        race_fraction = min(done / total, 1) if total else 0
        evidence_w = race_fraction * race_fraction * (3 - 2 * race_fraction)
        live_pts_per_race = pts_per_race_num if done > 0 else estimated_pts_per_race
        blended_rate = estimated_pts_per_race * (1 - evidence_w) + live_pts_per_race * evidence_w
        heuristic_projected = round(team_pts + blended_rate * remaining)
        projected = mc_projection.get(team_name, heuristic_projected) if has_mc else heuristic_projected
        projection_source = 'MONTE CARLO' if (has_mc and team_name in mc_projection) else 'HEURISTIC FALLBACK'
        leader = constructors[0] if constructors else None
        gap = max(0, int(leader.get('pts', 0)) - team_pts) if leader and canonical_team_name(leader.get('name'), team_order) != canonical_team_name(team_name, team_order) else 0
        gap_str = f"-{gap} pts from P1" if gap > 0 else 'CHAMPIONSHIP LEADER'
        overperforming = int(live.get('pos', 11)) <= 3 and pace_model < 0.80
        underperforming = int(live.get('pos', 11)) > 5 and pace_model > 0.80
        current_strength = 'Overperforming vs car pace — extracting maximum' if overperforming else 'Underperforming vs car potential — issues limiting results' if underperforming else (eng.get('strengths') or ['Competitive package'])[0]
        team_subtitle = f"P{live.get('pos', 11)} in constructors — {team_pts} points from {done} race{'s' if done > 1 else ''}"
        team_drivers_sorted = sorted(team_drivers, key=lambda d: int(d.get('pts', 0)), reverse=True)
        lead_driver = team_drivers_sorted[0] if team_drivers_sorted else None
        driver_line = ' · '.join(f"{d.get('name')} ({d.get('pts', 0)})" for d in team_drivers_sorted) if team_drivers_sorted else 'Driver data unavailable'
        source_notes = []
        if not live_constructors:
            source_notes.append('Constructor points are cached fallback data')
        if not live_drivers:
            source_notes.append('Driver points are cached fallback data')
        if pitstop_using_fallback:
            source_notes.append('Pit stop score is using fallback priors')
        if reliability_using_fallback:
            source_notes.append('Reliability is estimated from fallback priors')
        if projection_source != 'MONTE CARLO':
            source_notes.append('Projected final points are using the heuristic fallback because the constructors simulation has not been run yet')
        teams.append({
            'name': team_name,
            'col': get_tc(team_name),
            'live': {'name': live.get('name', team_name), 'pts': team_pts, 'pos': int(live.get('pos', 11))},
            'pace': pace_model,
            'paceScore': pace_score,
            'relScore': rel_score,
            'pitStop': pit_stop,
            'ptsPerRace': pts_per_race,
            'projected': int(projected),
            'projectionSource': projection_source,
            'gap': gap_str,
            'pu': eng.get('pu', '—'),
            'chassis': eng.get('chassis', '—'),
            'currentStrength': current_strength,
            'teamSubtitle': team_subtitle,
            'leadDriver': lead_driver,
            'driverLine': driver_line,
            'criticalWeakness': (eng.get('weaknesses') or ['No critical weakness flagged'])[0],
            'improvements': eng.get('improvements') or [],
            'strengths': (eng.get('strengths') or [])[:4],
            'weaknesses': (eng.get('weaknesses') or [])[:4],
            'sourceNotes': source_notes,
            'showingFallback': bool(source_notes),
        })
    return {
        'sourceLabel': 'LIVE' if (live_constructors and live_drivers) else 'HARDCODED FALLBACK',
        'projectionLabel': 'MONTE CARLO' if has_mc else 'HEURISTIC FALLBACK',
        'showingFallbackSummary': not (live_constructors and live_drivers),
        'teams': teams,
    }

