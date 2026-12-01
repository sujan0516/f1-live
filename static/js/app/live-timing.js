// live-timing.js — Live timing tab: SSE stream, radio transcripts, source health.
// Classic script sharing global scope; load order is set in the template.

// ═══════════════════════════════════════════════════════════════
//  LIVE TIMING
// ═══════════════════════════════════════════════════════════════
const TYRE_COL = { SOFT: '#e8002d', MEDIUM: '#f5c842', HARD: '#c0c0c0', INTER: '#00d47e', WET: '#0077ff' };
function findTranscriptOutput(root, audioUrl) {
    if (!root || !audioUrl) return null;
    return root.querySelector(`.radio-transcript-output[data-audio-url="${CSS.escape(audioUrl)}"]`);
}

function setTranscriptState(box, html, show = true) {
    if (!box) return;
    box.style.display = show ? 'block' : 'none';
    box.innerHTML = html || '';
}

function wireLiveTimingTranscriptButtons(root) {
    if (!root || root.dataset.transcriptBound === '1') return;
    root.dataset.transcriptBound = '1';
    root.addEventListener('click', async (ev) => {
        const btn = ev.target.closest('.radio-transcript-btn');
        if (!btn) return;
        ev.preventDefault();
        const audioUrl = btn.dataset.audioUrl || '';
        const driver = btn.dataset.driver || 'Driver';
        const box = findTranscriptOutput(root, audioUrl);
        if (!audioUrl) {
            setTranscriptState(box, '<span style="color:var(--red);">Missing audio URL.</span>');
            return;
        }
        if (box && box.dataset.loaded === '1') {
            const visible = box.style.display !== 'none';
            box.style.display = visible ? 'none' : 'block';
            return;
        }
        btn.disabled = true;
        const oldText = btn.textContent;
        btn.textContent = '…';
        setTranscriptState(box, '<span style="color:var(--muted);">Transcribing radio from Python backend…</span>');
        try {
            const data = await apiPost('/api/transcribe-radio', { url: audioUrl, driver });
            if (!data || data.ok === false) throw new Error((data && data.error) || 'Transcription failed');
            const src = (data.source || 'backend').toString().toUpperCase();
            const transcript = (data.text || '').trim();
            if (!transcript) throw new Error('No transcript returned');
            if (box) {
                box.dataset.loaded = '1';
                setTranscriptState(box, `<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;"><span style="font-size:10px;color:var(--green);font-weight:700;letter-spacing:.6px;">TRANSCRIPT · ${src}</span>${data.cached ? '<span style="font-size:9px;color:var(--muted);">cached</span>' : ''}</div><div style="color:var(--txt);">${escHtml(transcript)}</div>`);
            }
        } catch (err) {
            const msg = err && err.message ? err.message : 'Transcription failed';
            setTranscriptState(box, `<span style="color:var(--red);">${escHtml(msg)}</span>`);
        } finally {
            btn.disabled = false;
            btn.textContent = oldText;
        }
    });
}

let liveTimingEventSource = null;

// Called by switchTab() when leaving the Live tab, so the server stream is
// not left running in the background.
function stopLiveTimingStreams() {
    if (liveTimingEventSource) {
        try { liveTimingEventSource.close(); } catch (e) { /* already closed */ }
        liveTimingEventSource = null;
    }
}
async function loadLiveTiming(manual) {
    const cd = document.getElementById('live-content');
    if (manual) cd.innerHTML = '<div class="loading-wrap"><div class="loader"></div><div class="loading-txt">CONNECTING TO PYTHON LIVE API…</div></div>';

    if (liveTimingEventSource) {
        liveTimingEventSource.close();
    }

    liveTimingEventSource = new EventSource('/api/stream');

    liveTimingEventSource.onmessage = function (e) {
        try {
            const data = JSON.parse(e.data);
            if (!data?.ok) throw new Error(data?.error || 'Live timing unavailable');
            document.getElementById('live-panel-sub').textContent = `${(data.sessionName || 'Race').toUpperCase()}${data.isLive ? ' · 🔴 LIVE' : ' · FINAL'}`;
            stamp('live');
            cd.innerHTML = data.contentHtml || '<div class="ai-box"><div class="ai-box-hdr">LIVE TIMING</div><div class="ai-txt">No live content.</div></div>';
            wireLiveTimingTranscriptButtons(cd);
            startSpeedStream();
            updateFreshnessLabel('fresh-heavy', data.generatedAt, data.cachedFrame ? 'cached' : 'live');
            if (!data.isLive) {
                liveTimingEventSource.close();
                // Race has ended — check if the current track is now done and advance if so
                const curCode = normalizeTrackCode(selectedRaceCode || activeTrackCode || '');
                const schedEntry = curCode ? RACE_SCHEDULE.find(r => normalizeTrackCode(r.n) === curCode) : null;
                if (schedEntry && schedEntry.done) {
                    console.log(`[F1] Session ended and ${curCode} is marked done — advancing to next race.`);
                    selectedRaceCode = null;
                    activeTrackCode = null;
                    const newCode = getActiveTrackCode();
                    activeTrackCode = newCode;
                    resetLiveTrackMap();
                    loadTrackShape(true);
                }
            }
        } catch (err) {
            console.error("SSE parse error", err);
        }
    };

    liveTimingEventSource.onerror = function () {
        liveTimingEventSource.close();
        if (!liveTimingInterval) liveTimingInterval = setInterval(() => loadLiveTimingPolling(false), 5000);
    };
}

