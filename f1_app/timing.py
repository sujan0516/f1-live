import time
import logging
import urllib.parse
from datetime import datetime, timezone, timedelta
from typing import Any
from .config import OPENF1, OPENF1_PUBLIC, CURRENT_F1_YEAR, TEAM_ORDER_DEFAULT, OPENF1_API_KEY, ALLOW_OPENF1_LIVE_WITHOUT_KEY
from .http_client import safe_http_json
from .utils import (
    normalize_driver_name, canonical_team_name, latest_by_key, 
    drs_state, get_tc, get_team_logo, parse_iso_dt, iso_utc,
    parse_iso_datetime
)
from .sessions import latest_race_session_backend
from .race_context import get_race_context
from .tyres import improved_undercut_model, undercut_status_label
from . import livef1_provider
from . import openf1_public
from . import multiviewer_provider

logger = logging.getLogger('f1_app')

def esc(s: Any) -> str:
    return str(s).replace('<', '&lt;').replace('>', '&gt;')

def build_live_timing_backend() -> dict[str, Any]:
    # 1. MultiViewer local API — best free live source; requires MultiViewer app running
    #    (https://multiviewer.app/ — free, authenticates via F1 TV)
    mv_payload = multiviewer_provider.build_live_timing_payload()
    if mv_payload:
        return mv_payload

    # 2. LiveF1 (F1's official free SignalR stream) — was free, now paywalled
    livef1_payload = livef1_provider.build_live_timing_payload()
    if livef1_payload:
        return livef1_payload

    # 2. OpenF1 public REST API — free for recent/historical, paywalled during live sessions.
    #    Still useful in the minutes after a session ends or for the previous race.
    public_payload = openf1_public.build_live_timing_payload(year=CURRENT_F1_YEAR)
    if not public_payload:
        # Also try previous year in case 2026 calendar not yet in OpenF1
        public_payload = openf1_public.build_live_timing_payload(year=CURRENT_F1_YEAR - 1)
    if public_payload:
        return public_payload

    # 3. Local OpenF1 proxy (optional, requires running the full openf1 stack)
    sess, is_live = latest_race_session_backend()
    if not sess:
        return {
            'ok': False,
            'error': 'No session found',
            'mode': 'live_unavailable',
            'provider': 'none',
            'dataSourceLabel': 'UNAVAILABLE',
            'generatedAt': time.time(),
            'confidencePct': 0,
        }

    if not is_live:
        return {
            'ok': True,
            'isLive': False,
            'sessionName': sess.get('session_name', 'Race'),
            'contentHtml': '<div class="ai-box"><div class="ai-box-hdr"><div class="ai-dot">📡</div>NO LIVE SESSION ACTIVE</div><div class="ai-txt"><p>LiveF1 is running and listening. Data will appear automatically when a session goes live. The OpenF1 public API is active for recent session data.</p></div></div>',
            'mode': 'live_unavailable',
            'provider': 'none',
            'dataSourceLabel': 'WAITING FOR SESSION',
            'generatedAt': time.time(),
            'confidencePct': 0,
        }

    if not OPENF1_API_KEY and not ALLOW_OPENF1_LIVE_WITHOUT_KEY:
        return {
            'ok': True,
            'isLive': False,
            'isAuthenticLive': False,
            'sessionName': sess.get('session_name', 'Race'),
            'contentHtml': '<div class="ai-box"><div class="ai-box-hdr"><div class="ai-dot">📡</div>LIVEF1 CONNECTING</div><div class="ai-txt"><p>A live session is detected. LiveF1 is starting up — data should appear within 15-30 seconds of the session beginning.</p></div></div>',
            'generatedAt': time.time(),
            'confidencePct': 0,
            'mode': 'live_unavailable',
            'provider': 'none',
            'dataSourceLabel': 'CONNECTING…',
        }

    sk = sess.get('session_key')
    now = datetime.now(timezone.utc)
    lookback = now - timedelta(minutes=10)

    def _t_fetch(endpoint: str, qs: str = '') -> list:
        """Try local proxy first, then public API for timing data."""
        url_local = f'{OPENF1}/{endpoint}?session_key={sk}{qs}'
        r = safe_http_json(url_local, timeout=6.0)
        if r and isinstance(r, list):
            return r
        url_pub = f'{OPENF1_PUBLIC}/{endpoint}?session_key={sk}{qs}'
        r2 = safe_http_json(url_pub, timeout=6.0)
        return r2 if isinstance(r2, list) else []

    # Fetch data
    drivers = _t_fetch('drivers')
    qs_lookback = f'&date>={urllib.parse.quote(lookback.isoformat().replace("+00:00", "Z"), safe="")}'
    intervals = _t_fetch('intervals', qs_lookback)
    stints = _t_fetch('stints')
    rc = _t_fetch('race_control')
    
    # Process
    driver_map = {
        d.get('driver_number'): {
            'name': normalize_driver_name(d.get('full_name') or d.get('name_acronym')),
            'team': canonical_team_name(d.get('team_name') or '', TEAM_ORDER_DEFAULT),
            'acronym': d.get('name_acronym') or str(d.get('driver_number')),
            'color': ('#' + str(d.get('team_colour')).lstrip('#')) if d.get('team_colour') else '#ffffff'
        } for d in drivers
    }

    latest_intervals = latest_by_key(intervals, 'driver_number')
    latest_stints = latest_by_key(stints, 'driver_number')
    
    # Sort by gap to leader
    def gap_sort_key(x):
        raw = x.get('gap_to_leader')
        if isinstance(raw, str) and raw.lower() == 'leader':
            return 0.0
        try:
            return float(str(raw).replace('+', '').strip())
        except Exception:
            return 999.0

    sorted_drivers = sorted(latest_intervals.values(), key=gap_sort_key)

    if not sorted_drivers:
        # Intervals can be empty outside a live race. Keep the panel informative instead of blank.
        sorted_drivers = [{'driver_number': d.get('driver_number'), 'gap_to_car_ahead': '—', 'gap_to_leader': '—'} for d in drivers]

    rows_html = (
        '<div class="timing-row-header">'
        '<div>POS</div>'
        '<div>DRIVER</div>'
        '<div class="r">GAP TO AHEAD</div>'
        '<div class="r">GAP TO LEADER</div>'
        '<div class="r">TYRE STINT</div>'
        '</div>'
    )
    for idx, interval in enumerate(sorted_drivers):
        dn = interval.get('driver_number')
        d_info = driver_map.get(dn, {'name': f'#{dn}', 'team': 'Unknown', 'acronym': str(dn), 'color': '#fff'})
        stint = latest_stints.get(dn, {})
        
        gap = interval.get('gap_to_car_ahead') or '—'
        leader_gap = interval.get('gap_to_leader') or '—'
        
        # Build HTML for the row (Simplified but compatible)
        rows_html += f"""
        <div class="timing-row">
            <div class="timing-pos">{idx+1}</div>
            <div class="timing-driver" style="border-left: 3px solid {d_info['color']}">{d_info['acronym']}</div>
            <div class="timing-gap">{gap}</div>
            <div class="timing-interval">{leader_gap}</div>
            <div class="timing-stint">{stint.get('compound', '—')} ({stint.get('tyre_age_at_start', '0')})</div>
        </div>
        """

    # Race Control
    rc_html = ""
    for msg in sorted(rc, key=lambda x: x.get('date', ''), reverse=True)[:5]:
        m_text = msg.get('message') or ''
        m_date = parse_iso_dt(msg.get('date'))
        time_str = m_date.strftime('%H:%M:%S') if m_date else ''
        rc_html += f'<div class="rc-msg"><span class="rc-time">{time_str}</span> {esc(m_text)}</div>'

    return {
        'ok': True,
        'isLive': is_live,
        'sessionName': sess.get('session_name', 'Race'),
        'contentHtml': rows_html + '<div class="rc-wrap">' + rc_html + '</div>',
        'generatedAt': time.time(),
        'confidencePct': 96,
        'mode': 'openf1_live',
        'provider': 'OpenF1',
        'dataSourceLabel': 'OPENF1 LIVE'
    }

def build_live_qualifying_backend() -> dict[str, Any]:
    sess, is_live = openf1_public.find_latest_session_of_type("Qualifying", year=openf1_public.CURRENT_F1_YEAR)
    if sess:
        payload = openf1_public.build_live_timing_payload(year=openf1_public.CURRENT_F1_YEAR)
        if payload:
            payload["dataSourceLabel"] = "OPENF1 QUALI"
            return payload
    return {'ok': True, 'contentHtml': '<div style="padding: 20px; color: var(--muted); text-align: center;">Qualifying data coming soon...</div>'}
