#!/bin/bash

echo "🏁 Starting F1 Dashboard Services..."

# 1. Start the OpenF1 Local Proxy & Live Ingestor
echo "🟢 Starting OpenF1 Local Proxy..."
cd ~/Downloads/openf1
source venv/bin/activate
export MONGO_CONNECTION_STRING="mongodb://localhost:27017"

# Check if ingestor is already running, if not, start it
if ! pgrep -f "openf1.services.ingestor_livetiming.real_time.app" > /dev/null; then
    python -m openf1.services.ingestor_livetiming.real_time.app > /dev/null 2>&1 &
    echo "   ✅ Live-Timing Websocket Ingestor started in background."
else
    echo "   ⚡ Live-Timing Websocket Ingestor is already running."
fi

# Check if Uvicorn is already running on port 8080, if not, start it
if ! pgrep -f "uvicorn openf1.services.query_api.app:app --port 8080" > /dev/null; then
    uvicorn openf1.services.query_api.app:app --port 8080 > /dev/null 2>&1 &
    echo "   ✅ OpenF1 Query API started in background."
else
    echo "   ⚡ OpenF1 Query API is already running."
fi

# 2. Start your F1 Dashboard (if not already running)
echo "🟢 Starting F1 Dashboard Server..."
cd ~/Downloads/ham\ 2
source .venv/bin/activate
if ! pgrep -f "app.py" > /dev/null; then
    python app.py > /dev/null 2>&1 &
    echo "   ✅ Dashboard started on port 8000."
else
    echo "   ⚡ Dashboard is already running."
fi

echo "🏎️  ALL SYSTEMS GO! Open http://127.0.0.1:8000 in your browser."
