"""F1 live feed handling: change merging, compressed positions, outline, replay."""
from __future__ import annotations

import base64
import json
import math
import sys
import time
import unittest
import zlib
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from f1_app import f1_live, livef1_provider  # noqa: E402


def z(obj) -> str:
    c = zlib.compressobj(wbits=-zlib.MAX_WBITS)
    return base64.b64encode(c.compress(json.dumps(obj).encode()) + c.flush()).decode()


SNAPSHOT = {
    "DriverList": {"12": {"Tla": "ANT", "FullName": "Andrea Kimi ANTONELLI", "TeamName": "Mercedes", "TeamColour": "27F4D2"},
                   "63": {"Tla": "RUS", "FullName": "George RUSSELL", "TeamName": "Mercedes", "TeamColour": "27F4D2"}},
    "TimingData": {"Lines": {
        "12": {"Position": "1", "GapToLeader": "LAP 3", "IntervalToPositionAhead": {"Value": ""},
               "LastLapTime": {"Value": "1:25.100"}, "Sectors": [{"Value": "30.1"}, {"Value": "28.0"}, {"Value": "27.0"}]},
        "63": {"Position": "2", "GapToLeader": "+1.200", "IntervalToPositionAhead": {"Value": "+1.200"},
               "LastLapTime": {"Value": "1:25.400"}, "Sectors": [{"Value": "30.3"}, {"Value": "28.1"}, {"Value": "27.0"}]}}},
    "TimingAppData": {"Lines": {"12": {"Stints": [{"Compound": "MEDIUM", "TotalLaps": 3}]},
                                "63": {"Stints": [{"Compound": "HARD", "TotalLaps": 3}]}}},
    "SessionInfo": {"Key": 9999, "Name": "Race", "Type": "Race", "Meeting": {"Name": "Qatar Grand Prix", "Location": "Lusail"}},
    "LapCount": {"CurrentLap": 3, "TotalLaps": 57},
    "RaceControlMessages": {"Messages": [{"Utc": "2026-11-29T16:05:00", "Message": "GREEN LIGHT - PIT EXIT OPEN"}]},
}


class TestMerge(unittest.TestCase):
    def test_changes_merge_into_full_table(self):
        st = f1_live.LiveState()
        for k, v in SNAPSHOT.items():
            st.apply(k, json.loads(json.dumps(v)))
        # A typical change message: only Russell's sector 2 and gap.
        st.apply("TimingData", {"Lines": {"63": {"Sectors": {"1": {"Value": "27.9"}}, "GapToLeader": "+0.900"}}})
        lines = st.get("TimingData")["Lines"]
        self.assertEqual(lines["63"]["Sectors"][1]["Value"], "27.9")
        self.assertEqual(lines["63"]["Sectors"][0]["Value"], "30.3")   # untouched
        self.assertEqual(lines["12"]["LastLapTime"]["Value"], "1:25.100")  # other driver kept
        # Race control: new message arrives as {"Messages": {"1": {...}}}
        st.apply("RaceControlMessages", {"Messages": {"1": {"Message": "DRS ENABLED"}}})
        self.assertEqual([m["Message"] for m in st.get("RaceControlMessages")["Messages"]],
                         ["GREEN LIGHT - PIT EXIT OPEN", "DRS ENABLED"])
        # Tyre change: new stint appended by index
        st.apply("TimingAppData", {"Lines": {"12": {"Stints": {"1": {"Compound": "HARD", "TotalLaps": 0}}}}})
        self.assertEqual(st.get("TimingAppData")["Lines"]["12"]["Stints"][-1]["Compound"], "HARD")

    def test_deleted_keys(self):
        self.assertEqual(f1_live.merge({"a": 1, "b": 2}, {"_deleted": ["a"]}), {"b": 2})


def lap(n=200, r=4000.0, cx=0.0, cy=0.0):
    return [(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n)) for i in range(n + 3)]


