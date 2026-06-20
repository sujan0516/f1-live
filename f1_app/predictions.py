import logging
import numpy as np
from typing import Any
from .config import TEAM_ORDER_DEFAULT
from .utils import normalize_driver_standings, normalize_constructors_standings, canonical_team_name
from .constants import PTS_TABLE, SPRINT_PTS, CIRCUIT_OVERTAKE_DEFAULT
from .tyres import get_deg_rate
from .sessions import infer_total_laps

logger = logging.getLogger('f1_app')

ENGINE_MAP: dict[str, str] = {
    'Mercedes': 'Mercedes', 'McLaren': 'Mercedes', 'Williams': 'Mercedes',
    'Ferrari': 'Ferrari', 'Haas': 'Ferrari',
    'Red Bull': 'Ford', 'Racing Bulls': 'Ford',
    'Aston Martin': 'Honda',
    'Alpine': 'Alpine',
    'Audi': 'Audi', 
    'Cadillac': 'Cadillac',
}

DRIVER_CRASH_RISK: dict[str, float] = {
    'Max Verstappen': 0.10, 'Lewis Hamilton': 0.08, 'Charles Leclerc': 0.22,
    'Lando Norris': 0.15, 'George Russell': 0.14, 'Oscar Piastri': 0.12,
    'Carlos Sainz': 0.14, 'Fernando Alonso': 0.11, 'Kimi Antonelli': 0.28,
    'Isack Hadjar': 0.32, 'Arvid Lindblad': 0.35, 'Gabriel Bortoleto': 0.33,
    'Franco Colapinto': 0.36, 'Pierre Gasly': 0.17, 'Esteban Ocon': 0.19,
    'Oliver Bearman': 0.30, 'Liam Lawson': 0.25, 'Alexander Albon': 0.16,
    'Nico Hulkenberg': 0.15, 'Lance Stroll': 0.21, 'Valtteri Bottas': 0.14,
    'Sergio Perez': 0.18, 'Yuki Tsunoda': 0.26,
}

WET_KINGS: dict[str, float] = {
    'Max Verstappen': 1.12, 'Lewis Hamilton': 1.10, 'Fernando Alonso': 1.08,
    'Charles Leclerc': 1.04, 'Lando Norris': 1.03, 'George Russell': 1.03,
    'Oscar Piastri': 1.02, 'Pierre Gasly': 1.02, 'Carlos Sainz': 1.02,
}

def _box_muller_normal(shape: tuple[int, ...], rng: np.random.Generator) -> np.ndarray:
    u1 = rng.uniform(1e-10, 1.0, shape)
    u2 = rng.uniform(0.0, 1.0, shape)
    return np.sqrt(-2.0 * np.log(u1)) * np.cos(2.0 * np.pi * u2)

def build_pace_model(
    drivers: list[dict[str, Any]],
    race_schedule: list[dict[str, Any]],
    team_pace: dict[str, float],
    driver_skill: dict[str, float],
) -> np.ndarray:
    done = max(sum(1 for r in race_schedule if r.get('done')), 1)
    total = max(sum(1 for r in race_schedule if not r.get('canc')), 1)

    skill = np.array([float(driver_skill.get(d.get('name'), 0.70)) for d in drivers])
    team  = np.array([float(team_pace.get(d.get('team'), 0.55)) for d in drivers])
    form_raw = np.array([max(float(d.get('pts', 0)) / done, 0.5) / 25.0 for d in drivers])

    t = done / total
    evidence_weight = t * t * (3.0 - 2.0 * t)

    raw_prior = 0.65 + (skill * team - 0.35) * 0.6
    prior = raw_prior / (raw_prior.sum() or 1.0)

    flat_form = np.sqrt(form_raw)
    form = flat_form / (flat_form.sum() or 1.0)

    blended = prior * (1.0 - evidence_weight) + form * evidence_weight
    return blended / (blended.sum() or 1.0)

