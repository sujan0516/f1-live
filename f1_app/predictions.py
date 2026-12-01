import logging
import numpy as np
from typing import Any
from .config import TEAM_ORDER_DEFAULT
from .utils import normalize_driver_standings, normalize_constructors_standings, canonical_team_name
from .constants import PTS_TABLE, SPRINT_PTS, CIRCUIT_OVERTAKE_DEFAULT, TRACK_CHARACTERISTICS, CAR_CONCEPTS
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

# ── Full 2026 Engine Tier System ────────────────────────────────────────────
# Each team has an individually calibrated pace_delta and reliability_delta
# reflecting their specific engine supplier relationship in 2026.
#
# Basis:
#   Mercedes works  — best PU in the field, zero problems                [+]
#   McLaren/Williams — Mercedes customers, big integration deficit        [-]
#   Ferrari works   — solid second-best PU, competitive                  [+]
#   Haas            — Ferrari customer, decent but behind works           [-]
#   Red Bull (Ford) — new Ford partnership, teething issues               [~]
#   Racing Bulls    — Ford customer, slightly worse than works RB         [-]
#   Aston Martin    — Honda supply, solid mid-tier                        [~]
#   Alpine          — own Renault PU, been struggling all year            [-]
#   Audi            — new manufacturer, major reliability concerns        [--]
#   Cadillac        — new manufacturer, biggest development gap           [--]
#
# pace_delta  : additive adjustment on the raw_prior pace score
# rel_delta   : additive adjustment on the driver's blended reliability prior

ENGINE_TIER: dict[str, dict[str, float]] = {
    # ── Mercedes supplier ──────────────────────────────────────────────────
    'Mercedes':      {'pace_delta': +0.014, 'rel_delta': +0.015},  # works: best PU, rock-solid
    'McLaren':       {'pace_delta': -0.018, 'rel_delta': -0.040},  # customer: big integration issues
    'Williams':      {'pace_delta': -0.016, 'rel_delta': -0.038},  # customer: similar deficit
    # ── Ferrari supplier ───────────────────────────────────────────────────
    'Ferrari':       {'pace_delta': +0.010, 'rel_delta': +0.010},  # works: competitive, reliable
    'Haas':          {'pace_delta': -0.008, 'rel_delta': -0.015},  # customer: behind works Ferrari
    # ── Ford supplier (Red Bull partnership) ───────────────────────────────
    'Red Bull':      {'pace_delta': -0.005, 'rel_delta': -0.010},  # works: new Ford PU, some teething
    'Racing Bulls':  {'pace_delta': -0.012, 'rel_delta': -0.020},  # customer: worse integration than RB
    # ── Honda supplier ─────────────────────────────────────────────────────
    'Aston Martin':  {'pace_delta': +0.002, 'rel_delta': +0.005},  # Honda: solid mid-tier, stable
    # ── Alpine (own PU) ────────────────────────────────────────────────────
    'Alpine':        {'pace_delta': -0.020, 'rel_delta': -0.025},  # own Renault PU, struggling
    # ── New manufacturers ──────────────────────────────────────────────────
    'Audi':          {'pace_delta': -0.025, 'rel_delta': -0.035},  # new entry, reliability issues
    'Cadillac':      {'pace_delta': -0.030, 'rel_delta': -0.040},  # new entry, largest gap
}

# ── Championship Contender Gap Factors ──────────────────────────────────────
# When the top-3 gap is tight, the simulation applies extra variance to model
# championship pressure racing. Reference: Verstappen 2024 — closed a large gap
# to a 2-pt difference, proving compressed standings can swing dramatically.
TIGHT_GAP_THRESHOLD: float = 30.0      # pts — if P1-P3 gap ≤ this, activate boost
CHAMP_VARIANCE_BOOST: float = 0.06     # extra σ for contenders within striking distance
STRIKING_DISTANCE_PTS: float = 130.0    # pts behind leader — within this = contender
COMEBACK_VARIANCE_FACTOR: float = 0.04 # Verstappen-precedent late-season swing factor

# Regex: statuses that indicate a mechanical/power-unit failure (not crashes/incidents)
import re as _re
_MECH_FAIL_RE = _re.compile(
    r'Engine|Gearbox|Power Unit|ERS|MGU|Electrical|Hydraulics|Turbo|Exhaust|'
    r'Driveshaft|Differential|Transmission|Overheating|Oil|Fuel system|'
    r'Water leak|Fire|Mechanical|Throttle|Brake|Suspension|Wheel nut|Tyre',
    _re.IGNORECASE,
)