class TestPositionsAndOutline(unittest.TestCase):
    def test_compressed_positions_and_closed_outline(self):
        st = f1_live.LiveState()
        for i, (x, y) in enumerate(lap()):
            msg = {"Position": [{"Timestamp": f"t{i}", "Entries": {
                "12": {"Status": "OnTrack", "X": x, "Y": y, "Z": 0},
                "63": {"Status": "OnTrack", "X": x * 0.99, "Y": y * 0.99, "Z": 0},
                "99": {"Status": "OnTrack", "X": 0, "Y": 0, "Z": 0}}}]}
            st.apply("Position.z", z(msg))
        self.assertIn("12", st.positions)
        self.assertNotIn("99", st.positions)          # (0,0) = not on track
        self.assertTrue(st.outline)                    # lap closed → outline fixed
        frame = st.map_frame()
        xs = [p["px"] for p in frame["outline"]]
        ys = [p["py"] for p in frame["outline"]]
        # Uniform scale: a circle stays round (width ≈ height on screen).
        self.assertAlmostEqual(max(xs) - min(xs), max(ys) - min(ys), delta=5)
        for c in frame["cars"]:
            self.assertTrue(0 <= c["px"] <= 1000 and 0 <= c["py"] <= 700)

    def test_new_session_resets_map(self):
        st = f1_live.LiveState()
        st.apply("SessionInfo", {"Key": 1})
        st.add_position("1", 100, 100)
        st.apply("SessionInfo", {"Key": 2})
        self.assertEqual(st.positions, {})


class TestProvider(unittest.TestCase):
    def setUp(self):
        f1_live.STATE.reset("live")
        for k, v in SNAPSHOT.items():
            f1_live.STATE.apply(k, json.loads(json.dumps(v)))

    def tearDown(self):
        f1_live.STATE.reset("live")

    def test_timing_table(self):
        with mock.patch.object(livef1_provider, "ensure_started", lambda: None):
            p = livef1_provider.build_live_timing_payload()
        self.assertTrue(p and p["ok"])
        d = p["drivers"]
        self.assertEqual([r["abbr"] for r in d], ["ANT", "RUS"])
        self.assertEqual(d[0]["name"], "Kimi Antonelli")
        self.assertEqual(d[0]["tyre"], "MEDIUM")
        self.assertEqual(d[1]["interval"], "+1.200")
        self.assertIn("LAP 3/57", p["dataSourceLabel"])
        self.assertIn("PIT EXIT OPEN", p["contentHtml"])

    def test_stale_feed_is_not_live(self):
        f1_live.STATE.last_message_at = time.time() - 3600
        with mock.patch.object(livef1_provider, "ensure_started", lambda: None):
            self.assertIsNone(livef1_provider.build_live_timing_payload())


class TestReplay(unittest.TestCase):
    def tearDown(self):
        f1_live.stop_replay()

    def test_replay_from_archive(self):
        index = {"Meetings": [{"Name": "Qatar Grand Prix", "Location": "Lusail", "Country": {"Name": "Qatar"},
                               "Sessions": [{"Name": "Race", "Path": "2026/x/race/", "StartDate": "2026-11-29T19:00:00",
                                             "GmtOffset": "03:00:00"}]}]}
        streams = {
            "DriverList": '﻿00:00:00.100' + json.dumps(SNAPSHOT["DriverList"]) + "\r\n",
            "TimingData": "00:00:00.200" + json.dumps(SNAPSHOT["TimingData"]) + "\r\n"
                          + "00:00:01.000" + json.dumps({"Lines": {"63": {"GapToLeader": "+0.500"}}}) + "\r\n",
            "SessionInfo": "00:00:00.050" + json.dumps(SNAPSHOT["SessionInfo"]) + "\r\n",
            "Position.z": "".join(f'00:00:0{i}.500"{z({"Position": [{"Timestamp": "t", "Entries": {"12": {"X": x, "Y": y}}}]})}"\r\n'
                                  for i, (x, y) in enumerate(lap(5)[:5])),
        }

        def fake_get(url, headers=None, timeout=30.0):
            if url.endswith("/2026/Index.json"):
                return 200, json.dumps(index).encode()
            topic = url.rsplit("/", 1)[-1].replace(".jsonStream", "")
            return (200, streams[topic].encode()) if topic in streams else (403, b"")

        with mock.patch.object(f1_live, "_get", fake_get), mock.patch.object(f1_live, "auth_headers", lambda: {}):
            info = f1_live.start_replay(2026, "qatar", "Race", speed=60)
            self.assertEqual(info["positionsFrom"], "f1-archive")
            self.assertTrue(any("CarData" not in s and "HTTP 403" in s for s in info["skipped"]))
            for _ in range(40):
                time.sleep(0.1)
                lines = (f1_live.STATE.get("TimingData") or {}).get("Lines") or {}
                if lines.get("63", {}).get("GapToLeader") == "+0.500" and f1_live.STATE.positions:
                    break
        self.assertEqual(f1_live.STATE.mode, "replay")
        self.assertEqual(f1_live.STATE.get("TimingData")["Lines"]["63"]["GapToLeader"], "+0.500")
        self.assertIn("12", f1_live.STATE.positions)

    def test_parse_stream_handles_bom_and_strings(self):
        rows = f1_live.parse_stream('﻿00:00:01.250{"a": 1}\r\n00:01:00.000"abc"\r\nbad\r\n', "X")
        self.assertEqual([(r[0], r[2]) for r in rows], [(1.25, {"a": 1}), (60.0, "abc")])