def _simulate_race_vectorised(
    pace: np.ndarray,
    driver_names: list[str],
    driver_teams: list[str],
    reliability: dict[str, float],
    circuit_overtake: float,
    safety_car_chance: float,
    rain_chance: float,
    total_laps: int,
    runs: int,
    rng: np.random.Generator,
) -> tuple[np.ndarray, np.ndarray]:
    n = len(driver_names)
    pts_lookup = np.array(PTS_TABLE + [0] * max(n - len(PTS_TABLE), 0), dtype=np.int32)

    is_wet = rng.random(runs) < rain_chance
    wet_f  = is_wet.astype(np.float64)

    wet_mult = np.array([WET_KINGS.get(nm, 0.98) for nm in driver_names])
    wet_mult_mat = 1.0 + wet_f[:, np.newaxis] * (wet_mult[np.newaxis, :] - 1.0)
    
    # Map abstract 'pace' array to base lap times in seconds
    base_lap_time = 90.0 - (pace[np.newaxis, :] * 100.0)
    base_lap_time = base_lap_time * wet_mult_mat

    overtake_σ_scale = 0.75 + 0.25 * circuit_overtake
    base_sigma = np.where(is_wet, 0.45, 0.30) * overtake_σ_scale

    # Race state initialization
    race_time = np.zeros((runs, n), dtype=np.float64)
    tyre_age = np.zeros((runs, n), dtype=np.int32)
    
    # 0=Soft, 1=Medium, 2=Hard
    compounds = np.array([0.12, 0.08, 0.04]) # deg per lap in seconds
    max_life = np.array([15, 25, 40])
    current_tyre = rng.integers(0, 3, size=(runs, n))

    # Reliability & Crash probability per lap
    mech_surv = np.array([1.0 - (1.0 - float(reliability.get(nm, 0.93))) * 0.55 for nm in driver_names])
    mech_prob = 1.0 - mech_surv[np.newaxis, :]
    crash_base = np.array([DRIVER_CRASH_RISK.get(nm, 0.20) for nm in driver_names])
    wet_crash_scale = 1.0 + wet_f[:, np.newaxis] * 0.5
    crash_prob = np.clip(crash_base[np.newaxis, :] * 0.06 * wet_crash_scale, 0, 0.4)
    
    dnf_chance = (mech_prob + crash_prob) / float(max(total_laps, 1))
    dnf_mask = np.zeros((runs, n), dtype=bool)

    # Main Lap Loop
    for lap in range(1, total_laps + 1):
        # 1. Base Lap + Gaussian Noise
        lap_noise = _box_muller_normal((runs, n), rng) * base_sigma[:, np.newaxis]
        lap_time = base_lap_time + lap_noise

        # 2. Tyre Degradation
        deg_penalty = compounds[current_tyre] * tyre_age
        lap_time += deg_penalty

        # 3. Pit stops logic
        needs_pit = tyre_age > max_life[current_tyre]
        lap_time = np.where(needs_pit, lap_time + 22.0, lap_time)
        tyre_age = np.where(needs_pit, 0, tyre_age + 1)
        current_tyre = np.where(needs_pit, (current_tyre + 1) % 3, current_tyre)
        
        # 4. Add to cumulative race time
        race_time += lap_time

        # 5. Slipstream / Active Aero (X-Mode/Z-Mode 2026 regulations)
        # Apply generic slipstream bonus if < 1.0s to car ahead
        if lap > 1:
            order = np.argsort(race_time, axis=1)
            sorted_time = np.take_along_axis(race_time, order, axis=1)
            gaps = sorted_time[:, 1:] - sorted_time[:, :-1]
            slipstream = np.where(gaps < 1.0, -0.15, 0.0)
            bonus_full = np.zeros((runs, n))
            bonus_full[:, 1:] = slipstream
            
            unsorted_bonus = np.zeros_like(bonus_full)
            np.put_along_axis(unsorted_bonus, order, bonus_full, axis=1)
            race_time += unsorted_bonus

        # 6. Safety Car field compression
        sc_active = rng.random(runs) < (safety_car_chance / total_laps)
        if np.any(sc_active):
            leader_time = np.min(race_time, axis=1, keepdims=True)
            gap_to_leader = race_time - leader_time
            # Compress gaps by 80% under SC
            race_time = np.where(sc_active[:, np.newaxis], leader_time + (gap_to_leader * 0.2), race_time)

        # 7. DNFs
        new_dnfs = rng.random((runs, n)) < dnf_chance
        dnf_mask |= new_dnfs

    # Set DNF drivers to infinite time so they sort last
    race_time = np.where(dnf_mask, 1e9, race_time)

    # Order by lowest race time (fastest wins)
    order = np.argsort(race_time, axis=1, kind='stable')
    pts_per_run = np.zeros((runs, n), dtype=np.int32)
    
    for pos_i in range(min(n, len(PTS_TABLE))):
        driver_at_pos = order[:, pos_i]
        scored = ~dnf_mask[np.arange(runs), driver_at_pos]
        pts_per_run[np.arange(runs), driver_at_pos] = np.where(
            scored, pts_lookup[pos_i], 0
        )

    return pts_per_run, dnf_mask

