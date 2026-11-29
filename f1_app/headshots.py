"""Driver headshot lookup (moved from legacy.py)."""
from __future__ import annotations
import time, logging
from typing import Any
from .config import DRIVER_HEADSHOT_OVERRIDES
from .sessions import latest_race_session_backend, live_driver_team_map_for_session

logger = logging.getLogger("f1_app")


def build_driver_headshots() -> dict[str, Any]:
    sess, _ = latest_race_session_backend()

    photos: dict[str, str] = dict(DRIVER_HEADSHOT_OVERRIDES)

    if sess and sess.get('session_key'):
        try:
            _, _, live_photos = live_driver_team_map_for_session(sess.get('session_key'))
            if live_photos:
                # OpenF1 photos are useful, but local overrides should remain priority.
                photos = {**live_photos, **DRIVER_HEADSHOT_OVERRIDES}
        except Exception as e:
            logger.warning(f'Driver headshot fetch failed, using overrides: {e}')

    return {
        'ok': True,
        'photos': photos,
        'sessionKey': sess.get('session_key') if sess else None,
        'source': 'overrides+openf1',
        'generatedAt': time.time()
    }

