"""Live race win-probability prediction and H2H telemetry (moved from legacy.py)."""
from __future__ import annotations


from typing import Any

import json
import logging

from datetime import datetime, timedelta, timezone


logger = logging.getLogger('f1_app')

import numpy as np

from pathlib import Path

from .config import DATA_DIR, CURRENT_F1_YEAR, OPENF1, OPENF1_PUBLIC, TEAM_ORDER_DEFAULT

from .http_client import safe_http_json



from .constants import TYRE_PACE_DEFAULT, TYRE_COLORS_DEFAULT, CIRCUIT_OVERTAKE_DEFAULT

from .utils import get_tc, get_team_logo, normalize_driver_standings

from .weather import build_weather_backend


from .tyres import get_deg_rate
from .predictions import _box_muller_normal, build_pace_model

from .utils import esc
from .sessions import latest_session_from_list

_bootstrap_path = Path(DATA_DIR) / 'bootstrap_data.json'
BOOTSTRAP_DATA: dict[str, Any] = {}
try:
    BOOTSTRAP_DATA = json.loads(_bootstrap_path.read_text())
except Exception:
    logger.debug("Suppressed error in %s", __name__, exc_info=True)
    pass


def build_telemetry_h2h_backend(d1: str, d2: str) -> dict[str, Any]:
    """Fetch synchronized telemetry for two drivers (OpenF1)."""
    sessions = safe_http_json(f'{OPENF1}/sessions?year={CURRENT_F1_YEAR}&session_type=Race', timeout=8.0) or []
    latest = latest_session_from_list(sessions)
    if not latest: return {'ok': False, 'error': 'No session'}
    sk = latest.get('session_key')
    now_q = (datetime.now(timezone.utc) - timedelta(seconds=45)).isoformat()
    t1 = safe_http_json(f'{OPENF1}/car_data?session_key={sk}&driver_number={d1}&date>={now_q}', timeout=4.0) or []
    t2 = safe_http_json(f'{OPENF1}/car_data?session_key={sk}&driver_number={d2}&date>={now_q}', timeout=4.0) or []
    return {
        'ok': True,
        'd1': t1[:100], 
        'd2': t2[:100],
        'sessionName': latest.get('meeting_name')
    }



def _live_fetch(endpoint: str, session_key: Any, timeout: float = 6.0) -> list:
    """Fetch live race data from local proxy, falling back to public OpenF1 API."""
    local = safe_http_json(f'{OPENF1}/{endpoint}?session_key={session_key}', timeout=timeout)
    if local and isinstance(local, list):
        return local
    public = safe_http_json(f'{OPENF1_PUBLIC}/{endpoint}?session_key={session_key}', timeout=timeout)
    return public if isinstance(public, list) else []


