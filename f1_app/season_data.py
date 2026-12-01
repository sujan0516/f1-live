"""Single source of truth for the live season: calendar, results, standings.

Everything comes from Jolpica (Ergast successor) and is paginated properly:
Jolpica returns at most 100 rows per request, so a `?limit=500` call silently
returns only the first ~4-5 races. All season-wide stats in the app go
through this module instead.

Caching: each page is cached by the HTTP layer; the merged season is kept in
memory for a few minutes and written to data/season_cache_<year>.json so a
restart without internet still shows the last known state.
"""
from __future__ import annotations

import copy
import json
import logging
import threading
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .config import CURRENT_F1_YEAR, DATA_DIR, JOLPICA
from .http_client import safe_http_json
from .track_codes import normalize_track_code
from .utils import parse_iso_datetime

logger = logging.getLogger("f1_app")

PAGE = 100
MEM_TTL = 300.0
_LOCK = threading.Lock()
_MEM: dict[int, dict[str, Any]] = {}

NATIONALITY_FLAGS = {
    "British": "🇬🇧", "Dutch": "🇳🇱", "Monegasque": "🇲🇨", "Spanish": "🇪🇸", "Mexican": "🇲🇽",
    "Australian": "🇦🇺", "Canadian": "🇨🇦", "French": "🇫🇷", "German": "🇩🇪", "Finnish": "🇫🇮",
    "Japanese": "🇯🇵", "Thai": "🇹🇭", "Danish": "🇩🇰", "Chinese": "🇨🇳", "American": "🇺🇸",
    "Italian": "🇮🇹", "New Zealander": "🇳🇿", "Brazilian": "🇧🇷", "Argentine": "🇦🇷",
    "Argentinian": "🇦🇷", "Swiss": "🇨🇭", "Belgian": "🇧🇪", "Austrian": "🇦🇹", "Polish": "🇵🇱",
    "Swedish": "🇸🇪", "Russian": "🇷🇺", "Indian": "🇮🇳", "Irish": "🇮🇪", "Estonian": "🇪🇪",
}
COUNTRY_FLAGS = {
    "Malaysia": "🇲🇾", "Australia": "🇦🇺", "China": "🇨🇳", "Japan": "🇯🇵", "USA": "🇺🇸",
    "United States": "🇺🇸", "Canada": "🇨🇦", "Monaco": "🇲🇨", "Spain": "🇪🇸", "Austria": "🇦🇹",
    "UK": "🇬🇧", "Belgium": "🇧🇪", "Hungary": "🇭🇺", "Netherlands": "🇳🇱", "Italy": "🇮🇹",
    "Azerbaijan": "🇦🇿", "Singapore": "🇸🇬", "Mexico": "🇲🇽", "Brazil": "🇧🇷", "Qatar": "🇶🇦",
    "UAE": "🇦🇪", "Bahrain": "🇧🇭", "Saudi Arabia": "🇸🇦",
}


# ── Helpers ───────────────────────────────────────────────────────────────────

def fold(s: Any) -> str:
    """Lower-case, accent-free name for matching (Hülkenberg == Hulkenberg)."""
    s = unicodedata.normalize("NFKD", str(s or ""))
    return "".join(ch for ch in s if not unicodedata.combining(ch)).lower().strip()


def driver_full_name(d: dict[str, Any]) -> str:
    from .utils import display_driver_name
    return display_driver_name(f"{d.get('givenName', '')} {d.get('familyName', '')}".strip())


def short_name(d: dict[str, Any]) -> str:
    g = (d.get("givenName") or "").split()
    # Use the last given name: "Andrea Kimi Antonelli" → "K. Antonelli".
    return f"{g[-1][0]}. {d.get('familyName', '')}" if g else d.get("familyName", "")


def _mr(payload: Any) -> dict[str, Any]:
    return (payload or {}).get("MRData") or {}


def fetch_all_races(path: str, results_key: str, year: int, ttl: float = 600.0) -> list[dict[str, Any]] | None:
    """Fetch a paginated Jolpica race-table endpoint and merge pages by round.

    Returns None if the first request fails (so callers can fall back to cache).
    """
    races: dict[int, dict[str, Any]] = {}
    offset, total = 0, None
    while total is None or offset < total:
        data = safe_http_json(f"{JOLPICA}/{year}/{path}.json?limit={PAGE}&offset={offset}", timeout=10.0, ttl=ttl)
        mr = _mr(data)
        if not mr:
            if offset == 0:
                return None
            logger.warning("Jolpica %s page at offset %d failed; returning partial season", path, offset)
            break
        total = int(mr.get("total") or 0)
        for race in ((mr.get("RaceTable") or {}).get("Races") or []):
            rnd = int(race.get("round") or 0)
            if rnd not in races:
                races[rnd] = {**{k: v for k, v in race.items() if k != results_key}, results_key: []}
            races[rnd][results_key].extend(race.get(results_key) or [])
        # Step by the page size the server actually used (it may cap below PAGE).
        offset += max(1, int(mr.get("limit") or PAGE))
        if offset > 5000:  # safety
            break
    return [races[k] for k in sorted(races)]


