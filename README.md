# HAM — F1 2026 Live Dashboard & Championship Predictor

A Flask dashboard for the 2026 Formula 1 season with:

- **Live timing** during sessions (positions, gaps, tyres, race control, pit stops), with the live track map and speed traces streamed over Server-Sent Events
- **Championship predictor**: a vectorised NumPy Monte Carlo that simulates every remaining race and sprint lap by lap (team pace, driver skill, reliability, weather, safety cars, development drift)
- **Exact title maths** (`/api/clinch-scenarios`): who can still win, and what the leader needs at the next event
- **Model validation** (`/api/backtest`): a walk-forward calibration backtest with Brier score and log loss against naive baselines
- Tyre strategy and pit-window predictor, qualifying and practice analysis, weather, driver and team profiles
- **Team-radio transcripts** using a local Whisper model (no API key needed)

> 📸 _Add a screenshot here_ · 🔗 _Live demo: add your Render URL here_

## Quick start

Needs **Python 3.10 or newer** (Render uses 3.11). On a Mac, `python3` may be an older 3.9 — check with `python3 --version` and use e.g. `python3.11` instead if so.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt   # on Python 3.13+: grep -vE "gevent|gunicorn" requirements.txt > /tmp/r.txt && pip install -r /tmp/r.txt
python app.py              # http://127.0.0.1:8000
F1_DEBUG=1 python app.py   # with auto-reload and debugger (local only)
```

## Data sources

| Source | Used for | Notes |
|---|---|---|
| [LiveF1](https://pypi.org/project/livef1/) (F1 SignalR feed) | Live timing during sessions | Connects only from 30 min before a session to 30 min after it |
| [OpenF1](https://openf1.org) | Session list, laps, stints, radio, car data | Live data is paywalled; historical data is free |
| [Jolpica](https://github.com/jolpica/jolpica-f1) (Ergast successor) | Standings, results, season timetable | Also the fallback for real session times |
| [Open-Meteo](https://open-meteo.com) | Track weather | No key |

Session start/end times come from OpenF1 when it has them, otherwise from the Jolpica timetable. The last good timetable is saved to `data/schedule_cache.json`, so a restart on race day still knows when sessions run.

## Automatic updates

Nothing season-specific needs editing by hand. Every page load (cached for 5 minutes) rebuilds the data from the live season (`f1_app/season_data.py`):

| When this changes… | …the app updates |
|---|---|
| A race finishes | Results, standings, Last Ended panel, done flags, title maths, predictions (finished rounds are not simulated again) |
| A round is added, moved or cancelled | Calendar, round numbers, countdown (real start time), track list. A new venue gets a track entry with its winner, laps and fastest race lap; its layout and lap record need adding by hand |
| A driver changes team | Season row ("Racing Bulls / Red Bull"), career team list, team line-ups, driver→team map |
| A new driver or team appears | Added to the profiles with live stats; team colours come from OpenF1 |
| A new season starts | The season year follows the calendar (switches in March); pin it with `CURRENT_F1_YEAR` |

Career statistics (starts, wins, podiums, poles, fastest laps, points, titles, DNFs with breakdown, every season's position) come from the official record via `f1_app/career_stats.py`. A background job (`f1_app/auto_refresh.py`, every 10 minutes) rebuilds them whenever new results are published and writes each driver's "latest session update" after every session. `GET /api/auto-refresh` shows when it last ran; admins can `POST` to run it immediately.

Superlicence penalty points aren't published by any feed, so they're entered by hand: the original entries live in `data/bootstrap_data.json`, new ones go in `data/penalty_points.json` (`{"Driver Name": [{"event": "Qatar GP 2026", "points": 2, "reason": "…", "date": "2026-11-29"}]}`). Points count for 12 months from the day they were given (across seasons) and drop off automatically; the profile shows what's active, when each entry expires and how far the driver is from a ban.

Open pages check `/api/season-signature` every 10 minutes and reload themselves (only while the tab is in the background) when the calendar, results or team line-ups change.

Season-wide data is fetched page by page: Jolpica returns at most 100 rows per request. The last good copy is saved to `data/season_cache_<year>.json` so a restart without internet still shows the latest known state.

## Live data

During a session the app connects to F1's live timing feed (only from 30 minutes before to 30 minutes after each session).

| Data | Needs |
|---|---|
| Timing table, gaps, intervals, last laps, sectors, tyres, pit stops, race control, track status, lap count, weather | Nothing — public feed |
| Car positions (live map) and car telemetry | An **F1 TV** subscription (Access or higher). F1 stopped sending these publicly at the 2025 Dutch GP |

To add F1 TV: copy `.env.example` to `.env` and fill in `F1_USERNAME` / `F1_PASSWORD` (or on Render, set them as environment variables). The app signs in once, keeps the token in `~/.livef1/`, and never asks for a password interactively. Without an account the map explains that positions need F1 TV while the timing table runs normally.

`/api/livef1/status` shows what the feed is doing (`auth`: `none` / `f1tv` / `required` if F1 ever refuses anonymous connections).

### Replay a past session

To test the live screen outside a race weekend, replay a session from F1's public archive through it: open **Race Weekend → Live Timing** and click **▶ Replay …** (admin only on a public site), or:

```bash
curl -X POST "http://127.0.0.1:8000/api/replay/start?meeting=Qatar&session=Race&speed=10"
curl -X POST http://127.0.0.1:8000/api/replay/stop
```

`speed` is 1–60× real time; `startMinute` skips ahead. If the archive withholds car positions, the map uses OpenF1's free historical positions instead.

## Project layout

```
app.py                     entry point, bootstrap cache, optional local OpenF1 launcher
f1_app/
  routes.py                every HTTP endpoint
  security.py              rate limits, cooldowns, admin token
  season_data.py           live season: calendar, results, standings, driver/team/track stats
  schedule.py              real session timetable (OpenF1 → Jolpica → disk cache)
  race_context.py          current/next/last session, isLive
  f1_live.py               F1 live feed: merges change messages, decodes positions, traces the track, replays
  livef1_provider.py       when to connect (session windows) + timing table / map for the pages
  predictions.py           Monte Carlo championship model
  prediction_refresher.py  background thread that keeps predictions warm
  clinch.py                exact title arithmetic for the remaining rounds
  backtest.py              walk-forward calibration backtest
  transcription.py         local Whisper team-radio transcripts
  timing.py, telemetry.py, tyres.py, strategy.py, practice.py, ...  feature backends
