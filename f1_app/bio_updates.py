"""Post-session driver/team bio updates (moved from legacy.py)."""
from __future__ import annotations
import time
from typing import Any
from .bios import load_dynamic_bios, save_dynamic_bios, build_session_bio_updates, latest_completed_weekend_session


# Bump when the summary wording/data changes; triggers one re-run for the latest session.
BIO_FORMAT = 2


def run_bio_update(force: bool = False) -> dict[str, Any]:
    session = latest_completed_weekend_session()

    if not session or not session.get("session_key"):
        return {"ok": False, "error": "No completed session available yet"}

    current = load_dynamic_bios()
    sk = session.get("session_key")

    # Re-process once when the summary format changes, so older wording is replaced.
    if not force and current.get("lastProcessedSessionKey") == sk and current.get("format") == BIO_FORMAT:
        return {
            "ok": True,
            "skipped": True,
            "reason": "Session already processed",
            "sessionKey": sk,
            "data": current
        }

    updates = build_session_bio_updates(session)
    updated_drivers = updates.get("drivers") or {}
    updated_teams = updates.get("teams") or {}

    # Only mark as processed if we actually fetched data.
    # If 0 drivers came back (e.g. rate-limited), leave lastProcessedSessionKey unset
    # so the next call can retry.
    if updated_drivers or updated_teams:
        current["lastProcessedSessionKey"] = sk
        current["format"] = BIO_FORMAT
        current["lastUpdated"] = time.time()
        current["drivers"].update(updated_drivers)
        current["teams"].update(updated_teams)
        save_dynamic_bios(current)

    return {
        "ok": True,
        "sessionKey": sk,
        "updatedDrivers": len(updated_drivers),
        "updatedTeams": len(updated_teams),
        "rateLimited": not (updated_drivers or updated_teams),
        "data": current

    }