let displayedRaceControl = new Set();
let loadedLiveTiming = false;

function showToast(title, msg, type = 'default') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `f1-toast ${type}`;

    toast.innerHTML = `
        <div class="f1-toast-title">${escapeHtml(title)}</div>
        <div class="f1-toast-msg">${escapeHtml(msg)}</div>
    `;
    container.appendChild(toast);

    setTimeout(() => {
        if (toast.parentNode === container) {
            container.removeChild(toast);
        }
    }, 5500);
}

async function loadLiveTimingPolling(manual) {
    const cd = document.getElementById('live-content');
    if (manual) cd.innerHTML = '<div class="loading-wrap"><div class="loader"></div><div class="loading-txt">CONNECTING TO PYTHON LIVE API…</div></div>';
    try {
        const data = await apiGet('/api/live-timing');
        if (!data?.ok) throw new Error(data?.error || 'Live timing unavailable');

        if (data.contentHtml) {
            const temp = document.createElement('div');
            temp.innerHTML = data.contentHtml;
            const msgs = temp.querySelectorAll('.rc-msg');
            msgs.forEach(m => {
                const text = m.textContent.trim();
                if (!displayedRaceControl.has(text)) {
                    if (loadedLiveTiming) {
                        showToast('RACE CONTROL', text, text.toLowerCase().includes('pit') ? 'pit' : 'default');
                    }
                    displayedRaceControl.add(text);
                }
            });

            let dramaScore = 0;
            let dramaReasons = [];
            const gaps = temp.querySelectorAll('.timing-gap');
            gaps.forEach(g => {
                const val = parseFloat(g.textContent.replace('+', ''));
                if (!isNaN(val) && val > 0 && val < 1.0) {
                    dramaScore += 10;
                    const driver = g.parentElement.querySelector('.timing-driver')?.textContent;
                    if (driver && dramaReasons.length < 2) dramaReasons.push(`${driver} in DRS (<1s)`);
                }
            });

            if (msgs.length > 0) {
                const lastMsg = msgs[0].textContent;
                if (lastMsg.toLowerCase().includes('safety car') || lastMsg.toLowerCase().includes('yellow') || lastMsg.toLowerCase().includes('pit') || lastMsg.toLowerCase().includes('flag')) {
                    dramaScore += 25;
                    dramaReasons.unshift(`Race Control: ${lastMsg.replace(/^[0-9:]+\s*/, '').substring(0, 40)}`);
                }
            }

            const ekg = document.getElementById('ekg-line');
            const dot = document.getElementById('drama-dot');
            const levelTxt = document.getElementById('drama-level');
            const feedTxt = document.getElementById('drama-feed');

            if (ekg && dot) {
                if (dramaScore > 15) {
                    levelTxt.textContent = 'HIGH'; levelTxt.style.color = 'var(--red)';
                    dot.style.background = 'var(--red)'; dot.style.animation = 'drama-pulse 0.8s infinite';
                    ekg.style.stroke = 'var(--red)'; ekg.style.animationDuration = '0.5s';
                    feedTxt.innerHTML = `<strong>DRAMA:</strong> ${dramaReasons.join(' | ')}`;
                    feedTxt.style.color = 'var(--red)';
                } else if (dramaScore > 0) {
                    levelTxt.textContent = 'MEDIUM'; levelTxt.style.color = 'var(--gold)';
                    dot.style.background = 'var(--gold)'; dot.style.animation = 'none';
                    ekg.style.stroke = 'var(--gold)'; ekg.style.animationDuration = '1.0s';
                    feedTxt.textContent = `Action building: ${dramaReasons.join(' | ')}`;
                    feedTxt.style.color = 'var(--gold)';
                } else {
                    levelTxt.textContent = 'LOW'; levelTxt.style.color = 'var(--green)';
                    dot.style.background = 'var(--green)'; dot.style.animation = 'none';
                    ekg.style.stroke = 'var(--green)'; ekg.style.animationDuration = '2.0s';
                    feedTxt.textContent = 'Race is calm. Waiting for action...';
                    feedTxt.style.color = 'var(--text)';
                }
            }

            loadedLiveTiming = true;
        }
        document.getElementById('live-panel-sub').textContent = `${(data.sessionName || 'Race').toUpperCase()}${data.isLive ? ' · 🔴 LIVE' : ' · FINAL'}`;
        stamp('live');
        cd.innerHTML = data.contentHtml || '<div class="ai-box"><div class="ai-box-hdr">LIVE TIMING</div><div class="ai-txt">No live content.</div></div>';
        wireLiveTimingTranscriptButtons(cd);
        startSpeedStream();
        updateFreshnessLabel('fresh-heavy', data.generatedAt, data.cachedFrame ? 'cached' : 'live');
        if (data.isLive) {
            if (!liveTimingInterval) liveTimingInterval = setInterval(() => loadLiveTimingPolling(false), 5000);
        } else {
            clearInterval(liveTimingInterval); liveTimingInterval = null;
        }
    } catch (e) {
        clearInterval(liveTimingInterval); liveTimingInterval = null;
        cd.innerHTML = `<div class="ai-box"><div class="ai-box-hdr"><div class="ai-dot">!</div>PYTHON LIVE API UNAVAILABLE</div><div class="ai-txt"><p>No live session found or the backend could not retrieve OpenF1 data.</p></div></div>`;
    }
}

