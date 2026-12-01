"""Live-season loader: pagination, Malaysia round, bootstrap enrichment."""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import parse_qs, urlparse

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from f1_app import season_data  # noqa: E402

CAL = [  # (round, raceName, circuitId, locality, country, sprint)
    (1, "Australian Grand Prix", "albert_park", "Melbourne", "Australia", False),
    (15, "Azerbaijan Grand Prix", "baku", "Baku", "Azerbaijan", False),
    (16, "Bahrain Grand Prix in Malaysia", "sepang", "Kuala Lumpur", "Malaysia", False),
    (17, "Singapore Grand Prix", "marina_bay", "Marina Bay", "Singapore", True),
    (22, "Qatar Grand Prix", "losail", "Lusail", "Qatar", False),
    (23, "Abu Dhabi Grand Prix", "yas_marina", "Abu Dhabi", "UAE", False),
]
DRIVERS = [
    ("antonelli", "Andrea Kimi", "Antonelli", "12", "ANT", "Italian", "2006-08-25", "Mercedes"),
    ("russell", "George", "Russell", "63", "RUS", "British", "1998-02-15", "Mercedes"),
    ("max_verstappen", "Max", "Verstappen", "3", "VER", "Dutch", "1997-09-30", "Red Bull"),
    ("ryo_hirakawa", "Ryo", "Hirakawa", "50", "HIR", "Japanese", "1994-03-07", "Haas F1 Team"),
    ("lawson", "Liam", "Lawson", "30", "LAW", "New Zealander", "2002-02-11", "RB F1 Team"),
    ("newbie", "Nova", "Newbie", "99", "NEW", "Swiss", "2007-01-01", "Andretti Global"),
]


def _race(rnd, name, cid, loc, country, sprint):
    r = {"season": "2026", "round": str(rnd), "raceName": name, "date": "2026-01-01", "time": "13:00:00Z",
         "Circuit": {"circuitId": cid, "circuitName": f"{loc} Circuit",
                     "Location": {"locality": loc, "country": country, "lat": "3.1", "long": "101.7"}}}
    if sprint:
        r["Sprint"] = {"date": "2025-12-31", "time": "10:00:00Z"}
    return r


def _driver(d):
    return {"driverId": d[0], "givenName": d[1], "familyName": d[2], "permanentNumber": d[3],
            "code": d[4], "nationality": d[5], "dateOfBirth": d[6]}


def build_results(done_rounds):
    """Antonelli wins every race; Hirakawa only starts round 22."""
    rows = []
    for c in CAL:
        if c[0] not in done_rounds:
            continue
        order = [DRIVERS[0], DRIVERS[2], DRIVERS[1], DRIVERS[4]] + ([DRIVERS[3], DRIVERS[5]] if c[0] == 22 else [])
        for i, d in enumerate(order):
            team = d[7]
            if d[0] == "lawson" and c[0] >= 16:
                team = "Red Bull"  # mid-season move
            row = {"position": str(i + 1), "laps": "57", "status": "Finished",
                   "Driver": _driver(d), "Constructor": {"name": team}}
            if i == 1:
                row["FastestLap"] = {"rank": "1", "lap": "40", "Time": {"time": "1:31.234"}}
            rows.append((c, row))
    return rows


