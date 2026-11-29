"""Walk-forward calibration backtest for the championship model.

For a finished season, replay it round by round: give the Monte Carlo model
the real standings after round k and the real remaining calendar, record the
title probability it assigns to every driver, then score those forecasts
against who actually became champion.

Scores (lower is better):
  * Brier score  — mean over rounds of sum_i (p_i - y_i)^2
  * Log loss     — mean over rounds of -ln(p_champion)

Baselines the model has to beat:
  * "leader"     — 100% on whoever leads the standings (with a small floor)
  * "points"     — probability proportional to points^2 among drivers who can
                   still mathematically win

Plus a reliability table: forecasts bucketed by predicted probability, with
the observed frequency in each bucket. A calibrated model has observed ≈
predicted in every bucket.

Limitations (worth saying out loud in an interview):
  * The model's team-pace and engine priors are tuned for 2026, so on past
    seasons only the standings/variance part is really being tested.
  * One season gives ~24 correlated forecasts with one outcome, so treat the
    scores as a sanity check, not proof. Run several seasons.
"""
from __future__ import annotations

import json
import logging
import math
import time
from pathlib import Path
from typing import Any

from .config import DATA_DIR, JOLPICA
from .http_client import safe_http_json
from .predictions import monte_carlo
from .track_codes import normalize_track_code

logger = logging.getLogger("f1_app")

EPS = 1e-3
RACE_MAX, SPRINT_MAX = 25, 8
BUCKETS = [0.0, 0.05, 0.15, 0.3, 0.5, 0.7, 0.85, 0.95, 1.0001]


def _cache_path(year: int, runs: int) -> Path:
    return Path(DATA_DIR) / f"backtest_{year}_{runs}.json"


# ── Data loading (Jolpica) ────────────────────────────────────────────────────

def _season_schedule(year: int) -> list[dict[str, Any]]:
    data = safe_http_json(f"{JOLPICA}/{year}.json?limit=100", timeout=10.0, ttl=86400.0)
    races = (((data or {}).get("MRData") or {}).get("RaceTable") or {}).get("Races") or []
    out = []
    for r in races:
        loc = (r.get("Circuit") or {}).get("Location") or {}
        text = f"{r.get('raceName', '')} {loc.get('locality', '')} {loc.get('country', '')}"
        out.append({
            "round": int(r.get("round")),
            "n": normalize_track_code(text),
            "f": r.get("raceName"),
            "sprint": bool(r.get("Sprint")),
        })
    return sorted(out, key=lambda x: x["round"])


def _standings_after(year: int, rnd: int) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    d = safe_http_json(f"{JOLPICA}/{year}/{rnd}/driverStandings.json?limit=100", timeout=10.0, ttl=86400.0)
    c = safe_http_json(f"{JOLPICA}/{year}/{rnd}/constructorStandings.json?limit=100", timeout=10.0, ttl=86400.0)

    def _lists(payload: Any) -> list[dict[str, Any]]:
        return (((payload or {}).get("MRData") or {}).get("StandingsTable") or {}).get("StandingsLists") or []

    dl = _lists(d)
    cl = _lists(c)
    drivers = [{
        "pos": int(x.get("position") or i + 1),
        "pts": float(x.get("points") or 0),
        "name": f"{(x.get('Driver') or {}).get('givenName', '')} {(x.get('Driver') or {}).get('familyName', '')}".strip(),
        "team": ((x.get("Constructors") or [{}])[-1] or {}).get("name", ""),
    } for i, x in enumerate((dl[0] if dl else {}).get("DriverStandings") or [])]
    constructors = [{
        "pos": int(x.get("position") or i + 1),
        "pts": float(x.get("points") or 0),
        "name": (x.get("Constructor") or {}).get("name", ""),
    } for i, x in enumerate((cl[0] if cl else {}).get("ConstructorStandings") or [])]
    return drivers, constructors


def load_season(year: int) -> dict[str, Any]:
    """Fetch everything needed to replay a season. Raises if data is missing."""
    schedule = _season_schedule(year)
    if not schedule:
        raise RuntimeError(f"No schedule for {year}")
    rounds = []
    for race in schedule:
        drivers, constructors = _standings_after(year, race["round"])
        if not drivers:
            raise RuntimeError(f"No standings after round {race['round']} of {year}")
        rounds.append({"round": race["round"], "drivers": drivers, "constructors": constructors})
        time.sleep(0.3)  # be polite to Jolpica (≈4 req/s limit)
    champion = max(rounds[-1]["drivers"], key=lambda d: d["pts"])["name"]
    return {"year": year, "schedule": schedule, "rounds": rounds, "champion": champion}


# ── Scoring ───────────────────────────────────────────────────────────────────

def _alive(drivers: list[dict[str, Any]], max_remaining: float) -> list[str]:
    leader = max(d["pts"] for d in drivers)
    return [d["name"] for d in drivers if d["pts"] + max_remaining >= leader]