function isDrsOpen(v) {
    const n = Number(v || 0);
    return [10, 12, 14].includes(n);
}

function formatAgo(ts) {
    if (!ts) return 'unknown';
    const seconds = Math.max(0, Math.round((Date.now() / 1000) - Number(ts)));
    if (seconds < 2) return 'just now';
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    return `${Math.round(minutes / 60)}h ago`;
}

function updateFreshnessLabel(id, ts, mode) {
    const el = document.getElementById(id);
    if (!el) return;
    const status = mode === 'cached' ? 'CACHED' : 'LIVE';
    el.textContent = `${status} · ${formatAgo(ts)}`;
    el.style.color = mode === 'cached' ? 'var(--gold)' : 'var(--green)';
}

let speedEventSource = null;
function stopSpeedStream() {
    if (speedEventSource) {
        speedEventSource.close();
        speedEventSource = null;
    }
}

let locationEventSource = null;
let trackShapeRefreshTimer = null;
let trackShapeLoadedForSession = null;

function driverNameByNumber(num) {
    const n = String(num || '');
    const found = (liveDrivers || []).find(d => String(d.driverNumber || d.driver_number || d.number || '') === n);
    if (found) return found.name || found.full_name || `#${n}`;
    return `#${n}`;
}

function driverTeamByNumber(num) {
    const n = String(num || '');
    const found = (liveDrivers || []).find(d => String(d.driverNumber || d.driver_number || d.number || '') === n);
    return found?.team || found?.team_name || '';
}

function svgPointsString(points) {
    return (points || []).map(p => `${Number(p.px).toFixed(1)},${Number(p.py).toFixed(1)}`).join(' ');
}

