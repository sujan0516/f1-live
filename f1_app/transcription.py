import os
import ssl
import mimetypes
import tempfile
import threading
import importlib
import urllib.parse
import urllib.request
import urllib.error
from typing import Any
from pathlib import Path
from .cache import SimpleCache
import logging
logger = logging.getLogger("f1_app")

TRANSCRIPT_CACHE = SimpleCache(max_size=100, default_ttl=3600.0)

LOCAL_TRANSCRIBE_MODEL = os.getenv('LOCAL_TRANSCRIBE_MODEL', 'base.en')
LOCAL_TRANSCRIBE_DEVICE = os.getenv('LOCAL_TRANSCRIBE_DEVICE', 'auto')
LOCAL_TRANSCRIBE_COMPUTE = os.getenv('LOCAL_TRANSCRIBE_COMPUTE', 'int8')
ENABLE_TRANSCRIPTION = os.getenv('F1_ENABLE_TRANSCRIPTION', '1').strip().lower() in {'1', 'true', 'yes', 'on'}
MAX_AUDIO_BYTES = int(os.getenv('F1_MAX_RADIO_BYTES', str(5 * 1024 * 1024)))  # team radio clips are ~50-300 KB

# Only fetch audio from the hosts that actually serve F1 team radio. Without
# this the endpoint would download any URL a visitor sends (SSRF).
ALLOWED_AUDIO_HOSTS = {
    h.strip().lower() for h in os.getenv(
        'F1_RADIO_ALLOWED_HOSTS',
        'livetiming.formula1.com,api.openf1.org',
    ).split(',') if h.strip()
}

# Whisper is CPU/RAM heavy; never run more than one transcription at a time.
_TRANSCRIBE_SLOTS = threading.BoundedSemaphore(int(os.getenv('F1_TRANSCRIBE_CONCURRENCY', '1')))


def is_allowed_audio_url(url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(url)
    except Exception:
        logger.debug("Suppressed error in %s", __name__, exc_info=True)
        return False
    host = (parsed.hostname or '').lower()
    return parsed.scheme == 'https' and host in ALLOWED_AUDIO_HOSTS and not parsed.username and not parsed.password


class _NoRedirectToOtherHosts(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        if not is_allowed_audio_url(newurl):
            raise urllib.error.HTTPError(newurl, code, 'Redirect to non-allowed host blocked', headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)

_SSL_CTX: ssl.SSLContext | None = None
def _get_ssl_ctx() -> ssl.SSLContext:
    global _SSL_CTX
    if _SSL_CTX is None:
        try:
            import certifi
            _SSL_CTX = ssl.create_default_context(cafile=certifi.where())
        except Exception:
            logger.debug("Suppressed error in %s", __name__, exc_info=True)
            _SSL_CTX = ssl.create_default_context()
    return _SSL_CTX

def http_bytes(url: str, timeout: float = 12.0) -> tuple[bytes, dict[str, str], str]:
    """Download a URL as raw bytes. Returns (data, headers_dict, final_url)."""
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    opener = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=_get_ssl_ctx()), _NoRedirectToOtherHosts()
    )
    with opener.open(req, timeout=timeout) as resp:
        declared = int(resp.headers.get('Content-Length') or 0)
        if declared and declared > MAX_AUDIO_BYTES:
            raise ValueError(f'Audio too large ({declared} bytes)')
        data = resp.read(MAX_AUDIO_BYTES + 1)
        if len(data) > MAX_AUDIO_BYTES:
            raise ValueError('Audio too large')
        headers = {k.lower(): v for k, v in resp.headers.items()}
        final_url = getattr(resp, 'url', url) or url
        return data, headers, final_url

def guess_audio_filename(url: str, headers: dict[str, str] | None = None) -> str:
    """Derive a sensible filename from a URL or Content-Type header."""
    parsed = urllib.parse.urlparse(url)
    name = Path(parsed.path or '').name
    if name:
        return name
    ctype = str((headers or {}).get('content-type') or '').split(';')[0].strip()
    ext = mimetypes.guess_extension(ctype) or '.mp3'
    return f'team_radio{ext}'

def _guess_audio_ext(content_type: str, filename: str) -> str:
    ext = os.path.splitext(filename)[1].lower()
    if ext in {'.mp3', '.wav', '.ogg', '.flac', '.m4a'}:
        return ext
    ctype_map = {
        'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav',
        'audio/ogg': '.ogg', 'audio/flac': '.flac', 'audio/x-flac': '.flac',
        'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a',
    }
    return ctype_map.get(content_type.lower(), '.mp3')

