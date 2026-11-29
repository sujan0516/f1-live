"""Tests for the security, schedule, clinch and backtest changes."""
from __future__ import annotations

import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

import app as app_module  # noqa: E402
from f1_app import security, transcription, schedule, clinch, backtest, livef1_provider  # noqa: E402


def _client():
    app_module.app.config["TESTING"] = True
    return app_module.app.test_client()


class TestTranscriptionAllowlist(unittest.TestCase):
    def test_rejects_non_f1_hosts(self):
        for url in ("http://169.254.169.254/latest/meta-data", "https://evil.example.com/a.mp3",
                    "http://livetiming.formula1.com/x.mp3", "file:///etc/passwd",
                    "https://user:pw@livetiming.formula1.com/x.mp3"):
            self.assertFalse(transcription.is_allowed_audio_url(url), url)
            self.assertFalse(transcription.transcribe_audio_url(url)["ok"])

    def test_accepts_official_radio(self):
        self.assertTrue(transcription.is_allowed_audio_url(
            "https://livetiming.formula1.com/static/2025/team_radio/MAXVER01_1_20250309_123456.mp3"))

    def test_endpoint_never_fetches_bad_url(self):
        security.reset_for_tests()
        with mock.patch.object(transcription, "http_bytes") as fetch:
            r = _client().post("/api/transcribe-radio", json={"url": "http://127.0.0.1:8080/secret"})
            fetch.assert_not_called()
        self.assertFalse(r.get_json()["ok"])


class TestRateLimitAndAdmin(unittest.TestCase):
    def setUp(self):
        security.reset_for_tests()

    def test_transcribe_rate_limited(self):
        c = _client()
        codes = [c.post("/api/transcribe-radio", json={"url": "x"}).status_code for _ in range(8)]
        self.assertIn(429, codes)

    def test_routes_listing_requires_admin(self):
        c = _client()
        r = c.get("/api/routes", headers={"X-Forwarded-For": "8.8.8.8"})
        self.assertEqual(r.status_code, 403)

    def test_refresh_priors_cooldown(self):
        c = _client()
        hdr = {"X-Forwarded-For": "8.8.8.8"}
        first = c.post("/api/refresh-priors", headers=hdr).get_json()
        second = c.post("/api/refresh-priors", headers=hdr).get_json()
        self.assertTrue(first["ok"])
        self.assertFalse(second["ok"])
        self.assertTrue(second.get("cooldown"))

    def test_admin_token(self):
        with mock.patch.object(security, "ADMIN_TOKEN", "s3cret"):
            c = _client()
            self.assertEqual(c.get("/api/routes", headers={"X-Admin-Token": "nope"}).status_code, 403)
            self.assertEqual(c.get("/api/routes", headers={"X-Admin-Token": "s3cret"}).status_code, 200)


JOLPICA_FIXTURE = {"MRData": {"RaceTable": {"Races": [{
    "season": "2026", "round": "23", "raceName": "Qatar Grand Prix",
    "Circuit": {"circuitName": "Losail International Circuit", "Location": {"locality": "Lusail", "country": "Qatar"}},
    "date": "2026-11-29", "time": "16:00:00Z",
    "FirstPractice": {"date": "2026-11-27", "time": "13:30:00Z"},
    "SprintQualifying": {"date": "2026-11-27", "time": "17:30:00Z"},
    "Sprint": {"date": "2026-11-28", "time": "14:00:00Z"},
    "Qualifying": {"date": "2026-11-28", "time": "18:00:00Z"},
}]}}}


class TestSchedule(unittest.TestCase):
    def test_jolpica_conversion(self):
        rows = schedule.sessions_from_jolpica(JOLPICA_FIXTURE)
        names = [r["session_name"] for r in rows]
        self.assertEqual(names, ["Practice 1", "Sprint Qualifying", "Sprint", "Qualifying", "Race"])
        race = rows[-1]
        self.assertEqual(race["date_start"], "2026-11-29T16:00:00Z")
        self.assertEqual(race["date_end"], "2026-11-29T18:15:00Z")
        from f1_app.track_codes import get_track_code_from_session
        self.assertEqual(get_track_code_from_session(race), "QAT")

    def test_current_session_uses_real_times(self):
        rows = schedule.sessions_from_jolpica(JOLPICA_FIXTURE)
        during = datetime(2026, 11, 29, 17, 0, tzinfo=timezone.utc)
        morning = datetime(2026, 11, 29, 9, 0, tzinfo=timezone.utc)
        self.assertEqual(schedule.current_session(rows, during)["session_name"], "Race")
        self.assertIsNone(schedule.current_session(rows, morning))
        self.assertEqual(schedule.next_session(rows, morning)["session_name"], "Race")

    def test_race_context_has_is_live(self):
        data = _client().get("/api/race-context").get_json()
        self.assertIn("isLive", data)
        self.assertIn("timetableSource", data)