async function loadStaticTrackFallback(trackCode) {
    const svg = document.getElementById('live-track-svg');
    const empty = document.getElementById('live-track-empty');
    if (!svg || !trackCode) return false;
    const code = normalizeTrackCode(trackCode);
    if (!TRACK_CODES.includes(code)) { console.warn(`Unsupported track code: ${code}`); return false; }
    try {
        const res = await fetch(`/tracks/${code}.svg`, { cache: 'no-cache' });
        if (!res.ok) { console.warn(`Static SVG not found for ${code}: /tracks/${code}.svg`); return false; }
        const text = await res.text();
        svg.innerHTML = text;
        if (empty) empty.style.display = 'none';
        const status = document.getElementById('live-map-status');
        if (status) status.textContent = `${code} · ${TRACK_NAMES[code] || 'static track'}`;
        activeTrackCode = code;
        trackShapeLoadedForKey = `static:${code}`;
        return true;
    } catch (e) { console.warn(`Static track fallback failed for ${code}:`, e); return false; }
}

async function loadTrackShape(force = false) {
    const trackCode = getActiveTrackCode();
    try {
        const data = await apiGet(`/api/track-shape?trackCode=${encodeURIComponent(trackCode)}`);
        const returnedCode = normalizeTrackCode(data?.trackCode || trackCode);
        const shapeKey = `${data?.sessionKey || 'static'}:${returnedCode}`;
        if (!data?.ok || !Array.isArray(data.points) || !data.points.length) {
            const fallbackOk = await loadStaticTrackFallback(trackCode);
            if (!fallbackOk) {
                const empty = document.getElementById('live-track-empty');
                if (empty) { empty.style.display = 'flex'; empty.textContent = `No track shape available for ${trackCode}`; }
                const status = document.getElementById('live-map-status');
                if (status) status.textContent = `${trackCode} · no track data`;
            }
            return;
        }
        if (!force && trackShapeLoadedForKey === shapeKey) return;
        activeTrackCode = returnedCode;
        trackShapeLoadedForKey = shapeKey;
        const svg = document.getElementById('live-track-svg');
        if (svg && data.viewBox) {
            svg.setAttribute('viewBox', `0 0 ${data.viewBox.width || 1000} ${data.viewBox.height || 700}`);
            svg.innerHTML = `<polyline id="live-track-outline" class="live-track-outline" points=""></polyline>`;
        }
        const outline = document.getElementById('live-track-outline');
        const empty = document.getElementById('live-track-empty');
        if (outline) outline.setAttribute('points', svgPointsString(data.points));
        if (empty) empty.style.display = 'none';
        const status = document.getElementById('live-map-status');
        if (status) status.textContent = `${returnedCode} · actual OpenF1 shape`;
    } catch (e) {
        console.warn('Track shape unavailable:', e);
        const fallbackOk = await loadStaticTrackFallback(trackCode);
        if (!fallbackOk) {
            const status = document.getElementById('live-map-status');
            if (status) status.textContent = `${trackCode} · track unavailable`;
        }
    }
}

function startLocationStream() {
    stopLocationStream();
    const map = document.getElementById('live-track-map');
    if (!map) return;
    activeTrackCode = getActiveTrackCode();
    resetLiveTrackMap();
    loadTrackShape(true);
    trackShapeRefreshTimer = setInterval(() => {
        if (typeof activeTab !== 'undefined' && activeTab !== 'live') {
            clearInterval(trackShapeRefreshTimer); trackShapeRefreshTimer = null; return;
        }
        loadTrackShape(false);
    }, 60000);
    locationEventSource = new EventSource('/api/location-stream');
    locationEventSource.onmessage = function (e) {
        try {
            if (typeof activeTab !== 'undefined' && activeTab !== 'live') { stopLocationStream(); return; }
            const data = JSON.parse(e.data);
            const status = document.getElementById('live-map-status');
            // Only update the active track from the stream when there's a real live session.
            // If isLive is false the stream returns the last completed race's track — ignore it.
            if (data?.trackCode && data?.isLive) {
                const streamCode = normalizeTrackCode(data.trackCode);
                if (streamCode !== normalizeTrackCode(activeTrackCode)) {
                    activeTrackCode = streamCode; selectedRaceCode = streamCode;
                    resetLiveTrackMap(); loadTrackShape(true);
                }
            }
            if (!data?.ok || !Array.isArray(data.cars)) {
                if (status) status.textContent = `${getActiveTrackCode()} · no live location`;
                return;
            }
            if (status) {
                status.textContent = data.trackShapeAvailable
                    ? `${getActiveTrackCode()} · actual track · ${data.cachedFrame ? 'cached' : 'live'} · ${formatAgo(data.generatedAt)}`
                    : `${getActiveTrackCode()} · location only · ${data.cachedFrame ? 'cached' : 'live'} · ${formatAgo(data.generatedAt)}`;
            }
            renderLiveCarDots(data.cars);
        } catch (err) { console.warn('Location stream parse error:', err); }
    };
    locationEventSource.onerror = function () {
        const status = document.getElementById('live-map-status');
        if (status) status.textContent = `${getActiveTrackCode()} · location stream error`;
        stopLocationStream();
    };
}