def compute_dynamic_engine_tiers(
    races: list[dict[str, Any]],
    race_schedule: list[dict[str, Any]],
    base_tiers: dict[str, dict[str, float]] | None = None,
) -> dict[str, dict[str, float]]:
    """Dynamically update ENGINE_TIER from actual race results each season.

    Uses the same smooth cubic-Hermite evidence weighting curve used elsewhere
    in the codebase so early-season results have low impact and late-season
    results fully override the hardcoded priors.

    Two signals are extracted per team:
    - rel_delta: derived from mechanical DNF rate vs. a neutral baseline (~7%)
    - pace_delta: derived from average pts-per-race vs. the field average,
      treated as a deviation from the mid-tier expectation.

    The blended output is stored in boot['ENGINE_TIER'] by get_dynamic_bootstrap()
    and read back by monte_carlo() via payload.get('ENGINE_TIER').
    """
    import copy
    tiers = copy.deepcopy(base_tiers or ENGINE_TIER)

    if not races:
        return tiers

    total_races_in_cal = max(sum(1 for r in race_schedule if not r.get('canc')), 1)
    done_count = len(races)
    t = done_count / total_races_in_cal
    # Smooth S-curve: low weight early, high weight late
    evidence_weight = t * t * (3.0 - 2.0 * t)

    # ── Accumulate per-team stats ──────────────────────────────────────────
    team_entries:  dict[str, int]   = {}  # total driver-race entries per team
    team_mech_dnf: dict[str, int]   = {}  # mechanical DNF count
    team_pts:      dict[str, float] = {}  # total points scored

    # Map Jolpica constructor names → canonical names used in ENGINE_TIER
    _JOLPICA_TO_CANONICAL: dict[str, str] = {
        'Mercedes': 'Mercedes', 'McLaren': 'McLaren', 'Williams': 'Williams',
        'Ferrari': 'Ferrari', 'Haas F1 Team': 'Haas', 'Haas': 'Haas',
        'Red Bull': 'Red Bull', 'RB': 'Racing Bulls', 'Racing Bulls': 'Racing Bulls',
        'Aston Martin': 'Aston Martin',
        'Alpine F1 Team': 'Alpine', 'Alpine': 'Alpine',
        'Audi': 'Audi', 'Cadillac': 'Cadillac',
    }

    for race in races:
        for result in race.get('Results') or []:
            raw_team = ((result.get('Constructor') or {}).get('name') or '').strip()
            team = _JOLPICA_TO_CANONICAL.get(raw_team, raw_team)
            if not team:
                continue

            pts = float(result.get('points') or 0)
            status = str(result.get('status') or '')
            is_mech = bool(_MECH_FAIL_RE.search(status))

            team_entries[team]  = team_entries.get(team, 0) + 1
            team_mech_dnf[team] = team_mech_dnf.get(team, 0) + (1 if is_mech else 0)
            team_pts[team]      = team_pts.get(team, 0) + pts

    if not team_entries:
        return tiers

    # Field average pts-per-entry (used to centre pace_delta signal)
    total_entries = max(sum(team_entries.values()), 1)
    total_pts     = sum(team_pts.values())
    field_avg_pts_per_entry = total_pts / total_entries

    NEUTRAL_MECH_RATE = 0.07   # ~7% — historical baseline for a healthy PU
    REL_SCALE         = 0.50   # how much a 1% extra DNF rate shifts rel_delta
    PACE_SCALE        = 0.002  # how much 1 pt above/below average shifts pace_delta
    MAX_PACE_DELTA    = 0.04   # cap on dynamic pace adjustment
    MAX_REL_DELTA     = 0.06   # cap on dynamic reliability adjustment

    for team, entries in team_entries.items():
        mech_rate = team_mech_dnf.get(team, 0) / max(entries, 1)
        avg_pts   = team_pts.get(team, 0) / max(entries, 1)

        # Observed signals — centred on neutral
        obs_rel_delta  = -float(np.clip((mech_rate - NEUTRAL_MECH_RATE) * REL_SCALE,
                                        -MAX_REL_DELTA, MAX_REL_DELTA))
        obs_pace_delta = float(np.clip((avg_pts - field_avg_pts_per_entry) * PACE_SCALE,
                                       -MAX_PACE_DELTA, MAX_PACE_DELTA))

        prior = tiers.get(team, {'pace_delta': 0.0, 'rel_delta': 0.0})
        blended_rel  = prior['rel_delta']  * (1.0 - evidence_weight) + obs_rel_delta  * evidence_weight
        blended_pace = prior['pace_delta'] * (1.0 - evidence_weight) + obs_pace_delta * evidence_weight

        tiers[team] = {
            'pace_delta': round(float(np.clip(blended_pace, -MAX_PACE_DELTA, MAX_PACE_DELTA)), 4),
            'rel_delta':  round(float(np.clip(blended_rel,  -MAX_REL_DELTA,  MAX_REL_DELTA)),  4),
        }

    logger.info(
        'Dynamic engine tiers updated (evidence_weight=%.2f, %d teams observed): %s',
        evidence_weight, len(team_entries),
        {t: v for t, v in tiers.items() if t in team_entries},
    )
    return tiers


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
    engine_tier: dict[str, dict[str, float]] | None = None,
) -> np.ndarray:
    """Build normalised pace array for all drivers.

    engine_tier: live-updated tier dict (from compute_dynamic_engine_tiers).
    Falls back to the hardcoded ENGINE_TIER constant if not supplied.
    """
    _tier = engine_tier if engine_tier is not None else ENGINE_TIER
    done = max(sum(1 for r in race_schedule if r.get('done')), 1)
    total = max(sum(1 for r in race_schedule if not r.get('canc')), 1)

    skill = np.array([float(driver_skill.get(d.get('name'), 0.70)) for d in drivers])
    team  = np.array([float(team_pace.get(d.get('team'), 0.55)) for d in drivers])
    form_raw = np.array([max(float(d.get('pts', 0)) / done, 0.5) / 25.0 for d in drivers])

    t = done / total
    evidence_weight = t * t * (3.0 - 2.0 * t)

    raw_prior = 0.65 + (skill * team - 0.35) * 0.6

    # ── Full Engine Tier Pace Adjustments ───────────────────────────────────
    # Every team has an individually tuned pace_delta based on their 2026
    # engine supplier relationship (works vs customer, new vs established).
    # Uses the dynamically updated tier if available, else hardcoded priors.
    for i, d in enumerate(drivers):
        team_name = d.get('team', '')
        tier = _tier.get(team_name, {})
        delta = float(tier.get('pace_delta', 0.0))
        raw_prior[i] = float(np.clip(raw_prior[i] + delta, 0.01, 1.0))

    prior = raw_prior / (raw_prior.sum() or 1.0)
    
    # Reduce the impact of form. A driver shouldn't be mathematically doomed on pace
    # just because they had a few bad races early in the season.
    # scale it so priors still matter slightly, but form can dominate up to 65% by season end.
    evidence_weight = (t * t * (3.0 - 2.0 * t)) * 0.65  # Max 65% weight on form

    flat_form = np.sqrt(form_raw)
    form = flat_form / (flat_form.sum() or 1.0)

    blended = prior * (1.0 - evidence_weight) + form * evidence_weight
    pace_array = blended / (blended.sum() or 1.0)
    
    # DEBUG LOGGING
    if logger.isEnabledFor(logging.DEBUG):
        logger.debug("--- BLENDED PACE ARRAY ---")
        for i, d in enumerate(drivers):
            logger.debug(f"{d.get('name')}: {pace_array[i]:.4f} (pts: {d.get('pts', 0)})")
        
    return pace_array