def _standings(kind: str, year: int) -> list[dict[str, Any]] | None:
    data = safe_http_json(f"{JOLPICA}/{year}/{kind}Standings.json?limit={PAGE}", timeout=10.0, ttl=300.0)
    mr = _mr(data)
    if not mr:
        return None
    lists = (mr.get("StandingsTable") or {}).get("StandingsLists") or []
    key = "DriverStandings" if kind == "driver" else "ConstructorStandings"
    return (lists[0].get(key) or []) if lists else []


def track_code_for_race(race: dict[str, Any], circuit_id_map: dict[str, str] | None = None) -> str:
    circuit = race.get("Circuit") or {}
    cid = str(circuit.get("circuitId") or "")
    loc = circuit.get("Location") or {}
    text = f"{race.get('raceName', '')} {loc.get('locality', '')} {loc.get('country', '')} {circuit.get('circuitName', '')}"
    t = fold(text)
    # The 2026 "Bahrain Grand Prix in Malaysia" must not be read as Bahrain.
    if "malaysia" in t or "kuala lumpur" in t or "sepang" in t:
        return "MAL"
    if circuit_id_map and cid in circuit_id_map:
        return circuit_id_map[cid]
    # The city is more specific than the race name: "Spanish Grand Prix" in
    # Madrid must not match Barcelona's "spain" alias.
    by_city = normalize_track_code(fold(loc.get("locality") or ""))
    from .track_codes import TRACK_ALIASES
    if by_city in TRACK_ALIASES:
        return by_city
    return normalize_track_code(text)


# ── Season loader ─────────────────────────────────────────────────────────────

def _cache_path(year: int) -> Path:
    return Path(DATA_DIR) / f"season_cache_{year}.json"


def load_season(year: int | None = None, force: bool = False) -> dict[str, Any]:
    """Return the merged season dict. Never raises; may be stale or empty."""
    year = int(year or CURRENT_F1_YEAR)
    now = time.time()
    with _LOCK:
        cached = _MEM.get(year)
        if cached and not force and now - cached["fetchedAt"] < MEM_TTL:
            return cached

    sched_payload = safe_http_json(f"{JOLPICA}/{year}.json?limit={PAGE}", timeout=10.0, ttl=3600.0)
    schedule = (_mr(sched_payload).get("RaceTable") or {}).get("Races")
    results = fetch_all_races("results", "Results", year)
    sprints = fetch_all_races("sprint", "SprintResults", year)
    quali = fetch_all_races("qualifying", "QualifyingResults", year)
    dstand = _standings("driver", year)
    cstand = _standings("constructor", year)

    season: dict[str, Any] = {
        "year": year, "fetchedAt": now, "source": "jolpica",
        "schedule": schedule, "results": results, "sprints": sprints, "qualifying": quali,
        "driverStandings": dstand, "constructorStandings": cstand,
    }
    disk = _load_disk(year)
    missing = [k for k in ("schedule", "results", "sprints", "qualifying", "driverStandings", "constructorStandings") if season[k] is None]
    if missing:
        for k in missing:
            season[k] = (disk or {}).get(k) or []
        season["source"] = "jolpica+disk-cache" if len(missing) < 6 else ("disk-cache" if disk else "none")
        if len(missing) == 6:
            logger.warning("Season data unavailable for %s (no network and no cache)", year)
    else:
        _save_disk(year, season)

    with _LOCK:
        _MEM[year] = season
    return season


def _load_disk(year: int) -> dict[str, Any] | None:
    try:
        return json.loads(_cache_path(year).read_text())
    except Exception:
        return None


def _save_disk(year: int, season: dict[str, Any]) -> None:
    try:
        tmp = _cache_path(year).with_suffix(".tmp")
        tmp.write_text(json.dumps(season))
        tmp.replace(_cache_path(year))
    except Exception as exc:
        logger.debug("Could not write season cache: %s", exc)


def as_payload(kind: str, year: int | None = None) -> dict[str, Any]:
    """Full-season data in Jolpica's response shape, for code written against it.

    kind: "results" | "qualifying" | "sprint"
    """
    season = load_season(year)
    key = {"results": "results", "qualifying": "qualifying", "sprint": "sprints"}[kind]
    return {"MRData": {"RaceTable": {"season": str(season.get("year")), "Races": season.get(key) or []}}}


# ── Derived views ─────────────────────────────────────────────────────────────

