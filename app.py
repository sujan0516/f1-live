import json
import os
import logging
import subprocess
import atexit
import time
from flask import render_template
from f1_app import create_app
from f1_app.config import DATA_DIR, CURRENT_F1_YEAR
from f1_app import standings_refresher
from f1_app import prediction_refresher

app = create_app()

# Load Bootstrap Data
BOOTSTRAP_DATA = json.loads((DATA_DIR / 'bootstrap_data.json').read_text())

def audit_bootstrap_driver_stats(data: dict) -> None:
    logger = logging.getLogger('f1_app')
    driver_db = data.get('DRIVER_DB') or {}
    for name, stats in driver_db.items():
        if not isinstance(stats, dict): continue
        expected = ['starts', 'wins', 'podiums']
        missing = [k for k in expected if k not in stats]
        if missing:
            logger.warning(f"Audit: Driver {name} missing keys {missing}")

audit_bootstrap_driver_stats(BOOTSTRAP_DATA)

# Start background 30-minute standings/priors refresher
standings_refresher.start(BOOTSTRAP_DATA)

# Start background prediction cache daemon (runs after standings settle)
prediction_refresher.start(BOOTSTRAP_DATA)

# Keep career stats and per-driver session updates current after every session
from f1_app import auto_refresh  # noqa: E402
auto_refresh.start()

from f1_app.standings import get_dynamic_bootstrap

# ── Bootstrap cache ──────────────────────────────────────────────────────────
# get_dynamic_bootstrap() makes 3+ external HTTP calls (Jolpica, OpenF1) and
# takes 2-7 seconds. Caching for 5 minutes means repeat page loads are instant
# while standings still update frequently enough for a race dashboard.
_BOOT_CACHE: dict = {}
_BOOT_TTL   = 300.0  # seconds

def _get_boot() -> dict:
    now = time.time()
    if not _BOOT_CACHE or now - _BOOT_CACHE.get('ts', 0.0) > _BOOT_TTL:
        _BOOT_CACHE['data'] = get_dynamic_bootstrap(BOOTSTRAP_DATA)
        _BOOT_CACHE['ts']   = now
    return _BOOT_CACHE['data']

@app.get("/")
def index():
    boot = _get_boot()
    season = int(boot.get("SEASON_YEAR") or CURRENT_F1_YEAR)
    schedule = boot.get("RACE_SCHEDULE") or []
    sprints = sum(1 for r in schedule if isinstance(r, dict) and (r.get("sprint") or r.get("isSprint") or r.get("hasSprint")))
    return render_template(
        "indexsp_python_backend.html",
        bootstrap=boot,
        season=season,          # every year label on the page follows the season automatically
        sprint_count=sprints,
    )

@app.get("/indexsp_python_backend.html")
def index_template_alias():
    return index()

def start_openf1_services():
    # Local OpenF1 proxy is optional. Do not auto-start it by default, because
    # cached local data can make the dashboard look live when the session is paywalled.
    if os.environ.get('F1_START_LOCAL_OPENF1', '0').strip().lower() not in {'1', 'true', 'yes', 'on'}:
        return

    # Only spawn the processes once (in the Werkzeug parent process)
    if os.environ.get('WERKZEUG_RUN_MAIN') == 'true':
        return
        
    logger = logging.getLogger('f1_app')
    logger.info("Starting optional local OpenF1 proxy services in the background...")
    
    openf1_dir = os.path.expanduser(os.environ.get("OPENF1_LOCAL_DIR", "~/openf1"))
    venv_python = os.path.join(openf1_dir, "venv", "bin", "python")
    venv_uvicorn = os.path.join(openf1_dir, "venv", "bin", "uvicorn")
    
    env = os.environ.copy()
    env.setdefault("MONGO_CONNECTION_STRING", "mongodb://localhost:27017")
    
    try:
        # 1. Start Live Ingestor
        ingestor_proc = subprocess.Popen(
            [venv_python, "-m", "openf1.services.ingestor_livetiming.real_time.app"],
            cwd=openf1_dir,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL
        )
        
        # 2. Start Query API
        api_proc = subprocess.Popen(
            [venv_uvicorn, "openf1.services.query_api.app:app", "--port", "8080"],
            cwd=openf1_dir,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL
        )
        
        # Ensure they are killed when dashboard is closed
        def cleanup():
            logger.info("Shutting down OpenF1 proxy services...")
            ingestor_proc.terminate()
            api_proc.terminate()
            
        atexit.register(cleanup)
        logger.info("Optional local OpenF1 proxy services successfully spawned")
    except Exception as e:
        logger.error(f"Failed to start OpenF1 services automatically: {e}")

if __name__ == '__main__':
    # Debug mode (auto-reload + interactive tracebacks) only when asked for.
    # Never enable it on a public host: the debugger allows code execution.
    debug = os.environ.get('F1_DEBUG', '0').strip().lower() in {'1', 'true', 'yes', 'on'}
    start_openf1_services()
    app.run(host='127.0.0.1', port=int(os.environ.get('PORT', 8000)), debug=debug, use_reloader=debug)