def _compute_championship_variance(
    driver_names: list[str],
    current_pts: np.ndarray,
) -> np.ndarray:
    """Return per-driver extra pace σ based on championship standings.

    Three effects:
    1. Tight-gap boost: if P1-P3 gap ≤ TIGHT_GAP_THRESHOLD, contenders in
       the top-3 race with higher variance (nothing-to-lose intensity).
    2. Comeback factor: any driver within STRIKING_DISTANCE_PTS of the leader
       receives a Verstappen-2024-precedent variance uplift.
    3. Leader pressure: the current leader races slightly more conservatively
       (lower variance), as they protect their advantage.
    """
    n = len(driver_names)
    extra_sigma = np.zeros(n, dtype=np.float64)
    if n == 0:
        return extra_sigma

    sorted_pts = np.sort(current_pts)[::-1]
    leader_pts = float(sorted_pts[0]) if len(sorted_pts) > 0 else 0.0
    p3_pts = float(sorted_pts[2]) if len(sorted_pts) > 2 else 0.0
    top3_gap = leader_pts - p3_pts

    for i, name in enumerate(driver_names):
        pts = float(current_pts[i])
        gap_to_leader = leader_pts - pts

        # Is this driver the current leader?
        is_leader = (pts >= leader_pts - 0.1)

        # Tight-gap championship pressure (all top-3 when gap is ≤ threshold)
        if top3_gap <= TIGHT_GAP_THRESHOLD and gap_to_leader <= top3_gap:
            if is_leader:
                # Leader drives slightly more conservatively
                extra_sigma[i] -= 0.01
            else:
                extra_sigma[i] += CHAMP_VARIANCE_BOOST

        # Verstappen-2024 comeback factor: any driver within striking distance
        if 0 < gap_to_leader <= STRIKING_DISTANCE_PTS:
            # Scale: full bonus at 1-pt gap, tapers off toward STRIKING_DISTANCE_PTS
            scale = 1.0 - (gap_to_leader / STRIKING_DISTANCE_PTS)
            extra_sigma[i] += COMEBACK_VARIANCE_FACTOR * scale

    return extra_sigma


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
    champ_extra_sigma: np.ndarray | None = None,
    engine_tier: dict[str, dict[str, float]] | None = None,
    track_code: str = 'MIA',
    season_drift: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    _tier = engine_tier if engine_tier is not None else ENGINE_TIER
    n = len(driver_names)
    pts_lookup = np.array(PTS_TABLE + [0] * max(n - len(PTS_TABLE), 0), dtype=np.int32)

    is_wet = rng.random(runs) < rain_chance
    wet_f  = is_wet.astype(np.float64)

    wet_mult = np.array([WET_KINGS.get(nm, 0.98) for nm in driver_names])
    wet_mult_mat = 1.0 + wet_f[:, np.newaxis] * (wet_mult[np.newaxis, :] - 1.0)
    
    # ── Track & Car Concept Matching ─────────────────────────────────────────
    # Adjust base pace depending on how the car concept matches the track type.
    track_type = TRACK_CHARACTERISTICS.get(track_code, 'balanced')
    concept_mult = np.ones(n, dtype=np.float64)
    for i, team in enumerate(driver_teams):
        car_concept = CAR_CONCEPTS.get(team, 'balanced')
        if track_type == car_concept:
            concept_mult[i] -= 0.005 # Perfect match: slightly faster (-0.5% time)
        elif track_type != 'balanced' and car_concept != 'balanced':
            concept_mult[i] += 0.005 # Mismatch: slightly slower (+0.5% time)

    # 20.0 gives realistic pace advantages (e.g. 0.15s/lap) so the fastest car has an edge,
    # but the field is compressed enough that strategy, driver skill, and variance allow upsets.
    
    # Weekend setup variance: some weekends a car is just hooked up, others it struggles.
    # Sampled once per run per driver, standard deviation of 0.18 seconds per lap.
    weekend_setup_noise = _box_muller_normal((runs, n), rng) * 0.18
    
    base_lap_time = 90.0 - (pace[np.newaxis, :] * 20.0) + weekend_setup_noise
    base_lap_time = base_lap_time * wet_mult_mat * concept_mult[np.newaxis, :]
    if season_drift is not None:
        base_lap_time += season_drift

    # ── Qualifying vs Race Pace split ────────────────────────────────────────
    # Quali pace is slightly more erratic and rewards raw speed over consistency.
    quali_noise = _box_muller_normal((runs, n), rng) * 0.4
    quali_lap = base_lap_time + quali_noise
    grid_order = np.argsort(quali_lap, axis=1) # Initial track position

    overtake_σ_scale = 0.75 + 0.25 * circuit_overtake
    # Increased base_sigma dramatically so race variance averages 10-15 seconds over 50 laps.
    # This prevents the fastest car from winning 100% of the time, allowing upsets and comebacks.
    base_sigma = np.where(is_wet, 1.85, 1.25) * overtake_σ_scale

    # ── Championship-pressure variance boost ────────────────────────────────
    # Add per-driver extra sigma from championship standings analysis.
    # Drivers under pressure (tight gap, comeback mode) have higher lap-time
    # variance — they take more risks to close the gap or defend.
    if champ_extra_sigma is not None:
        # base_sigma shape: (runs,), champ_extra_sigma shape: (n,)
        # We broadcast: per-run sigma + per-driver extra (as a flat array added to noise)
        champ_sigma_mat = champ_extra_sigma[np.newaxis, :]  # (1, n)
    else:
        champ_sigma_mat = np.zeros((1, len(driver_names)))

    # Race state initialization
    race_time = np.zeros((runs, n), dtype=np.float64)
    tyre_age = np.zeros((runs, n), dtype=np.int32)
    
    # 0=Soft, 1=Medium, 2=Hard
    compounds = np.array([0.12, 0.08, 0.04]) # deg per lap in seconds
    max_life = np.array([15, 25, 40])
    current_tyre = rng.integers(0, 3, size=(runs, n))

    # Reliability & Crash probability per lap
    # ── Full Engine Tier Reliability Adjustment ──────────────────────────────
    # Every team gets its own rel_delta from the active engine tier dict,
    # covering all 2026 suppliers. Auto-updated each season from live results.
    def _adjusted_reliability(nm: str, team: str) -> float:
        base = float(reliability.get(nm, 0.93))
        tier = _tier.get(team, {})
        delta = float(tier.get('rel_delta', 0.0))
        return float(np.clip(base + delta, 0.50, 0.99))

    mech_surv = np.array([1.0 - (1.0 - _adjusted_reliability(nm, tm)) * 0.55
                          for nm, tm in zip(driver_names, driver_teams)])
    mech_prob = 1.0 - mech_surv[np.newaxis, :]
    crash_base = np.array([DRIVER_CRASH_RISK.get(nm, 0.20) for nm in driver_names])
    wet_crash_scale = 1.0 + wet_f[:, np.newaxis] * 0.5
    crash_prob = np.clip(crash_base[np.newaxis, :] * 0.06 * wet_crash_scale, 0, 0.4)
    
    dnf_chance = (mech_prob + crash_prob) / float(max(total_laps, 1))
    dnf_mask = np.zeros((runs, n), dtype=bool)

    # Main Lap Loop
    for lap in range(1, total_laps + 1):
        # Yield to gevent hub occasionally so we don't block web requests/health checks
        if lap % 10 == 0:
            import time
            time.sleep(0.001)
            
        # 1. Base Lap + Gaussian Noise (includes championship pressure σ)
        # Use quali grid order for the first lap to set initial positions
        lap_noise = _box_muller_normal((runs, n), rng) * (base_sigma[:, np.newaxis] + champ_sigma_mat)
        lap_time = base_lap_time + lap_noise

        if lap == 1:
            # Add small delay based on grid position (0.2s per row)
            grid_delay = np.zeros_like(lap_time)
            for r_idx in range(runs):
                for pos, d_idx in enumerate(grid_order[r_idx]):
                    grid_delay[r_idx, d_idx] = pos * 0.1 
            lap_time += grid_delay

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

        # 5. Slipstream / Active Aero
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
            race_time = np.where(sc_active[:, np.newaxis], leader_time + (gap_to_leader * 0.2), race_time)

        # 7. DNFs
        new_dnfs = rng.random((runs, n)) < dnf_chance
        dnf_mask |= new_dnfs

    race_time = np.where(dnf_mask, 1e9, race_time)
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