def calendar(season: dict[str, Any] | None = None, circuit_id_map: dict[str, str] | None = None) -> list[dict[str, Any]]:
    """Live calendar in round order, with done flags and real race start times."""
    season = season or load_season()
    done_rounds = {int(r.get("round") or 0) for r in season.get("results") or [] if r.get("Results")}
    now = datetime.now(timezone.utc)
    out = []
    for race in season.get("schedule") or []:
        rnd = int(race.get("round") or 0)
        circuit = race.get("Circuit") or {}
        loc = circuit.get("Location") or {}
        start = parse_iso_datetime(f"{race.get('date')}T{race.get('time') or '12:00:00Z'}")
        code = track_code_for_race(race, circuit_id_map)
        name = str(race.get("raceName") or code).replace("Grand Prix", "GP")
        item = {
            "n": code, "f": name, "round": rnd,
            "raceStart": start.isoformat().replace("+00:00", "Z") if start else None,
            "circuitName": circuit.get("circuitName"), "circuitId": circuit.get("circuitId"),
            "city": loc.get("locality"), "country": loc.get("country"),
            "lat": _float(loc.get("lat")), "lon": _float(loc.get("long")),
        }
        if race.get("Sprint"):
            item["sprint"] = True
        # Done once Jolpica has results, or (fallback) 4 h after the scheduled start.
        if rnd in done_rounds or (start and now > start + timedelta(hours=4) and not done_rounds):
            item["done"] = True
        out.append(item)
    return out