class TestNoPrompt(unittest.TestCase):
    def test_auth_headers_never_prompts_without_credentials(self):
        fake_auth = mock.Mock()
        fake_auth.auth_header.return_value = {}
        with mock.patch.dict(sys.modules, {"livef1": mock.Mock(auth=fake_auth), "livef1.auth": fake_auth}), \
             mock.patch.dict("os.environ", {"F1_USERNAME": "", "F1_PASSWORD": ""}):
            self.assertEqual(f1_live.auth_headers(), {})
        fake_auth.login.assert_not_called()


if __name__ == "__main__":
    unittest.main()


class TestOpenF1Replay(unittest.TestCase):
    """F1's archive answers 401 without F1 TV → replay from OpenF1 history."""

    def tearDown(self):
        f1_live.stop_replay()

    def test_falls_back_to_openf1(self):
        from urllib.parse import unquote
        from f1_app import http_client
        t0 = "2026-11-29T16:00:00+00:00"

        def iso(s):
            from datetime import datetime, timedelta
            return (datetime.fromisoformat(t0) + timedelta(seconds=s)).isoformat()

        data = {
            "sessions": [{"session_key": 11428, "meeting_key": 1301, "session_name": "Race", "session_type": "Race",
                          "location": "Lusail", "country_name": "Qatar", "circuit_short_name": "Lusail", "date_start": t0}],
            "meetings": [{"meeting_name": "Qatar Grand Prix"}],
            "drivers": [{"driver_number": 12, "name_acronym": "ANT", "full_name": "Kimi ANTONELLI", "team_name": "Mercedes", "team_colour": "27F4D2"},
                        {"driver_number": 63, "name_acronym": "RUS", "full_name": "George RUSSELL", "team_name": "Mercedes", "team_colour": "27F4D2"}],
            "position": [{"date": iso(1), "driver_number": 12, "position": 1}, {"date": iso(1), "driver_number": 63, "position": 2},
                         {"date": iso(3), "driver_number": 63, "position": 1}, {"date": iso(3), "driver_number": 12, "position": 2}],
            "intervals": [{"date": iso(2), "driver_number": 63, "gap_to_leader": 0.8, "interval": 0.8}],
            "laps": [{"date_start": iso(0.5), "driver_number": 12, "lap_number": 1, "lap_duration": 2.0,
                      "duration_sector_1": 0.6, "duration_sector_2": 0.7, "duration_sector_3": 0.7}],
            "stints": [{"driver_number": 12, "stint_number": 1, "compound": "MEDIUM", "lap_start": 1, "lap_end": 20, "tyre_age_at_start": 0}],
            "race_control": [{"date": iso(1.5), "message": "SAFETY CAR DEPLOYED", "category": "SafetyCar"}],
            "location": [{"date": iso(s / 4), "driver_number": 12, "x": 100 * s, "y": 50 * s} for s in range(1, 20)],
        }

        def fake_http(url, timeout=8.0, use_cache=True, ttl=None):
            path = unquote(url).split("/v1/")[-1]
            return data.get(path.split("?")[0], [])

        with mock.patch.object(f1_live, "_get", lambda url, headers=None, timeout=30.0: (401, b"")), \
             mock.patch.object(f1_live, "auth_headers", lambda: {}), \
             mock.patch.object(http_client, "safe_http_json", fake_http):
            info = f1_live.start_replay(2026, "Qatar", "Race", speed=30)
            self.assertEqual(info["source"], "openf1")
            self.assertEqual(info["positionsFrom"], "openf1")
            for _ in range(30):
                time.sleep(0.1)
                lines = (f1_live.STATE.get("TimingData") or {}).get("Lines") or {}
                if lines.get("63", {}).get("Position") == "1" and f1_live.STATE.positions:
                    break
        lines = f1_live.STATE.get("TimingData")["Lines"]
        self.assertEqual(lines["63"]["Position"], "1")                  # overtake applied
        self.assertEqual(lines["63"]["GapToLeader"], "+0.800")
        self.assertEqual(lines["12"]["LastLapTime"]["Value"], "2.000")
        self.assertEqual(f1_live.STATE.get("TimingAppData")["Lines"]["12"]["Stints"][0]["Compound"], "MEDIUM")
        self.assertEqual(f1_live.STATE.get("TrackStatus")["Message"], "SCDeployed")
        self.assertEqual(f1_live.STATE.get("RaceControlMessages")["Messages"][0]["Message"], "SAFETY CAR DEPLOYED")
        self.assertIn("12", f1_live.STATE.positions)                    # map positions from OpenF1
        with mock.patch.object(livef1_provider, "ensure_started", lambda: None):
            rows = livef1_provider.timing_rows()
        self.assertEqual([r["abbr"] for r in rows], ["RUS", "ANT"])