def _simulate_sprint_vectorised(
    pace: np.ndarray,
    driver_names: list[str],
    reliability: dict[str, float],
    runs: int,
    rng: np.random.Generator,
) -> np.ndarray:
    n = len(driver_names)
    sprint_lookup = np.array(SPRINT_PTS + [0] * max(n - len(SPRINT_PTS), 0), dtype=np.int32)

    surv = np.array([
        min(float(reliability.get(nm, 0.93)) + 0.04, 0.99) for nm in driver_names
    ])
    dnf_mask = rng.random((runs, n)) > surv[np.newaxis, :]

    pace_noise = _box_muller_normal((runs, n), rng) * (0.13 / 3.0)
    race_pace  = pace[np.newaxis, :] + pace_noise
    race_pace  = np.where(dnf_mask, -1e9, race_pace)

    order = np.argsort(-race_pace, axis=1, kind='stable')
    pts_per_run = np.zeros((runs, n), dtype=np.int32)
    for pos_i in range(min(n, len(SPRINT_PTS))):
        driver_at_pos = order[:, pos_i]
        finished = ~dnf_mask[np.arange(runs), driver_at_pos]
        pts_per_run[np.arange(runs), driver_at_pos] = np.where(
            finished, sprint_lookup[pos_i], 0
        )
    return pts_per_run