def _baselines(drivers: list[dict[str, Any]], max_remaining: float) -> dict[str, dict[str, float]]:
    leader = max(drivers, key=lambda d: d["pts"])["name"]
    alive = set(_alive(drivers, max_remaining))
    weights = {d["name"]: (max(d["pts"], 1.0) ** 2 if d["name"] in alive else 0.0) for d in drivers}
    total = sum(weights.values()) or 1.0
    return {
        "leader": {d["name"]: (1.0 if d["name"] == leader else 0.0) for d in drivers},
        "points": {k: v / total for k, v in weights.items()},
    }


def score_forecasts(forecasts: list[dict[str, float]], champion: str) -> dict[str, float]:
    """Multi-class Brier score and log loss, averaged over forecasts."""
    if not forecasts:
        return {"brier": float("nan"), "logLoss": float("nan")}
    brier = []
    logloss = []
    for probs in forecasts:
        names = set(probs) | {champion}
        brier.append(sum((probs.get(n, 0.0) - (1.0 if n == champion else 0.0)) ** 2 for n in names))
        p = min(max(probs.get(champion, 0.0), EPS), 1.0)
        logloss.append(-math.log(p))
    return {"brier": round(sum(brier) / len(brier), 4), "logLoss": round(sum(logloss) / len(logloss), 4)}


def reliability_table(forecasts: list[dict[str, float]], champion: str) -> list[dict[str, Any]]:
    rows = []
    for lo, hi in zip(BUCKETS[:-1], BUCKETS[1:]):
        preds, hits = [], []
        for probs in forecasts:
            for name, p in probs.items():
                if lo <= p < hi:
                    preds.append(p)
                    hits.append(1.0 if name == champion else 0.0)
        if preds:
            rows.append({
                "bucket": f"{lo:.0%}–{min(hi, 1):.0%}",
                "n": len(preds),
                "meanPredicted": round(sum(preds) / len(preds), 3),
                "observed": round(sum(hits) / len(hits), 3),
            })
    return rows


# ── Main entry ────────────────────────────────────────────────────────────────

def replay_season(season: dict[str, Any], runs: int = 1000) -> dict[str, Any]:
    schedule = season["schedule"]
    champion = season["champion"]
    model_f, leader_f, points_f, per_round = [], [], [], []

    for rd in season["rounds"][:-1]:  # after the final round the answer is known
        k = rd["round"]
        race_schedule = [{"n": r["n"], "f": r["f"], "sprint": r["sprint"], "done": r["round"] <= k}
                         for r in schedule]
        remaining = [r for r in schedule if r["round"] > k]
        max_remaining = sum(RACE_MAX + (SPRINT_MAX if r["sprint"] else 0) for r in remaining)

        result = monte_carlo({
            "drivers": rd["drivers"],
            "constructors": rd["constructors"],
            "raceSchedule": race_schedule,
            "runs": runs,
        })
        model = {d["name"]: float(d.get("probability", 0)) / 100.0
                 for d in result.get("driverProbabilities") or []}
        base = _baselines(rd["drivers"], max_remaining)
        model_f.append(model)
        leader_f.append(base["leader"])
        points_f.append(base["points"])
        per_round.append({
            "afterRound": k,
            "racesLeft": len(remaining),
            "championProbModel": round(model.get(champion, 0.0), 3),
            "championProbPointsBaseline": round(base["points"].get(champion, 0.0), 3),
            "modelFavourite": max(model, key=model.get) if model else None,
        })

    return {
        "ok": True,
        "year": season["year"],
        "champion": champion,
        "runs": runs,
        "forecasts": len(model_f),
        "scores": {
            "model": score_forecasts(model_f, champion),
            "baselineLeader": score_forecasts(leader_f, champion),
            "baselinePoints": score_forecasts(points_f, champion),
        },
        "reliability": reliability_table(model_f, champion),
        "perRound": per_round,
        "notes": [
            "Lower Brier and log loss are better; the model should beat both baselines.",
            "Team-pace and engine priors are tuned for 2026, so past seasons mainly test the standings/variance logic.",
            "One season is one outcome with ~24 correlated forecasts; compare several seasons before drawing conclusions.",
        ],
        "generatedAt": time.time(),
    }


def run_backtest(year: int, runs: int = 1000, refresh: bool = False, allow_compute: bool = True) -> dict[str, Any]:
    """Serve a cached report if present; compute (slow, ~1-3 min) otherwise."""
    path = _cache_path(year, runs)
    if path.exists() and not refresh:
        try:
            out = json.loads(path.read_text())
            out["cached"] = True
            return out
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            logger.warning("Corrupt backtest cache %s, recomputing", path)
    if not allow_compute:
        return {"ok": False, "year": year, "runs": runs,
                "error": "No cached backtest for this season. Generate it with "
                         f"`python scripts/backtest.py --year {year} --runs {runs}`."}
    try:
        report = replay_season(load_season(year), runs=runs)
    except Exception as exc:
        return {"ok": False, "year": year, "error": f"Backtest failed: {exc}"}
    try:
        path.write_text(json.dumps(report, indent=1))
    except Exception as exc:
        logger.debug("Could not write backtest cache: %s", exc)
    report["cached"] = False
    return report