_LOCAL_WHISPER_MODEL = None
_LOCAL_WHISPER_IMPORT_ERROR: str | None = None

def _get_local_whisper_model():
    global _LOCAL_WHISPER_MODEL, _LOCAL_WHISPER_IMPORT_ERROR
    if _LOCAL_WHISPER_MODEL is not None:
        return _LOCAL_WHISPER_MODEL
    if _LOCAL_WHISPER_IMPORT_ERROR is not None:
        raise RuntimeError(_LOCAL_WHISPER_IMPORT_ERROR)
    try:
        mod = importlib.import_module('faster_whisper')
        WhisperModel = getattr(mod, 'WhisperModel')
    except Exception as exc:
        _LOCAL_WHISPER_IMPORT_ERROR = f'faster-whisper not installed: {exc}'
        raise RuntimeError(_LOCAL_WHISPER_IMPORT_ERROR)
    try:
        _LOCAL_WHISPER_MODEL = WhisperModel(
            LOCAL_TRANSCRIBE_MODEL,
            device=LOCAL_TRANSCRIBE_DEVICE,
            compute_type=LOCAL_TRANSCRIBE_COMPUTE,
        )
        return _LOCAL_WHISPER_MODEL
    except Exception as exc:
        raise RuntimeError(f'Could not load transcription model {LOCAL_TRANSCRIBE_MODEL}: {exc}')

def transcribe_audio_locally(audio_bytes: bytes, filename: str, content_type: str = 'audio/mpeg') -> dict[str, Any]:
    """Transcribe audio bytes using the local faster-whisper model."""
    try:
        model = _get_local_whisper_model()
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}
    suffix = _guess_audio_ext(content_type, filename)
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp.write(audio_bytes)
            tmp_path = tmp.name
        segments, info = model.transcribe(
            tmp_path, language='en', vad_filter=True,
            condition_on_previous_text=False, beam_size=5,
        )
        segs, pieces = [], []
        for seg in segments:
            txt = (getattr(seg, 'text', '') or '').strip()
            if txt:
                pieces.append(txt)
            segs.append({'start': float(getattr(seg, 'start', 0.0)), 'end': float(getattr(seg, 'end', 0.0)), 'text': txt})
        text = ' '.join(pieces).strip()
        return {
            'ok': bool(text), 'text': text, 'segments': segs,
            'raw': {'language': getattr(info, 'language', None),
                    'language_probability': getattr(info, 'language_probability', None),
                    'duration': getattr(info, 'duration', None)},
            'source': f'local:{LOCAL_TRANSCRIBE_MODEL}',
        }
    except Exception as exc:
        return {'ok': False, 'error': f'Local transcription failed: {exc}'}
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except Exception:
                logger.debug("Suppressed error in %s", __name__, exc_info=True)
                pass

def transcribe_audio_url(url: str, force: bool = False) -> dict[str, Any]:
    key = str(url or '').strip()
    if not key:
        return {'ok': False, 'error': 'Missing recording URL.'}
    if not ENABLE_TRANSCRIPTION:
        return {'ok': False, 'error': 'Radio transcription is disabled on this server.'}
    if not is_allowed_audio_url(key):
        return {'ok': False, 'error': 'Only official F1 team-radio URLs can be transcribed.'}
    if not force:
        cached = TRANSCRIPT_CACHE.get(key)
        if cached is not None:
            cached_copy = dict(cached)
            cached_copy['cached'] = True
            return cached_copy
    try:
        audio_bytes, headers, final_url = http_bytes(key, timeout=20.0)
    except Exception as exc:
        return {'ok': False, 'error': f'Could not download radio audio: {exc}'}
    if not audio_bytes:
        return {'ok': False, 'error': 'Downloaded radio audio was empty.'}
    filename = guess_audio_filename(final_url, headers)
    content_type = str(headers.get('content-type') or 'audio/mpeg').split(';')[0].strip() or 'audio/mpeg'
    if not _TRANSCRIBE_SLOTS.acquire(blocking=False):
        return {'ok': False, 'busy': True, 'error': 'Another transcript is being generated. Try again in a few seconds.'}
    try:
        result = transcribe_audio_locally(audio_bytes, filename, content_type=content_type)
    finally:
        _TRANSCRIBE_SLOTS.release()
    if result.get('ok'):
        payload = {
            'ok': True,
            'text': str(result.get('text') or '').strip(),
            'source': result.get('source') or f'local:{LOCAL_TRANSCRIBE_MODEL}',
            'cached': False,
            'audioUrl': final_url,
            'filename': filename,
        }
        TRANSCRIPT_CACHE.set(key, payload)
        return payload
    return result
