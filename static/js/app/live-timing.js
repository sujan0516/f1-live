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
            (data.drivers || []).forEach(d => {
                const n = String(d.driverNumber ?? '');
                if (n) liveTimingByNumber[n] = d;
            });
            document.getElementById('live-panel-sub').textContent = `${(data.sessionName || 'Race').toUpperCase()}${data.isReplay ? ' · ▶ REPLAY' : data.isLive ? ' · 🔴 LIVE' : ' · FINAL'}`;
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

// Car number → {name, abbr, team, teamColour} from the live timing feed.
const liveTimingByNumber = {};

function driverNameByNumber(num) {
    const n = String(num || '');
    if (liveTimingByNumber[n]) return liveTimingByNumber[n].name || `#${n}`;
    const found = (liveDrivers || []).find(d => String(d.driverNumber || d.driver_number || d.number || '') === n);
    if (found) return found.name || found.full_name || `#${n}`;
    return `#${n}`;
}

function driverTeamByNumber(num) {
    const n = String(num || '');
    if (liveTimingByNumber[n]) return liveTimingByNumber[n].team || '';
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

// When the live feed draws the outline from the cars' path, it owns the map.
let streamOutlineVersion = null;
let streamMode = false;

// Outline and cars live in one SVG (viewBox 1000×700), so they stay aligned
// at any screen size — the SVG scales both the same way.
function ensureStreamSvg() {
    const svg = document.getElementById('live-track-svg');
    if (!svg) return null;
    if (!document.getElementById('live-car-group') || svg.getAttribute('viewBox') !== '0 0 1000 700') {
        svg.setAttribute('viewBox', '0 0 1000 700');
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        svg.innerHTML = '<polyline id="live-track-outline" class="live-track-outline" points=""></polyline><g id="live-car-group"></g>';
        streamOutlineVersion = null;  // map was rebuilt; the outline must be redrawn
        for (const k in carAnim) delete carAnim[k];
    }
    const layer = document.getElementById('live-car-layer');
    if (layer) layer.innerHTML = '';  // HTML dots are only used for the old fallback map
    return svg;
}

// ── Smooth car motion ──────────────────────────────────────────────
// Positions arrive a few times a second. Between updates each car glides
// from where it is to its new spot over the measured update interval. Once
// the track is traced, the glide follows the track line, so cars take the
// corners instead of cutting across them.
const carAnim = {};           // driverNumber → {from, to, t0, dur, cur}
let lastFrameAt = 0;
let frameGap = 250;           // ms between updates (smoothed)
let trackPath = null;         // {pts, cum, len} for the traced outline
let animRunning = false;

function setTrackPath(points) {
    if (!Array.isArray(points) || points.length < 20) { trackPath = null; return; }
    const pts = points.map(p => Array.isArray(p) ? [Number(p[0]), Number(p[1])] : [Number(p.px), Number(p.py)]);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
        cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    }
    trackPath = { pts, cum, len: cum[cum.length - 1] };
}

// Distance along the track of the closest point to (x, y), and how far off it is.
function projectOnTrack(x, y) {
    const { pts, cum } = trackPath;
    let best = { s: 0, d: Infinity };
    for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
        const px = ax + u * dx, py = ay + u * dy, d = Math.hypot(x - px, y - py);
        if (d < best.d) best = { s: cum[i - 1] + u * (cum[i] - cum[i - 1]), d };
    }
    return best;
}

function pointAt(s) {
    const { pts, cum, len } = trackPath;
    s = ((s % len) + len) % len;
    let lo = 1, hi = cum.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < s) lo = m + 1; else hi = m; }
    const seg = cum[lo] - cum[lo - 1] || 1, u = (s - cum[lo - 1]) / seg;
    const [ax, ay] = pts[lo - 1], [bx, by] = pts[lo];
    return [ax + u * (bx - ax), ay + u * (by - ay)];
}

const ON_TRACK = 30;  // viewBox units; farther than this (e.g. pit lane) → straight-line glide