function stopLocationStream() {
    if (locationEventSource) { locationEventSource.close(); locationEventSource = null; }
    if (trackShapeRefreshTimer) { clearInterval(trackShapeRefreshTimer); trackShapeRefreshTimer = null; }
}

function renderLiveCarDots(cars) {
    const layer = document.getElementById('live-car-layer');
    if (!layer) return;
    cars.forEach(car => {
        const dn = car.driverNumber;
        if (dn == null) return;
        let dot = document.getElementById(`car-dot-${dn}`);
        const name = driverNameByNumber(dn);
        const team = driverTeamByNumber(dn);
        const color = getTC(team);
        if (!dot) {
            dot = document.createElement('div');
            dot.id = `car-dot-${dn}`;
            dot.className = 'car-dot';
            dot.innerHTML = `<span>${escapeHtml(dn)}</span><div class="car-tip"></div>`;
            layer.appendChild(dot);
        }
        dot.style.left = `${Math.max(1, Math.min(99, (Number(car.px || 0) / 1000) * 100))}%`;
        dot.style.top = `${Math.max(1, Math.min(99, (Number(car.py || 0) / 700) * 100))}%`;
        dot.style.background = color || 'var(--red)';
        dot.style.boxShadow = `0 0 10px ${color || 'var(--red)'}`;
        const tip = dot.querySelector('.car-tip');
        if (tip) {
            tip.textContent = `${name} · ${team || 'Team'} · ${getActiveTrackCode()} · ${car.date || ''}`;
        }
    });
}

function startSpeedStream() {
    if (speedEventSource) return;
    speedEventSource = new EventSource('/api/speed-stream');
    speedEventSource.onmessage = function (e) {
        try {
            const data = JSON.parse(e.data);
            if (!data?.ok || !Array.isArray(data.speeds)) return;
            data.speeds.forEach(row => {
                const speedEl = document.getElementById(`speed-${row.driverNumber}`);
                const gearEl = document.getElementById(`gear-${row.driverNumber}`);
                const speedSnapEl = document.getElementById(`speed-snap-${row.driverNumber}`);
                const gearSnapEl = document.getElementById(`gear-snap-${row.driverNumber}`);
                const tBarEl = document.getElementById(`throttle-bar-${row.driverNumber}`);
                const bBarEl = document.getElementById(`brake-bar-${row.driverNumber}`);

                if (speedEl) {
                    speedEl.textContent = row.speed;
                    speedEl.title = `Latest OpenF1 telemetry: ${row.date || ''}`;
                }
                if (speedSnapEl) speedSnapEl.textContent = row.speed;
                if (gearSnapEl) gearSnapEl.textContent = row.gear;
                if (gearEl) gearEl.textContent = row.gear;
                if (tBarEl) tBarEl.style.width = `${row.throttle}%`;
                if (bBarEl) bBarEl.style.width = `${row.brake}%`;
            });
            const luLive = document.getElementById('lu-live');
            if (luLive) luLive.textContent = new Date().toLocaleTimeString();
            updateFreshnessLabel('fresh-speed', data.generatedAt, data.cachedFrame ? 'cached' : 'live');
        } catch (err) { console.error('Speed stream parse error', err); }
    };
    speedEventSource.onerror = function () { stopSpeedStream(); };
}