def monte_carlo(payload: dict[str, Any]) -> dict[str, Any]:
    drivers = payload.get('drivers') or []
    constructors = payload.get('constructors') or []
    # Cap runs heavily to afford lap-by-lap physics
    # Cap runs at 3000 for fast response on hosted free-tier servers.
    # 3000 runs still yields statistically solid Monte Carlo results.
    runs = max(500, min(int(payload.get('runs') or 3000), 3000))
    race_schedule = payload.get('raceSchedule') or []
    reliability = payload.get('reliability') or {}
    team_pace = payload.get('teamPace') or {}
    driver_skill = payload.get('driverSkill') or {}
    circuit_overtake_map = payload.get('circuitOvertake') or CIRCUIT_OVERTAKE_DEFAULT

    team_order = [canonical_team_name(c.get('name') or c.get('team_name') or c.get('team') or '') for c in constructors]
    team_order = [x for i, x in enumerate(team_order) if x and x not in team_order[:i]]

    drivers = normalize_driver_standings(drivers, team_order)
    constructors = normalize_constructors_standings(constructors, team_order)
    n = len(drivers)
    if n == 0:
        return {'error': 'No drivers', 'runs': runs}

    done = sum(1 for r in race_schedule if r.get('done'))
    total = sum(1 for r in race_schedule if not r.get('canc'))
    remaining = max(total - done, 0)
    done_sprints = sum(1 for r in race_schedule if r.get('done') and r.get('sprint'))
    total_sprints = sum(1 for r in race_schedule if (not r.get('canc')) and r.get('sprint'))
    remaining_sprints = max(total_sprints - done_sprints, 0)

    driver_names = [d.get('name', 'Unknown') for d in drivers]
    driver_teams = [d.get('team', 'Unknown') for d in drivers]
    
    rng = np.random.default_rng()
    pace_array = build_pace_model(drivers, race_schedule, team_pace, driver_skill)
    
    current_pts = np.array([float(d.get('pts', 0)) for d in drivers], dtype=np.float64)
    sim_pts = np.tile(current_pts, (runs, 1))

    # Simulate remaining races only. The schedule must already be rolled forward by /api/race-context.
    completed_codes = {str(r.get("n") or "").upper() for r in race_schedule if r.get("done")}
    future_races = [r for r in race_schedule if (not r.get("done")) and (not r.get("canc")) and str(r.get("n") or "").upper() not in completed_codes]
    for r in future_races:
        code = r.get('n', 'MIA')
        overtake = float(circuit_overtake_map.get(code, 0.60))
        sc_chance = float((r.get("safetyCarChance") if r.get("safetyCarChance") is not None else 0.35))
        rain_chance = float((r.get("rainChance") if r.get("rainChance") is not None else 0.15))
        total_laps = infer_total_laps(code)
        
        if r.get('sprint'):
            sprint_pts = _simulate_sprint_vectorised(pace_array, driver_names, reliability, runs, rng)
            sim_pts += sprint_pts
            
        race_pts, _ = _simulate_race_vectorised(
            pace_array, driver_names, driver_teams, reliability,
            overtake, sc_chance, rain_chance, total_laps, runs, rng
        )
        sim_pts += race_pts

    # Calculate probabilities
    winner_idx = np.argmax(sim_pts, axis=1)
    win_counts = np.bincount(winner_idx, minlength=n)
    win_probs = win_counts / runs
    
    # Calculate team probabilities
    constructor_names = [
        canonical_team_name(c.get('name') or c.get('team_name') or c.get('team') or f'Team {i + 1}', TEAM_ORDER_DEFAULT)
        for i, c in enumerate(constructors)
    ]
    team_pts = np.zeros((runs, len(constructors)))
    for i, c_name in enumerate(constructor_names):
        d_indices = [j for j, d in enumerate(drivers) if d.get('team') == c_name]
        if d_indices:
            team_pts[:, i] = np.sum(sim_pts[:, d_indices], axis=1)
            
    team_winner_idx = np.argmax(team_pts, axis=1)
    team_win_counts = np.bincount(team_winner_idx, minlength=len(constructors))
    team_win_probs = team_win_counts / runs

    driver_projected_pts = np.median(sim_pts, axis=0)
    constructor_projected_pts = np.median(team_pts, axis=0) if len(constructors) else np.array([])

    # Elimination detection: max possible pts = current + max remaining pts
    # 26 pts per race (25+fastest lap), 8 per sprint; conservative
    done_sprints = sum(1 for r in race_schedule if r.get('done') and r.get('sprint'))
    total_sprints = sum(1 for r in race_schedule if not r.get('canc') and r.get('sprint'))
    remaining_sprints = max(total_sprints - done_sprints, 0)
    max_pts_per_race = 26  # 25 + 1 fastest lap
    max_possible_extra = remaining * max_pts_per_race + remaining_sprints * 8
    leader_current_pts = float(np.max(current_pts)) if len(current_pts) else 0.0

    driver_rows = []
    for idx, (name, prob) in enumerate(zip(driver_names, win_probs)):
        curr = float(current_pts[idx])
        proj = int(round(float(driver_projected_pts[idx])))
        max_possible = int(curr) + max_possible_extra
        pts_gap = int(leader_current_pts - curr) if leader_current_pts > curr else 0
        eliminated = (max_possible < int(leader_current_pts))
        driver_rows.append({
            'name': name,
            'team': driver_teams[idx],
            'probability': round(float(prob) * 100.0, 1),
            'prob': round(float(prob) * 100.0, 1),
            'projected_pts': proj,
            'projPts': proj,
            'currentPts': int(curr),
            'maxPossiblePts': max_possible,
            'ptsGapToLeader': pts_gap,
            'eliminated': eliminated,
        })
    driver_rows.sort(key=lambda row: (-row['probability'], -row['projected_pts'], row['name']))

    constructor_probabilities = {
        name: round(float(prob) * 100.0, 1)
        for name, prob in zip(constructor_names, team_win_probs)
    }
    constructor_median_pts = {
        name: int(round(float(pts)))
        for name, pts in zip(constructor_names, constructor_projected_pts)
    }

    champ_driver = driver_rows[0] if driver_rows else {'name': 'Unknown', 'team': 'Unknown'}
    champ_constructor = max(
        constructor_probabilities,
        key=lambda name: (constructor_probabilities.get(name, 0), constructor_median_pts.get(name, 0)),
        default='Unknown',
    )

    explanations = [
        {
            'factor': 'Remaining calendar',
            'impact': 1,
            'note': f'{remaining} races and {remaining_sprints} sprints remain in the simulation.',
        },
        {
            'factor': 'Reliability',
            'impact': -1,
            'note': 'Mechanical and incident risk are applied per driver with correlated engine failures.',
        },
        {
            'factor': 'Weather variance',
            'impact': 1,
            'note': 'Wet-race multipliers and safety-car probability are included in each race run.',
        },
    ]

    return {
        'ok': True,
        'runs': runs,
        'remaining': remaining,
        'racesRemaining': remaining,
        'remainingSprints': remaining_sprints,
        'champDriver': {
            'name': champ_driver.get('name'),
            'team': champ_driver.get('team'),
        },
        'champDriverProb': champ_driver.get('probability', 0),
        'champDriverPts': champ_driver.get('projected_pts', 0),
        'champConstructor': champ_constructor,
        'champConstructorProb': constructor_probabilities.get(champ_constructor, 0),
        'champConstructorPts': constructor_median_pts.get(champ_constructor, 0),
        'podium': driver_rows[:3],
        'driverProbabilities': driver_rows,
        'constructorProbabilities': constructor_probabilities,
        'constructorMedianPts': constructor_median_pts,
        'explanations': explanations,
        'winProbabilities': {name: round(float(prob), 4) for name, prob in zip(driver_names, win_probs)},
        'teamWinProbabilities': {name: round(float(prob), 4) for name, prob in zip(constructor_names, team_win_probs)},
    }