function glidePosition(a, k) {
    const { from, to } = a;
    if (trackPath && from && to) {
        const pf = projectOnTrack(from[0], from[1]), pt = projectOnTrack(to[0], to[1]);
        if (pf.d < ON_TRACK && pt.d < ON_TRACK) {
            let ds = pt.s - pf.s;
            const L = trackPath.len;
            if (ds < -L / 2) ds += L;       // crossed the start/finish line
            else if (ds > L / 2) ds -= L;
            return pointAt(pf.s + ds * k);
        }
    }
    return [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k];
}

function animateCars(now) {
    let moving = false;
    for (const dn in carAnim) {
        const a = carAnim[dn];
        const k = Math.min(1, (now - a.t0) / a.dur);
        const [x, y] = k >= 1 ? a.to : glidePosition(a, k);
        a.cur = [x, y];
        if (k < 1) moving = true;
        const g = document.getElementById(`car-svg-${dn}`);
        if (g) g.setAttribute('transform', `translate(${x.toFixed(1)},${y.toFixed(1)})`);
    }
    if (moving) requestAnimationFrame(animateCars);
    else animRunning = false;
}

function renderStreamCars(cars) {
    if (!ensureStreamSvg()) return;
    const group = document.getElementById('live-car-group');
    const seen = new Set();
    const now = performance.now();
    if (lastFrameAt) {
        const gap = Math.max(100, Math.min(now - lastFrameAt, 3000));
        frameGap = frameGap * 0.7 + gap * 0.3;
    }
    lastFrameAt = now;
    cars.forEach(car => {
        const dn = String(car.driverNumber ?? '');
        if (!dn) return;
        seen.add(dn);
        let g = document.getElementById(`car-svg-${dn}`);
        const info = liveTimingByNumber[dn] || {};
        const color = info.teamColour || getTC(info.team || driverTeamByNumber(dn)) || '#e10600';
        if (!g) {
            g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            g.setAttribute('id', `car-svg-${dn}`);
            g.setAttribute('class', 'car-svg');
            g.innerHTML = `<circle r="19"></circle><text text-anchor="middle" dy="5"></text><title></title>`;
            group.appendChild(g);
        }
        const target = [Number(car.px), Number(car.py)];
        const a = carAnim[dn];
        if (!a || !a.cur || Math.hypot(target[0] - a.cur[0], target[1] - a.cur[1]) > 400) {
            // First sighting or a big jump (seek, new session): place it directly.
            carAnim[dn] = { from: target, to: target, t0: now, dur: 1, cur: target };
            g.setAttribute('transform', `translate(${target[0].toFixed(1)},${target[1].toFixed(1)})`);
        } else {
            carAnim[dn] = { from: a.cur, to: target, t0: now, dur: frameGap * 1.05, cur: a.cur };
        }
        const c = g.querySelector('circle');
        c.setAttribute('fill', color);
        c.setAttribute('stroke', '#ffffff');
        c.setAttribute('stroke-width', '3');
        g.querySelector('text').textContent = info.abbr || dn;
        g.querySelector('title').textContent = `${info.name || driverNameByNumber(dn)} · ${info.team || ''}`;
    });
    group.querySelectorAll('g.car-svg').forEach(g => {
        const dn = g.id.replace('car-svg-', '');
        if (!seen.has(dn)) { g.remove(); delete carAnim[dn]; }
    });
    if (!animRunning) { animRunning = true; requestAnimationFrame(animateCars); }
}

function drawStreamOutline(data) {
    if (!Array.isArray(data.outline) || data.outline.length < 2) return;
    const poly = document.getElementById('live-track-outline');
    // Skip only if the same outline is still on screen (something else may have wiped the map).
    if (poly && poly.getAttribute('points') && document.getElementById('live-car-group')
        && streamOutlineVersion === `${data.outlineVersion}:${data.outline.length}` && data.outlineComplete) return;
    const svg = document.getElementById('live-track-svg');
    if (!svg) return;
    ensureStreamSvg();
    document.getElementById('live-track-outline').setAttribute('points', svgPointsString(data.outline));
    const empty = document.getElementById('live-track-empty');
    if (empty) empty.style.display = 'none';
    streamOutlineVersion = `${data.outlineVersion}:${data.outline.length}`;
}

