"""Driver headshot lookup (moved from legacy.py)."""
from __future__ import annotations
import time, logging
from typing import Any
from .config import DRIVER_HEADSHOT_OVERRIDES
from .sessions import latest_race_session_backend, live_driver_team_map_for_session

logger = logging.getLogger("f1_app")


def _seen_path():
    from pathlib import Path
    from .config import DATA_DIR
    return Path(DATA_DIR) / "headshots_seen.json"


def _load_seen() -> dict[str, str]:
    import json
    try:
        data = json.loads(_seen_path().read_text())
        return {str(k): str(v) for k, v in data.items() if v} if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_seen(photos: dict[str, str]) -> None:
    import json, os
    path = _seen_path()
    try:
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(photos, indent=1, sort_keys=True))
        os.replace(tmp, path)
    except OSError:
        logger.debug("Could not save headshots", exc_info=True)


def build_driver_headshots() -> dict[str, Any]:
    sess, _ = latest_race_session_backend()
    # Every photo seen so far is kept, so a reserve who raced once (or a driver
    # who lost the seat) keeps their picture after the line-up changes back.
    seen = _load_seen()
    photos: dict[str, str] = {**seen, **DRIVER_HEADSHOT_OVERRIDES}

    if sess and sess.get('session_key'):
        try:
            _, _, live_photos = live_driver_team_map_for_session(sess.get('session_key'))
            if live_photos:
                merged = {**seen, **live_photos}
                if merged != seen:
                    _save_seen(merged)
                # OpenF1 photos are useful, but local overrides should remain priority.
                photos = {**merged, **DRIVER_HEADSHOT_OVERRIDES}
        except Exception as e:
            logger.warning(f'Driver headshot fetch failed, using overrides: {e}')

    return {
        'ok': True,
        'photos': photos,
        'sessionKey': sess.get('session_key') if sess else None,
        'source': 'overrides+openf1',
        'generatedAt': time.time()
    }