async function loadSourceHealth() {
    try {
        const data = await apiGet('/api/source-health');
        if (data?.ok && data.sources) {
            Object.entries(data.sources).forEach(([src, info]) => {
                const status = info.status || 'error';
                // Map to CSS class: ok=green, optional=muted/grey, error=red, loading=loading
                const cssClass = status === 'ok' ? 'ok'
                    : status === 'optional' ? 'optional'
                        : 'error';
                const label = info.label || src;
                const note = info.note || info.error || '';
                const latency = info.latency_ms != null ? `${info.latency_ms}ms` : '';
                const tip = `${label}: ${status.toUpperCase()}${latency ? ' · ' + latency : ''}${note ? ' · ' + note : ''}`;

                // Update header dots
                const headerEl = document.getElementById(`status-${src}`);
                if (headerEl) {
                    headerEl.className = `api-dot ${cssClass}`;
                    headerEl.title = tip;
                }
                // Update live timing panel dots
                const healthEl = document.getElementById(`health-${src}`);
                if (healthEl) {
                    healthEl.className = `api-dot ${cssClass}`;
                    healthEl.title = tip;
                }
            });
        }
    } catch (e) { console.warn('source-health fetch failed', e); }
}
setInterval(loadSourceHealth, 30000);
setTimeout(loadSourceHealth, 2000);



// ── Between sessions: show what's next instead of an empty map ───────────
let _offSessionTimer = null;
let _offSessionTarget = null;

function _fmtCountdown(ms) {
    if (ms <= 0) return 'Starting now';
    const d = Math.floor(ms / 86400000), h = Math.floor(ms % 86400000 / 3600000),
        m = Math.floor(ms % 3600000 / 60000), s = Math.floor(ms % 60000 / 1000);
    return d ? `${d}d ${h}h ${String(m).padStart(2, '0')}m` : `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

function _localTime(iso) {
    try {
        return new Date(iso).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return iso; }
}

async function renderOffSession() {
    const card = document.getElementById('offsession-card');
    const map = document.getElementById('live-map-card');
    const drama = document.getElementById('drama-index-card');
    if (!card) return;
    let ctx;
    try { ctx = await apiGet('/api/race-context'); } catch (e) { return; }
    const live = !!(ctx && ctx.isLive);
    card.hidden = live;
    if (map) map.style.display = live ? '' : 'none';
    if (drama) drama.style.display = live ? '' : 'none';
    if (live) { clearInterval(_offSessionTimer); return; }

    const next = ctx.nextSession;
    const nextRace = (ctx.schedule || []).find(r => r.next) || {};
    document.getElementById('offsession-next').textContent = next
        ? `${next.meetingName || nextRace.f || ''} · ${next.sessionName}`
        : (ctx.nextRace ? ctx.nextRace.name : 'Season complete');
    _offSessionTarget = next && next.dateStart ? new Date(next.dateStart).getTime() : null;

    const tt = document.getElementById('offsession-timetable');
    const sessions = (nextRace.sessions || []).filter(s => s.dateStart);
    tt.innerHTML = sessions.length ? sessions.map(s => {
        const done = new Date(s.dateEnd || s.dateStart).getTime() < Date.now();
        return `<div class="offsession-row${done ? ' done' : ''}"><span>${escHtml(s.name)}</span><span>${escHtml(_localTime(s.dateStart))}</span></div>`;
    }).join('') : '';

    clearInterval(_offSessionTimer);
    const tick = () => {
        const el = document.getElementById('offsession-countdown');
        if (el) el.textContent = _offSessionTarget ? _fmtCountdown(_offSessionTarget - Date.now()) : '—';
        if (_offSessionTarget && _offSessionTarget - Date.now() < -60000) renderOffSession();  // session started
    };
    tick();
    _offSessionTimer = setInterval(tick, 1000);

    try {
        const last = await apiGet('/api/last-ended-session');
        const rows = (last && last.rows || []).slice(0, 3);
        document.getElementById('offsession-last-title').textContent =
            `LAST SESSION · ${(last.meetingName || '').toUpperCase()} ${(last.sessionName || '').toUpperCase()}`.trim();
        document.getElementById('offsession-last').innerHTML = rows.length ? rows.map(r =>
            `<div class="offsession-podium"><span class="offsession-pos">P${escHtml(r.position)}</span>
             <span class="offsession-name" style="border-left:3px solid ${getTC(r.team)};">${escHtml(r.name)}</span>
             <span class="offsession-time">${escHtml(r.time || '')}</span></div>`).join('')
            : `<div class="offsession-muted">${escHtml(last && last.message || 'Results not available yet.')}</div>`;
    } catch (e) { /* keep previous */ }
    try {
        const cl = await apiGet('/api/clinch-scenarios');
        document.getElementById('offsession-title-status').textContent = cl && cl.headline ? cl.headline : '';
    } catch (e) { /* optional */ }
}
