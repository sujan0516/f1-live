import json
import logging
import ssl
import urllib.error
import urllib.request
import time
from typing import Any, Optional
from .cache import API_CACHE, mark_source_error, mark_source_ok
from .config import (
    OPENF1_SPEED_FETCH_TTL,
    OPENF1_LOCATION_FETCH_TTL,
    OPENF1_HEAVY_FETCH_TTL,
    WEATHER_FETCH_TTL,
    STANDINGS_FETCH_TTL,
)

logger = logging.getLogger("f1_app")

def source_for_url(url: str) -> str:
    if "openf1" in url or "127.0.0.1:8080" in url or "localhost:8080" in url:
        return "openf1"
    if "jolpi" in url or "ergast" in url:
        return "jolpica"
    if "meteo" in url or "weather" in url:
        return "weather"
    return "unknown"

def build_ssl_context() -> ssl.SSLContext:
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        return ssl.create_default_context()

SSL_CTX = build_ssl_context()

def ttl_for_url(url: str) -> float:
    # Static/slow-changing endpoints get long TTLs to reduce OpenF1 rate-limit pressure (audit §7)
    if '/sessions' in url or '/meetings' in url:
        return 300.0  # sessions don't change mid-race-weekend
    if '/drivers' in url or '/standings' in url or 'championship' in url:
        return STANDINGS_FETCH_TTL  # already 60 s by default
    if 'meteo' in url or 'weather' in url:
        return WEATHER_FETCH_TTL
    if '/car_data' in url:
        return OPENF1_SPEED_FETCH_TTL
    if '/location' in url:
        return OPENF1_LOCATION_FETCH_TTL
    return OPENF1_HEAVY_FETCH_TTL

import threading

_URL_LOCKS = {}
_URL_LOCKS_LOCK = threading.Lock()

def _get_url_lock(url: str) -> threading.Lock:
    with _URL_LOCKS_LOCK:
        if url not in _URL_LOCKS:
            _URL_LOCKS[url] = threading.Lock()
        return _URL_LOCKS[url]

# Minimum gap between requests to the same API, so bursts (a page load fans
# out to many endpoints) stay under the providers' rate limits:
# Jolpica ≈ 4 req/s, OpenF1 public ≈ 3 req/s.
_MIN_INTERVAL = {"jolpica": 0.28, "openf1": 0.36}
_PACE_LOCKS: dict[str, threading.Lock] = {}
_LAST_REQUEST: dict[str, float] = {}
_MAX_RETRY_WAIT = 5.0

# Last good response per URL, kept long after its TTL, served when a fetch fails.
from .cache import SimpleCache  # noqa: E402
STALE_CACHE = SimpleCache(max_size=3000, default_ttl=6 * 3600.0)


def _pace(source: str) -> None:
    gap = _MIN_INTERVAL.get(source)
    if not gap:
        return
    with _URL_LOCKS_LOCK:
        lock = _PACE_LOCKS.setdefault(source, threading.Lock())
    with lock:
        wait = _LAST_REQUEST.get(source, 0.0) + gap - time.time()
        if wait > 0:
            time.sleep(wait)
        _LAST_REQUEST[source] = time.time()


def http_json(url: str, timeout: float = 8.0, use_cache: bool = True, ttl: Optional[float] = None) -> Any:
    source = source_for_url(url)
    if use_cache:
        cached = API_CACHE.get(url)
        if cached is not None:
            return cached

    lock = _get_url_lock(url) if use_cache else None
    if lock:
        with lock:
            cached = API_CACHE.get(url)  # another request may have just fetched it
            if cached is not None:
                return cached
            return _do_fetch(url, timeout, use_cache, ttl, source)
    return _do_fetch(url, timeout, use_cache, ttl, source)


def _retry_after(e: urllib.error.HTTPError) -> float:
    try:
        return min(_MAX_RETRY_WAIT, max(0.5, float(e.headers.get("Retry-After") or 1.0)))
    except Exception:
        return 1.0


def _stale(url: str, why: str) -> Any:
    data = API_CACHE.get(url)
    if data is None:
        data = STALE_CACHE.get(url)
    if data is not None:
        logger.info("%s — serving last good copy of %s", why, url)
    return data


def _do_fetch(url: str, timeout: float, use_cache: bool, ttl: Optional[float], source: str) -> Any:
    for attempt in (1, 2):
        try:
            _pace(source)
            req = urllib.request.Request(url, headers={"User-Agent": "F1Dashboard/1.0 (+https://github.com/sujan0516/ham-f1-live)"})
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            mark_source_ok(source)
            if use_cache:
                API_CACHE.set(url, data, ttl=ttl if ttl is not None else ttl_for_url(url))
            STALE_CACHE.set(url, data)
            return data
        except urllib.error.HTTPError as e:
            if e.code == 429:
                mark_source_error(source, e, is_429=True)
                if attempt == 1:
                    wait = _retry_after(e)
                    logger.info("429 from %s; retrying once in %.1fs", source, wait)
                    time.sleep(wait)
                    continue
                return _stale(url, f"429 from {source}")
            if e.code == 404:
                return None
            mark_source_error(source, e)
            logger.warning("HTTP %s fetching %s", e.code, url)
            return _stale(url, f"HTTP {e.code}")
        except Exception as e:
            mark_source_error(source, e)
            if "Connection refused" in str(e):
                logger.debug("Fetch failed for %s: connection refused", url)
            else:
                logger.warning("Fetch failed for %s: %s", url, e)
            return _stale(url, "Fetch failed")
    return None


def safe_http_json(url: str, timeout: float = 8.0, use_cache: bool = True, ttl: Optional[float] = None) -> Any:
    try:
        return http_json(url, timeout=timeout, use_cache=use_cache, ttl=ttl)
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        return None