class FakeJolpica:
    """Serves Jolpica-shaped pages with a hard 3-row page cap to exercise pagination."""
    CAP = 3

    def __init__(self, done_rounds):
        self.rows = build_results(done_rounds)
        self.done = done_rounds

    def __call__(self, url, timeout=8.0, use_cache=True, ttl=None):
        u = urlparse(url)
        q = parse_qs(u.query)
        limit = min(int(q.get("limit", ["30"])[0]), self.CAP)
        offset = int(q.get("offset", ["0"])[0])
        path = u.path.rsplit("/", 1)[-1]
        if path == "2026.json":
            return {"MRData": {"total": str(len(CAL)), "RaceTable": {"Races": [_race(*c) for c in CAL]}}}
        if path in ("results.json", "sprint.json", "qualifying.json"):
            key = {"results.json": "Results", "sprint.json": "SprintResults", "qualifying.json": "QualifyingResults"}[path]
            rows = self.rows if path != "sprint.json" else []
            page = rows[offset:offset + limit]
            races = []
            for c, r in page:
                if not races or races[-1]["round"] != str(c[0]):
                    races.append({**_race(*c), key: []})
                races[-1][key].append(r)
            return {"MRData": {"total": str(len(rows)), "limit": str(limit), "offset": str(offset), "RaceTable": {"Races": races}}}
        if path == "driverStandings.json":
            n = len(self.done)
            st = [{"position": "1", "points": str(25 * n), "Driver": _driver(DRIVERS[0]), "Constructors": [{"name": "Mercedes"}]},
                  {"position": "2", "points": str(18 * n), "Driver": _driver(DRIVERS[2]), "Constructors": [{"name": "Red Bull"}]},
                  {"position": "3", "points": str(15 * n), "Driver": _driver(DRIVERS[1]), "Constructors": [{"name": "Mercedes"}]},
                  {"position": "4", "points": "0", "Driver": _driver(DRIVERS[3]), "Constructors": [{"name": "Haas F1 Team"}]}]
            return {"MRData": {"StandingsTable": {"StandingsLists": [{"round": "22", "DriverStandings": st}]}}}
        if path == "constructorStandings.json":
            n = len(self.done)
            st = [{"position": "1", "points": str(40 * n), "Constructor": {"name": "Mercedes"}},
                  {"position": "2", "points": str(18 * n), "Constructor": {"name": "Red Bull"}},
                  {"position": "3", "points": "0", "Constructor": {"name": "Haas F1 Team"}}]
            return {"MRData": {"StandingsTable": {"StandingsLists": [{"round": "22", "ConstructorStandings": st}]}}}
        return None