static/js/app/*.js         front-end, split by feature (loaded in order by the template)
scripts/backtest.py        generate backtest reports from the command line
tests/                     pytest suite (runs without a server or network)
```

## Configuration

All optional.

| Variable | Default | Purpose |
|---|---|---|
| `F1_DEBUG` | `0` | Flask debug + reloader. Never enable on a public host |
| `F1_ADMIN_TOKEN` | _(unset)_ | Unlocks protected actions (below). With no token set, only requests from localhost count as admin |
| `F1_API_RATE_LIMIT_PER_MIN` | `240` | Per-IP cap across all `/api/*` routes |
| `F1_ENABLE_TRANSCRIPTION` | `1` | Turn radio transcription off to save RAM |
| `LOCAL_TRANSCRIBE_MODEL` | `base.en` | Whisper model (`tiny.en` is faster/lighter, `small.en` more accurate). Loaded on first use only |
| `F1_RADIO_ALLOWED_HOSTS` | `livetiming.formula1.com,api.openf1.org` | Hosts that radio audio may be downloaded from |
| `F1_MAX_RADIO_BYTES` | `5242880` | Max audio download size |
| `F1_ENABLE_LIVEF1` | `1` | Live SignalR client on/off |
| `F1_LIVEF1_PRE_SESSION_MIN` / `F1_LIVEF1_POST_SESSION_MIN` | `30` / `30` | Connection window around each session |
| `F1_LIVEF1_ALWAYS_CONNECT` | `0` | Ignore the timetable and stay connected (old behaviour) |
| `CURRENT_F1_YEAR` | follows the calendar | Pin the season shown |
| `OPENF1_BASE_URL` | public API | Point OpenF1 calls at your own proxy (or set `F1_START_LOCAL_OPENF1=1` for `127.0.0.1:8080`) |
| `OPENF1_LOCAL_DIR` | `~/openf1` | Where `app.py` / `start_f1.sh` look for that proxy |
| `F1_START_LOCAL_OPENF1` | `0` | Let `app.py` start the local proxy for you |
| `F1_SPEED_REFRESH_SECONDS` / `F1_LOCATION_REFRESH_SECONDS` / `F1_HEAVY_LIVE_REFRESH_SECONDS` | `1` / `2` / `5` | Live refresh layers. Raise the heavy interval to `10` if OpenF1 returns HTTP 429 |
| `F1_*_FETCH_TTL` | match the intervals | Cache TTLs; must be ≥ the matching refresh interval |

### Protected actions

The app is designed to sit on a public URL, so the expensive actions are limited:

| Action | Public visitors | Admin |
|---|---|---|
| Refresh priors / update bios buttons | Shared cooldown (5 / 10 min) | Any time |
| `POST /api/monte-carlo?fresh=1` (forced re-simulation) | Served from cache | Runs fresh |
| `POST /api/transcribe-radio` | 6 per minute per IP, one transcript at a time, official F1 radio URLs only | Same, plus `force` |
| `GET /api/backtest` | Cached reports only | Can compute |
| `GET /api/routes` | 403 | Allowed |

To act as admin from the browser, set the token once in the dev-tools console:

```js
localStorage.setItem('f1-admin-token', '<your F1_ADMIN_TOKEN>')
```

## The prediction model and how it's validated

`predictions.py` simulates every remaining race lap by lap for thousands of runs at once (NumPy arrays of shape `runs × drivers`). Each run samples weekend setup form, wet races, safety cars, reliability failures and team development drift. Championship probabilities are the share of runs each driver wins.

The variance settings were first tuned by eye, so `backtest.py` checks them against reality:

1. For a finished season, after each round, give the model the real standings and the real remaining calendar.
2. Record the title probability it gives every driver.
3. Score those forecasts against the real champion with the **Brier score** and **log loss**, and compare with two baselines: "the current leader wins" and "probability ∝ points² among drivers still in contention".
4. Show a **reliability table**: forecasts grouped by predicted probability, with how often they came true.

```bash
python scripts/backtest.py --year 2024 --year 2025 --runs 2000
```

This writes `data/backtest_<year>_<runs>.json`, which `GET /api/backtest?year=2025&runs=2000` then serves.

Caveats: the pace and engine priors are tuned for 2026, so past seasons mainly test the standings and variance logic. One season is one outcome from about 24 correlated forecasts, so compare several seasons before drawing conclusions.

Late in a season, `/api/clinch-scenarios` gives the exact answer instead: who is still mathematically alive, and for each finishing position of the leader at the next event, which rival results end the title fight.

## Deploying

`render.yaml` and `Dockerfile` deploy to Render's free tier (512 MB RAM, one gevent worker, so the in-memory rate limits and caches are shared by every request). Render generates `F1_ADMIN_TOKEN` automatically; copy it from the dashboard. If the instance runs out of memory, set `F1_ENABLE_TRANSCRIPTION=0` first.

To share the project, use `git archive` so the virtualenv and caches stay out:

```bash
git archive --format=zip -o ham.zip HEAD
```

## Tests

```bash
pip install pytest
python -m pytest -q tests/
```

The suite uses Flask's test client and doesn't need a running server. Tests that would touch the network work offline too.

## Optional: local OpenF1 stack

`start_f1.sh` starts a local OpenF1 ingestor and query API (from `OPENF1_LOCAL_DIR`) on port 8080, then the dashboard. The dashboard works without it.

## Credits

Track SVGs: see `static/tracks/ATTRIBUTION_TRACK_SVGS.txt`. This project isn't affiliated with Formula 1. F1 data belongs to its respective owners.
