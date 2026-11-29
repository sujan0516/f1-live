"""Collect what the real F1 APIs return vs what the app shows.

    python scripts/diagnose.py

Writes diagnose_output.json in the project folder. Safe to delete afterwards.
"""
from __future__ import annotations
import json, os, sys, time, traceback, urllib.request, ssl
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.setdefault("F1_ENABLE_LIVEF1", "0")

try:
    import certifi
    CTX = ssl.create_default_context(cafile=certifi.where())
except Exception:
    CTX = ssl.create_default_context()

def get(url, timeout=15):
    t0 = time.time()
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "F1Dashboard-diagnose/1.0"})
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            return {"http": r.status, "ms": int((time.time()-t0)*1000), "data": json.loads(r.read().decode())}
    except Exception as e:
        return {"error": repr(e)[:300], "ms": int((time.time()-t0)*1000), "http": getattr(e, "code", None)}

out = {"ranAt": time.strftime("%Y-%m-%d %H:%M:%S %Z"), "python": sys.version}
J = "https://api.jolpi.ca/ergast/f1"
O = "https://api.openf1.org/v1"

# ── Raw sources ────────────────────────────────────────────────────────────
r = get(f"{J}/2026.json?limit=100")
races = (((r.get("data") or {}).get("MRData") or {}).get("RaceTable") or {}).get("Races") or []
out["jolpica_schedule"] = {"status": {k: v for k, v in r.items() if k != "data"}, "count": len(races),
    "races": [{"round": x.get("round"), "name": x.get("raceName"), "date": x.get("date"), "time": x.get("time"),
               "locality": ((x.get("Circuit") or {}).get("Location") or {}).get("locality"),
               "sprint": bool(x.get("Sprint")), "keys": sorted(k for k in x if k[0].isupper())} for x in races]}

r = get(f"{J}/2026/driverStandings.json?limit=100")
lists = (((r.get("data") or {}).get("MRData") or {}).get("StandingsTable") or {}).get("StandingsLists") or []
ds = (lists[0] if lists else {})
out["jolpica_driver_standings"] = {"status": {k: v for k, v in r.items() if k != "data"}, "round": ds.get("round"),
    "rows": [{"pos": d.get("position"), "pts": d.get("points"), "wins": d.get("wins"),
              "name": f"{d['Driver'].get('givenName')} {d['Driver'].get('familyName')}", "id": d["Driver"].get("driverId"),
              "code": d["Driver"].get("code"), "number": d["Driver"].get("permanentNumber"),
              "team": [c.get("name") for c in d.get("Constructors") or []]} for d in ds.get("DriverStandings") or []]}

r = get(f"{J}/2026/constructorStandings.json?limit=100")
lists = (((r.get("data") or {}).get("MRData") or {}).get("StandingsTable") or {}).get("StandingsLists") or []
cs = (lists[0] if lists else {})
out["jolpica_constructor_standings"] = {"status": {k: v for k, v in r.items() if k != "data"}, "round": cs.get("round"),
    "rows": [{"pos": c.get("position"), "pts": c.get("points"), "name": c["Constructor"].get("name"),
              "id": c["Constructor"].get("constructorId")} for c in cs.get("ConstructorStandings") or []]}

r = get(f"{J}/2026/last/results.json")
lr = ((((r.get("data") or {}).get("MRData") or {}).get("RaceTable") or {}).get("Races") or [{}])[0]
out["jolpica_last_results"] = {"status": {k: v for k, v in r.items() if k != "data"}, "round": lr.get("round"),
    "race": lr.get("raceName"), "top3": [f"{x['Driver'].get('familyName')} ({x['Constructor'].get('name')})" for x in (lr.get("Results") or [])[:3]]}

r = get(f"{O}/sessions?year=2026")
ss = r.get("data") if isinstance(r.get("data"), list) else []
out["openf1_sessions"] = {"status": {k: v for k, v in r.items() if k != "data"}, "count": len(ss),
    "last8": [{k: s.get(k) for k in ("session_key", "meeting_key", "session_name", "session_type", "date_start", "date_end", "location", "country_name", "circuit_short_name")} for s in ss[-8:]],
    "sample_keys": sorted(ss[0].keys()) if ss else []}
