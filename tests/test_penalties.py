"""Superlicence points expire 12 months after they were given, across seasons."""
from __future__ import annotations

import json
import sys
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from f1_app import penalties  # noqa: E402


def _race(name, locality, country, day, sprint=None):
    r = {"raceName": name, "date": day, "Circuit": {"Location": {"locality": locality, "country": country}}}
    if sprint:
        r["Sprint"] = {"date": sprint}
    return r


CAL_2025 = [
    _race("Austrian Grand Prix", "Spielberg", "Austria", "2025-06-29"),
    _race("Dutch Grand Prix", "Zandvoort", "Netherlands", "2025-08-31"),
    _race("Italian Grand Prix", "Monza", "Italy", "2025-09-07"),
    _race("United States Grand Prix", "Austin", "USA", "2025-10-19", sprint="2025-10-18"),
    _race("São Paulo Grand Prix", "São Paulo", "Brazil", "2025-11-09", sprint="2025-11-08"),
    _race("Abu Dhabi Grand Prix", "Abu Dhabi", "UAE", "2025-12-07"),
]


def fake(url, timeout=8.0, use_cache=True, ttl=None):
    if url.split("/f1/")[-1].startswith("2025.json"):
        return {"MRData": {"RaceTable": {"Races": CAL_2025}}}
    return None


TODAY = date(2026, 11, 30)


class TestPenalties(unittest.TestCase):
    def setUp(self):
        self.p = mock.patch.object(penalties, "safe_http_json", fake)
        self.p.start()

    def tearDown(self):
        self.p.stop()

    def test_dates_from_event_names(self):
        self.assertEqual(penalties.resolve_date("Dutch GP 2025", 2025), date(2025, 8, 31))
        self.assertEqual(penalties.resolve_date("Italian GP 2025", 2025), date(2025, 9, 7))
        self.assertEqual(penalties.resolve_date("Austria 2025", 2025), date(2025, 6, 29))
        self.assertEqual(penalties.resolve_date("US GP 2025 sprint", 2025), date(2025, 10, 18))
        self.assertEqual(penalties.resolve_date("Brazilian GP 2025", 2025), date(2025, 11, 9))
        self.assertEqual(penalties.resolve_date("Abu Dhabi 2025", 2025), date(2025, 12, 7))

    def test_points_carry_into_next_season_then_expire(self):
        d = {"penaltyDetail": {"Abu Dhabi 2025 — change of direction": 1, "Dutch GP 2025 — collision": 2}}
        # Still on the licence in late November 2026 (given 7 Dec 2025)…
        res = penalties.active_points("X", d, manual={}, today=TODAY)
        self.assertEqual(res["total"], 1)
        self.assertEqual(res["active"][0]["expires"], "2026-12-07")
        self.assertEqual(res["expired"], 1)
        # …and gone on the anniversary.
        res = penalties.active_points("X", d, manual={}, today=date(2026, 12, 7))
        self.assertEqual(res["total"], 0)

    def test_antonelli_2025_points_have_expired(self):
        d = {"penaltyDetail": {"Austria 2025 — collision w/ Verstappen": 2,
                               "Dutch GP 2025 — collision w/ Leclerc": 2,
                               "Italian GP 2025 — erratic driving": 1}}
        res = penalties.active_points("Kimi Antonelli", d, manual={}, today=TODAY)
        self.assertEqual((res["total"], res["expired"], res["active"]), (0, 3, []))

    def test_manual_entries_and_notes(self):
        d = {"penaltyDetail": {"Note": "Clean licence"}}
        manual = {"Kimi Antonelli": [{"event": "Qatar GP 2026", "points": 2, "reason": "collision", "date": "2026-11-29"}]}
        res = penalties.active_points("Kimi Antonelli", d, manual=manual, today=TODAY)
        self.assertEqual(res["total"], 2)
        self.assertEqual(res["active"][0]["expires"], "2027-11-29")
        self.assertEqual(res["toBan"], 10)

    def test_undatable_entries(self):
        with mock.patch.object(penalties, "safe_http_json", lambda *a, **k: None):
            old = penalties.active_points("X", {"penaltyDetail": {"Somewhere 2023": 2}}, manual={}, today=TODAY)
            recent = penalties.active_points("X", {"penaltyDetail": {"Somewhere 2026": 2}}, manual={}, today=TODAY)
        self.assertEqual(old["total"], 0)          # certainly older than 12 months
        self.assertEqual(recent["total"], 2)       # kept, flagged "date not confirmed"
        self.assertIsNone(recent["active"][0]["expires"])

    def test_every_bootstrap_entry_gets_a_date(self):
        boot = json.loads((Path(__file__).resolve().parent.parent / "data" / "bootstrap_data.json").read_text())
        full_2025 = CAL_2025 + [
            _race("Bahrain Grand Prix", "Sakhir", "Bahrain", "2025-04-13"),
            _race("Miami Grand Prix", "Miami", "USA", "2025-05-04", sprint="2025-05-03"),
            _race("Monaco Grand Prix", "Monte-Carlo", "Monaco", "2025-05-25"),
            _race("Spanish Grand Prix", "Montmeló", "Spain", "2025-06-01"),
            _race("Canadian Grand Prix", "Montreal", "Canada", "2025-06-15"),
            _race("British Grand Prix", "Silverstone", "UK", "2025-07-06"),
            _race("Hungarian Grand Prix", "Budapest", "Hungary", "2025-08-03"),
            _race("Azerbaijan Grand Prix", "Baku", "Azerbaijan", "2025-09-21"),
            _race("Las Vegas Grand Prix", "Las Vegas", "USA", "2025-11-22"),
        ]
        undated = []
        for name, d in boot["DRIVER_DB"].items():
            for label, pts in (d.get("penaltyDetail") or {}).items():
                if isinstance(pts, (int, float)):
                    if penalties.resolve_date(label.split("—")[0], 2025, full_2025) is None:
                        undated.append(label)
        self.assertEqual(undated, [])


if __name__ == "__main__":
    unittest.main()
