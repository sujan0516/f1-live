"""Career statistics for every current driver, straight from the official record.

The static bootstrap file holds hand-entered career totals that drift (and
some only cover recent seasons), so career numbers are rebuilt from Jolpica:

  starts        /drivers/{id}/results            (total)
  wins/P2/P3    /drivers/{id}/results/{1,2,3}    (totals) → podiums
  poles         /drivers/{id}/qualifying/1       (total)
  fastest laps  /drivers/{id}/fastest/1/results  (total)
  DNFs          /drivers/{id}/status             (counts per finishing status)
  seasons       /drivers/{id}/driverStandings    (per-season pos/pts/wins/team)

About 9 cheap requests per driver. This runs in the background after each
race (never during a page request) and is saved to
data/career_cache_<year>.json. If a request fails, the previous value is kept.
"""
from __future__ import annotations

import json
import logging
import re
import time
from pathlib import Path
from typing import Any

from .config import CURRENT_F1_YEAR, DATA_DIR, JOLPICA
from .http_client import safe_http_json

logger = logging.getLogger("f1_app")

DNF_CATEGORIES = [
    ("Collision", ("collision", "accident", "contact", "crash")),
    ("Spin-off", ("spun", "spin")),
    ("Disqualified", ("disqualified", "excluded")),
    ("Mechanical", ("engine", "gearbox", "hydraulic", "power", "brake", "electric", "suspension",
                    "transmission", "clutch", "oil", "water", "fuel", "turbo", "ers", "mgu", "tyre",
                    "puncture", "wheel", "overheat", "exhaust", "driveshaft", "battery", "steering",
                    "throttle", "cooling", "radiator", "pneumatic", "technical", "mechanical",
                    "differential", "halfshaft", "vibration", "injection", "spark", "damage", "debris",
                    "out of fuel", "pressure", "leak", "seat", "fire", "track rod", "chassis")),
]
# Entries that never took the start: neither a start nor a DNF.
# Bump when the calculation changes; forces one rebuild of existing caches.
FORMAT = 2

# Extra pause between drivers so a rebuild (~10 requests per driver) stays well
# under Jolpica's limits (about 4 per second and 500 per hour) alongside page traffic.
PAUSE_BETWEEN_DRIVERS = 2.0

NOT_A_START = ("did not qualify", "did not prequalify", "not qualified", "107% rule",
               "did not start", "withdrew", "excluded from qualifying")


def _path(year: int) -> Path:
    return Path(DATA_DIR) / f"career_cache_{year}.json"


def load_cache(year: int | None = None) -> dict[str, Any]:
    try:
        return json.loads(_path(int(year or CURRENT_F1_YEAR)).read_text())
    except Exception:
        return {"drivers": {}, "builtFor": None, "updatedAt": None}


def _save(year: int, data: dict[str, Any]) -> None:
    try:
        tmp = _path(year).with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=1))
        tmp.replace(_path(year))
    except Exception as exc:
        logger.debug("Could not write career cache: %s", exc)


def _total(url: str) -> int | None:
    data = safe_http_json(url, timeout=10.0, ttl=3600.0)
    mr = (data or {}).get("MRData")
    if not mr or mr.get("total") is None:
        return None
    return int(mr["total"])


def is_finish(status: str) -> bool:
    s = (status or "").strip().lower()
    return s == "finished" or s.startswith("+") or bool(re.match(r"^\+?\d+ laps?$", s)) or s == "lapped"


def dnf_category(status: str) -> str:
    s = (status or "").lower()
    if s in ("retired", "dnf", "not classified"):
        return "Retired (cause not recorded)"
    for label, words in DNF_CATEGORIES:
        if any(w in s for w in words):
            return label
    return "Other"


def _status_counts(driver_id: str) -> tuple[int, dict[str, int], int] | None:
    """(DNFs, DNF breakdown, entries that never started)."""
    data = safe_http_json(f"{JOLPICA}/drivers/{driver_id}/status.json?limit=100", timeout=10.0, ttl=3600.0)
    rows = ((((data or {}).get("MRData") or {}).get("StatusTable") or {}).get("Status"))
    if rows is None:
        return None
    total, breakdown, non_starts = 0, {}, 0
    for r in rows:
        status = str(r.get("status") or "")
        count = int(r.get("count") or 0)
        if any(x in status.lower() for x in NOT_A_START):
            non_starts += count
            continue
        if is_finish(status):
            continue
        cat = dnf_category(status)
        breakdown[cat] = breakdown.get(cat, 0) + count
        total += count
    return total, dict(sorted(breakdown.items(), key=lambda kv: -kv[1])), non_starts


def _seasons(driver_id: str) -> list[dict[str, Any]] | None:
    data = safe_http_json(f"{JOLPICA}/drivers/{driver_id}/driverStandings.json?limit=100", timeout=10.0, ttl=3600.0)
    lists = ((((data or {}).get("MRData") or {}).get("StandingsTable") or {}).get("StandingsLists"))
    if lists is None:
        return None
    out = []
    for sl in lists:
        st = (sl.get("DriverStandings") or [{}])[0]
        cons = [c.get("name") for c in st.get("Constructors") or [] if c.get("name")]
        out.append({
            "year": int(sl.get("season") or 0),
            "pos": int(st.get("position") or 0) or None,
            "pts": float(st.get("points") or 0),
            "wins": int(st.get("wins") or 0),
            "teams": cons,
        })
    return sorted(out, key=lambda r: r["year"])