async function loadTrackShape(force = false) {
    if (streamMode || streamOutlineVersion) return;  // the live feed draws the map itself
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
    streamOutlineVersion = null;
    streamMode = false;
    trackPath = null; lastFrameAt = 0;
    for (const k in carAnim) delete carAnim[k];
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
            if (data?.trackCode && data?.isLive && data.coordinateConfidence !== 'SHARED_SCALE') {
                const streamCode = normalizeTrackCode(data.trackCode);
                if (streamCode !== normalizeTrackCode(activeTrackCode)) {
                    activeTrackCode = streamCode; selectedRaceCode = streamCode;
                    resetLiveTrackMap(); loadTrackShape(true);
                }
            }
            document.body.classList.toggle('replaying', !!data?.isReplay);
            if (data?.positionsNeedF1TV) {
                const empty = document.getElementById('live-track-empty');
                if (empty) {
                    empty.style.display = 'flex';
                    empty.textContent = 'Car positions are only sent to F1 TV subscribers. Timing below is live. Add an F1 TV account (see README) to see the map.';
                }
                if (status) status.textContent = 'positions need F1 TV';
                return;
            }
            if (!data?.ok || !Array.isArray(data.cars)) {
                if (status) status.textContent = `${getActiveTrackCode()} · no live location`;
                return;
            }
            if (data.coordinateConfidence === 'SHARED_SCALE') {
                streamMode = true;
                if (Array.isArray(data.outline) && data.outline.length > 1) drawStreamOutline(data);
                if (data.outlineComplete && (!trackPath || trackPath.version !== data.outlineVersion)) {
                    setTrackPath(data.outline);
                    if (trackPath) trackPath.version = data.outlineVersion;
                } else if (!data.outlineComplete) {
                    trackPath = null;
                }
                renderStreamCars(data.cars);
                const empty = document.getElementById('live-track-empty');
                if (empty) empty.style.display = 'none';
                if (status) status.textContent = data.isReplay
                    ? `REPLAY · ${data.outlineComplete ? 'track traced' : 'tracing track from first lap…'}`
                    : `LIVE · ${data.outlineComplete ? 'track traced' : 'tracing track from first lap…'}`;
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
        const color = (liveTimingByNumber[String(dn)] || {}).teamColour || getTC(team);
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
    const live = !!(ctx && (ctx.isLive || ctx.feedActive));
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
        const last = await apiGet('/api/last-ended-session');
        const btn = document.getElementById('offsession-replay-btn');
        if (btn && last && last.meetingName) {
            btn.dataset.meeting = String(last.meetingName).replace(/\s*(Grand Prix|GP)\s*$/i, '');
            btn.dataset.session = last.sessionName || 'Race';
            btn.textContent = `▶ Replay ${last.meetingName} ${last.sessionName || ''} on this screen`;
            btn.hidden = false;
        }
    } catch (e) { /* optional */ }
    if (!_replayCatalog) loadReplayCatalog();
    try {
        const cl = await apiGet('/api/clinch-scenarios');
        document.getElementById('offsession-title-status').textContent = cl && cl.headline ? cl.headline : '';
    } catch (e) { /* optional */ }
}


