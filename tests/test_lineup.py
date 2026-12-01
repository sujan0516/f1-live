"""Line-up changes: mid-season swaps and reserve stand-ins update everything."""
from unittest import mock

import numpy as np

from f1_app import season_data
from f1_app.season_data import current_lineup, active_name_keys, is_on_current_grid


def drv(did, given, family, num):
    return {"driverId": did, "givenName": given, "familyName": family, "permanentNumber": str(num), "code": family[:3].upper()}


A = drv("alpha", "Alan", "Alpha", 1)      # Red team all season
B = drv("bravo", "Ben", "Bravo", 2)       # Red → Blue from round 3 (swap)
C = drv("charlie", "Carl", "Charlie", 3)  # Blue → Red from round 3 (swap)
D = drv("delta", "Dan", "Delta", 4)       # Blue all season, but ill in round 2
R = drv("reserve", "Rex", "Reserve", 50)  # reserve: drives Blue in round 2 only


def res(rnd, entries):
    return {"round": str(rnd), "Results": [
        {"position": str(i + 1), "status": "Finished", "Driver": d, "Constructor": {"name": team}} for i, (d, team) in enumerate(entries)]}


def quali(rnd, entries):
    return {"round": str(rnd), "QualifyingResults": [
        {"position": str(i + 1), "Driver": d, "Constructor": {"name": team}} for i, (d, team) in enumerate(entries)]}


SEASON = {
    "results": [
        res(1, [(A, "Red"), (B, "Red"), (C, "Blue"), (D, "Blue")]),
        res(2, [(A, "Red"), (B, "Red"), (C, "Blue"), (R, "Blue")]),      # reserve stands in
        res(3, [(A, "Red"), (C, "Red"), (B, "Blue"), (D, "Blue")]),      # swap; Delta back
    ],
    "sprints": [], "qualifying": [],
}


def test_swap_and_reserve_return():
    lu = current_lineup(SEASON)
    assert lu["round"] == 3
    assert sorted(lu["byTeam"]["Red"]) == ["alpha", "charlie"]
    assert sorted(lu["byTeam"]["Blue"]) == ["bravo", "delta"]
    assert "reserve" not in lu["active"]                      # stand-in is off the grid again
    assert lu["drivers"]["reserve"]["round"] == 2


def test_newest_qualifying_beats_older_race():
    season = {**SEASON, "qualifying": [quali(4, [(A, "Red"), (C, "Red"), (B, "Blue"), (R, "Blue")])]}
    lu = current_lineup(season)
    assert lu["round"] == 4 and "reserve" in lu["active"] and "delta" not in lu["active"]


def test_name_matching_from_other_sources():
    keys = active_name_keys(current_lineup(SEASON))
    assert is_on_current_grid("Carl Charlie", keys)
    assert is_on_current_grid("Ben BRAVO", keys)               # OpenF1 style capitals
    assert not is_on_current_grid("Rex Reserve", keys)