ended = [s for s in ss if (s.get("date_end") or "") < time.strftime("%Y-%m-%dT%H:%M:%S")]
if ended:
    sk = ended[-1].get("session_key")
    r2 = get(f"{O}/session_result?session_key={sk}")
    d2 = r2.get("data") if isinstance(r2.get("data"), list) else []
    out["openf1_last_session_result"] = {"session_key": sk, "status": {k: v for k, v in r2.items() if k != "data"}, "count": len(d2), "first3": d2[:3]}
    r3 = get(f"{O}/drivers?session_key={sk}")
    d3 = r3.get("data") if isinstance(r3.get("data"), list) else []
    out["openf1_drivers"] = {"status": {k: v for k, v in r3.items() if k != "data"}, "count": len(d3),
        "rows": [{k: x.get(k) for k in ("driver_number", "full_name", "name_acronym", "team_name", "headshot_url")} for x in d3]}

out["local_proxy"] = {k: v for k, v in get("http://127.0.0.1:8080/v1/sessions?year=2026&limit=1", timeout=3).items() if k != "data"}

# ── What the app shows ────────────────────────────────────────────────────
try:
    import app as m
    m.app.config["TESTING"] = True
    c = m.app.test_client()
    def api(path):
        try:
            resp = c.get(path); return resp.get_json()
        except Exception as e:
            return {"exception": repr(e)}
    rc = api("/api/race-context")
    out["app_race_context"] = {k: rc.get(k) for k in ("isLive", "timetableSource", "activeTrackCode", "doneCount", "totalRaces", "nextRace", "lastCompletedRace", "lastEndedSession", "nextSession", "completedCodes")}
    le = api("/api/last-ended-session")
    out["app_last_ended"] = {k: le.get(k) for k in ("sourceMode", "sourceLabel", "message", "meetingName", "sessionName", "trackCode", "dateStart", "hasResults")}
    out["app_last_ended"]["first3"] = (le.get("rows") or [])[:3]
    st = api("/api/standings")
    out["app_standings"] = {k: st.get(k) for k in ("sourceProvider", "badgeText", "statusOpenF1", "statusErgast")}
    out["app_standings"]["drivers_top5"] = (st.get("liveDrivers") or [])[:5]
    out["app_standings"]["constructors_top3"] = (st.get("liveConstructors") or [])[:3]
    boot = m._get_boot()
    out["app_bootstrap"] = {
        "keys": sorted(boot.keys()),
        "FB_DRIVERS_top5": (boot.get("FB_DRIVERS") or [])[:5],
        "DRIVER_DB_names": sorted((boot.get("DRIVER_DB") or {}).keys()),
        "DRIVER_DB_sample": next(iter((boot.get("DRIVER_DB") or {}).items()), None),
        "TEAM_DB_names": sorted((boot.get("TEAM_DB") or {}).keys()),
        "TEAM_DB_sample": next(iter((boot.get("TEAM_DB") or {}).items()), None),
        "TRACK_DB_codes": sorted((boot.get("TRACK_DB") or {}).keys()),
        "TRACK_DB_sample": next(iter((boot.get("TRACK_DB") or {}).items()), None),
        "RACE_SCHEDULE": boot.get("RACE_SCHEDULE"),
    }
    dbd = boot.get("DRIVER_DB") or {}
    out["app_check"] = {
        "seasonSource": boot.get("SEASON_SOURCE"),
        "scheduleCount": len([r for r in boot.get("RACE_SCHEDULE") or [] if not r.get("canc")]),
        "scheduleDone": len([r for r in boot.get("RACE_SCHEDULE") or [] if r.get("done")]),
        "hasMAL": "MAL" in (boot.get("TRACK_DB") or {}),
        "antonelli": {k: (dbd.get("Kimi Antonelli") or {}).get(k) for k in ("starts", "wins", "podiums", "poles", "points", "season2026", "team2026")},
        "verstappen": {k: (dbd.get("Max Verstappen") or {}).get(k) for k in ("wins", "podiums", "season2026")},
        "addedDrivers": [k for k, v in dbd.items() if v.get("_addedFromLiveData")],
        "QAT_winners": ((boot.get("TRACK_DB") or {}).get("QAT") or {}).get("recentWinners"),
        "mercedes": ((boot.get("TEAM_DB") or {}).get("Mercedes") or {}).get("season2026"),
    }
    cl = api("/api/clinch-scenarios")
    out["app_clinch"] = {"headline": cl.get("headline"), "max": cl.get("maxPointsRemaining")}
    bios = api("/api/dynamic-bios")
    out["app_dynamic_bios"] = {"lastProcessedSessionKey": (bios.get("data") or {}).get("lastProcessedSessionKey"),
                               "lastUpdated": (bios.get("data") or {}).get("lastUpdated"),
                               "drivers": sorted(((bios.get("data") or {}).get("drivers") or {}).keys())[:30]}
except Exception:
    out["app_error"] = traceback.format_exc()

dest = ROOT / "diagnose_output.json"
dest.write_text(json.dumps(out, indent=1, default=str))
print(f"Done. Wrote {dest}")