// ── Replay a past session through the live screen ─────────────────────────
function _fmtClock(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

function _fmtBytes(b) {
    if (!b) return '';
    return b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`;
}

function _setMeter(prefix, percent, text, isError = false) {
    const box = document.getElementById(prefix === 'play' ? 'replay-play' : 'replay-meter');
    const fill = document.getElementById(prefix === 'play' ? 'replay-play-fill' : 'replay-meter-fill');
    const label = document.getElementById(prefix === 'play' ? 'replay-play-text' : 'replay-meter-text');
    if (!box) return;
    box.hidden = false;
    box.classList.toggle('error', !!isError);
    if (fill) fill.style.width = `${Math.max(0, Math.min(100, percent || 0))}%`;
    if (label) label.textContent = text;
}

let _replayPollTimer = null;

// ── Draggable position bar ─────────────────────────────────────────
const _scrub = { dragging: false, duration: 0, pos: 0, pending: null, holdUntil: 0, wired: false };

function _setScrubPercent(pct) {
    const fill = document.getElementById('replay-play-fill');
    const thumb = document.getElementById('replay-thumb');
    const v = Math.max(0, Math.min(100, pct || 0));
    if (fill) fill.style.width = `${v}%`;
    if (thumb) thumb.style.left = `${v}%`;
}

function _scrubSecondsAt(clientX) {
    const el = document.getElementById('replay-scrub');
    const r = el.getBoundingClientRect();
    const k = Math.max(0, Math.min(1, (clientX - r.left) / (r.width || 1)));
    return { k, sec: k * _scrub.duration };
}

function _showScrubTip(k, sec) {
    const tip = document.getElementById('replay-scrub-tip');
    if (!tip) return;
    tip.hidden = false;
    tip.textContent = `${_fmtClock(sec)} / ${_fmtClock(_scrub.duration)}`;
    // Keep the label inside the bar at both ends.
    const w = tip.parentElement.clientWidth, half = tip.offsetWidth / 2;
    tip.style.left = `${Math.max(half, Math.min(w - half, k * w))}px`;
}

async function seekReplay(sec) {
    sec = Math.max(0, Math.min(_scrub.duration || sec, sec));
    _scrub.pending = sec;
    _scrub.holdUntil = Date.now() + 3000;
    _setScrubPercent(_scrub.duration ? 100 * sec / _scrub.duration : 0);
    for (const k in carAnim) delete carAnim[k];   // cars jump to the new spot, no glide
    try {
        await apiPost('/api/replay/control', { seek: sec });
        if (!_replayPollTimer) startReplayPolling();  // e.g. dragging back after it finished
        else pollReplay();
    } catch (e) { console.warn('Seek failed:', e); _scrub.pending = null; }
}

function wireReplayScrub() {
    const el = document.getElementById('replay-scrub');
    if (!el || _scrub.wired) return;
    _scrub.wired = true;
    el.addEventListener('pointerdown', e => {
        if (!_scrub.duration) return;
        _scrub.dragging = true;
        el.classList.add('scrubbing');
        el.setPointerCapture(e.pointerId);
        const { k, sec } = _scrubSecondsAt(e.clientX);
        _setScrubPercent(k * 100); _showScrubTip(k, sec);
        e.preventDefault();
    });
    el.addEventListener('pointermove', e => {
        if (!_scrub.duration) return;
        const { k, sec } = _scrubSecondsAt(e.clientX);
        if (_scrub.dragging) _setScrubPercent(k * 100);
        _showScrubTip(k, sec);   // hover preview too
    });
    const finish = e => {
        if (!_scrub.dragging) return;
        _scrub.dragging = false;
        el.classList.remove('scrubbing');
        const { sec } = _scrubSecondsAt(e.clientX);
        seekReplay(sec);
    };
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', () => { _scrub.dragging = false; el.classList.remove('scrubbing'); });
    el.addEventListener('pointerleave', () => {
        if (!_scrub.dragging) { const tip = document.getElementById('replay-scrub-tip'); if (tip) tip.hidden = true; }
    });
    el.addEventListener('keydown', e => {
        if (!_scrub.duration) return;
        const step = e.shiftKey ? 300 : 30;
        if (e.key === 'ArrowRight') { seekReplay(_scrub.pos + step); e.preventDefault(); }
        else if (e.key === 'ArrowLeft') { seekReplay(_scrub.pos - step); e.preventDefault(); }
        else if (e.key === 'Home') { seekReplay(0); e.preventDefault(); }
        else if (e.key === ' ') { toggleReplayPause(); e.preventDefault(); }
    });
}

// Update the bar from the server, unless the user is dragging it or a seek is still landing.
function _updateScrubFromServer(p) {
    wireReplayScrub();
    _scrub.duration = p.durationSec || _scrub.duration;
    const pos = p.stage === 'finished' ? _scrub.duration : (p.positionSec || 0);
    if (_scrub.pending != null) {
        if (Math.abs(pos - _scrub.pending) < 20 || Date.now() > _scrub.holdUntil) _scrub.pending = null;
        else return false;
    }
    _scrub.pos = pos;
    const buf = document.getElementById('replay-buffered');
    if (buf && Array.isArray(p.buffered) && _scrub.duration) {
        const key = JSON.stringify(p.buffered);
        if (buf.dataset.key !== key) {
            buf.dataset.key = key;
            buf.innerHTML = p.buffered.map(([a, b]) =>
                `<span style="left:${100 * a / _scrub.duration}%;width:${100 * (b - a) / _scrub.duration}%"></span>`).join('');
        }
    }
    const el = document.getElementById('replay-scrub');
    if (el) { el.setAttribute('aria-valuemax', String(_scrub.duration)); el.setAttribute('aria-valuenow', String(Math.round(pos))); }
    if (!_scrub.dragging) _setScrubPercent(_scrub.duration ? 100 * pos / _scrub.duration : 0);
    return true;
}

function _describeDownload(p) {
    const elapsed = p.startedAt ? Math.round(Date.now() / 1000 - p.startedAt) : 0;
    const parts = [
        `Downloading ${p.step || 0}/${p.total || '?'}`,
        p.label || '',
        `${(p.rows || 0).toLocaleString()} rows`,
        _fmtBytes(p.bytes),
        `${p.percent || 0}%`,
        `${elapsed}s`,
    ].filter(Boolean);
    return parts.join(' · ');
}

async function pollReplay() {
    let res;
    try { res = await apiGet('/api/replay/status'); } catch (e) { return; }
    const p = (res && res.progress) || {};
    if (p.stage === 'downloading') {
        _setMeter('download', p.percent, _describeDownload(p));
    } else if (p.stage === 'error') {
        _setMeter('download', 100, `Download failed: ${p.error || 'unknown error'}`, true);
        clearInterval(_replayPollTimer); _replayPollTimer = null;
    } else if (p.stage === 'playing' || p.stage === 'finished') {
        const dl = document.getElementById('replay-meter');
        if (dl && !dl.hidden && !dl.dataset.done) {
            dl.dataset.done = '1';
            _setMeter('download', 100, `Downloaded ${(p.rows || 0).toLocaleString()} rows · starting replay`);
            setTimeout(() => { renderOffSession(); startLocationStream(); loadLiveTiming(true); }, 800);
        }
        const text = p.stage === 'finished'
            ? `■ Replay finished · ${p.meeting || ''} ${p.session || ''} · drag the bar to rewatch`
            : `${p.paused ? '⏸ PAUSED' : '▶ REPLAY'} ${_fmtClock(p.positionSec)} / ${_fmtClock(p.durationSec)} · ${p.speed || ''}× · ${p.meeting || ''} ${p.session || ''}`
              + (p.positionsPercent != null && p.positionsPercent < 100 ? ` · car positions ${p.positionsPercent}% loaded` : '');
        _syncReplayControls(p);
        if (_updateScrubFromServer(p)) {
            const box = document.getElementById('replay-play');
            const label = document.getElementById('replay-play-text');
            if (box) { box.hidden = false; box.classList.remove('error'); }
            if (label) label.textContent = text;
        }
    } else {
        const play = document.getElementById('replay-play');
        if (play) play.hidden = true;
        clearInterval(_replayPollTimer); _replayPollTimer = null;
    }
}

function startReplayPolling() {
    clearInterval(_replayPollTimer);
    _replayPollTimer = setInterval(pollReplay, 500);
    pollReplay();
}

// ── Pick any past session ─────────────────────────────────────────
let _replayCatalog = null;

async function loadReplayCatalog(year) {
    const yearSel = document.getElementById('replay-pick-year');
    const raceSel = document.getElementById('replay-pick-race');
    const btn = document.getElementById('replay-pick-btn');
    if (!yearSel || !raceSel) return;
    raceSel.innerHTML = '<option>Loading…</option>';
    document.getElementById('replay-pick-session').innerHTML = '';
    if (btn) btn.disabled = true;
    let res;
    try { res = await apiGet(`/api/replay/catalog${year ? `?year=${encodeURIComponent(year)}` : ''}`); }
    catch (e) { raceSel.innerHTML = '<option>Could not load races</option>'; return; }
    if (Array.isArray(res.years) && !yearSel.options.length) {
        yearSel.innerHTML = res.years.map(y => `<option value="${y}">${y}</option>`).join('');
    }
    if (res.year) yearSel.value = String(res.year);
    _replayCatalog = res;
    const meetings = (res.meetings || []).slice().reverse();   // most recent first
    if (!res.ok || !meetings.length) {
        raceSel.innerHTML = `<option>${escHtml(res.error || 'No finished sessions yet')}</option>`;
        return;
    }
    raceSel.innerHTML = meetings.map(m =>
        `<option value="${escHtml(String(m.meetingKey))}">${escHtml(m.name)} · ${escHtml(m.date || '')}</option>`).join('');
    fillReplaySessions();
}

function fillReplaySessions() {
    const raceSel = document.getElementById('replay-pick-race');
    const sessSel = document.getElementById('replay-pick-session');
    const btn = document.getElementById('replay-pick-btn');
    const m = (_replayCatalog?.meetings || []).find(x => String(x.meetingKey) === raceSel.value);
    if (!m) { sessSel.innerHTML = ''; if (btn) btn.disabled = true; return; }
    sessSel.innerHTML = m.sessions.map(s =>
        `<option value="${escHtml(String(s.sessionKey))}">${escHtml(s.name)}</option>`).join('');
    const race = m.sessions.find(s => /^race$/i.test(s.name || ''));
    if (race) sessSel.value = String(race.sessionKey);
    if (btn) btn.disabled = false;
}

function startPickedReplay(btn) {
    const m = (_replayCatalog?.meetings || []).find(x => String(x.meetingKey) === document.getElementById('replay-pick-race').value);
    const sessSel = document.getElementById('replay-pick-session');
    const s = m && m.sessions.find(x => String(x.sessionKey) === sessSel.value);
    if (!m || !s) return;
    startReplay(btn, { year: Number(_replayCatalog.year), meeting: m.location || m.name, session: s.name, sessionKey: s.sessionKey });
}

async function startReplay(btn, pick = null) {
    const msg = document.getElementById('offsession-replay-msg');
    const dl = document.getElementById('replay-meter');
    if (dl) { delete dl.dataset.done; }
    if (msg) msg.textContent = '';
    btn.disabled = true;
    _setMeter('download', 0, 'Starting download…');
    try {
        const speed = Number((document.getElementById('replay-speed-select') || {}).value || 10);
        const res = await apiPost('/api/replay/start', pick ? { ...pick, speed } : {
            year: CURRENT_SEASON, meeting: btn.dataset.meeting, session: btn.dataset.session, speed,
        });
        if (!res || !res.ok) throw new Error(res && res.error || 'Replay failed');
        startReplayPolling();
    } catch (e) {
        const text = /Admin token/i.test(e.message) ? 'Replays can only be started by the site admin.' : e.message;
        _setMeter('download', 100, text, true);
    } finally {
        btn.disabled = false;
    }
}

let _replayPaused = false;

function _syncReplayControls(p) {
    _replayPaused = !!p.paused;
    document.querySelectorAll('.replay-ctl[data-speed]').forEach(b => {
        b.classList.toggle('active', Number(b.dataset.speed) === Number(p.speed));
    });
    const pause = document.getElementById('replay-pause-btn');
    if (pause) {
        pause.textContent = p.paused ? '▶' : '❚❚';
        pause.classList.toggle('active', !!p.paused);
    }
}

async function setReplaySpeed(speed) {
    try {
        const res = await apiPost('/api/replay/control', { speed });
        _syncReplayControls({ speed: res.speed, paused: res.paused });
        pollReplay();
    } catch (e) { console.warn('Speed change failed:', e); }
}

async function toggleReplayPause() {
    try {
        const res = await apiPost('/api/replay/control', { paused: !_replayPaused });
        _syncReplayControls({ speed: res.speed, paused: res.paused });
        pollReplay();
    } catch (e) { console.warn('Pause failed:', e); }
}

async function stopReplay() {
    try { await apiPost('/api/replay/stop', {}); } catch (e) { /* ignore */ }
    clearInterval(_replayPollTimer); _replayPollTimer = null;
    ['replay-play', 'replay-meter'].forEach(id => { const el = document.getElementById(id); if (el) el.hidden = true; });
    setTimeout(renderOffSession, 500);
}

// If a replay is already running (e.g. after a page reload), show its meter.
setTimeout(async () => {
    try {
        const res = await apiGet('/api/replay/status');
        const st = res && res.progress && res.progress.stage;
        if (st === 'downloading' || st === 'playing') startReplayPolling();
    } catch (e) { /* ignore */ }
}, 1500);
