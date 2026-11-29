"""Rate-limit handling: pacing, one retry on 429, last-good-copy fallback."""
from __future__ import annotations

import io
import sys
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from f1_app import http_client  # noqa: E402
from f1_app.cache import API_CACHE  # noqa: E402


class _Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _429():
    return urllib.error.HTTPError("u", 429, "Too Many", {"Retry-After": "0"}, None)


class TestHttpClient(unittest.TestCase):
    def setUp(self):
        API_CACHE.clear()
        http_client.STALE_CACHE.clear()
        self.sleep = mock.patch.object(http_client.time, "sleep", lambda s: None)
        self.sleep.start()

    def tearDown(self):
        self.sleep.stop()

    def test_retries_once_after_429(self):
        calls = iter([_429(), _Resp(b'{"ok": 1}')])

        def fake(req, timeout=None, context=None):
            r = next(calls)
            if isinstance(r, Exception):
                raise r
            return r
        with mock.patch.object(http_client.urllib.request, "urlopen", fake):
            self.assertEqual(http_client.http_json("https://api.jolpi.ca/ergast/f1/x.json"), {"ok": 1})

    def test_serves_last_good_copy_when_blocked(self):
        url = "https://api.jolpi.ca/ergast/f1/y.json"
        with mock.patch.object(http_client.urllib.request, "urlopen", lambda *a, **k: _Resp(b'{"v": 2}')):
            http_client.http_json(url, ttl=0.0)
        API_CACHE.clear()  # TTL expired

        def blocked(*a, **k):
            raise _429()
        with mock.patch.object(http_client.urllib.request, "urlopen", blocked):
            self.assertEqual(http_client.http_json(url), {"v": 2})

    def test_one_429_does_not_block_other_urls(self):
        def fake(req, timeout=None, context=None):
            if req.full_url.endswith("bad.json"):
                raise _429()
            return _Resp(b'{"fine": true}')
        with mock.patch.object(http_client.urllib.request, "urlopen", fake):
            self.assertIsNone(http_client.http_json("https://api.jolpi.ca/ergast/f1/bad.json"))
            self.assertEqual(http_client.http_json("https://api.jolpi.ca/ergast/f1/good.json"), {"fine": True})


if __name__ == "__main__":
    unittest.main()