class TestLiveF1Window(unittest.TestCase):
    def test_idle_outside_sessions(self):
        rows = schedule.sessions_from_jolpica(JOLPICA_FIXTURE)
        with mock.patch("f1_app.schedule.fetch_season_sessions", return_value=(rows, "jolpica")):
            during = datetime(2026, 11, 29, 17, 0, tzinfo=timezone.utc).timestamp()
            before = datetime(2026, 11, 29, 15, 40, tzinfo=timezone.utc).timestamp()  # 20 min pre-race
            far = datetime(2026, 11, 29, 6, 0, tzinfo=timezone.utc).timestamp()
            self.assertEqual(livef1_provider.seconds_until_connect_window(during), 0.0)
            self.assertEqual(livef1_provider.seconds_until_connect_window(before), 0.0)
            self.assertGreater(livef1_provider.seconds_until_connect_window(far), 0.0)

    def test_connects_when_no_timetable(self):
        with mock.patch("f1_app.schedule.fetch_season_sessions", return_value=([], "none")):
            self.assertEqual(livef1_provider.seconds_until_connect_window(), 0.0)


class TestClinch(unittest.TestCase):
    def test_final_race_maths(self):
        drivers = [{"name": "A", "pts": 400}, {"name": "B", "pts": 390}, {"name": "C", "pts": 300}]
        r = clinch.build_clinch_scenarios(drivers, [{"name": "X", "pts": 1}], [{"n": "ABU", "f": "Abu Dhabi GP"}])
        self.assertEqual(r["maxPointsRemaining"], 25)
        alive = [d["name"] for d in r["drivers"] if d["alive"]]
        self.assertEqual(alive, ["A", "B"])
        rows = {row["leaderFinish"]: row for row in r["leaderNextEventScenarios"][0]["rows"]}
        self.assertEqual(rows["P1"]["rivalEliminatedIf"], "always")
        self.assertEqual(rows["P3"]["tieOnCountbackIf"], "P1")  # 415 vs 415

    def test_clinched(self):
        drivers = [{"name": "A", "pts": 450}, {"name": "B", "pts": 390}]
        r = clinch.build_clinch_scenarios(drivers, [], [{"n": "ABU", "f": "Abu Dhabi GP"}])
        self.assertTrue(r["drivers"][0]["clinched"])
        self.assertIn("clinched", r["headline"])

    def test_sprint_counts(self):
        ev = clinch.remaining_events([{"n": "QAT", "f": "Qatar", "sprint": True}, {"n": "X", "done": True}])
        self.assertEqual([e["type"] for e in ev], ["sprint", "race"])


class TestBacktestScoring(unittest.TestCase):
    def test_scores(self):
        perfect = backtest.score_forecasts([{"A": 1.0, "B": 0.0}], "A")
        bad = backtest.score_forecasts([{"A": 0.0, "B": 1.0}], "A")
        self.assertEqual(perfect["brier"], 0.0)
        self.assertGreater(bad["brier"], 1.9)
        self.assertGreater(bad["logLoss"], perfect["logLoss"])

    def test_replay_synthetic_season(self):
        sched = [{"round": i, "n": c, "f": c, "sprint": False} for i, c in enumerate(["AUS", "JPN", "MIA", "CAN"], 1)]
        def st(a, b, c):
            return {"drivers": [{"name": "Lando Norris", "pts": a, "team": "McLaren"},
                                {"name": "Max Verstappen", "pts": b, "team": "Red Bull"},
                                {"name": "Charles Leclerc", "pts": c, "team": "Ferrari"}],
                    "constructors": [{"name": "McLaren", "pts": a}, {"name": "Red Bull", "pts": b}, {"name": "Ferrari", "pts": c}]}
        season = {"year": 2099, "schedule": sched, "champion": "Lando Norris",
                  "rounds": [{"round": 1, **st(25, 18, 15)}, {"round": 2, **st(43, 43, 30)},
                             {"round": 3, **st(68, 55, 45)}, {"round": 4, **st(93, 70, 57)}]}
        r = backtest.replay_season(season, runs=500)
        self.assertTrue(r["ok"])
        self.assertEqual(r["forecasts"], 3)
        for key in ("model", "baselineLeader", "baselinePoints"):
            self.assertIn("brier", r["scores"][key])

    def test_public_cannot_trigger_compute(self):
        security.reset_for_tests()
        r = _client().get("/api/backtest?year=1950&runs=1234", headers={"X-Forwarded-For": "8.8.8.8"}).get_json()
        self.assertFalse(r["ok"])
        self.assertIn("scripts/backtest.py", r["error"])


if __name__ == "__main__":
    unittest.main()