class TestSeasonData(unittest.TestCase):
    def setUp(self):
        season_data._MEM.clear()
        self.fake = FakeJolpica(done_rounds={1, 15, 16, 17, 22})
        self.p1 = mock.patch.object(season_data, "safe_http_json", self.fake)
        self.p2 = mock.patch.object(season_data, "_save_disk", lambda *a: None)
        self.p3 = mock.patch.object(season_data, "_load_disk", lambda *a: None)
        for p in (self.p1, self.p2, self.p3):
            p.start()

    def tearDown(self):
        for p in (self.p1, self.p2, self.p3):
            p.stop()
        season_data._MEM.clear()

    def test_pagination_merges_split_races(self):
        races = season_data.fetch_all_races("results", "Results", 2026)
        self.assertEqual([int(r["round"]) for r in races], [1, 15, 16, 17, 22])
        self.assertEqual(len(races[-1]["Results"]), 6)  # split across pages, merged back

    def test_malaysia_not_bahrain(self):
        cal = season_data.calendar(season_data.load_season(), {"losail": "QAT", "bahrain": "BAH"})
        codes = [r["n"] for r in cal]
        self.assertIn("MAL", codes)
        self.assertNotIn("BAH", codes)
        self.assertEqual(season_data.round_for_code("QAT"), 22)
        self.assertEqual(season_data.round_for_code("MAL"), 16)

    def test_city_beats_country_alias(self):
        madrid = _race(14, "Spanish Grand Prix", "madring", "Madrid", "Spain", False)
        barcelona = _race(7, "Barcelona Grand Prix", "catalunya_x", "Montmeló", "Spain", False)
        self.assertEqual(season_data.track_code_for_race(madrid), "MAD")
        self.assertEqual(season_data.track_code_for_race(barcelona), "BCN")
        sao = _race(20, "Brazilian Grand Prix", "interlagos_x", "São Paulo", "Brazil", False)
        self.assertEqual(season_data.track_code_for_race(sao), "BRA")

    def test_done_flags_from_results(self):
        cal = {r["n"]: r for r in season_data.calendar(season_data.load_season())}
        self.assertTrue(cal["QAT"].get("done"))
        self.assertFalse(cal["ABU"].get("done"))

    def test_driver_stats_count_every_race(self):
        s = season_data.driver_season_stats()
        self.assertEqual(s["antonelli"]["wins"], 5)
        self.assertEqual(s["antonelli"]["starts"], 5)
        self.assertEqual(s["max_verstappen"]["pod"], 5)

    def test_enrich_bootstrap(self):
        static = json.loads((PROJECT_ROOT / "data" / "bootstrap_data.json").read_text())
        ant0 = static["DRIVER_DB"]["Kimi Antonelli"]
        row0 = [r for r in ant0["seasons"] if r["year"] == 2026]
        pre_wins = ant0["wins"] - (row0[0]["wins"] if row0 else 0)  # career before 2026
        boot = season_data.enrich_bootstrap(static)
        ant = boot["DRIVER_DB"]["Kimi Antonelli"]
        self.assertEqual(ant["wins"], pre_wins + 5)
        row = [r for r in ant["seasons"] if r["year"] == 2026][0]
        self.assertEqual(row["wins"], 5)
        # Running enrichment twice must not double count.
        again = season_data.enrich_bootstrap(boot)
        self.assertEqual(again["DRIVER_DB"]["Kimi Antonelli"]["wins"], pre_wins + 5)
        # New stand-in driver added.
        self.assertIn("Ryo Hirakawa", boot["DRIVER_DB"])
        self.assertEqual(boot["DRIVER_DB"]["Ryo Hirakawa"]["seasons"][0]["team"], "Haas")
        # Malaysia added to tracks + schedule; Qatar shows the 2026 winner.
        self.assertIn("MAL", boot["TRACK_DB"])
        self.assertIn("MAL", [r["n"] for r in boot["RACE_SCHEDULE"]])
        self.assertEqual(boot["TRACK_DB"]["QAT"]["recentWinners"][0]["year"], 2026)
        self.assertEqual(boot["TRACK_DB"]["QAT"]["recentWinners"][0]["driver"], "K. Antonelli")
        # Cancelled races from the static file stay visible.
        self.assertTrue(any(r.get("canc") for r in boot["RACE_SCHEDULE"]))
        # Initial standings come from live data.
        self.assertEqual(boot["FB_DRIVERS"][0]["name"], "Kimi Antonelli")  # one display name everywhere
        self.assertEqual(boot["TEAM_DB"]["Mercedes"]["season2026"]["pts"], 200)

    def test_automatic_changes(self):
        static = json.loads((PROJECT_ROOT / "data" / "bootstrap_data.json").read_text())
        with mock.patch.object(season_data, "_live_team_colours", lambda: {"Andretti Global": "#123456"}):
            boot = season_data.enrich_bootstrap(static)
        # Mid-season team move is recorded in the season row, career list and team map.
        law = boot["DRIVER_DB"]["Liam Lawson"]
        row = [r for r in law["seasons"] if r["year"] == 2026][0]
        self.assertEqual(row["team"], "Racing Bulls / Red Bull")
        self.assertEqual(law["team2026"], "Red Bull")
        self.assertTrue(law["teams"][-1].startswith("Red Bull (2026"))
        self.assertEqual(boot["DRIVER_TEAM_MAP"]["lawson"], "Red Bull")
        self.assertIn("Liam Lawson (#30)", boot["TEAM_DB"]["Red Bull"]["drivers2026"])
        # A brand-new team and driver appear, with the published colour.
        self.assertIn("Andretti Global", boot["TEAM_DB"])
        self.assertEqual(boot["TEAM_DB"]["Andretti Global"]["color"], "#123456")
        self.assertIn("Nova Newbie", boot["DRIVER_DB"])
        self.assertEqual(boot["DRIVER_DB"]["Nova Newbie"]["driverId"], "newbie")
        # A new venue gets laps and a fastest lap from the results.
        mal = boot["TRACK_DB"]["MAL"]
        self.assertEqual(mal["laps"], 57)
        self.assertEqual(mal["lapRecord"]["time"], "1:31.234")
        self.assertEqual(mal["recentWinners"][0]["driver"], "K. Antonelli")
        # Live calendar entries carry the real start time for the countdown.
        abu = [r for r in boot["RACE_SCHEDULE"] if r["n"] == "ABU"][0]
        self.assertTrue(abu["raceStart"].endswith("Z"))
        self.assertTrue(abu.get("next"))

    def test_signature_changes_when_a_race_finishes(self):
        before = season_data.season_signature()
        season_data._MEM.clear()
        with mock.patch.object(season_data, "safe_http_json", FakeJolpica(done_rounds={1, 15, 16, 17, 22, 23})):
            after = season_data.season_signature()
        self.assertNotEqual(before, after)

    def test_official_career_and_generated_note(self):
        from f1_app import career_stats
        static = json.loads((PROJECT_ROOT / "data" / "bootstrap_data.json").read_text())
        career = {"drivers": {"antonelli": {"starts": 46, "wins": 5, "podiums": 9, "poles": 2, "fastestLaps": 1,
                                            "points": 275, "dnfs": 4, "championships": 0,
                                            "dnfBreakdown": {"Collision": 2, "Mechanical": 2}, "seasons": [],
                                            "seasonAtBuild": {"wins": 5, "pts": 125, "pod": 5, "poles": 0,
                                                              "starts": 5, "dnf": 0, "fastestLaps": 0}}}}
        with mock.patch.object(career_stats, "load_cache", lambda year=None: career):
            boot = season_data.enrich_bootstrap(static)
        ant = boot["DRIVER_DB"]["Kimi Antonelli"]
        self.assertEqual(ant["wins"], 5)
        self.assertEqual(ant["dnfs"], 4)
        self.assertEqual(ant["dnfBreakdown"], {"Collision": 2, "Mechanical": 2})
        row = [r for r in ant["seasons"] if r["year"] == 2026][0]
        self.assertIn("5 wins", row["note"])
        self.assertIn("1st in the standings", row["note"])

    def test_title_counts_once_clinched(self):
        # Fixture: Antonelli 125 pts vs Verstappen 90 with one race (25 pts) left → clinched.
        static = json.loads((PROJECT_ROOT / "data" / "bootstrap_data.json").read_text())
        before = static["DRIVER_DB"]["Kimi Antonelli"].get("championships") or 0
        team_before = static["TEAM_DB"]["Mercedes"].get("championships") or 0
        boot = season_data.enrich_bootstrap(static)
        self.assertEqual(boot["DRIVER_DB"]["Kimi Antonelli"]["championships"], before + 1)
        self.assertEqual(boot["DRIVER_DB"]["Kimi Antonelli"]["championYears"], [2026])
        self.assertEqual(boot["TEAM_DB"]["Mercedes"]["championships"], team_before + 1)
        # Re-running (every page load) must not add it again.
        again = season_data.enrich_bootstrap(boot)
        self.assertEqual(again["DRIVER_DB"]["Kimi Antonelli"]["championships"], before + 1)
        self.assertEqual(again["TEAM_DB"]["Mercedes"]["championships"], team_before + 1)
        # Not clinched → no title.
        self.assertEqual(boot["DRIVER_DB"]["Max Verstappen"]["championships"],
                         static["DRIVER_DB"]["Max Verstappen"]["championships"])

    def test_offline_returns_static(self):
        with mock.patch.object(season_data, "safe_http_json", lambda *a, **k: None):
            season_data._MEM.clear()
            static = {"RACE_SCHEDULE": [{"n": "AUS"}], "DRIVER_DB": {}}
            boot = season_data.enrich_bootstrap(static)
            self.assertEqual(boot["RACE_SCHEDULE"], [{"n": "AUS"}])
            self.assertEqual(boot["SEASON_SOURCE"], "static")