def build_live_race_prediction_backend(payload: dict[str, Any]) -> dict[str, Any]:
    sess = payload.get('session') or {}
    if not sess.get('session_key'):
        return {'ok': False, 'error': 'Missing session'}
    sk = sess.get('session_key')
    current_code = payload.get('currentCode') or payload.get('nextCode') or ''
    track_db = payload.get('trackDb') or {}
    tyre_pace = payload.get('tyrePace') or TYRE_PACE_DEFAULT
    tyre_colors = payload.get('tyreColors') or TYRE_COLORS_DEFAULT
    circuit_overtake = payload.get('circuitOvertake') or CIRCUIT_OVERTAKE_DEFAULT
    circuit_modifiers = payload.get('circuitModifiers') or {}
    reliability = payload.get('reliability') or {}
    team_pace = payload.get('teamPace') or {}
    driver_skill = payload.get('driverSkill') or {}
    race_schedule = payload.get('raceSchedule') or []
    live_drivers = payload.get('liveDrivers') or payload.get('fallbackDrivers') or []
    drivers = live_drivers or []
    positions = _live_fetch('position', sk)
    stints = _live_fetch('stints', sk)
    race_control = _live_fetch('race_control', sk)
    laps_data = _live_fetch('laps', sk)
    live_driver_rows = _live_fetch('drivers', sk)

    live_drv_map: dict[Any, dict[str, Any]] = {}
    for d in live_driver_rows or []:
        live_drv_map[d.get('driver_number')] = {
            'name': d.get('full_name') or d.get('name_acronym') or f"#{d.get('driver_number')}",
            'team': d.get('team_name') or '',
            'acronym': d.get('name_acronym') or str(d.get('driver_number') or ''),
        }

    lat_pos: dict[Any, dict[str, Any]] = {}
    for p in positions or []:
        dn = p.get('driver_number')
        if dn is None:
            continue
        prev = lat_pos.get(dn)
        if prev is None or str(p.get('date') or '') > str(prev.get('date') or ''):
            lat_pos[dn] = p
    sorted_pos = sorted(lat_pos.values(), key=lambda x: x.get('position', 999))
    if not sorted_pos:
        return {'ok': False, 'error': 'No position data'}

    tyre_map: dict[Any, dict[str, Any]] = {}
    for s in stints or []:
        dn = s.get('driver_number')
        prev = tyre_map.get(dn)
        if prev is None or (s.get('stint_number') or 0) > (prev.get('stint_number') or 0):
            tyre_map[dn] = s

    rc_latest = list(race_control or [])[-10:]
    sc_active = any('SAFETY CAR DEPLOYED' in str(m.get('message') or '').upper() or 'VIRTUAL SAFETY CAR' in str(m.get('message') or '').upper() for m in rc_latest)
    vsc_active = any('VIRTUAL' in str(m.get('message') or '').upper() for m in rc_latest)

    latest_lap_by_driver: dict[Any, dict[str, Any]] = {}
    for l in laps_data or []:
        dn = l.get('driver_number')
        if dn is None:
            continue
        prev = latest_lap_by_driver.get(dn)
        if prev is None or (l.get('lap_number') or 0) > (prev.get('lap_number') or 0):
            latest_lap_by_driver[dn] = l
    laps_completed = max([int((l.get('lap_number') or 0)) for l in latest_lap_by_driver.values()] or [1])
    total_laps = int(((track_db.get(current_code) or {}).get('laps') or 57))
    laps_remaining = max(total_laps - laps_completed, 1)
    race_pct = min(laps_completed / max(total_laps, 1), 0.99)

    team_order = TEAM_ORDER_DEFAULT
    drvs = normalize_driver_standings(drivers, team_order)
    pace_model_arr = build_pace_model(drvs, race_schedule, team_pace, driver_skill)
    overtake_diff = float(circuit_overtake.get(current_code, 0.60))
    circuit_mods = circuit_modifiers.get(current_code) or {}

    race_drivers = []
    for pos_idx, p in enumerate(sorted_pos):
        drv_num = p.get('driver_number')
        api_info = live_drv_map.get(drv_num) or {}
        known = None
        if api_info.get('name'):
            last = str(api_info.get('name')).lower().split(' ')[-1]
            for d in drvs:
                if str(d.get('name') or '').lower().endswith(last):
                    known = d
                    break
        if known is None:
            known = drvs[pos_idx] if pos_idx < len(drvs) else (drvs[0] if drvs else {})
        tyre = tyre_map.get(drv_num) or {}
        tyre_compound = str(tyre.get('compound') or '?')
        tyre_mult = float(tyre_pace.get(tyre_compound, 1.0))
        team = known.get('team') or ''
        team_mod = float((circuit_mods.get(team) or 1.0))
        drv_idx = drvs.index(known) if known in drvs else -1
        skill_team = pace_model_arr[drv_idx] if drv_idx >= 0 else (1 / max(len(drvs), 1))
        pos_penalty = 1.0 - (pos_idx * 0.015 * (1 - overtake_diff))
        
        lap_start = int(tyre.get('lap_start') or laps_completed)
        tyre_age_start = int(tyre.get('tyre_age_at_start') or 0)
        current_age = max(tyre_age_start + max(laps_completed - lap_start, 0), tyre_age_start)
        
        race_drivers.append({
            'position': int(p.get('position') or pos_idx + 1),
            'driverNum': drv_num,
            'name': str(known.get('name') or api_info.get('name') or f'Driver #{drv_num}'),
            'team': team,
            'pace': skill_team * team_mod * tyre_mult * pos_penalty,
            'tyre': tyre_compound,
            'tyrePace': tyre_mult,
            'tyreAge': current_age,
        })

    pace_sum = sum(d['pace'] for d in race_drivers) or 1.0
    norm_paces = [d['pace'] / pace_sum for d in race_drivers]
    runs = max(10_000, min(int(payload.get('runs') or 50_000), 200_000))
    n = len(race_drivers)
    if n == 0:
        return {'ok': False, 'error': 'No drivers in race'}

    weather_res = build_weather_backend(current_code)
    weather = weather_res.get('weather') or {}
    is_wet = float(weather.get('rainChance') or 0.0) > 0.5

    # ── Vectorised live-race prediction with Box-Muller Gaussian noise ────────
    rng = np.random.default_rng()
    pos_weight = max(1.0 - race_pct * 0.6, 0.4)
    pos_bonus = np.array([
        (n - race_drivers[i]['position']) / max(n, 1) * pos_weight * 0.08
        for i in range(n)
    ])  # (n,)
    
    tyre_penalties = np.array([
        race_drivers[i]['tyreAge'] * get_deg_rate(race_drivers[i]['tyre']) * (1.2 if is_wet else 1.0) * 0.005
        for i in range(n)
    ])
    
    base_np  = np.array(norm_paces, dtype=np.float64) - tyre_penalties  # (n,)

    sigma_val = (0.12 if sc_active else 0.07) / 3.0
    # Box-Muller noise (runs × n)
    noise = _box_muller_normal((runs, n), rng) * sigma_val
    sim_pace = base_np[np.newaxis, :] + pos_bonus[np.newaxis, :] + noise  # (runs, n)

    if sc_active or vsc_active:
        field_avg = sim_pace.mean(axis=1, keepdims=True)
        sim_pace = sim_pace * 0.4 + field_avg * 0.6

    order = np.argsort(-sim_pace, axis=1, kind='stable')  # (runs, n) sorted by pace desc
    winners = order[:, 0]                                  # (runs,)
    podium_drivers = order[:, :3].ravel()                  # (runs*3,)
    win_counts  = np.bincount(winners, minlength=n).tolist()
    pod_arr     = np.zeros(n, dtype=np.int64)
    for pos_i in range(3):
        pod_arr += np.bincount(order[:, pos_i], minlength=n)
    pod_counts = pod_arr.tolist()

    win_probs = [round((w / runs) * 1000) / 10 for w in win_counts]
    pod_probs = [round((p / runs) * 1000) / 10 for p in pod_counts]
    ranked = sorted([{**d, 'winProb': win_probs[i], 'podProb': pod_probs[i]} for i, d in enumerate(race_drivers)], key=lambda x: x['winProb'], reverse=True)
    max_prob = max([r['winProb'] for r in ranked] or [1])
    top3 = ranked[:3]
    medals = ['🥇', '🥈', '🥉']
    status_badge = '<span style="background:var(--gold);color:#000;font-size:9px;font-weight:700;padding:3px 8px;border-radius:3px;letter-spacing:1px;">🚗 %s ACTIVE</span>' % ('VSC' if vsc_active else 'SAFETY CAR') if sc_active else '<span style="background:var(--green);color:#000;font-size:9px;font-weight:700;padding:3px 8px;border-radius:3px;letter-spacing:1px;">🟢 RACING</span>'
    track = track_db.get(current_code) or {}
    top3_html = ''.join([
        f'''
          <div class="pod-step p{i + 1}" style="border-top-color:{esc(get_tc(d.get("team")))}">
            <div class="pod-num">{d.get("position")}</div>
            <div style="width:32px;height:32px;margin-right:12px;opacity:0.9;">{get_team_logo(d.get("team"), size=32)}</div>
            <div class="pod-drv">{esc(str(d.get("name") or "").split(" ")[-1])}</div>
            <div class="pod-tm">{esc(d.get("team"))}</div>
            <div class="pod-ppts">{d.get("winProb")}% WIN</div>
            <div style="background:{esc(tyre_colors.get(d.get("tyre"), "#5a6278"))};color:#000;font-size:8px;font-weight:700;padding:1px 5px;border-radius:2px;margin-top:4px;display:inline-block;">{esc(d.get("tyre"))}</div>
          </div>''' for i, d in enumerate(top3)
    ])
    all_rows = []
    for i, d in enumerate(ranked):
        col = get_tc(d.get('team'))
        bw = max((float(d.get('winProb') or 0) / max_prob) * 100, 0.5)
        rc = 'var(--gold)' if i == 0 else 'var(--silver)' if i == 1 else '#cd7f32' if i == 2 else 'var(--muted)'
        prob = '<span style="color:var(--muted);font-size:9px;">&lt;0.1%</span>' if float(d.get('winProb') or 0) == 0 else f"{d.get('winProb')}%"
        tyre_initial = esc((str(d.get('tyre') or '?')[:1]))
        all_rows.append(f'''<div style="display:flex;align-items:center;gap:6px;padding:4px 0;border-bottom:1px solid var(--border);">
            <div style="width:18px;text-align:right;font-family:Orbitron,sans-serif;font-size:9px;color:{rc};flex-shrink:0;">{d.get('position')}</div>
            <div style="width:130px;font-size:10px;flex-shrink:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">{esc(d.get('name'))}</div>
            <div style="background:{esc(tyre_colors.get(d.get('tyre'), '#5a6278'))};color:#000;font-size:8px;font-weight:700;padding:1px 4px;border-radius:2px;flex-shrink:0;">{tyre_initial}</div>
            <div style="flex:1;height:4px;background:var(--border);border-radius:2px;overflow:hidden;">
              <div class="lr-bar" data-w="{bw}" style="height:100%;width:0%;background:{col};border-radius:2px;transition:width .8s ease;"></div>
            </div>
            <div style="width:36px;text-align:right;font-family:Orbitron,sans-serif;font-size:10px;color:{col};flex-shrink:0;">{prob}</div>
            <div style="width:44px;text-align:right;font-size:9px;color:var(--muted);flex-shrink:0;">{d.get('podProb')}% pod</div>
          </div>''')
    title = f"🔴 LIVE: {str((track.get('name') or sess.get('meeting_name') or 'Race')).upper()}"
    content_html = f'''
      <div style="display:flex;align-items:center;gap:10px;padding:8px 0 12px;border-bottom:1px solid var(--border);margin-bottom:12px;flex-wrap:wrap;">
        <span style="font-size:22px;">{esc(track.get('flag') or '🏁')}</span>
        <div>
          <div style="font-family:Barlow Condensed,sans-serif;font-size:14px;font-weight:700;">LAP {laps_completed} / {total_laps} &nbsp;·&nbsp; {laps_remaining} REMAINING</div>
          <div style="font-size:10px;color:var(--muted);margin-top:2px;">{esc(track.get('name') or sess.get('meeting_name') or '')}</div>
        </div>
        <div style="margin-left:auto;display:flex;align-items:center;gap:8px;">
          {status_badge}
          <span style="font-size:9px;color:var(--muted);">Updates every 30s</span>
        </div>
      </div>
      <div style="font-family:Barlow Condensed,sans-serif;font-size:11px;font-weight:700;letter-spacing:3px;color:var(--muted);margin-bottom:10px;">LIVE WIN PREDICTION</div>
      <div class="podium-row" style="margin-bottom:14px;">
        {top3_html}
      </div>
      <div style="font-family:Barlow Condensed,sans-serif;font-size:11px;font-weight:700;letter-spacing:3px;color:var(--muted);margin-bottom:6px;">ALL DRIVERS</div>
      <div style="max-height:360px;overflow-y:auto;">
        {''.join(all_rows)}
      </div>
      <div style="font-size:9px;color:var(--muted);margin-top:8px;">20,000 simulated remaining laps · Position + tyre + pace model · {'SC compression applied' if sc_active else 'Normal racing conditions'}</div>'''
    return {'ok': True, 'titleText': title, 'contentHtml': content_html}

