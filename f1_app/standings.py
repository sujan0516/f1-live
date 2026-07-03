import re
import logging
from datetime import datetime, timezone
from typing import Any
from .config import JOLPICA, OPENF1, CURRENT_F1_YEAR, TEAM_ORDER_DEFAULT
from .http_client import safe_http_json
from .utils import normalize_driver_name, canonical_team_name, normalize_driver_standings, normalize_constructors_standings, ordinal_pos, parse_iso_datetime
from .constants import DRIVER_ID_MAP, CIRCUIT_ID_MAP
from .track_codes import normalize_track_code

# Mirror of race_context.EVENT_DATES_2026 — used to mark races complete by date
# even when Jolpica/OpenF1 data is delayed (common in the 24-72h after a race).
_EVENT_DATES_2026_END: dict[str, str] = {
    "AUS": "2026-03-08T23:59:59Z",
    "CHN": "2026-03-15T23:59:59Z",
    "JPN": "2026-03-29T23:59:59Z",
    "MIA": "2026-05-03T23:59:59Z",
    "CAN": "2026-05-24T23:59:59Z",
    "MON": "2026-06-07T23:59:59Z",
    "BCN": "2026-06-14T23:59:59Z",
    "AUT": "2026-06-28T23:59:59Z",
    "GBR": "2026-07-05T23:59:59Z",
    "BEL": "2026-07-19T23:59:59Z",
    "HUN": "2026-07-26T23:59:59Z",
    "NED": "2026-08-23T23:59:59Z",
    "ITA": "2026-09-06T23:59:59Z",
    "MAD": "2026-09-13T23:59:59Z",
    "AZE": "2026-09-26T23:59:59Z",
    "SGP": "2026-10-11T23:59:59Z",
    "USA": "2026-10-25T23:59:59Z",
    "MEX": "2026-11-01T23:59:59Z",
    "BRA": "2026-11-08T23:59:59Z",
    "LVS": "2026-11-21T23:59:59Z",
    "QAT": "2026-11-29T23:59:59Z",
    "ABU": "2026-12-06T23:59:59Z",
}


def _time_based_completed_codes(schedule: list[dict[str, Any]]) -> set[str]:
    """Return set of track codes whose weekend end-date is in the past.
    Cancelled races are excluded.
    """
    now = datetime.now(timezone.utc)
    out: set[str] = set()
    for r in schedule:
        if r.get('canc'):
            continue
        code = normalize_track_code(r.get('n') or '')
        end_raw = _EVENT_DATES_2026_END.get(code)
        if not end_raw:
            continue
        try:
            end_dt = datetime.fromisoformat(end_raw.replace('Z', '+00:00'))
            if end_dt < now:
                out.add(code)
        except Exception:
            pass
    return out

logger = logging.getLogger('f1_app')