class TestReplayControls(unittest.TestCase):
    def tearDown(self):
        f1_live.stop_replay()

    def _fake_archive(self):
        index = {"Meetings": [{"Name": "Qatar Grand Prix", "Location": "Lusail", "Country": {"Name": "Qatar"},
                               "Sessions": [{"Name": "Race", "Path": "p/", "StartDate": "2026-11-29T19:00:00", "GmtOffset": "03:00:00"}]}]}
        stream = "".join(f"{f1_live_ts(s)}" + json.dumps({"Lines": {"1": {"NumberOfLaps": s}}}) + "\r\n" for s in range(0, 3600, 30))

        def fake_get(url, headers=None, timeout=30.0):
            if url.endswith("Index.json"):
                return 200, json.dumps(index).encode()
            if url.endswith("TimingData.jsonStream"):
                return 200, stream.encode()
            return 403, b""
        return fake_get

    def test_progress_meter_then_speed_and_pause(self):
        with mock.patch.object(f1_live, "_get", self._fake_archive()), mock.patch.object(f1_live, "auth_headers", lambda: {}), \
             mock.patch.object(f1_live, "_openf1_session_key", lambda *a: None):
            f1_live.start_replay(2026, "Qatar", "Race", speed=1, background=True)
            seen = set()
            for _ in range(50):
                p = f1_live.progress()
                seen.add(p.get("stage"))
                if p.get("stage") == "playing":
                    break
                time.sleep(0.05)
            p = f1_live.progress()
            self.assertEqual(p["stage"], "playing")
            self.assertGreater(p["rows"], 100)                 # numbers for the meter
            self.assertEqual(p["percent"], 100)
            self.assertEqual(p["durationSec"], 3570)
            time.sleep(0.5)
            slow = f1_live.progress()["positionSec"]
            self.assertLess(slow, 5)                           # 1× ≈ real time
            f1_live.set_replay_speed(speed=60)
            time.sleep(0.6)
            fast = f1_live.progress()["positionSec"]
            self.assertGreater(fast - slow, 20)                # 60× jumps ahead
            f1_live.set_replay_speed(paused=True)
            time.sleep(0.3)
            a = f1_live.progress()["positionSec"]
            time.sleep(0.5)
            self.assertEqual(f1_live.progress()["positionSec"], a)   # paused
            self.assertTrue(f1_live.progress()["paused"])
            f1_live.set_replay_speed(paused=False)
            time.sleep(0.4)
            self.assertGreater(f1_live.progress()["positionSec"], a)

    def test_seek_forward_backward_and_after_finish(self):
        with mock.patch.object(f1_live, "_get", self._fake_archive()), mock.patch.object(f1_live, "auth_headers", lambda: {}), \
             mock.patch.object(f1_live, "_openf1_session_key", lambda *a: None):
            f1_live.start_replay(2026, "Qatar", "Race", speed=1, background=True)
            for _ in range(60):
                if f1_live.progress().get("stage") == "playing":
                    break
                time.sleep(0.05)
            laps = lambda: f1_live.STATE.topics["TimingData"]["Lines"]["1"]["NumberOfLaps"]
            f1_live.seek_replay(1800)                       # drag forward to 30:00
            time.sleep(0.5)
            self.assertGreaterEqual(f1_live.progress()["positionSec"], 1800)
            self.assertEqual(laps(), 1800)
            f1_live.seek_replay(600)                        # drag back to 10:00
            time.sleep(0.5)
            self.assertLess(f1_live.progress()["positionSec"], 700)
            self.assertEqual(laps(), 600)                   # tables rebuilt for that moment
            f1_live.seek_replay(99999)                      # past the end → finished, still alive
            time.sleep(0.6)
            self.assertEqual(f1_live.progress()["stage"], "finished")
            self.assertTrue(f1_live.replay_active())
            f1_live.seek_replay(300)                        # drag back after it finished
            time.sleep(0.5)
            p = f1_live.progress()
            self.assertEqual(p["stage"], "playing")
            self.assertLess(p["positionSec"], 400)

    def test_download_error_is_reported(self):
        with mock.patch.object(f1_live, "_get", lambda *a, **k: (401, b"")), mock.patch.object(f1_live, "auth_headers", lambda: {}), \
             mock.patch("f1_app.http_client.safe_http_json", lambda *a, **k: []):
            f1_live.start_replay(2026, "Nowhere", "Race", background=True)
            for _ in range(50):
                if f1_live.progress().get("stage") == "error":
                    break
                time.sleep(0.05)
        p = f1_live.progress()
        self.assertEqual(p["stage"], "error")
        self.assertIn("OpenF1", p["error"])