def test_bootstrap_marks_seats_and_team_lineups():
    standings = [
        {"position": str(i + 1), "points": str(p), "Driver": d, "Constructors": [{"name": t}]}
        for i, (d, t, p) in enumerate([(A, "Red", 60), (C, "Red", 30), (B, "Blue", 28), (D, "Blue", 20), (R, "Blue", 4)])]
    season = {**SEASON, "driverStandings": standings, "constructorStandings": [
        {"position": "1", "points": "100", "Constructor": {"name": "Red"}},
        {"position": "2", "points": "52", "Constructor": {"name": "Blue"}}], "schedule": [], "source": "test"}
    season["year"] = 2026
    with mock.patch.object(season_data, "load_season", lambda *a, **k: season), \
         mock.patch.object(season_data, "_live_team_colours", lambda: {}), \
         mock.patch.object(season_data, "calendar", lambda *a, **k: []):
        b = season_data.enrich_bootstrap({"DRIVER_DB": {}, "TEAM_DB": {}, "RACE_SCHEDULE": []})
    db = b["DRIVER_DB"]
    by_id = {d.get("driverId"): d for d in db.values()}
    assert by_id["reserve"]["active"] is False and "round 2" in by_id["reserve"]["seatStatus"]
    assert by_id["bravo"]["active"] is True and by_id["bravo"]["team2026"] == "Blue"     # moved team
    red = b["TEAM_DB"]["Red"]
    assert [x.split(" (#")[0] for x in red["drivers2026"]] == ["Alan Alpha", "Carl Charlie"] or \
           sorted(x.split(" (#")[0] for x in red["drivers2026"]) == ["Alan Alpha", "Carl Charlie"]
    assert [x.split(" (#")[0] for x in red["otherDrivers"]] == ["Ben Bravo"]
    blue = b["TEAM_DB"]["Blue"]
    assert sorted(x.split(" (#")[0] for x in blue["otherDrivers"]) == ["Carl Charlie", "Rex Reserve"]
    fb = {r["name"]: r["active"] for r in b["FB_DRIVERS"]}
    assert fb["Rex Reserve"] is False and fb["Ben Bravo"] is True


def test_predictions_only_race_the_current_grid():
    from f1_app.predictions import monte_carlo
    drivers = [{"name": "Alan Alpha", "team": "Red", "pts": 60}, {"name": "Carl Charlie", "team": "Red", "pts": 30},
               {"name": "Ben Bravo", "team": "Blue", "pts": 28}, {"name": "Dan Delta", "team": "Blue", "pts": 20},
               {"name": "Rex Reserve", "team": "Blue", "pts": 4, "active": False}]
    out = monte_carlo({"drivers": drivers, "constructors": [{"name": "Red", "pts": 100}, {"name": "Blue", "pts": 52}],
                       "runs": 500, "raceSchedule": [{"n": "MIA"}, {"n": "CAN"}, {"n": "MON"}]})
    rows = {r["name"]: r for r in out["driverProbabilities"]}
    assert rows["Rex Reserve"]["projected_pts"] == 4              # keeps points, scores no more
    assert rows["Rex Reserve"]["onGrid"] is False
    assert all(rows[n]["onGrid"] for n in ("Alan Alpha", "Ben Bravo", "Carl Charlie", "Dan Delta"))
    med = out["constructorMedianPts"]                              # constructors start from their real points
    vals = med.values() if isinstance(med, dict) else med
    assert min(vals) >= 52 and max(vals) >= 100


def test_headshots_accumulate_over_the_season(tmp_path):
    from f1_app import headshots, config
    with mock.patch.object(config, "DATA_DIR", str(tmp_path)), \
         mock.patch.object(headshots, "latest_race_session_backend", lambda: ({"session_key": 1}, None)), \
         mock.patch.object(headshots, "DRIVER_HEADSHOT_OVERRIDES", {}):
        with mock.patch.object(headshots, "live_driver_team_map_for_session", lambda k: ({}, {}, {"Rex Reserve": "r.png", "Dan Delta": "d1.png"})):
            headshots.build_driver_headshots()
        with mock.patch.object(headshots, "live_driver_team_map_for_session", lambda k: ({}, {}, {"Dan Delta": "d2.png"})):
            photos = headshots.build_driver_headshots()["photos"]
    assert photos == {"Rex Reserve": "r.png", "Dan Delta": "d2.png"}   # reserve kept, newest photo wins


def test_fingerprint_changes_when_qualifying_shows_a_new_lineup():
    from f1_app.season_data import season_signature
    with mock.patch.object(season_data, "calendar", lambda *a, **k: []):
        before = season_signature(SEASON)
        after = season_signature({**SEASON, "qualifying": [quali(4, [(A, "Red"), (C, "Red"), (B, "Blue"), (R, "Blue")])]})
    assert before != after