def merge_race_schedule_from_results(
    race_schedule: list[dict[str, Any]],
    races: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Merge Jolpica race results into the schedule, augmented with time-based
    completion so races that finished in the past are always marked done even
    when Jolpica data is delayed (typical within 24-72 h after a race).
    """
    schedule = [dict(r) for r in (race_schedule or [])]

    # Codes confirmed complete by Jolpica results
    api_completed: set[str] = set()
    for race in races or []:
        code = CIRCUIT_ID_MAP.get((race.get('Circuit') or {}).get('circuitId') or '')
        if code:
            api_completed.add(code)

    # Time-based fallback: any race whose weekend has ended is considered done
    time_completed = _time_based_completed_codes(schedule)

    # Union — API confirms first, time fills the gaps
    completed = api_completed | time_completed

    if not schedule or not completed:
        return schedule

    # Walk schedule in order and assign done / next
    found_next = False
    for r in schedule:
        if r.get('canc'):
            continue
        code = normalize_track_code(r.get('n') or '')
        if code in completed:
            r['done'] = True
            r.pop('next', None)
        elif not found_next:
            r['next'] = True
            found_next = True
            r.pop('done', None)
        else:
            r.pop('done', None)
            r.pop('next', None)
    return schedule

def blend_reliability(races: list[dict[str, Any]], priors: dict[str, float], race_schedule: list[dict[str, Any]]) -> dict[str, float]:
    if not races:
        return priors
    total = max(sum(1 for r in race_schedule if not r.get('canc')), 1)
    driver_race_count: dict[str, int] = {}
    driver_dnf_count: dict[str, int] = {}
    for race in races:
        for r in race.get('Results') or []:
            driver = r.get('Driver') or {}
            did = driver.get('driverId')
            if not did:
                continue
            driver_race_count[did] = driver_race_count.get(did, 0) + 1
            status = str(r.get('status') or '')
            if not re.match(r'^Finished$|^\+\d+ Lap', status):
                driver_dnf_count[did] = driver_dnf_count.get(did, 0) + 1
    race_fraction = len(races) / total
    live_weight = race_fraction * race_fraction * (3 - 2 * race_fraction)
    out = {}
    for did, count in driver_race_count.items():
        name = DRIVER_ID_MAP.get(did)
        if not name:
            continue
        dnfs = driver_dnf_count.get(did, 0)
        live_rel = max(1 - (dnfs / max(count, 1)), 0.50)
        prior = float(priors.get(name, 0.93))
        out[name] = round(prior * (1 - live_weight) + live_rel * live_weight, 3)
    
    # Fill in priors for drivers not in the recent races
    for name, prior in priors.items():
        if name not in out:
            out[name] = prior
            
    return out

def build_live_2026_stats_backend(payload: dict[str, Any]) -> dict[str, Any]:
    race_schedule = payload.get('raceSchedule') or []
    reliability_priors = payload.get('reliabilityPriors') or payload.get('reliability') or {}
    stand_json = safe_http_json(f'{JOLPICA}/{CURRENT_F1_YEAR}/driverStandings.json', timeout=7.0)
    results_json = safe_http_json(f'{JOLPICA}/{CURRENT_F1_YEAR}/results.json?limit=500', timeout=7.0)
    qual_json = safe_http_json(f'{JOLPICA}/{CURRENT_F1_YEAR}/qualifying.json?limit=500', timeout=7.0)
    sprint_json = safe_http_json(f'{JOLPICA}/{CURRENT_F1_YEAR}/sprint.json?limit=200', timeout=7.0)

    standings = (((stand_json or {}).get('MRData') or {}).get('StandingsTable') or {}).get('StandingsLists') or []
    standings = (standings[0] or {}).get('DriverStandings') if standings else []
    races = (((results_json or {}).get('MRData') or {}).get('RaceTable') or {}).get('Races') or []
    quals = (((qual_json or {}).get('MRData') or {}).get('RaceTable') or {}).get('Races') or []
    sprints = (((sprint_json or {}).get('MRData') or {}).get('RaceTable') or {}).get('Races') or []

    driver_stats: dict[str, dict[str, int]] = {}
    driver_meta: dict[str, dict[str, str]] = {}
    driver_starts: dict[str, int] = {}
    for race in races:
        for r in race.get('Results') or []:
            driver = r.get('Driver') or {}
            did = driver.get('driverId')
            if not did:
                continue
            if did not in driver_stats:
                driver_stats[did] = {'wins': 0, 'pods': 0, 'dnfs': 0, 'fastestLaps': 0}
            pos = int(r.get('position') or 0)
            status = str(r.get('status') or '')
            if pos == 1:
                driver_stats[did]['wins'] += 1
            if 1 <= pos <= 3:
                driver_stats[did]['pods'] += 1
            if not re.match(r'^Finished$|^\+\d+ Lap', status):
                driver_stats[did]['dnfs'] += 1
            
            fl = r.get('FastestLap') or {}
            if str(fl.get('rank')) == '1':
                driver_stats[did]['fastestLaps'] += 1

            driver_starts[did] = driver_starts.get(did, 0) + 1
            driver_meta[did] = {'givenName': driver.get('givenName') or '', 'familyName': driver.get('familyName') or ''}

    poles_map: dict[str, int] = {}
    for race in quals:
        results = race.get('QualifyingResults') or []
        if results:
            pole = results[0]
            driver = (pole or {}).get('Driver') or {}
            did = driver.get('driverId')
            if did:
                poles_map[did] = poles_map.get(did, 0) + 1
                driver_meta.setdefault(did, {'givenName': driver.get('givenName') or '', 'familyName': driver.get('familyName') or ''})

    standing_map: dict[str, dict[str, Any]] = {}
    for s in standings or []:
        driver = s.get('Driver') or {}
        did = driver.get('driverId')
        if not did:
            continue
        standing_map[did] = s
        driver_meta[did] = {'givenName': driver.get('givenName') or '', 'familyName': driver.get('familyName') or ''}

    driver_ids = set(driver_stats) | set(poles_map) | set(standing_map)
    stats_by_id: dict[str, dict[str, Any]] = {}
    for did in driver_ids:
        st = standing_map.get(did) or {}
        meta = driver_meta.get(did) or {}
        base = driver_stats.get(did) or {'wins': 0, 'pods': 0, 'dnfs': 0, 'fastestLaps': 0}
        stats_by_id[did] = {
            'fullName': ' '.join(x for x in [meta.get('givenName'), meta.get('familyName')] if x).strip(),
            'pos': ordinal_pos((st or {}).get('position')),
            'pts': int(float((st or {}).get('points') or 0)) if (st or {}).get('points') is not None else None,
            'wins': base['wins'],
            'pod': base['pods'],
            'poles': poles_map.get(did, 0),
            'dnf': base['dnfs'],
            'fastestLaps': base['fastestLaps'],
            'starts': driver_starts.get(did, 0),
        }

    reliability = blend_reliability(races, reliability_priors, race_schedule)
    merged_schedule = merge_race_schedule_from_results(race_schedule, races)
    return {
        'ok': True,
        'statsById': stats_by_id,
        'reliability': reliability,
        'raceSchedule': merged_schedule,
        'resultsCount': len(races),
        'qualifyingCount': len(quals),
        'sprintCount': len(sprints),
        'hasLiveStats': bool(stats_by_id),
    }

def get_standings_data():
    live_drivers: list[dict[str, Any]] = []
    live_constructors: list[dict[str, Any]] = []
    got_any = False
    status_openf1 = 'loading'
    status_ergast = 'loading'
    badge_text = 'CACHED'
    badge_live = False
    source_provider = 'fallback'
    
    reached_openf1 = False
    reached_ergast = False

    try:
        sessions_data = safe_http_json(f'{OPENF1}/sessions?year={CURRENT_F1_YEAR}&session_type=Race', timeout=8.0)
        if sessions_data is not None:
            reached_openf1 = True
            sessions = sessions_data or []
        else:
            sessions = []

        sessions_sorted = sorted(sessions, key=lambda s: s.get('date_start', ''), reverse=True)
        now = datetime.now(timezone.utc)
        valid_sk_found = False
        for latest in sessions_sorted:
            start_dt = parse_iso_datetime(latest.get('date_start'))
            if not start_dt or start_dt > now:
                continue

            sk = latest.get('session_key')
            if not sk:
                continue

            d_data = safe_http_json(f'{OPENF1}/championship_drivers?session_key={sk}', timeout=6.0, use_cache=True)
            c_data = safe_http_json(f'{OPENF1}/championship_teams?session_key={sk}', timeout=6.0, use_cache=True)
            
            if d_data is None and c_data is None:
                continue
            
            valid_sk_found = True
            d_data = d_data or []
            c_data = c_data or []
            
            if not d_data and not c_data:
                continue

            drivers_meta = safe_http_json(f'{OPENF1}/drivers?session_key={sk}', timeout=6.0, use_cache=True) or []
            driver_meta_by_no = {
                int(d.get('driver_number')): d for d in drivers_meta
                if str(d.get('driver_number') or '').strip().isdigit()
            }
            if isinstance(d_data, list) and d_data:
                rows = sorted(d_data, key=lambda d: (int(float(d.get('position_current') or 999)), -(float(d.get('points_current') or 0))))
                parsed_drivers = []
                for i, d in enumerate(rows):
                    driver_no = d.get('driver_number')
                    meta = driver_meta_by_no.get(int(driver_no)) if str(driver_no or '').strip().isdigit() else {}
                    parsed_drivers.append({
                        'pos': int(float(d.get('position_current') or (i + 1))),
                        'name': normalize_driver_name(meta.get('full_name') or meta.get('broadcast_name') or f'Driver {driver_no or i + 1}'),
                        'team': meta.get('team_name') or '',
                        'pts': int(float(d.get('points_current') or 0)),
                    })
                live_drivers = normalize_driver_standings(parsed_drivers, TEAM_ORDER_DEFAULT)
            if isinstance(c_data, list) and c_data:
                rows = sorted(c_data, key=lambda d: (int(float(d.get('position_current') or 999)), -(float(d.get('points_current') or 0))))
                live_constructors = normalize_constructors_standings([
                    {
                        'pos': int(float(d.get('position_current') or (i + 1))),
                        'name': d.get('team_name') or 'Unknown',
                        'pts': int(float(d.get('points_current') or 0)),
                    }
                    for i, d in enumerate(rows)
                ], TEAM_ORDER_DEFAULT)
            
            if live_drivers or live_constructors:
                got_any = True
                source_provider = 'openf1'
                end = parse_iso_datetime(latest.get('date_end'))
                is_live = bool(start_dt and start_dt <= now and (end is None or end > now))
                badge_text = 'LIVE' if is_live else 'HISTORICAL'
                badge_live = is_live
                break 
        
        status_openf1 = 'ok' if (reached_openf1 or valid_sk_found) else 'err'
    except Exception as e:
        logger.error(f"OpenF1 standings fetch failed: {e}")
        status_openf1 = 'err'
    try:
        d_json = safe_http_json(f'{JOLPICA}/{CURRENT_F1_YEAR}/driverStandings.json', timeout=7.0)
        c_json = safe_http_json(f'{JOLPICA}/{CURRENT_F1_YEAR}/constructorStandings.json', timeout=7.0)
        
        if d_json is not None or c_json is not None:
            reached_ergast = True
            
        d_lists = (((d_json or {}).get('MRData') or {}).get('StandingsTable') or {}).get('StandingsLists') or []
        c_lists = (((c_json or {}).get('MRData') or {}).get('StandingsTable') or {}).get('StandingsLists') or []
        d_list = (d_lists[0] or {}).get('DriverStandings') if d_lists else []
        c_list = (c_lists[0] or {}).get('ConstructorStandings') if c_lists else []
        if d_list and not live_drivers:
            live_drivers = normalize_driver_standings([
                {'pos': int(d.get('position') or i + 1), 'pts': int(float(d.get('points') or 0)), 'name': f"{((d.get('Driver') or {}).get('givenName') or '').strip()} {((d.get('Driver') or {}).get('familyName') or '').strip()}".strip(), 'team': ((d.get('Constructors') or [{}])[0].get('name') or '')}
                for i, d in enumerate(d_list)
            ], TEAM_ORDER_DEFAULT)
            got_any = True
            badge_text = 'HISTORICAL'
            source_provider = 'jolpica'
        if c_list and not live_constructors:
            live_constructors = normalize_constructors_standings([
                {'pos': int(c.get('position') or i + 1), 'pts': int(float(c.get('points') or 0)), 'name': (c.get('Constructor') or {}).get('name') or ''}
                for i, c in enumerate(c_list)
            ], TEAM_ORDER_DEFAULT)
            got_any = True
            if source_provider == 'fallback':
                source_provider = 'jolpica'
        status_ergast = 'ok' if reached_ergast else 'err'
    except Exception as e:
        logger.error(f"Ergast/Jolpica fetch failed: {e}")
        status_ergast = 'err'
    if not got_any:
        badge_text = 'CACHED'
        source_provider = 'fallback'
        badge_live = False
    return {
        'ok': True,
        'liveDrivers': live_drivers,
        'liveConstructors': live_constructors,
        'statusOpenF1': status_openf1,
        'statusErgast': status_ergast,
        'badgeText': badge_text,
        'badgeLive': badge_live,
        'sourceProvider': source_provider,
    }

def get_dynamic_bootstrap(static_boot: dict) -> dict:
    import copy
    import logging
    boot = copy.deepcopy(static_boot)
    try:
        standings = get_standings_data()
        drivers = standings.get('liveDrivers') or []
        constructors = standings.get('liveConstructors') or []
        
        if not drivers:
            drivers = boot.get('FB_DRIVERS') or []
        if not constructors:
            constructors = boot.get('FB_CONSTRUCTORS') or []
        
        if drivers:
            max_pts = max((d.get('pts', 0) for d in drivers), default=1)
            max_pts = max(max_pts, 1) # prevent div by zero
            new_priors = {}
            for d in drivers:
                name = d.get('name')
                # Map full legal names to the names used in bootstrap config
                if name == "Andrea Kimi Antonelli":
                    name = "Kimi Antonelli"
                pts = d.get('pts', 0)
                skill = 0.70 + 0.28 * (pts / max_pts)
                new_priors[name] = round(skill, 3)
            for k, v in boot.get("DRIVER_SKILL_PRIORS", {}).items():
                if k not in new_priors:
                    new_priors[k] = v
            boot["DRIVER_SKILL_PRIORS"] = new_priors
            
        if constructors:
            max_pts = max((c.get('pts', 0) for c in constructors), default=1)
            max_pts = max(max_pts, 1)
            new_pace = {}
            for c in constructors:
                name = c.get('name')
                pts = c.get('pts', 0)
                pace = 0.60 + 0.40 * (pts / max_pts)
                new_pace[name] = round(pace, 3)
            for k, v in boot.get("TEAM_PACE", {}).items():
                if k not in new_pace:
                    new_pace[k] = v
            boot["TEAM_PACE"] = new_pace
    except Exception as e:
        logger = logging.getLogger('f1_app')
        logger.error(f"Failed to compute dynamic priors: {e}")

    # Keep RACE_SCHEDULE done/next flags up-to-date. Always call
    # merge_race_schedule_from_results (even if Jolpica returns nothing) because
    # it now also applies the time-based completion fallback — so races that
    # finished in the past are always marked done regardless of API delay.
    try:
        results_json = safe_http_json(f'{JOLPICA}/{CURRENT_F1_YEAR}/results.json?limit=500', timeout=7.0)
        races = (((results_json or {}).get('MRData') or {}).get('RaceTable') or {}).get('Races') or []
        updated = merge_race_schedule_from_results(boot.get('RACE_SCHEDULE') or [], races)
        if updated:
            boot['RACE_SCHEDULE'] = updated

        # ── Dynamic engine tier update ─────────────────────────────────────────
        # Re-compute engine tier deltas from actual race results every time the
        # bootstrap refreshes (every 5 min cache + 30 min background refresh).
        # This means as the season progresses, teams that are genuinely struggling
        # with their PU will see their reliability/pace automatically penalised
        # more, and teams that improve will benefit. No manual tuning needed.
        if races:
            try:
                from .predictions import compute_dynamic_engine_tiers
                dynamic_tiers = compute_dynamic_engine_tiers(
                    races=races,
                    race_schedule=boot.get('RACE_SCHEDULE') or [],
                )
                boot['ENGINE_TIER'] = dynamic_tiers
                _logger = logging.getLogger('f1_app')
                _logger.info('Engine tiers updated from %d race results.', len(races))
            except Exception as e_tier:
                _logger = logging.getLogger('f1_app')
                _logger.error('Failed to update dynamic engine tiers: %s', e_tier)
    except Exception as e:
        logger = logging.getLogger('f1_app')
        logger.error(f"Failed to update RACE_SCHEDULE from live results: {e}")

    return boot