def _current_grid_mask(drivers: list[dict[str, Any]], payload: dict[str, Any]) -> np.ndarray:
    """True for drivers on the current grid. Uses an explicit 'active' flag when
    the caller sends one, otherwise the latest weekend's entry list."""
    n = len(drivers)
    if any('active' in d for d in drivers):
        mask = np.array([bool(d.get('active', True)) for d in drivers])
    else:
        try:
            from .season_data import current_lineup, active_name_keys, is_on_current_grid
            keys = active_name_keys(current_lineup())
            mask = np.array([is_on_current_grid(d.get('name'), keys) for d in drivers])
        except Exception:
            logger.debug('Line-up unavailable; simulating every driver', exc_info=True)
            mask = np.ones(n, dtype=bool)
    if mask.sum() < 2:          # never simulate an empty field
        mask = np.ones(n, dtype=bool)
    return mask


def monte_carlo(payload: dict[str, Any]) -> dict[str, Any]:
    drivers = payload.get('drivers') or []
    constructors = payload.get('constructors') or []
    runs = max(500, min(int(payload.get('runs') or 10000), 50000))
    race_schedule = payload.get('raceSchedule') or []
    reliability = payload.get('reliability') or {}
    team_pace = payload.get('teamPace') or {}
    driver_skill = payload.get('driverSkill') or {}
    circuit_overtake_map = payload.get('circuitOvertake') or CIRCUIT_OVERTAKE_DEFAULT

    active_engine_tier: dict[str, dict[str, float]] = payload.get('ENGINE_TIER') or ENGINE_TIER
    logger.debug('monte_carlo using engine_tier source: %s',
                 'dynamic' if payload.get('ENGINE_TIER') else 'static')

    team_order = [canonical_team_name(c.get('name') or c.get('team_name') or c.get('team') or '') for c in constructors]
    team_order = [x for i, x in enumerate(team_order) if x and x not in team_order[:i]]

    drivers = normalize_driver_standings(drivers, team_order)
    constructors = normalize_constructors_standings(constructors, team_order)
    n = len(drivers)
    if n == 0:
        return {'error': 'No drivers', 'runs': runs}

    driver_names = [d.get('name', 'Unknown') for d in drivers]
    driver_teams = [d.get('team', 'Unknown') for d in drivers]

    # Only drivers on the current grid race in the remaining rounds; a reserve
    # who stood in once, or a driver who lost the seat, keeps their points but
    # scores no more.
    on_grid = _current_grid_mask(drivers, payload)
    racing = np.where(on_grid)[0]
    
    rng = np.random.default_rng()
    pace_array = build_pace_model(
        drivers, race_schedule, team_pace, driver_skill,
        engine_tier=active_engine_tier,
    )
    
    current_pts = np.array([float(d.get('pts', 0)) for d in drivers], dtype=np.float64)
    sim_pts = np.tile(current_pts, (runs, 1))

    champ_extra_sigma = _compute_championship_variance(driver_names, current_pts)

    sorted_pts_desc = np.sort(current_pts)[::-1]
    leader_pts_now = float(sorted_pts_desc[0]) if len(sorted_pts_desc) > 0 else 0.0
    p3_pts_now = float(sorted_pts_desc[2]) if len(sorted_pts_desc) > 2 else 0.0
    top3_gap_now = leader_pts_now - p3_pts_now
    championship_is_tight = top3_gap_now <= TIGHT_GAP_THRESHOLD

    completed_codes = {str(r.get("n") or "").upper() for r in race_schedule if r.get("done")}
    future_races = [r for r in race_schedule if (not r.get("done")) and (not r.get("canc")) and str(r.get("n") or "").upper() not in completed_codes]
    
    # ── Mid-Season Development / Upgrade Drift ──────────────────────────────────
    # Simulates the F1 development race. For each simulation run, teams might
    # bring a massive upgrade (gaining pace) or fail their development.
    # Drift increases as the season goes on, up to ~0.30s standard deviation per lap.
    team_upgrade_drift = _box_muller_normal((runs, len(constructors)), rng) * 0.30
    
    constructor_names = [
        canonical_team_name(c.get('name') or c.get('team_name') or c.get('team') or f'Team {i + 1}', TEAM_ORDER_DEFAULT)
        for i, c in enumerate(constructors)
    ]
    
    # ── Physics-Based Catch-Up Logic ──────────────────────────────────────────
    # Calculate each constructor's mean pace to find their raw lap time deficit
    c_mean_pace = np.zeros(len(constructors))
    for i, c_name in enumerate(constructor_names):
        d_indices = [j for j, d in enumerate(drivers) if d.get('team') == c_name]
        if d_indices:
            c_mean_pace[i] = np.mean(pace_array[d_indices])
            
    best_pace = np.max(c_mean_pace) if len(c_mean_pace) else 1.0
    
    team_current_pts = np.zeros(len(constructors))
    for i, c_name in enumerate(constructor_names):
        d_indices = [j for j, d in enumerate(drivers) if d.get('team') == c_name]
        if d_indices:
            team_current_pts[i] = np.sum(current_pts[d_indices])
            
    max_team_pts = np.max(team_current_pts) if len(team_current_pts) else 1.0

    for i in range(len(constructors)):
        # Calculate how much slower this car is per lap than the leader
        pace_deficit = best_pace - c_mean_pace[i]
        lap_time_deficit = pace_deficit * 20.0  # since base_lap_time = 90 - pace*20
        
        # Top teams (high pts) can close up to 100% of their gap over the summer break.
        resource_factor = 0.1 + 0.90 * (team_current_pts[i] / max_team_pts)
        
        # Resource Gating: Backmarker teams do not have the budget/wind tunnel 
        # efficiency to pull off massive mid-season miracles. 
        if team_current_pts[i] < max_team_pts * 0.35:
            resource_factor = 0.0
            
        catchup_bias = -(lap_time_deficit * resource_factor)
        
        # Leader gets a tiny diminishing returns penalty (+0.02s)
        if lap_time_deficit == 0.0:
            catchup_bias = 0.02
            
        # Scale variance: Top teams have high variance (high risk/reward upgrades), backmarkers are static.
        team_upgrade_drift[:, i] *= (0.3 + 0.7 * resource_factor)
        team_upgrade_drift[:, i] += catchup_bias

    driver_drift = np.zeros((runs, n))
    

    for i, c_name in enumerate(constructor_names):
        d_indices = [j for j, d in enumerate(drivers) if d.get('team') == c_name]
        if d_indices:
            driver_drift[:, d_indices] = team_upgrade_drift[:, i:i+1]

    for race_idx, r in enumerate(future_races):
        import time
        time.sleep(0.001)
        code = r.get('n', 'MIA')
        overtake = float(circuit_overtake_map.get(code, 0.60))
        sc_chance = float((r.get("safetyCarChance") if r.get("safetyCarChance") is not None else 0.35))
        rain_chance = float((r.get("rainChance") if r.get("rainChance") is not None else 0.15))
        total_laps = infer_total_laps(code)
        
        names_r = [driver_names[i] for i in racing]
        if r.get('sprint'):
            sprint_pts = _simulate_sprint_vectorised(pace_array[racing], names_r, reliability, runs, rng)
            sim_pts[:, racing] += sprint_pts

        # Apply the upgrade drift immediately to simulate a mid-season/summer break upgrade package
        race_drift = driver_drift[:, racing]

        race_pts, _ = _simulate_race_vectorised(
            pace_array[racing], names_r, [driver_teams[i] for i in racing], reliability,
            overtake, sc_chance, rain_chance, total_laps, runs, rng,
            champ_extra_sigma=champ_extra_sigma[racing] if champ_extra_sigma is not None else None,
            engine_tier=active_engine_tier,
            track_code=code,
            season_drift=race_drift,
        )
        sim_pts[:, racing] += race_pts

    winner_idx = np.argmax(sim_pts, axis=1)
    win_counts = np.bincount(winner_idx, minlength=n)
    win_probs = win_counts / runs
    
    # Constructors: their real points so far + what their current drivers add.
    # (Summing drivers' totals would move a switched driver's old points to the new team.)
    future_pts = sim_pts - current_pts
    team_pts = np.zeros((runs, len(constructors)))
    for i, c_name in enumerate(constructor_names):
        d_indices = [j for j, d in enumerate(drivers) if d.get('team') == c_name and on_grid[j]]
        team_pts[:, i] = float(constructors[i].get('pts') or 0)
        if d_indices:
            team_pts[:, i] += np.sum(future_pts[:, d_indices], axis=1)
            
    team_winner_idx = np.argmax(team_pts, axis=1)
    team_win_counts = np.bincount(team_winner_idx, minlength=len(constructors))
    team_win_probs = team_win_counts / runs

    driver_projected_pts = np.median(sim_pts, axis=0)
    constructor_projected_pts = np.median(team_pts, axis=0) if len(constructors) else np.array([])

    done = sum(1 for r in race_schedule if r.get('done'))
    total = sum(1 for r in race_schedule if not r.get('canc'))
    remaining = max(total - done, 0)
    done_sprints = sum(1 for r in race_schedule if r.get('done') and r.get('sprint'))
    total_sprints = sum(1 for r in race_schedule if not r.get('canc') and r.get('sprint'))
    remaining_sprints = max(total_sprints - done_sprints, 0)
    max_pts_per_race = 26
    max_possible_extra = remaining * max_pts_per_race + remaining_sprints * 8
    leader_current_pts = float(np.max(current_pts)) if len(current_pts) else 0.0

    driver_rows = []
    for idx, (name, prob) in enumerate(zip(driver_names, win_probs)):
        curr = float(current_pts[idx])
        proj = int(round(float(driver_projected_pts[idx])))
        # Not on the current grid → can't add points (unless they get a seat back).
        max_possible = int(curr) + (max_possible_extra if on_grid[idx] else 0)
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
            'onGrid': bool(on_grid[idx]),
        })
    driver_rows.sort(key=lambda row: (-row['probability'], -row['projected_pts'], row['name']))

    distribution_data = {}
    if driver_rows:
        # Simplify graph: only show Top 3 drivers to keep the X-axis focused and readable
        top_drivers = [d['name'] for d in driver_rows[:3]]
        top_driver_indices = [driver_names.index(name) for name in top_drivers]
        
        all_top_pts = sim_pts[:, top_driver_indices]
        global_min_pts = float(np.min(all_top_pts))
        global_max_pts = float(np.max(all_top_pts))

        for name in top_drivers:
            idx = driver_names.index(name)
            pts_array = sim_pts[:, idx]
            if global_max_pts > global_min_pts:
                counts, bin_edges = np.histogram(pts_array, bins=30, range=(global_min_pts, global_max_pts))
                distribution_data[name] = {
                    'counts': counts.tolist(),
                    'bin_edges': [round(float(b), 1) for b in bin_edges]
                }
            else:
                distribution_data[name] = {'counts': [runs], 'bin_edges': [global_min_pts, global_max_pts]}

    constructor_probabilities = {
        name: round(float(prob) * 100.0, 1)
        for name, prob in zip(constructor_names, team_win_probs)
    }
    constructor_median_pts = {
        name: int(round(float(pts)))
        for name, pts in zip(constructor_names, constructor_projected_pts)
    }

    constructor_distribution_data = {}
    if constructor_probabilities:
        # Sort constructors by probability, then by median points (to correctly rank 0% teams)
        # Simplify graph: only show Top 3 constructors
        top_constructors = sorted(
            constructor_names,
            key=lambda name: (
                -constructor_probabilities.get(name, 0.0),
                -constructor_median_pts.get(name, 0)
            )
        )[:3]
        top_constructor_indices = [constructor_names.index(name) for name in top_constructors if name in constructor_names]
        
        if top_constructor_indices:
            all_top_c_pts = team_pts[:, top_constructor_indices]
            global_min_c_pts = float(np.min(all_top_c_pts))
            global_max_c_pts = float(np.max(all_top_c_pts))

            for name in top_constructors:
                if name in constructor_names:
                    idx = constructor_names.index(name)
                    pts_array = team_pts[:, idx]
                    if global_max_c_pts > global_min_c_pts:
                        counts, bin_edges = np.histogram(pts_array, bins=30, range=(global_min_c_pts, global_max_c_pts))
                        constructor_distribution_data[name] = {
                            'counts': counts.tolist(),
                            'bin_edges': [round(float(b), 1) for b in bin_edges]
                        }
                    else:
                        constructor_distribution_data[name] = {'counts': [runs], 'bin_edges': [global_min_c_pts, global_max_c_pts]}

    champ_driver = driver_rows[0] if driver_rows else {'name': 'Unknown', 'team': 'Unknown'}
    champ_constructor = max(
        constructor_probabilities,
        key=lambda name: (constructor_probabilities.get(name, 0), constructor_median_pts.get(name, 0)),
        default='Unknown',
    )

    explanations = [
        {'factor': 'Remaining calendar', 'impact': 1, 'note': f'{remaining} races and {remaining_sprints} sprints remain in the simulation.'},
        {'factor': 'Reliability', 'impact': -1, 'note': 'Mechanical and incident risk are applied per driver with correlated engine failures.'},
        {'factor': 'Weather variance', 'impact': 1, 'note': 'Wet-race multipliers and safety-car probability are included in each race run.'},
        {'factor': 'Track matching & qualifying pace', 'impact': 1, 'note': 'Race pace is adjusted based on how each car concept (high speed, high downforce, or balanced) matches the circuit characteristics. A separate qualifying pace model determines starting grid positions.'},
        {
            'factor': '2026 engine tier adjustments',
            'impact': 1,
            'note': (
                'All 11 teams are individually weighted by their 2026 engine situation. '
                'Mercedes works leads (best PU, +pace, +reliability). '
                'McLaren/Williams (Mercedes customers) carry the largest penalty — nowhere near works level. '
                'Ferrari works is solid; Haas is behind. '
                'Red Bull/Ford has new PU teething issues; Racing Bulls suffer further as customers. '
                'Aston Martin (Honda) is stable mid-tier. '
                'Alpine (own PU) and new manufacturers Audi & Cadillac face the steepest deficits.'
            )
        },
    ]
    if championship_is_tight:
        explanations.append({
            'factor': 'Tight championship — pressure racing',
            'impact': 1,
            'note': (
                f'Top-3 gap is only {top3_gap_now:.0f} pts (threshold: {TIGHT_GAP_THRESHOLD:.0f} pts). '
                'Trailing contenders receive a variance boost modelling nothing-to-lose intensity. '
                'This mirrors the 2024 Verstappen comeback from a large deficit to a 2-pt difference.'
            ),
        })
    # Comeback factor explanation — shown whenever anyone is within striking distance
    contenders_in_range = [
        d['name'] for d in driver_rows
        if 0 < d['ptsGapToLeader'] <= STRIKING_DISTANCE_PTS
    ]
    if contenders_in_range:
        explanations.append({
            'factor': 'Late-season comeback factor',
            'impact': 1,
            'note': (
                f"{len(contenders_in_range)} driver(s) are within {STRIKING_DISTANCE_PTS:.0f} pts of the leader "
                f"and receive a Verstappen-2024-precedent variance boost that scales with proximity to the top. "
                "This keeps upset probabilities realistic for compressed standings."
            ),
        })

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
        'pointsDistribution': distribution_data,
        'constructorDistribution': constructor_distribution_data,
        'winProbabilities': {name: round(float(prob), 4) for name, prob in zip(driver_names, win_probs)},
        'teamWinProbabilities': {name: round(float(prob), 4) for name, prob in zip(constructor_names, team_win_probs)},
    }
