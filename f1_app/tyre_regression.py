"""
Live tyre degradation model using quadratic (polynomial) regression.

Quadratic model:  lap_time = a*age² + b*age + c
  - Coefficient `a` captures the non-linear cliff where performance drops sharply.
  - Coefficient `b` is the linear degradation slope.
  - cliffLap = -b / (2*a)  (vertex of the parabola — peak performance tyre age)

We also compute the standard error of the slope so the UI can show
a confidence interval for the pit window:
  life_low  = floor(1.75 / (b + 2*stderr))
  life_high = ceil (1.75 / max(b - 2*stderr, 0.001))
"""
from __future__ import annotations

import time
from typing import Any
from .http_client import safe_http_json
from .config import OPENF1
import logging
logger = logging.getLogger("f1_app")

LIVE_DEGRADATION_CACHE: dict[str, Any] = {
    'session_key': None,
    'timestamp': 0.0,
    'data': {}
}

CACHE_TTL = 30.0  # recalculate regression every 30 seconds


def _solve_3x3(A: list[list[float]], b: list[float]) -> list[float] | None:
    """Solve a 3×3 linear system A·x = b via Cramer's rule."""
    def det3(m: list[list[float]]) -> float:
        return (
            m[0][0] * (m[1][1]*m[2][2] - m[1][2]*m[2][1])
            - m[0][1] * (m[1][0]*m[2][2] - m[1][2]*m[2][0])
            + m[0][2] * (m[1][0]*m[2][1] - m[1][1]*m[2][0])
        )

    det = det3(A)
    if abs(det) < 1e-12:
        return None

    xs = []
    for col in range(3):
        M = [
            [A[row][c] if c != col else b[row] for c in range(3)]
            for row in range(3)
        ]
        xs.append(det3(M) / det)
    return xs


def _quadratic_regression(
    pts: list[dict[str, float]]
) -> dict[str, float] | None:
    """
    Fit y = a*x² + b*x + c by least squares.
    Returns dict with keys: a, b, c, cliff_lap, stderr, r2
    """
    n = len(pts)
    if n < 5:
        return None

    sx = sum(p['x'] for p in pts)
    sx2 = sum(p['x'] ** 2 for p in pts)
    sx3 = sum(p['x'] ** 3 for p in pts)
    sx4 = sum(p['x'] ** 4 for p in pts)
    sy = sum(p['y'] for p in pts)
    sxy = sum(p['x'] * p['y'] for p in pts)
    sx2y = sum(p['x'] ** 2 * p['y'] for p in pts)

    # Normal equations for a, b, c
    #  [ sx4 sx3 sx2 ] [ a ]   [ sx2y ]
    #  [ sx3 sx2 sx  ] [ b ] = [ sxy  ]
    #  [ sx2 sx  n   ] [ c ]   [ sy   ]
    A = [
        [sx4, sx3, sx2],
        [sx3, sx2, sx],
        [sx2, sx, float(n)],
    ]
    rhs = [sx2y, sxy, sy]

    coeffs = _solve_3x3(A, rhs)
    if coeffs is None:
        return None

    a, b, c = coeffs

    # cliffLap: the tyre age at which degradation starts accelerating
    # For a*x² + b*x + c, the vertex is at x = -b/(2a)
    cliff_lap: float | None = None
    if abs(a) > 1e-8:
        cliff_lap = -b / (2 * a)
        if cliff_lap < 0 or cliff_lap > 100:
            cliff_lap = None

    # Standard error of the slope (b coefficient) via residuals
    y_pred = [a * p['x'] ** 2 + b * p['x'] + c for p in pts]
    y_mean = sy / n
    ss_res = sum((p['y'] - yp) ** 2 for p, yp in zip(pts, y_pred))
    ss_tot = sum((p['y'] - y_mean) ** 2 for p in pts)
    r2 = 1.0 - ss_res / ss_tot if ss_tot > 0 else 0.0
    # Approximate stderr using residual variance (degrees of freedom = n - 3)
    mse = ss_res / max(n - 3, 1)
    # Variance of b from the hat-matrix diagonal (simplified)
    x_mean = sx / n
    sx2_centered = sum((p['x'] - x_mean) ** 2 for p in pts)
    stderr = (mse / max(sx2_centered, 1e-8)) ** 0.5

    return {
        'a': round(a, 6),
        'b': round(b, 6),
        'c': round(c, 6),
        'cliff_lap': round(cliff_lap, 1) if cliff_lap is not None else None,
        'stderr': round(stderr, 4),
        'r2': round(r2, 3),
    }