class TestResultFormatting(unittest.TestCase):
    def test_openf1_rows(self):
        from f1_app.session_results import _fmt_gap, _status, _title_name
        self.assertEqual(_fmt_gap({"duration": [82.557, 82.079, 81.695], "gap_to_leader": [0, 0, 0]}), "1:21.695")
        self.assertEqual(_fmt_gap({"duration": 5259.6, "gap_to_leader": 0}), "1:27:39.600")
        self.assertEqual(_fmt_gap({"gap_to_leader": 0.639, "duration": 5260.2}), "+0.639")
        self.assertEqual(_fmt_gap({"dnf": True}), "DNF")
        self.assertEqual(_status({"dns": True}), "DNS")
        self.assertEqual(_title_name("Lando NORRIS"), "Lando Norris")


if __name__ == "__main__":
    unittest.main()


class TestSeasonYear(unittest.TestCase):
    def test_rolls_over_in_march(self):
        from datetime import datetime, timezone
        from f1_app import config
        for when, expected in ((datetime(2027, 2, 20, tzinfo=timezone.utc), 2026),
                               (datetime(2027, 3, 2, tzinfo=timezone.utc), 2027)):
            with mock.patch("datetime.datetime") as dt:
                dt.now.return_value = when
                self.assertEqual(config._default_season(), expected)
