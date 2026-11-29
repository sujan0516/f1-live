"""Generate a calibration backtest report for a finished season.

    python scripts/backtest.py --year 2025 --runs 2000
    python scripts/backtest.py --year 2024 --year 2025

Writes data/backtest_<year>_<runs>.json, which /api/backtest then serves.
Needs internet access to api.jolpi.ca (first run ~1 min per season for the
standings downloads, then the simulations).
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("F1_ENABLE_LIVEF1", "0")

from f1_app.backtest import run_backtest  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--year", type=int, action="append", required=True)
    ap.add_argument("--runs", type=int, default=2000)
    ap.add_argument("--refresh", action="store_true", help="ignore an existing cached report")
    args = ap.parse_args()

    for year in args.year:
        r = run_backtest(year=year, runs=args.runs, refresh=args.refresh)
        if not r.get("ok"):
            print(f"{year}: FAILED — {r.get('error')}")
            continue
        s = r["scores"]
        print(f"\n{year}  champion: {r['champion']}  forecasts: {r['forecasts']}  runs: {r['runs']}")
        print(f"  {'':16}{'Brier':>8}{'LogLoss':>10}")
        for label, key in (("model", "model"), ("leader baseline", "baselineLeader"), ("points baseline", "baselinePoints")):
            print(f"  {label:16}{s[key]['brier']:>8.4f}{s[key]['logLoss']:>10.4f}")
        print("  reliability (predicted → observed):")
        for b in r["reliability"]:
            print(f"    {b['bucket']:>10}  n={b['n']:<4} {b['meanPredicted']:.2f} → {b['observed']:.2f}")


if __name__ == "__main__":
    main()