def get_live_tyre_stats(session_key: str) -> dict[str, Any]:
    """
    Fetches full session laps, runs a quadratic regression per compound,
    and returns live degradation rates, confidence intervals, and cliff laps.

    Returns: {
        'MEDIUM': {
            'deg_rate':   0.035,    # linear slope b (s/lap)
            'base_life':  50,       # = 1.75 / deg_rate (linear cap)
            'life_low':   42,       # 95% CI lower bound on life
            'life_high':  58,       # 95% CI upper bound on life
            'cliff_lap':  38,       # lap where performance starts falling sharply
            'r2':         0.87,     # regression goodness of fit
            'n_pts':      47,       # sample size
        }, …
    }
    """
    global LIVE_DEGRADATION_CACHE
    now = time.time()

    if (
        LIVE_DEGRADATION_CACHE['session_key'] == session_key
        and (now - LIVE_DEGRADATION_CACHE['timestamp']) < CACHE_TTL
    ):
        return LIVE_DEGRADATION_CACHE['data']

    laps = (
        safe_http_json(f'{OPENF1}/laps?session_key={session_key}', timeout=8.0, ttl=30.0)
        or []
    )
    stints = (
        safe_http_json(f'{OPENF1}/stints?session_key={session_key}', timeout=5.0, ttl=30.0)
        or []
    )

    if not laps or not stints:
        return {}

    # Build driver/stint → compound map
    stint_map: dict[Any, dict[int, str]] = {}
    for st in stints:
        dn = st.get('driver_number')
        sn = st.get('stint_number')
        if dn is None or sn is None:
            continue
        stint_map.setdefault(dn, {})[sn] = str(st.get('compound') or 'UNKNOWN').upper()

    compound_points: dict[str, list[dict[str, float]]] = {
        'SOFT': [], 'MEDIUM': [], 'HARD': [],
        'INTERMEDIATE': [], 'WET': [],
    }

    for lap in laps:
        dn = lap.get('driver_number')
        sn = lap.get('stint_number')
        tyre_age = lap.get('tyre_age_laps')
        dur = lap.get('lap_duration')
        if not dn or not sn or tyre_age is None or not dur:
            continue
        if lap.get('is_pit_out_lap') or lap.get('pit_out') or lap.get('pit_in'):
            continue
        compound = stint_map.get(dn, {}).get(sn, 'UNKNOWN')
        if compound not in compound_points:
            continue
        try:
            compound_points[compound].append(
                {'x': float(tyre_age), 'y': float(dur)}
            )
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            pass

    results: dict[str, Any] = {}
    for compound, pts in compound_points.items():
        if len(pts) < 15:
            continue

        # Outlier rejection — remove laps > 105% of median
        y_vals = sorted(p['y'] for p in pts)
        median_y = y_vals[len(y_vals) // 2]
        pts_clean = [p for p in pts if p['y'] <= median_y * 1.05]

        if len(pts_clean) < 10:
            continue

        reg = _quadratic_regression(pts_clean)
        if reg is None:
            continue

        b = reg['b']  # linear degradation rate
        stderr = reg['stderr']

        if b <= 0.005:
            continue  # slope doesn't make physical sense

        base_life = int(1.75 / b)
        base_life = min(base_life, 80)

        # 95% CI: deg_rate ± 2*stderr, capped to physical bounds
        b_low = max(b - 2 * stderr, 0.001)
        b_high = b + 2 * stderr
        life_low = max(int(1.75 / b_high), 1)
        life_high = min(int(1.75 / b_low), 80)

        results[compound] = {
            'deg_rate': round(b, 3),
            'base_life': base_life,
            'life_low': life_low,
            'life_high': life_high,
            'cliff_lap': reg['cliff_lap'],
            'r2': reg['r2'],
            'n_pts': len(pts_clean),
            # Expose full quadratic coefficients for advanced use
            'coeff_a': reg['a'],
            'coeff_b': reg['b'],
            'coeff_c': reg['c'],
        }

    LIVE_DEGRADATION_CACHE['session_key'] = session_key
    LIVE_DEGRADATION_CACHE['timestamp'] = now
    LIVE_DEGRADATION_CACHE['data'] = results

    return results