def driver_career(driver_id: str, previous: dict[str, Any] | None = None,
                  year: int | None = None, season_now: dict[str, Any] | None = None) -> dict[str, Any]:
    """Career numbers for one driver; fields that fail keep their previous value."""
    prev = dict(previous or {})
    year = int(year or CURRENT_F1_YEAR)
    base = f"{JOLPICA}/drivers/{driver_id}"
    starts = _total(f"{base}/results.json?limit=1")
    wins = _total(f"{base}/results/1.json?limit=1")
    p2 = _total(f"{base}/results/2.json?limit=1")
    p3 = _total(f"{base}/results/3.json?limit=1")
    poles = _total(f"{base}/qualifying/1.json?limit=1")
    fls = _total(f"{base}/fastest/1/results.json?limit=1")
    status = _status_counts(driver_id)
    seasons = _seasons(driver_id)

    out = dict(prev)
    if starts is not None:
        # /results counts every entry; don't count DNS/DNQ as starts.
        out["starts"] = starts - (status[2] if status is not None else 0)
    if wins is not None:
        out["wins"] = wins
    if None not in (wins, p2, p3):
        out["podiums"] = wins + p2 + p3
    if poles is not None:
        # The all-time /qualifying/1 count can include sprint-qualifying poles for
        # the current season, while the season row counts Grand Prix poles. Use
        # official poles before this season + this season's Grand Prix poles, so
        # the career total always equals earlier seasons + the season row.
        this_year = _total(f"{JOLPICA}/{year}/drivers/{driver_id}/qualifying/1.json?limit=1")
        if this_year is not None and season_now and season_now.get("poles") is not None:
            out["poles"] = poles - this_year + season_now["poles"]
        else:
            out["poles"] = poles
    if fls is not None:
        out["fastestLaps"] = fls
    if status is not None:
        out["dnfs"], out["dnfBreakdown"] = status[0], status[1]
    if seasons is not None:
        out["seasons"] = seasons
        pts = sum(s["pts"] for s in seasons)
        out["points"] = int(pts) if pts == int(pts) else round(pts, 1)
        # Titles only for seasons that are over.
        out["championships"] = sum(1 for s in seasons if s["pos"] == 1 and s["year"] < CURRENT_F1_YEAR)
    out["updatedAt"] = time.time()
    return out


def refresh(driver_ids: list[str], built_for: str, year: int | None = None,
            season_snapshot: dict[str, dict[str, Any]] | None = None) -> dict[str, Any]:
    """Rebuild career stats for these drivers and save. Slow (~1 min): background only."""
    year = int(year or CURRENT_F1_YEAR)
    cache = load_cache(year)
    drivers = cache.setdefault("drivers", {})
    t0 = time.time()
    for did in driver_ids:
        try:
            drivers[did] = driver_career(did, drivers.get(did), year=year,
                                         season_now=(season_snapshot or {}).get(did))
            time.sleep(PAUSE_BETWEEN_DRIVERS)
            # This season's numbers at the moment the totals were taken, so the
            # page can add anything published since (see apply_to_driver).
            drivers[did]["seasonAtBuild"] = (season_snapshot or {}).get(did)
        except Exception:
            logger.warning("Career stats failed for %s", did, exc_info=True)
    cache["builtFor"] = built_for
    cache["format"] = FORMAT
    cache["updatedAt"] = time.time()
    _save(year, cache)
    logger.info("Career stats refreshed for %d drivers in %.0fs", len(driver_ids), time.time() - t0)
    return cache


# career field → this-season field used to bring a slightly older snapshot up to date
_DELTA_FIELDS = {"starts": "starts", "wins": "wins", "podiums": "pod", "poles": "poles",
                 "fastestLaps": "fastestLaps", "points": "pts", "dnfs": "dnf"}


def apply_to_driver(d: dict[str, Any], career: dict[str, Any], current_year: int,
                    season_now: dict[str, Any] | None = None) -> None:
    """Overwrite a DRIVER_DB entry's career fields with the official numbers.

    If results were published after the career snapshot was taken, the
    difference in this season's numbers is added, so totals are never behind.
    """
    at_build = career.get("seasonAtBuild") or {}
    for k in ("starts", "wins", "podiums", "poles", "fastestLaps", "points", "dnfs", "championships"):
        if career.get(k) is None:
            continue
        value = career[k]
        sk = _DELTA_FIELDS.get(k)
        if sk and season_now and at_build and season_now.get(sk) is not None and at_build.get(sk) is not None:
            value += season_now[sk] - at_build[sk]
        d[k] = value
    if career.get("dnfBreakdown"):
        d["dnfBreakdown"] = career["dnfBreakdown"]
    # Season table: refresh pos/pts/wins/team for every season on record,
    # keeping hand-written extras (podiums, poles, penalties, notes) for past years.
    rows = d.setdefault("seasons", [])
    by_year = {r.get("year"): r for r in rows}
    descending = len(rows) > 1 and (rows[0].get("year") or 0) > (rows[-1].get("year") or 0)
    for s in career.get("seasons") or []:
        if s["year"] == current_year:
            continue  # the live season row is maintained by season_data
        r = by_year.get(s["year"])
        if r is None:
            r = {"year": s["year"], "pod": None, "poles": None, "dnf": None, "pen": None, "note": ""}
            rows.append(r)
            by_year[s["year"]] = r
        pts = s["pts"]
        r.update({"pos": _ordinal(s["pos"]), "pts": int(pts) if pts == int(pts) else pts, "wins": s["wins"],
                  "team": " / ".join(_canon(t) for t in s["teams"]) or r.get("team", "")})
    rows.sort(key=lambda r: r.get("year") or 0, reverse=descending)
    d["careerSource"] = "jolpica"
    d["careerUpdatedAt"] = career.get("updatedAt")


def _canon(team: str) -> str:
    from .season_data import canonical_team
    return canonical_team(team)


def _ordinal(n: int | None) -> str:
    if not n:
        return "—"
    suffix = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"
