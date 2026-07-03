import sys
import os

# Add f1_app to path
sys.path.insert(0, os.path.abspath(os.path.dirname(__file__)))

from f1_app.predictions import monte_carlo

payload = {
    "drivers": [
        {"name": "George Russell", "pts": 51, "team": "Mercedes"},
        {"name": "Kimi Antonelli", "pts": 51, "team": "Mercedes"},
        {"name": "Max Verstappen", "pts": 30, "team": "Red Bull"}
    ],
    "constructors": [
        {"name": "Mercedes", "pts": 102},
        {"name": "Red Bull", "pts": 30}
    ],
    "runs": 500,
    "raceSchedule": [{"n": "MIA", "done": False}, {"n": "CAN", "done": False}],
    "reliability": {"George Russell": 0.95, "Kimi Antonelli": 0.95},
    "teamPace": {"Mercedes": 1.0, "Red Bull": 0.9},
    "driverSkill": {"George Russell": 0.98, "Kimi Antonelli": 0.95}
}

res = monte_carlo(payload)
print("Championship Driver:", res.get("champDriver"))
for d in res.get("driverProbabilities", []):
    print(f"{d['name']}: Prob {d['probability']}%, Proj {d['projected_pts']}")
