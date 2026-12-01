"""Career totals from the official record, kept current between refreshes."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from f1_app import career_stats  # noqa: E402

TOTALS = {"results": 48, "results/1": 10, "results/2": 6, "results/3": 4, "qualifying/1": 9, "fastest/1/results": 7}
STATUS = [{"status": "Finished", "count": "38"}, {"status": "+1 Lap", "count": "4"},
          {"status": "Collision", "count": "2"}, {"status": "Engine", "count": "1"},
          {"status": "Retired", "count": "1"}, {"status": "Did not start", "count": "2"}]
STANDINGS = [
    {"season": "2025", "DriverStandings": [{"position": "7", "points": "150", "wins": "0", "Constructors": [{"name": "Mercedes"}]}]},
    {"season": "2026", "DriverStandings": [{"position": "1", "points": "427", "wins": "10", "Constructors": [{"name": "Mercedes"}]}]},
]


def fake(url, timeout=8.0, use_cache=True, ttl=None):
    path = urlparse(url).path.split("/drivers/antonelli/")[-1].removesuffix(".json")
    if path in TOTALS:
        return {"MRData": {"total": str(TOTALS[path])}}
    if path == "status":
        return {"MRData": {"StatusTable": {"Status": STATUS}}}
    if path == "driverStandings":
        return {"MRData": {"StandingsTable": {"StandingsLists": STANDINGS}}}
    return None


class TestCareerStats(unittest.TestCase):
    def test_driver_career(self):
        with mock.patch.object(career_stats, "safe_http_json", fake):
            c = career_stats.driver_career("antonelli")
        self.assertEqual(c["starts"], 46)          # 48 entries − 2 did-not-start
        self.assertEqual(c["wins"], 10)
        self.assertEqual(c["podiums"], 20)
        self.assertEqual(c["poles"], 9)
        self.assertEqual(c["fastestLaps"], 7)
        self.assertEqual(c["dnfs"], 4)             # finishes, lapped and DNS excluded
        self.assertEqual(c["dnfBreakdown"], {"Collision": 2, "Mechanical": 1, "Retired (cause not recorded)": 1})
        self.assertEqual(c["points"], 577)
        self.assertEqual(c["championships"], 0)    # 2026 is not over yet

    def test_failed_requests_keep_previous_values(self):
        with mock.patch.object(career_stats, "safe_http_json", lambda *a, **k: None):
            c = career_stats.driver_career("antonelli", previous={"wins": 3, "points": 100})
        self.assertEqual((c["wins"], c["points"]), (3, 100))

    def test_apply_adds_results_published_since_snapshot(self):
        d = {"wins": 1, "points": 197, "dnfBreakdown": {"Collision": 3}, "seasons": [
            {"year": 2026, "wins": 1}, {"year": 2025, "pts": 150, "note": "debut"}]}
        career = {"wins": 10, "points": 577, "starts": 46, "podiums": 20, "poles": 9, "fastestLaps": 7,
                  "dnfs": 4, "championships": 0, "dnfBreakdown": {"Collision": 2},
                  "seasons": [{"year": 2024, "pos": 1, "pts": 300, "wins": 9, "teams": ["Prema"]},
                              {"year": 2025, "pos": 7, "pts": 150, "wins": 0, "teams": ["Mercedes"]}],
                  "seasonAtBuild": {"wins": 10, "pts": 427, "pod": 17, "poles": 8, "starts": 22, "dnf": 1, "fastestLaps": 7}}
        # One more race published after the snapshot: a win.
        now = {"wins": 11, "pts": 452, "pod": 18, "poles": 8, "starts": 23, "dnf": 1, "fastestLaps": 7}
        career_stats.apply_to_driver(d, career, 2026, season_now=now)
        self.assertEqual(d["wins"], 11)
        self.assertEqual(d["points"], 602)
        self.assertEqual(d["starts"], 47)
        self.assertEqual(d["dnfBreakdown"], {"Collision": 2})
        years = [r["year"] for r in d["seasons"]]
        self.assertIn(2024, years)                 # missing seasons added
        r2025 = [r for r in d["seasons"] if r["year"] == 2025][0]
        self.assertEqual(r2025["note"], "debut")   # hand-written notes kept
        self.assertEqual(r2025["pos"], "7th")


class TestAutoRefresh(unittest.TestCase):
    def test_refreshes_career_only_when_results_change(self):
        from f1_app import auto_refresh, season_data
        season = {"year": 2026, "schedule": [{}], "results": [{"round": "22", "Results": [{}] * 22}],
                  "sprints": [], "qualifying": [], "driverStandings": [], "constructorStandings": []}
        calls = []
        with mock.patch.object(season_data, "load_season", lambda force=False: season), \
             mock.patch.object(season_data, "driver_season_stats", lambda s: {"antonelli": {
                 "wins": 10, "pod": 17, "poles": 8, "pts": 427, "starts": 22, "dnf": 1, "fastestLaps": 7}}), \
             mock.patch.object(career_stats, "refresh", lambda ids, built_for, year=None, season_snapshot=None: calls.append(built_for)), \
             mock.patch("f1_app.bio_updates.run_bio_update", lambda force=False: {"ok": True, "skipped": True}):
            store = {"builtFor": None, "updatedAt": None, "format": career_stats.FORMAT}
            with mock.patch.object(career_stats, "load_cache", lambda year=None: store):
                auto_refresh.run_once()
                self.assertEqual(len(calls), 1)
                import time
                store.update({"builtFor": calls[0], "updatedAt": time.time()})
                auto_refresh.run_once()
                self.assertEqual(len(calls), 1)    # nothing new published → no refresh
                season["results"].append({"round": "23", "Results": [{}] * 22})
                auto_refresh.run_once()
                self.assertEqual(len(calls), 2)    # new race → refresh


if __name__ == "__main__":
    unittest.main()


class TestConsistency(unittest.TestCase):
    def test_career_poles_match_season_row(self):
        def fake2(url, timeout=8.0, use_cache=True, ttl=None):
            if "/2026/drivers/antonelli/qualifying/1" in url:
                return {"MRData": {"total": "11"}}   # this year, incl. sprint poles
            if url.endswith("/drivers/antonelli/qualifying/1.json?limit=1"):
                return {"MRData": {"total": "12"}}   # all time: 1 before this year
            return fake(url)
        with mock.patch.object(career_stats, "safe_http_json", fake2), \
             mock.patch.object(career_stats.time, "sleep", lambda s: None):
            c = career_stats.driver_career("antonelli", year=2026, season_now={"poles": 8})
        # 12 all-time − 11 this year (incl. sprints) + 8 Grand Prix poles this year
        self.assertEqual(c["poles"], 9)


class TestDisplayNames(unittest.TestCase):
    def test_one_name_per_driver(self):
        from f1_app.utils import display_driver_name as d
        self.assertEqual(d("Andrea Kimi Antonelli"), "Kimi Antonelli")
        self.assertEqual(d("Kimi ANTONELLI"), "Kimi Antonelli")
        self.assertEqual(d("Nico HULKENBERG"), "Nico Hülkenberg")
        self.assertEqual(d("Ryo HIRAKAWA"), "Ryo Hirakawa")
        self.assertEqual(d("Verstappen, Max"), "Max Verstappen")
