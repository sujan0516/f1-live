"""Every year label on the page follows the season, so it rolls over on its own."""
import re
from unittest import mock

import app as appmod


def _render(season):
    boot = {"SEASON_YEAR": season, "RACE_SCHEDULE": [{"n": "AUS", "sprint": True}, {"n": "CHN"}, {"n": "MIA", "sprint": True}]}
    with mock.patch.object(appmod, "_get_boot", lambda: boot):
        return appmod.app.test_client().get("/").get_data(as_text=True)


def test_title_and_labels_follow_the_season():
    html = _render(2027)
    assert "<title>F1 2027 — AI Championship Predictor</title>" in html
    assert "2027 &middot; AI" in html
    assert "2 in 2027" in html                      # sprint weekends counted from the calendar
    assert "Madrid (replaces" not in html           # 2026-only fact hidden in other seasons
    # The only 2026 left is the regulation era (a fixed historical fact).
    page = re.sub(r"window.__PY_BOOT__ = .*?</script>", "", html, flags=re.S)   # data blob, not labels
    context = [page[m.start() - 60:m.start() + 10] for m in re.finditer("2026", page)]
    assert all("NEW" in c for c in context), context


def test_current_season_still_shows_2026_facts():
    html = _render(2026)
    assert "<title>F1 2026 — AI Championship Predictor</title>" in html
    assert "Madrid (replaces" in html