def merge_with_static_schedule(live: list[dict[str, Any]], static: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Live calendar plus the static file's cancelled races (kept for display)."""
    if not live:
        return static
    merged = [dict(r) for r in live]
    live_codes = [r["n"] for r in merged]
    prev = None
    for item in static:
        code = item.get("n")
        if item.get("canc") and code not in live_codes:
            idx = live_codes.index(prev) + 1 if prev in live_codes else len(merged)
            merged.insert(idx, {k: v for k, v in item.items() if k not in ("done", "next")})
            live_codes.insert(idx, code)
        if code in live_codes:
            prev = code
    nxt = next((r for r in merged if not r.get("done") and not r.get("canc")), None)
    if nxt:
        nxt["next"] = True
    return merged


def round_for_code(code: str, season: dict[str, Any] | None = None) -> int | None:
    for r in calendar(season):
        if r["n"] == code:
            return r["round"]
    return None


def _float(v: Any) -> float | None:
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _is_dnf(status: str) -> bool:
    s = (status or "").lower()
    return not (s == "finished" or s.startswith("+") or "lap" in s)


def driver_season_stats(season: dict[str, Any] | None = None) -> dict[str, dict[str, Any]]:
    """Per-driver 2026 numbers keyed by Jolpica driverId (full season, all pages)."""
    season = season or load_season()
    stats: dict[str, dict[str, Any]] = {}

    def row(d: dict[str, Any]) -> dict[str, Any]:
        did = d.get("driverId")
        if did not in stats:
            stats[did] = {"driverId": did, "fullName": driver_full_name(d), "familyName": d.get("familyName"),
                          "code": d.get("code"), "number": d.get("permanentNumber"),
                          "nationality": d.get("nationality"), "dateOfBirth": d.get("dateOfBirth"),
                          "wins": 0, "pod": 0, "poles": 0, "dnf": 0, "starts": 0, "fastestLaps": 0,
                          "sprintWins": 0, "pts": 0, "pos": None, "team": None, "teams": []}
        return stats[did]

    for race in season.get("results") or []:
        for r in race.get("Results") or []:
            s = row(r.get("Driver") or {})
            team = (r.get("Constructor") or {}).get("name")
            pos = int(r.get("position") or 0)
            s["starts"] += 1
            s["wins"] += pos == 1
            s["pod"] += 1 <= pos <= 3
            s["dnf"] += _is_dnf(str(r.get("status") or ""))
            s["fastestLaps"] += str((r.get("FastestLap") or {}).get("rank")) == "1"
            s["team"] = team
            if team and team not in s["teams"]:
                s["teams"].append(team)
    for race in season.get("sprints") or []:
        for r in race.get("SprintResults") or []:
            s = row(r.get("Driver") or {})
            s["sprintWins"] += int(r.get("position") or 0) == 1
    for race in season.get("qualifying") or []:
        res = race.get("QualifyingResults") or []
        for r in res:
            row(r.get("Driver") or {})
        if res and str(res[0].get("position")) == "1":
            row(res[0].get("Driver") or {})["poles"] += 1
    for st in season.get("driverStandings") or []:
        s = row(st.get("Driver") or {})
        s["pts"] = int(float(st.get("points") or 0))
        s["pos"] = int(st.get("position") or 0) or None
        cons = st.get("Constructors") or []
        if cons and not s["team"]:
            s["team"] = cons[-1].get("name")
    return stats


def current_lineup(season: dict[str, Any] | None = None) -> dict[str, Any]:
    """Who is on the grid right now: each team's drivers at the latest weekend.

    Uses the newest round that has any entries (qualifying, sprint or race),
    so a mid-season swap or a reserve standing in shows up as soon as they
    take part in a session that counts, and a regular who comes back replaces
    the stand-in at the next one."""
    season = season or load_season()
    by_round: dict[int, dict[str, dict[str, Any]]] = {}
    for key, rows_key in (("results", "Results"), ("sprints", "SprintResults"), ("qualifying", "QualifyingResults")):
        for race in season.get(key) or []:
            rnd = int(race.get("round") or 0)
            for r in race.get(rows_key) or []:
                d = r.get("Driver") or {}
                did = d.get("driverId")
                if not did:
                    continue
                by_round.setdefault(rnd, {})[did] = {
                    "driverId": did, "fullName": driver_full_name(d), "familyName": d.get("familyName"),
                    "label": f"{driver_full_name(d)} (#{d.get('permanentNumber', '?')})",
                    "team": canonical_team((r.get("Constructor") or {}).get("name")), "round": rnd}
    if not by_round:
        return {"round": None, "active": [], "byTeam": {}, "drivers": {}}
    latest = max(by_round)
    by_team: dict[str, list[str]] = {}
    for e in by_round[latest].values():
        by_team.setdefault(e["team"], []).append(e["driverId"])
    # A team missing from the newest round keeps its line-up from its own latest round.
    for rnd in sorted(by_round, reverse=True):
        for e in by_round[rnd].values():
            if e["team"] not in by_team:
                by_team.setdefault(e["team"], [])
        for team in [t for t, v in by_team.items() if not v]:
            by_team[team] = [e["driverId"] for e in by_round[rnd].values() if e["team"] == team]
    active = sorted({d for v in by_team.values() for d in v})
    last_seen: dict[str, dict[str, Any]] = {}
    for rnd in sorted(by_round):
        for did, e in by_round[rnd].items():
            last_seen[did] = e
    return {"round": latest, "active": active, "byTeam": by_team, "drivers": last_seen}


def active_name_keys(lineup: dict[str, Any]) -> tuple[set[str], set[str], dict[str, int]]:
    """Folded full names, family names and family-name counts of the current grid
    (for matching driver names coming from other sources)."""
    from .utils import display_driver_name
    full, fam, count = set(), set(), {}
    for did in lineup.get("active") or []:
        e = (lineup.get("drivers") or {}).get(did) or {}
        for n in (e.get("fullName"), display_driver_name(e.get("fullName"))):
            if n:
                full.add(fold(n))
        f = fold(e.get("familyName"))
        if f:
            fam.add(f)
            count[f] = count.get(f, 0) + 1
    return full, fam, count


def is_on_current_grid(name: Any, keys: tuple[set[str], set[str], dict[str, int]]) -> bool:
    from .utils import display_driver_name
    full, fam, count = keys
    if not full:
        return True  # no line-up known: treat everyone as racing
    n = fold(name)
    if n in full or fold(display_driver_name(name)) in full:
        return True
    last = n.split(" ")[-1] if n else ""
    return bool(last) and last in fam and count.get(last) == 1


def team_season_stats(season: dict[str, Any] | None = None) -> dict[str, dict[str, Any]]:
    """Per-constructor 2026 numbers keyed by Jolpica constructor name."""
    season = season or load_season()
    stats: dict[str, dict[str, Any]] = {}

    def row(name: str) -> dict[str, Any]:
        return stats.setdefault(name, {"name": name, "wins": 0, "pod": 0, "poles": 0, "pts": 0, "pos": None,
                                       "drivers": [], "races": set()})

    for race in season.get("results") or []:
        for r in race.get("Results") or []:
            name = (r.get("Constructor") or {}).get("name")
            if not name:
                continue
            s = row(name)
            pos = int(r.get("position") or 0)
            s["wins"] += pos == 1
            s["pod"] += 1 <= pos <= 3
            s["races"].add(int(race.get("round") or 0))
            dn = f"{driver_full_name(r.get('Driver') or {})} (#{(r.get('Driver') or {}).get('permanentNumber', '?')})"
            if dn not in s["drivers"]:
                s["drivers"].append(dn)
    for race in season.get("qualifying") or []:
        res = race.get("QualifyingResults") or []
        if res and str(res[0].get("position")) == "1":
            name = (res[0].get("Constructor") or {}).get("name")
            if name:
                row(name)["poles"] += 1
    for st in season.get("constructorStandings") or []:
        name = (st.get("Constructor") or {}).get("name")
        if name:
            s = row(name)
            s["pts"] = int(float(st.get("points") or 0))
            s["pos"] = int(st.get("position") or 0) or None
    for s in stats.values():
        s["races"] = len(s["races"])
    return stats


def _fastest_lap(race: dict[str, Any]) -> dict[str, Any] | None:
    for r in race.get("Results") or []:
        fl = r.get("FastestLap") or {}
        if str(fl.get("rank")) == "1" and (fl.get("Time") or {}).get("time"):
            return {"time": fl["Time"]["time"], "driver": driver_full_name(r.get("Driver") or {}),
                    "team": canonical_team((r.get("Constructor") or {}).get("name")),
                    "year": int(race.get("season") or CURRENT_F1_YEAR)}
    return None


def track_results(season: dict[str, Any] | None = None, circuit_id_map: dict[str, str] | None = None) -> dict[str, dict[str, Any]]:
    """Winner, team and pole-sitter for each completed round, keyed by track code."""
    season = season or load_season()
    poles = {}
    for race in season.get("qualifying") or []:
        res = race.get("QualifyingResults") or []
        if res:
            poles[int(race.get("round") or 0)] = short_name(res[0].get("Driver") or {})
    out = {}
    for race in season.get("results") or []:
        res = race.get("Results") or []
        if not res:
            continue
        win = res[0]
        code = track_code_for_race(race, circuit_id_map)
        out[code] = {
            "year": int(race.get("season") or season.get("year") or CURRENT_F1_YEAR),
            "driver": short_name(win.get("Driver") or {}),
            "team": (win.get("Constructor") or {}).get("name"),
            "pole": poles.get(int(race.get("round") or 0), "—"),
            "laps": int(win.get("laps") or 0) or None,
            "round": int(race.get("round") or 0),
            "fastestLap": _fastest_lap(race),
        }
    return out


def season_signature(season: dict[str, Any] | None = None) -> str:
    """Short fingerprint of what the page shows: calendar, finished rounds, driver→team.

    Changes whenever a race finishes, a round is added/moved, or a driver
    switches team, so an open page knows to reload.
    """
    import hashlib
    season = season or load_season()
    cal = [(r["n"], r.get("raceStart"), bool(r.get("done"))) for r in calendar(season)]
    teams = sorted((k, v.get("team")) for k, v in driver_season_stats(season).items())
    grid = sorted((team, sorted(ids)) for team, ids in current_lineup(season)["byTeam"].items())
    blob = json.dumps([cal, teams, grid], sort_keys=True, default=str)
    return hashlib.sha1(blob.encode()).hexdigest()[:12]


# ── Bootstrap enrichment ──────────────────────────────────────────────────────

_TEAM_ALIASES = {
    "rb f1 team": "Racing Bulls", "racing bulls": "Racing Bulls", "visa cash app rb": "Racing Bulls",
    "alpine f1 team": "Alpine", "haas f1 team": "Haas", "cadillac f1 team": "Cadillac",
    "red bull": "Red Bull", "red bull racing": "Red Bull", "sauber": "Audi", "kick sauber": "Audi",
}


def canonical_team(name: Any) -> str:
    n = fold(name)
    if n in _TEAM_ALIASES:
        return _TEAM_ALIASES[n]
    for k, v in _TEAM_ALIASES.items():
        if k in n:
            return v
    return str(name or "")


def _find_driver_key(db: dict[str, Any], s: dict[str, Any]) -> str | None:
    full = fold(s.get("fullName"))
    fam = fold(s.get("familyName"))
    for k in db:
        if fold(k) == full:
            return k
    matches = [k for k in db if fold(k).split()[-1] == fam]
    return matches[0] if len(matches) == 1 else None


def _season_row(seasons: list[dict[str, Any]], year: int) -> dict[str, Any]:
    for r in seasons:
        if r.get("year") == year:
            return r
    row = {"year": year}
    descending = len(seasons) > 1 and (seasons[0].get("year") or 0) > (seasons[-1].get("year") or 0)
    if descending:
        seasons.insert(0, row)
    else:
        seasons.append(row)
    return row


def _record_team_history(d: dict[str, Any], season_teams: list[str], year: int) -> None:
    """Keep the career "teams" list in step with mid-season moves.

    e.g. ["Racing Bulls (2025–present)"] + a move to Red Bull in 2026 →
         ["Racing Bulls (2025–2026)", "Red Bull (2026–present)"]
    """
    teams = d.setdefault("teams", [])
    current = season_teams[-1]
    if teams and fold(teams[-1]).startswith(fold(current)):
        return
    if teams and "present" in teams[-1]:
        teams[-1] = teams[-1].replace("present", str(year))
    teams.append(f"{current} ({year}–present)")


def _season_note(s: dict[str, Any], champion: bool = False) -> str:
    parts = []
    if champion:
        parts.append("🏆 Champion (title clinched)")
    if s.get("pos"):
        parts.append(f"{_ordinal(s['pos'])} in the standings")
    for n, one, many in ((s.get("wins"), "win", "wins"), (s.get("pod"), "podium", "podiums"),
                         (s.get("poles"), "pole", "poles"), (s.get("sprintWins"), "sprint win", "sprint wins")):
        if n:
            parts.append(f"{n} {one if n == 1 else many}")
    if s.get("dnf"):
        parts.append(f"{s['dnf']} DNF{'s' if s['dnf'] > 1 else ''}")
    return " · ".join(parts) or f"{s.get('starts', 0)} starts"


def _clinched_leader(dstats: dict[str, dict[str, Any]], cal: list[dict[str, Any]]) -> str | None:
    """Driver id of a leader who can no longer be caught, else None."""
    ranked = sorted((s for s in dstats.values() if s.get("pos")), key=lambda s: s["pos"])
    if len(ranked) < 2:
        return None
    remaining = sum(25 + (8 if r.get("sprint") else 0) for r in cal if not r.get("done") and not r.get("canc"))
    if not cal:
        return None
    return ranked[0]["driverId"] if ranked[0]["pts"] > ranked[1]["pts"] + remaining else None


def _clinched_team(tstats: dict[str, dict[str, Any]], cal: list[dict[str, Any]]) -> str | None:
    """Canonical name of a constructors' leader who can no longer be caught."""
    ranked = sorted((s for s in tstats.values() if s.get("pos")), key=lambda s: s["pos"])
    if len(ranked) < 2 or not cal:
        return None
    # Two cars per team: 25+18 per race, 8+7 per sprint.
    remaining = sum(43 + (15 if r.get("sprint") else 0) for r in cal if not r.get("done") and not r.get("canc"))
    return canonical_team(ranked[0]["name"]) if ranked[0]["pts"] > ranked[1]["pts"] + remaining else None


def _ordinal(n: int | None) -> str:
    if not n:
        return "—"
    suffix = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def _age(born: str | None) -> int | None:
    dt = parse_iso_datetime(f"{born}T00:00:00Z") if born else None
    if not dt:
        return None
    today = datetime.now(timezone.utc).date()
    b = dt.date()
    return today.year - b.year - ((today.month, today.day) < (b.month, b.day))


def _live_team_colours() -> dict[str, str]:
    try:
        from .config import OPENF1
        from .schedule import fetch_season_sessions
        rows, source = fetch_season_sessions()
        if not source.startswith("openf1"):
            return {}
        now = datetime.now(timezone.utc)
        ended = [r for r in rows if (parse_iso_datetime(r.get("date_end")) or now) < now and str(r.get("session_key", "")).isdigit()]
        if not ended:
            return {}
        sk = ended[-1]["session_key"]
        drivers = safe_http_json(f"{OPENF1}/drivers?session_key={sk}", timeout=6.0, ttl=3600.0) or []
        out = {}
        for d in drivers if isinstance(drivers, list) else []:
            colour = str(d.get("team_colour") or "").strip().lstrip("#")
            if d.get("team_name") and len(colour) == 6:
                out[canonical_team(d["team_name"])] = f"#{colour.lower()}"
        return out
    except Exception:
        logger.debug("Live team colours unavailable", exc_info=True)
        return {}


def _apply_penalties(boot: dict[str, Any]) -> None:
    try:
        from .penalties import apply_to_drivers
        apply_to_drivers(boot.get("DRIVER_DB") or {})
    except Exception:
        logger.warning("Penalty points could not be updated", exc_info=True)


def enrich_bootstrap(boot: dict[str, Any]) -> dict[str, Any]:
    """Return a copy of the bootstrap with the live season merged in.

    Career totals in DRIVER_DB / TEAM_DB are stored as "before this season +
    this season's row", so updating the season row from live data and
    re-adding it to the pre-season base keeps both correct (and stays
    compatible with the front-end patcher, which uses the same formula).
    """
    boot = copy.deepcopy(boot)
    season = load_season()
    if not season.get("schedule") and not season.get("results"):
        _apply_penalties(boot)
        boot["SEASON_YEAR"] = CURRENT_F1_YEAR
        boot["SEASON_SOURCE"] = "static"
        return boot
    year = int(season.get("year") or CURRENT_F1_YEAR)
    cid_map = boot.get("CIRCUIT_ID_MAP") or {}

    # Calendar
    live_cal = calendar(season, cid_map)
    if live_cal:
        boot["RACE_SCHEDULE"] = merge_with_static_schedule(live_cal, boot.get("RACE_SCHEDULE") or [])
        coords = boot.setdefault("TRACK_COORDS", {})
        for r in live_cal:
            if r["n"] not in coords and r.get("lat") is not None:
                coords[r["n"]] = {"lat": r["lat"], "lon": r["lon"]}
            if r.get("circuitId") and r["circuitId"] not in cid_map:
                cid_map[r["circuitId"]] = r["n"]
        boot["CIRCUIT_ID_MAP"] = cid_map

    # Standings used as the page's initial (fallback) tables
    dstats = driver_season_stats(season)
    tstats = team_season_stats(season)
    if season.get("driverStandings"):
        boot["FB_DRIVERS"] = [{"pos": s["pos"], "name": s["fullName"], "team": canonical_team(s["team"]), "pts": s["pts"]}
                              for s in sorted(dstats.values(), key=lambda x: (x["pos"] or 99)) if s["pos"]]
    if season.get("constructorStandings"):
        boot["FB_CONSTRUCTORS"] = [{"pos": s["pos"], "name": canonical_team(s["name"]), "pts": s["pts"]}
                                   for s in sorted(tstats.values(), key=lambda x: (x["pos"] or 99)) if s["pos"]]

    # Drivers
    db = boot.setdefault("DRIVER_DB", {})
    team_map = boot.setdefault("DRIVER_TEAM_MAP", {})
    for s in dstats.values():
        key = _find_driver_key(db, s)
        team = canonical_team(s["team"])
        if key is None:
            key = s["fullName"]
            db[key] = {
                "number": int(s["number"]) if str(s.get("number") or "").isdigit() else None,
                "flag": NATIONALITY_FLAGS.get(s.get("nationality") or "", "🏁"),
                "nat": s.get("nationality") or "", "born": s.get("dateOfBirth"), "hometown": "",
                "championships": 0, "starts": 0, "wins": 0, "podiums": 0, "poles": 0, "fastestLaps": 0,
                "points": 0, "dnfs": 0, "penaltyPts": 0, "dnfBreakdown": {}, "penaltyDetail": {},
                "bio": f"{s['fullName']} drove for {team} in {year}.",
                "teams": [f"{team} ({year})"], "seasons": [], "_addedFromLiveData": True,
            }
        d = db[key]
        seasons = d.setdefault("seasons", [])
        r = _season_row(seasons, year)
        base = {
            "wins": (d.get("wins") or 0) - (r.get("wins") or 0),
            "podiums": (d.get("podiums") or 0) - (r.get("pod") or 0),
            "poles": (d.get("poles") or 0) - (r.get("poles") or 0),
            "points": (d.get("points") or 0) - (r.get("pts") or 0),
            "starts": (d.get("starts") or 0) - (r.get("starts") or 0),
            "dnfs": (d.get("dnfs") or 0) - (r.get("dnf") or 0),
            "fastestLaps": (d.get("fastestLaps") or 0) - (r.get("fl") or 0),
        }
        season_teams = [canonical_team(x) for x in s.get("teams") or []] or [team]
        season_teams = list(dict.fromkeys(season_teams))
        _record_team_history(d, season_teams, year)
        r.update({"team": " / ".join(season_teams), "pos": _ordinal(s["pos"]), "pts": s["pts"], "wins": s["wins"], "pod": s["pod"],
                  "poles": s["poles"], "dnf": s["dnf"], "starts": s["starts"], "fl": s["fastestLaps"]})
        r.setdefault("pen", 0)
        r.setdefault("note", "")
        d.update({
            "wins": base["wins"] + s["wins"], "podiums": base["podiums"] + s["pod"],
            "poles": base["poles"] + s["poles"], "points": base["points"] + s["pts"],
            "starts": base["starts"] + s["starts"], "dnfs": base["dnfs"] + s["dnf"],
            "fastestLaps": base["fastestLaps"] + s["fastestLaps"],
            "team2026": team, "season2026": {k: s[k] for k in ("pos", "pts", "wins", "pod", "poles", "dnf", "starts", "sprintWins")},
            "driverId": s["driverId"],
        })
        if str(s.get("number") or "").isdigit():
            d["number"] = int(s["number"])
        age = _age(d.get("born"))
        if age is not None:
            d["age"] = age
        if s.get("familyName"):
            team_map[fold(s["familyName"]).replace(" ", "_")] = team
        team_map[s["driverId"]] = team

    # Who is on the grid now (handles mid-season swaps and reserves standing in).
    lineup = current_lineup(season)
    active_ids = set(lineup["active"])
    boot["CURRENT_LINEUP"] = {"round": lineup["round"], "byTeam": {
        team: [lineup["drivers"][d]["label"] for d in ids] for team, ids in lineup["byTeam"].items()}}
    for d in db.values():
        did = d.get("driverId")
        if did not in dstats and did not in lineup["drivers"]:
            continue  # not part of this season
        seen = lineup["drivers"].get(did) or {}
        if not active_ids or did in active_ids:
            d["active"] = True
            d["seatStatus"] = "Race seat"
        else:
            d["active"] = False
            d["seatStatus"] = (f"Not on the current grid · last raced round {seen.get('round')} for {seen.get('team')}"
                               if seen else "Not on the current grid")
    if boot.get("FB_DRIVERS"):
        keys = active_name_keys(lineup)
        for row in boot["FB_DRIVERS"]:
            row["active"] = is_on_current_grid(row["name"], keys)

    # Team colours as published by OpenF1 for the latest session (new teams,
    # livery changes). Missing on failure; the front-end keeps its defaults.
    colours = _live_team_colours()
    if colours:
        boot["TEAM_COLORS_LIVE"] = colours

    # Official career totals (background job, career_stats.py) replace the
    # hand-entered ones; the live season row note is generated from results.
    try:
        from .career_stats import apply_to_driver, load_cache
        careers = (load_cache(year).get("drivers") or {})
    except Exception:
        careers = {}
    clinched_by = _clinched_leader(dstats, live_cal)
    for key, d in db.items():
        did = d.get("driverId")
        s = dstats.get(did) if did else None
        if not s:
            continue
        if did in careers:
            apply_to_driver(d, careers[did], year, season_now=s)
        row = _season_row(d.setdefault("seasons", []), year)
        row["note"] = _season_note(s, champion=(did == clinched_by))
        row["live"] = True
        # A title counts as soon as it can no longer be lost, not only after the
        # final race. Career sources only count finished seasons, so add it once.
        if did == clinched_by and d.get("_titleCountedFor") != year:
            d["championships"] = int(d.get("championships") or 0) + 1
            d["_titleCountedFor"] = year
            d["championYears"] = sorted(set((d.get("championYears") or []) + [year]))

    # Teams
    team_champion = _clinched_team(tstats, live_cal)
    tdb = boot.setdefault("TEAM_DB", {})
    for s in tstats.values():
        key = canonical_team(s["name"])
        t = tdb.get(key)
        if t is None:
            t = tdb[key] = {
                "fullName": s["name"], "base": "", "founded": year, "f1entry": year, "championships": 0,
                "color": (boot.get("TEAM_COLORS_LIVE") or {}).get(key, "#5a6278"),
                "engine2026": "", "chassis2026": "", "principal": "", "techDirector": "",
                "totalRaces": 0, "totalWins": 0, "totalPodiums": 0, "totalPoles": 0, "totalPoints": 0,
                "totalFastestLaps": 0, "bio": f"{s['name']} competed in the {year} season.",
                "drivers2026": [], "notable": [], "seasons": [], "_addedFromLiveData": True,
            }
        seasons = t.setdefault("seasons", [])
        r = _season_row(seasons, year)
        base = {
            "totalWins": (t.get("totalWins") or 0) - (r.get("wins") or 0),
            "totalPodiums": (t.get("totalPodiums") or 0) - (r.get("pod") or 0),
            "totalPoles": (t.get("totalPoles") or 0) - (r.get("poles") or 0),
            "totalPoints": (t.get("totalPoints") or 0) - (r.get("pts") or 0),
            "totalRaces": (t.get("totalRaces") or 0) - (r.get("races") or 0),
        }
        r.update({"pos": s["pos"], "pts": s["pts"], "wins": s["wins"], "pod": s["pod"], "poles": s["poles"], "races": s["races"]})
        r.setdefault("note", "")
        t.update({
            "totalWins": base["totalWins"] + s["wins"], "totalPodiums": base["totalPodiums"] + s["pod"],
            "totalPoles": base["totalPoles"] + s["poles"], "totalPoints": base["totalPoints"] + s["pts"],
            "totalRaces": base["totalRaces"] + s["races"],
            "season2026": {k: s[k] for k in ("pos", "pts", "wins", "pod", "poles", "races")},
        })
        if s["drivers"]:
            current = boot.get("CURRENT_LINEUP", {}).get("byTeam", {}).get(key)
            t["drivers2026"] = current or s["drivers"]          # current line-up
            t["otherDrivers"] = [x for x in s["drivers"] if current and x not in current]  # stand-ins / replaced
        if key == team_champion and t.get("_titleCountedFor") != year:
            t["championships"] = int(t.get("championships") or 0) + 1
            t["_titleCountedFor"] = year
            r["note"] = "🏆 Constructors' champion (title clinched)"

    # Tracks
    tracks = boot.setdefault("TRACK_DB", {})
    for r in live_cal:
        code = r["n"]
        if code not in tracks:
            tracks[code] = {
                "name": r.get("circuitName") or code, "city": r.get("city") or "", "country": r.get("country") or "",
                "flag": COUNTRY_FLAGS.get(r.get("country") or "", "🏁"),
                "length": None, "laps": None, "raceDistance": None, "corners": None, "smZones": None,
                "lapRecord": {"time": "—", "driver": "—", "team": "—", "year": "—"},
                "firstGP": None, "char": [], "slow": 0, "med": 0, "fast": 0, "topSpeed": None, "avgSpeed": None,
                "elevation": 0, "bio": f"{r.get('f')} — round {r.get('round')} of the {year} season.",
                "tyreWear": "—", "keyCorner": "—", "weather": "—", "notable": [], "recentWinners": [], "p": "",
                "_addedFromLiveData": True,
            }
        tracks[code]["round"] = r.get("round")
        tracks[code]["raceStart"] = r.get("raceStart")
    for code, w in track_results(season, cid_map).items():
        t = tracks.get(code)
        if t is None:
            continue
        winners = [x for x in (t.get("recentWinners") or []) if x.get("year") != w["year"]]
        winners.insert(0, {"year": w["year"], "driver": w["driver"], "team": canonical_team(w["team"]), "pole": w["pole"]})
        t["recentWinners"] = winners[:5]
        if not t.get("laps") and w.get("laps"):
            t["laps"] = w["laps"]
        lr = t.get("lapRecord") or {}
        if (not lr.get("time") or lr.get("time") == "—") and w.get("fastestLap"):
            t["lapRecord"] = {**w["fastestLap"], "note": "fastest lap of the race (not the official lap record)"}

    _apply_penalties(boot)
    boot["SEASON_YEAR"] = year
    boot["SEASON_SIGNATURE"] = season_signature(season)
    boot["SEASON_SOURCE"] = season.get("source")
    boot["SEASON_FETCHED_AT"] = season.get("fetchedAt")
    return boot