def f1_live_ts(s):
    return f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}.000"


def test_stray_position_does_not_shrink_traced_track():
    import math
    from f1_app.f1_live import LiveState
    st = LiveState()
    for k in range(400):  # two laps of a circle, radius 5000
        a = 2 * math.pi * k / 200
        st.add_position("1", 5000 * math.cos(a), 5000 * math.sin(a))
    assert st.outline
    before = st.map_frame()["bounds"]
    st.add_position("99", 90000, 90000)  # bad GPS sample far off the circuit
    after = st.map_frame()
    assert after["bounds"] == before
    xs = [p["px"] for p in after["outline"]]
    assert max(xs) - min(xs) > 500  # track still fills the map


def test_position_store_loads_everything_and_seeks_instantly():
    from datetime import datetime, timezone
    from f1_app.f1_live import PositionStore, POS_SLOT
    calls = []

    def fake_chunk(key, start, t0, t1):
        calls.append(t0)
        # one sample per second per car, car "1" moves +10 in x each second
        return [(float(s), dn, 10.0 * s + off, 0.0, None) for s in range(int(t0), int(t1)) for dn, off in (("1", 0), ("2", 5))]

    with mock.patch.object(f1_live, "_openf1_position_chunk", fake_chunk):
        store = PositionStore(1, datetime(2026, 1, 1, tzinfo=timezone.utc), duration=1000)
        store.focus = 700                       # playback is at 11:40 → that slot loads first
        assert store.next_slot() == int(700 // POS_SLOT)
        while (s := store.next_slot()) is not None:
            store.load_slot(s)
        assert calls[0] == 2 * POS_SLOT and store.percent() == 100
        assert store.loaded_ranges() == [[0.0, 1000.0]]
        pos = store.at(450.5)                   # anywhere, instantly, interpolated
        assert abs(pos["1"][0] - 4505.0) < 1e-3 and abs(pos["2"][0] - 4510.0) < 1e-3
        assert abs(store.at(600.0)["1"][0] - 6000.0) < 1e-3    # slot boundary
        assert store.at(5000.0) == {}


def test_clean_lap_avoids_first_pit_and_slow_laps():
    from f1_app.f1_live import _pick_clean_lap
    laps = [
        {"driver_number": 1, "lap_number": 1, "lap_duration": 95.0, "date_start": "2026-01-01T00:00:00+00:00"},
        {"driver_number": 1, "lap_number": 2, "lap_duration": 84.0, "date_start": "2026-01-01T00:01:35+00:00"},
        {"driver_number": 4, "lap_number": 2, "lap_duration": 84.3, "date_start": "2026-01-01T00:01:36+00:00"},
        {"driver_number": 1, "lap_number": 3, "lap_duration": 120.0, "date_start": "2026-01-01T00:03:00+00:00"},  # safety car
        {"driver_number": 4, "lap_number": 3, "lap_duration": 84.1, "date_start": "2026-01-01T00:03:01+00:00", "is_pit_out_lap": True},
    ]
    lap = _pick_clean_lap(laps)
    assert lap["driver"] in ("1", "4") and lap["duration"] in (84.0, 84.3)


def test_replay_catalog_lists_finished_sessions_by_race():
    from f1_app import http_client
    rows = {
        "sessions": [
            {"session_key": 1, "meeting_key": 10, "session_name": "Day 1", "location": "Sakhir", "date_start": "2025-02-26T07:00:00+00:00", "date_end": "2025-02-26T16:00:00+00:00"},
            {"session_key": 2, "meeting_key": 11, "session_name": "Qualifying", "location": "Melbourne", "date_start": "2025-03-15T05:00:00+00:00", "date_end": "2025-03-15T06:00:00+00:00"},
            {"session_key": 3, "meeting_key": 11, "session_name": "Race", "location": "Melbourne", "date_start": "2025-03-16T04:00:00+00:00", "date_end": "2025-03-16T06:00:00+00:00"},
            {"session_key": 4, "meeting_key": 12, "session_name": "Race", "location": "Future", "date_start": "2999-01-01T00:00:00+00:00", "date_end": "2999-01-01T02:00:00+00:00"},
        ],
        "meetings": [{"meeting_key": 10, "meeting_name": "Pre-Season Testing"}, {"meeting_key": 11, "meeting_name": "Australian Grand Prix"},
                     {"meeting_key": 12, "meeting_name": "Future Grand Prix"}],
    }
    with mock.patch.object(http_client, "safe_http_json", lambda url, **k: rows[url.split("/v1/")[-1].split("?")[0]]):
        cat = f1_live.replay_catalog(2025)
    assert cat["ok"] and [m["name"] for m in cat["meetings"]] == ["Australian Grand Prix"]
    assert [s["name"] for s in cat["meetings"][0]["sessions"]] == ["Qualifying", "Race"]
    assert cat["meetings"][0]["sessions"][1]["sessionKey"] == 3


def test_replay_catalog_route_validates_year(client=None):
    import app as appmod
    c = appmod.app.test_client()
    assert c.get("/api/replay/catalog?year=1999").status_code == 400
    assert c.get("/api/replay/catalog?year=abc").status_code == 400


def test_stray_rows_outside_session_are_dropped():
    from f1_app import http_client
    t0 = "2026-11-22T04:00:00+00:00"
    from datetime import datetime, timedelta
    iso = lambda s: (datetime.fromisoformat(t0) + timedelta(seconds=s)).isoformat()
    data = {"sessions": [{"session_key": 7, "meeting_key": 2, "session_name": "Race", "location": "Las Vegas",
                          "date_start": t0, "date_end": iso(7200)}],
            "meetings": [{"meeting_name": "Las Vegas Grand Prix"}],
            "drivers": [{"driver_number": 1, "name_acronym": "NOR"}],
            "position": [{"date": iso(s), "driver_number": 1, "position": 1} for s in range(10, 200, 10)],
            "race_control": [{"date": iso(7 * 86400), "message": "LATE ROW"}]}
    with mock.patch.object(http_client, "safe_http_json", lambda url, **k: data.get(url.split("/v1/")[-1].split("?")[0], [])):
        info, events = f1_live.openf1_events(2026, "", "Race", session_key=7)
    assert info["meeting"] == "Las Vegas Grand Prix"
    assert max(e[0] for e in events) < 7200 + 1800
