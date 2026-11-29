#!/bin/bash
# Start the optional local OpenF1 stack plus the dashboard.
#
#   OPENF1_LOCAL_DIR   path to your openf1 checkout   (default: ~/openf1)
#   DASHBOARD_DIR      path to this project           (default: this script's folder)
#
# The dashboard works without the local OpenF1 stack; this is only for
# running your own OpenF1 ingestor + query API on port 8080.
set -euo pipefail

OPENF1_LOCAL_DIR="${OPENF1_LOCAL_DIR:-$HOME/openf1}"
DASHBOARD_DIR="${DASHBOARD_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
export MONGO_CONNECTION_STRING="${MONGO_CONNECTION_STRING:-mongodb://localhost:27017}"

echo "🏁 Starting F1 Dashboard Services..."

if [ -d "$OPENF1_LOCAL_DIR" ]; then
    echo "🟢 Starting OpenF1 local proxy from $OPENF1_LOCAL_DIR"
    (
        cd "$OPENF1_LOCAL_DIR"
        # shellcheck disable=SC1091
        source venv/bin/activate
        if ! pgrep -f "openf1.services.ingestor_livetiming.real_time.app" > /dev/null; then
            python -m openf1.services.ingestor_livetiming.real_time.app > /dev/null 2>&1 &
            echo "   ✅ Live-timing ingestor started."
        else
            echo "   ⚡ Live-timing ingestor already running."
        fi
        if ! pgrep -f "uvicorn openf1.services.query_api.app:app --port 8080" > /dev/null; then
            uvicorn openf1.services.query_api.app:app --port 8080 > /dev/null 2>&1 &
            echo "   ✅ OpenF1 query API started on :8080."
        else
            echo "   ⚡ OpenF1 query API already running."
        fi
    )
else
    echo "ℹ️  $OPENF1_LOCAL_DIR not found — skipping local OpenF1 (optional)."
fi

echo "🟢 Starting F1 Dashboard..."
cd "$DASHBOARD_DIR"
# shellcheck disable=SC1091
source .venv/bin/activate
if ! pgrep -f "python app.py" > /dev/null; then
    python app.py > /dev/null 2>&1 &
    echo "   ✅ Dashboard started on port ${PORT:-8000}."
else
    echo "   ⚡ Dashboard already running."
fi

echo "🏎️  Open http://127.0.0.1:${PORT:-8000}"
