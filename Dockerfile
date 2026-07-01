# ── Stage 1: build dependencies ────────────────────────────────────────────────
FROM python:3.11-slim AS builder

WORKDIR /build

# System deps needed to compile native extensions (numpy, faster-whisper, etc.)
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    gcc \
    libffi-dev \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --upgrade pip \
 && pip install --prefix=/install --no-cache-dir -r requirements.txt


# ── Stage 2: lean runtime image ─────────────────────────────────────────────────
FROM python:3.11-slim

WORKDIR /app

# Runtime system libs (numpy needs libgomp, faster-whisper needs ffmpeg)
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

# Copy installed packages from builder
COPY --from=builder /install /usr/local

# Copy application code
COPY . .

# Remove local virtualenv if accidentally included
RUN rm -rf .venv __pycache__ .pytest_cache .DS_Store

# Create a non-root user for security
RUN useradd -m -u 1001 appuser \
 && chown -R appuser:appuser /app
USER appuser

# Port (Fly.io injects $PORT; default to 8000 locally)
ENV PORT=8000

# Whisper model: use tiny.en on free hosting to save RAM
# Override with LOCAL_TRANSCRIBE_MODEL=small.en for better accuracy
ENV LOCAL_TRANSCRIBE_MODEL=tiny.en

# Expose port
EXPOSE 8000

# --timeout 0 = no per-request timeout; required for long-lived SSE streams
# (live timing, location, speed). A 120s timeout would kill the gevent worker
# mid-stream. Gunicorn's --graceful-timeout still applies on shutdown.
CMD gunicorn app:app \
    --bind "0.0.0.0:${PORT}" \
    --worker-class gevent \
    --workers 1 \
    --worker-connections 500 \
    --timeout 0 \
    --access-logfile - \
    --error-logfile -
