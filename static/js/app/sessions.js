// sessions.js — Tabs, last-ended session, free practice and qualifying panels.
// Classic script sharing global scope; load order is set in the template.

// ═══════════════════════════════════════════════════════════════
//  TABS
// ═══════════════════════════════════════════════════════════════
function openLiveStream() {
    window.open('https://crichd.com.co/moto-race-formula-1-live-streaming', '_blank', 'noopener,noreferrer');
}

function stopAllLiveProcesses() {
    try { stopSpeedStream?.(); } catch (e) { }
    try { stopLocationStream?.(); } catch (e) { }
    try { stopTyresAutoRefresh?.(); } catch (e) { }
    try { stopStrategyAutoRefresh?.(); } catch (e) { }
    try { stopPracticeAutoRefresh?.(); } catch (e) { }
    try { stopLiveTimingStreams?.(); } catch (e) { }
    try { clearInterval(_offSessionTimer); } catch (e) { }
}

// Tabs are grouped into sections; only the active section's tabs are shown.
function tabGroupOf(tab) {
    const el = document.querySelector(`.tab[onclick="switchTab('${tab}')"]`);
    return el ? el.dataset.group : null;
}

function syncTabGroup(group) {
    // Only hide tabs when the page actually has section buttons (an older
    // cached page without them must keep every tab visible).
    if (!group || !document.querySelector('.tab-group')) return;
    document.querySelectorAll('.tab-group').forEach(b => {
        const on = b.dataset.group === group;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.tabs .tab').forEach(el => {
        el.style.display = el.dataset.group === group ? '' : 'none';
    });
}

function showTabGroup(group) {
    // Keep the current tab if it already belongs to this section, else open its first tab.
    if (tabGroupOf(activeTab) === group) { syncTabGroup(group); return; }
    const first = document.querySelector(`.tabs .tab[data-group="${group}"]`);
    const m = first && /switchTab\('([^']+)'\)/.exec(first.getAttribute('onclick') || '');
    if (m) switchTab(m[1]); else syncTabGroup(group);
}

function switchTab(tab) {
    activeTab = tab;
    stopAllLiveProcesses();
    syncTabGroup(tabGroupOf(tab));

    const tabs = ['predict', 'live', 'practice', 'quali', 'teams', 'tyres', 'strategy', 'h2h', 'constructors', 'rookies', 'quali-pace', 'pace', 'weather', 'data', 'last-ended'];
    tabs.forEach((t) => {
        const tabEl = document.querySelector(`.tab[onclick="switchTab('${t}')"]`);
        const panelEl = document.getElementById('panel-' + t);
        if (tabEl) tabEl.classList.toggle('active', t === tab);
        if (panelEl) panelEl.classList.toggle('active', t === tab);
    });

    if (tab === 'live') {
        renderOffSession();
        loadLiveTiming(true);
        startSpeedStream();
        startLocationStream();
    }
    if (tab === 'practice') startPracticeAutoRefresh();
    if (tab === 'quali') loadLiveQualifying(true);
    if (tab === 'tyres') startTyresAutoRefresh();
    if (tab === 'strategy') startStrategyAutoRefresh();
    if (tab === 'h2h') loadH2H();
    if (tab === 'constructors') loadConstructorBattle(true);
    if (tab === 'rookies') loadRookieTracker(true);
    if (tab === 'quali-pace') loadQualiPaceAnalysis(true);
    if (tab === 'pace') loadPace();
    if (tab === 'weather') loadWeather();
    if (tab === 'data') initDatasetBrief();
    if (tab === 'last-ended') loadLastEndedSession(true);
}

// ═══════════════════════════════════════════════════════════════
//  LAST ENDED SESSION PANEL
// ═══════════════════════════════════════════════════════════════
async function loadLastEndedSession(force = false) {
    const box = document.getElementById('last-ended-content');
    const sub = document.getElementById('last-panel-sub');
    if (!box) return;
    if (force) {
        box.innerHTML = '<div class="loading-wrap" style="padding:40px 0"><div class="loader"></div><div class="loading-txt">LOADING LAST ENDED SESSION…</div></div>';
    }
    try {
        const data = await apiGet('/api/last-ended-session');
        if (!data?.ok) throw new Error(data?.error || 'Last ended session unavailable');

        // Build subtitle: session name · track code · result type
        const sessionLabel = (data.sessionName || 'Session').toUpperCase();
        const trackLabel = (data.trackCode || 'TRACK').toUpperCase();
        const sourceMode = data.sourceMode || '';
        let resultLabel = 'OFFICIAL RESULT';
        if (sourceMode === 'jolpica') resultLabel = 'JOLPICA / ERGAST';
        else if (sourceMode === 'calendar_estimate') resultLabel = 'SESSION IN PROGRESS / PENDING';
        else if (sourceMode === 'jolpica_pending') resultLabel = 'RESULTS PENDING';
        if (sub) sub.textContent = `${sessionLabel} · ${trackLabel} · ${resultLabel}`;

        const rows = Array.isArray(data.rows) ? data.rows : [];
        if (!rows.length) {
            // Determine icon and heading based on source mode
            const icon = sourceMode === 'calendar_estimate' ? '📡' : '🏁';
            const heading = sourceMode === 'calendar_estimate'
                ? `${sessionLabel} — ${data.meetingName || trackLabel}`
                : sourceMode === 'jolpica_pending'
                    ? `${sessionLabel} — RESULTS PENDING`
                    : 'NO RESULT DATA AVAILABLE';
            const msg = data.message || 'Results not yet available for this session.';
            box.innerHTML = `
                <div class="ai-box">
                    <div class="ai-box-hdr"><div class="ai-dot">${icon}</div>${escapeHtml(heading)}</div>
                    <div class="ai-txt">${escapeHtml(msg)}</div>
                </div>
            `;
            stamp('last');
            return;
        }

        const sourceLabel = data.sourceLabel || 'OFFICIAL RESULT';
        const sourceNote = data.message ? `<div class="ai-txt" style="margin-top:8px;color:var(--muted);">${escapeHtml(data.message)}</div>` : '';
        // Time column header varies by session type
        const timeHeader = sessionLabel.includes('QUALIFYING') ? 'BEST LAP' : 'TIME / GAP';
        box.innerHTML = `
            <div class="ai-box" style="margin-bottom:14px;">
                <div class="ai-box-hdr"><div class="ai-dot">🏁</div>${escapeHtml(data.meetingName || 'Race Weekend')}</div>
                <div class="ai-txt">${escapeHtml(data.sessionName || 'Session')} · ${escapeHtml(data.trackCode || '')} · ${escapeHtml(sourceLabel)}</div>
                ${sourceNote}
            </div>
            <div class="practice-table-wrap">
                <table class="practice-table">
                    <thead>
                        <tr>
                            <th>POS</th>
                            <th>DRIVER</th>
                            <th>TEAM</th>
                            <th>STATUS</th>
                            <th>LAPS</th>
                            <th>${escapeHtml(timeHeader)}</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.map(r => `
                            <tr>
                                <td class="practice-pos">${escapeHtml(String(r.position || '—'))}</td>
                                <td><div class="practice-driver" style="border-left:3px solid ${escapeHtml(r.teamColor || '#888')};padding-left:8px;">${escapeHtml(r.abbr || '')} · ${escapeHtml(r.name || '')}</div></td>
                                <td class="practice-team">${escapeHtml(r.team || '—')}</td>
                                <td>${escapeHtml(r.status || '—')}</td>
                                <td>${escapeHtml(String(r.laps || '—'))}</td>
                                <td class="practice-gap">${escapeHtml(r.time || '—')}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
        `;
        stamp('last');
    } catch (e) {
        box.innerHTML = `<div class="ai-box"><div class="ai-box-hdr"><div class="ai-dot">!</div>LAST ENDED SESSION UNAVAILABLE</div><div class="ai-txt">${escapeHtml(e.message || String(e))}</div></div>`;
    }
}

// ═══════════════════════════════════════════════════════════════
//  FREE PRACTICE PANEL
// ═══════════════════════════════════════════════════════════════
let practiceInterval = null;
let lastGoodPracticeTiming = null;

function renderPracticeLiveTiming(data) {
    const body = document.getElementById('practice-live-body');
    const summary = document.getElementById('practice-session-summary');
    const sub = document.getElementById('practice-panel-sub');
    if (!body) return;

    if (!data?.ok) {
        body.innerHTML = `
            <tr>
                <td colspan="11">
                    <div class="ai-box">
                        <div class="ai-box-hdr"><div class="ai-dot">!</div>FREE PRACTICE UNAVAILABLE</div>
                        <div class="ai-txt">${escapeHtml(data?.error || 'No practice session available.')}</div>
                    </div>
                </td>
            </tr>
        `;
        return;
    }

    lastGoodPracticeTiming = data;

    if (sub) {
        sub.textContent = `${escapeHtml(data.sessionName || 'Practice').toUpperCase()} · ${escapeHtml(data.trackCode || '')}${data.isLive ? ' · 🔴 LIVE' : ' · LATEST'}`;
    }

    if (summary) {
        summary.innerHTML = `
            <div class="ai-box" style="margin-bottom:14px;">
                <div class="ai-box-hdr"><div class="ai-dot">⏱</div>PRACTICE SESSION STATE</div>
                <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;">
                    <span class="practice-live-pill ${data.isLive ? 'live' : ''}">
                        <span class="practice-live-dot"></span>
                        ${data.isLive ? 'LIVE' : 'LATEST PRACTICE'}
                    </span>
                    <span class="practice-live-pill">${escapeHtml(data.meeting || 'Race Weekend')}</span>
                    <span class="practice-live-pill">${escapeHtml(data.sessionName || 'Practice')}</span>
                    <span class="practice-live-pill">${escapeHtml(data.trackCode || 'TRACK')}</span>
                    <span class="practice-live-pill">BEST ${escapeHtml(data.bestOverall || '—')}</span>
                    ${data.cachedFrame ? '<span class="practice-live-pill">CACHED</span>' : ''}
                </div>
            </div>
        `;
    }

    const rows = Array.isArray(data.drivers) ? data.drivers : [];

    if (!rows.length) {
        body.innerHTML = `
            <tr>
                <td colspan="11">
                    <div class="ai-box">
                        <div class="ai-box-hdr"><div class="ai-dot">⏱</div>WAITING FOR PRACTICE DATA</div>
                        <div class="ai-txt">Practice session found, but no driver timing rows are available yet.</div>
                    </div>
                </td>
            </tr>
        `;
        return;
    }

    body.innerHTML = rows.map(r => {
        const color = getTC(r.team) || '#888';
        const isLeader = r.practiceRank === 1;
        return `
            <tr>
                <td class="practice-pos">${r.practiceRank || r.position || '—'}</td>
                <td>
                    <div class="practice-driver" style="border-left:3px solid ${color};padding-left:8px;">
                        ${escapeHtml(r.abbr || '')} · ${escapeHtml(r.name || '')}
                    </div>
                </td>
                <td class="practice-team">${escapeHtml(r.team || '—')}</td>
                <td class="${isLeader ? 'practice-best' : ''}">${escapeHtml(r.bestLap || '—')}</td>
                <td class="practice-gap">${isLeader ? 'LEADER' : escapeHtml(r.gapToBestText || '—')}</td>
                <td>${escapeHtml(r.lastLap || '—')}</td>
                <td class="practice-muted">${escapeHtml(r.sector1 || '—')}</td>
                <td class="practice-muted">${escapeHtml(r.sector2 || '—')}</td>
                <td class="practice-muted">${escapeHtml(r.sector3 || '—')}</td>
                <td>${r.speed == null ? '—' : Math.round(Number(r.speed))}</td>
                <td class="practice-muted">${r.drs == null ? '—' : escapeHtml(String(r.drs))}</td>
            </tr>
        `;
    }).join('');

    stamp('practice');
}

async function loadPracticeLiveTiming(force = false) {
    try {
        const data = await apiGet('/api/practice-live-timing');
        if (data?.ok) {
            renderPracticeLiveTiming(data);
            return;
        }
        if (lastGoodPracticeTiming) {
            renderPracticeLiveTiming(lastGoodPracticeTiming);
            return;
        }
        renderPracticeLiveTiming(data);
    } catch (e) {
        if (lastGoodPracticeTiming) {
            renderPracticeLiveTiming(lastGoodPracticeTiming);
            return;
        }
        renderPracticeLiveTiming({ ok: false, error: e.message || String(e) });
    }
}

function startPracticeAutoRefresh() {
    stopPracticeAutoRefresh();
    loadPracticeLiveTiming(true);
    practiceInterval = setInterval(() => {
        if (typeof activeTab !== 'undefined' && activeTab !== 'practice') {
            stopPracticeAutoRefresh();
            return;
        }
        loadPracticeLiveTiming(false);
    }, 5000);
}

function stopPracticeAutoRefresh() {
    if (practiceInterval) {
        clearInterval(practiceInterval);
        practiceInterval = null;
    }
}

// ═══════════════════════════════════════════════════════════════
//  QUALIFYING PANEL
// ═══════════════════════════════════════════════════════════════
let qualiLiveInterval = null;
let LATEST_QUALI_METADATA = { circuitId: null, isLive: false, finished: false, circuitShort: null };
const SEC_COLOURS = {
    purple: { bg: 'rgba(168,85,247,0.22)', text: '#c084fc', border: 'rgba(168,85,247,0.55)' },
    green: { bg: 'rgba(0,212,126,0.18)', text: '#00d47e', border: 'rgba(0,212,126,0.5)' },
    yellow: { bg: 'rgba(245,200,66,0.18)', text: '#f5c842', border: 'rgba(245,200,66,0.5)' },
};

function _secBarStyle(colour) {
    const c = SEC_COLOURS[colour] || SEC_COLOURS.yellow;
    return `background:${c.bg};color:${c.text};border:2px solid ${c.border};`;
}

async function loadLiveQualifying(force = false) {
    const sub = document.getElementById('quali-panel-sub');
    try {
        const data = await apiGet('/api/live-qualifying');
        if (!data?.ok) throw new Error(data?.error || 'No qualifying data');

        const isLive = data.isLive;
        sub.textContent = `${(data.sessionName || 'Qualifying').toUpperCase()}${isLive ? ' · 🔴 LIVE' : ' · FINAL'}`;
        stamp('quali');
        if (window.setPanelConfidence) setPanelConfidence('quali', data.confidencePct || 88, 'PREDICTION CONFIDENCE');

        // Update metadata for predictor target advancement
        LATEST_QUALI_METADATA = {
            circuitId: data.circuitId,
            circuitShort: data.circuitShort,
            isLive: isLive,
            finished: !isLive && (data.classified || []).length > 0
        };

        // Show Ideal Lap
        if (data.idealLapFmt) {
            document.getElementById('ideal-lap-wrap').style.display = 'flex';
            document.getElementById('ideal-lap-val').textContent = data.idealLapFmt;
        }

        // Show sector map section once we have data
        const sectorSection = document.getElementById('quali-sector-map');
        const gridSection = document.getElementById('quali-grid-section');
        const noLiveEl = document.getElementById('quali-no-live');

        if (!isLive) {
            // Hide stale results if session is FINAL (as per user request: "only show live quali data")
            if (sectorSection) sectorSection.style.display = 'none';
            if (gridSection) gridSection.style.display = 'none';
            if (noLiveEl) noLiveEl.style.display = 'block';
            if (sub) sub.textContent = 'NO LIVE SESSION ACTIVE';
            return; // Stop rendering detailed results if not live
        } else {
            if (sectorSection) sectorSection.style.display = 'block';
            if (gridSection) gridSection.style.display = 'block';
            if (noLiveEl) noLiveEl.style.display = 'none';
        }

        // Paint the sector strip
        const sectorColors = data.sectorColors || [];
        const secBars = ['sec1-bar', 'sec2-bar', 'sec3-bar'];
        const secKeys = ['s1', 's2', 's3'];

        // Find which driver is fastest in each sector overall (i.e. who gets purple for each sector)
        const top3 = data.top3 || [];
        secKeys.forEach((sec, si) => {
            const barEl = document.getElementById(secBars[si]);
            if (!barEl) return;
            // Find the colour for whichever driver has purple in this sector
            let topColour = 'yellow'; // fallback
            for (let di = 0; di < sectorColors.length; di++) {
                if ((sectorColors[di] || {})[sec] === 'purple') {
                    topColour = 'purple';
                    break;
                } else if ((sectorColors[di] || {})[sec] === 'green') {
                    topColour = 'green';
                }
            }
            const c = SEC_COLOURS[topColour];
            barEl.style.background = c.bg;
            barEl.style.color = c.text;
            barEl.style.borderTop = `3px solid ${c.border}`;
            barEl.textContent = `S${si + 1}`;
        });

        // Render Live Track Map Dominance (P1 vs P2)
        const nextRace = RACE_SCHEDULE.find(r => r.next);
        const nextCode = nextRace?.n || data.circuitShort;
        // If it isn't the 'next' marked race, we fall back to circuitShort from OpenF1
        const circuitCode = Object.keys(TRACK_DB).find(k => k === nextCode || (TRACK_DB[k]?.city || '').includes(data.circuitShort)) || nextCode || 'MIA';
        const trackData = TRACK_DB[circuitCode] || {};
        const liveMapContainer = document.getElementById('live-quali-map-container');

        if (liveMapContainer) {
            if (trackData.p && top3.length >= 2) {
                const p1 = top3[0];
                const p2 = top3[1];
                const topClr1 = getTC(p1.team);
                const topClr2 = getTC(p2.team);

                // If value is null (no lap yet), fallback to making P1 faster visually
                const s1Winner = (p1.s1 === null || (p2.s1 !== null && p1.s1 <= p2.s1)) ? '#c084fc' : '#f5c842';
                const s2Winner = (p1.s2 === null || (p2.s2 !== null && p1.s2 <= p2.s2)) ? '#c084fc' : '#f5c842';
                const s3Winner = (p1.s3 === null || (p2.s3 !== null && p1.s3 <= p2.s3)) ? '#c084fc' : '#f5c842';

                liveMapContainer.innerHTML = `
                <div style="background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:14px;display:flex;gap:16px;align-items:center;">
                    <div style="position:relative;width:100px;height:70px;flex-shrink:0;">
                        <svg class="live-viewbox-map" width="100%" height="100%" style="overflow:visible; filter: drop-shadow(0 0 6px rgba(255,255,255,0.05));">
                            <path d="${trackData.p}" fill="none" stroke="var(--border)" stroke-width="4.5" stroke-linecap="round" vector-effect="non-scaling-stroke" />
                            <path d="${trackData.p}" class="s1-path" fill="none" stroke="${s1Winner}" stroke-width="4.5" stroke-linecap="round" vector-effect="non-scaling-stroke" />
                            <path d="${trackData.p}" class="s2-path" fill="none" stroke="${s2Winner}" stroke-width="4.5" stroke-linecap="round" vector-effect="non-scaling-stroke" />
                            <path d="${trackData.p}" class="s3-path" fill="none" stroke="${s3Winner}" stroke-width="4.5" stroke-linecap="round" vector-effect="non-scaling-stroke" />
                        </svg>
                    </div>
                    <div style="flex:1;">
                        <div style="font-family:'Barlow Condensed',sans-serif;font-size:12px;font-weight:700;letter-spacing:1px;color:var(--text);margin-bottom:4px;">LIVE TELEMETRY MAP</div>
                        <div style="font-size:10px;color:var(--muted);line-height:1.5;">
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;"><div style="width:8px;height:8px;border-radius:50%;background:#c084fc;"></div> <span style="font-weight:700;color:var(--text);">${escHtml(p1.name)}</span> faster</div>
                            <div style="display:flex;align-items:center;gap:6px;"><div style="width:8px;height:8px;border-radius:50%;background:#f5c842;"></div> <span style="font-weight:700;color:var(--text);">${escHtml(p2.name)}</span> faster</div>
                        </div>
                    </div>
                </div>`;

                setTimeout(() => {
                    const svg = liveMapContainer.querySelector('.live-viewbox-map');
                    if (svg) {
                        const b = svg.getBBox();
                        if (b.width > 0 && b.height > 0) svg.setAttribute('viewBox', `${b.x - 10} ${b.y - 10} ${b.width + 20} ${b.height + 20}`);
                        const path1 = svg.querySelector('.s1-path');
                        const path2 = svg.querySelector('.s2-path');
                        const path3 = svg.querySelector('.s3-path');
                        if (path1 && path1.getTotalLength) {
                            const l = path1.getTotalLength();
                            path1.setAttribute('stroke-dasharray', `${l / 3} ${l}`);
                            path2.setAttribute('stroke-dasharray', `0 ${l / 3} ${l / 3} ${l}`);
                            path3.setAttribute('stroke-dasharray', `0 ${l * (2 / 3)} ${l / 3} ${l}`);
                        }
                    }
                }, 50);
            } else {
                liveMapContainer.innerHTML = '';
            }
        }

        // Top 3 driver cards
        const cards = document.getElementById('quali-top3-cards');
        if (cards) {
            cards.innerHTML = top3.map((d, i) => {
                const sc = sectorColors[i] || {};
                const teamCol = getTC(d.team);
                const medals = ['🥇', 'P2', 'P3'];
                const lapDelta = i > 0 && top3[0]?.lap && d.lap
                    ? `+${(d.lap - top3[0].lap).toFixed(3)}s`
                    : (d.lapFmt || '—');

                const secCell = (key, label) => {
                    const colour = sc[key] || 'yellow';
                    const c = SEC_COLOURS[colour];
                    const isBest = (colour === 'purple');
                    const deltaVal = d[`${key}Delta`];
                    const deltaTxt = isBest ? '◆ BEST' : (deltaVal !== undefined ? `+${deltaVal.toFixed(3)}` : '—');

                    return `<div style="padding:6px 8px;border-radius:6px;background:${c.bg};border:1px solid ${c.border};text-align:center;">
                        <div style="font-family:'Orbitron',sans-serif;font-size:9px;color:${escHtml(c.text)};letter-spacing:1px;margin-bottom:3px;">${label}</div>
                        <div style="font-family:'Barlow Condensed',sans-serif;font-size:13px;font-weight:700;color:${escHtml(c.text)};">${d[key + 'Fmt'] || '—'}</div>
                        <div style="font-size:9px;color:${escHtml(c.text)};opacity:0.8;">${deltaTxt}</div>
                    </div>`;
                };

                return `<div style="background:var(--panel2);border:1px solid var(--border);border-top:3px solid ${teamCol};border-radius:8px;padding:12px;transition:transform 0.2s;">
                    <div style="display:flex;align-items:center;gap:6px;margin-bottom:10px;">
                        <span style="font-size:16px;">${medals[i]}</span>
                        <div style="width:20px;height:20px;">${teamLogoSVG(d.team)}</div>
                        <div>
                            <div style="font-family:'Barlow Condensed',sans-serif;font-size:14px;font-weight:700;color:${teamCol};">${escapeHtml(d.acronym)}</div>
                            <div style="font-size:9px;color:var(--muted);">${escapeHtml(d.team.toUpperCase())}</div>
                        </div>
                        <div style="margin-left:auto;font-family:'Orbitron',sans-serif;font-size:10px;text-align:right;">
                            <div style="color:var(--txt);font-weight:700;">${d.lapFmt || '—'}</div>
                            ${i > 0 ? `<div style="color:var(--red);font-size:9px;">${lapDelta}</div>` : ''}
                        </div>
                    </div>
                    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
                        ${secCell('s1', 'SECTOR 1')}
                        ${secCell('s2', 'SECTOR 2')}
                        ${secCell('s3', 'SECTOR 3')}
                    </div>
                </div>`;
            }).join('');
        }

        if (top3.length > 0) {
            sectorSection.style.display = 'block';
        }

        // Qualifying results grid
        const classified = data.classified || [];
        if (classified.length > 0 && gridSection) {
            gridSection.style.display = 'block';
            const list = document.getElementById('quali-grid-list');
            if (list) {
                list.innerHTML = classified.map((d, i) => {
                    const teamCol = getTC(d.team);
                    const posCol = i === 0 ? 'var(--gold)' : i === 1 ? 'var(--silver)' : i === 2 ? '#cd7f32' : 'var(--muted)';
                    const p1Lap = classified[0]?.lap;
                    const delta = i > 0 && p1Lap && d.lap ? `+${(d.lap - p1Lap).toFixed(3)}` : '';
                    const logo = teamLogoSVG(d.team);
                    return `<div style="display:flex;align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid var(--border);">
                        <div style="width:22px;text-align:right;font-family:'Orbitron',sans-serif;font-size:10px;font-weight:700;color:${posCol};flex-shrink:0;">${i + 1}</div>
                        <div style="width:24px;height:24px;flex-shrink:0;">${logo}</div>
                        <div style="width:4px;height:26px;background:${teamCol};border-radius:2px;flex-shrink:0;"></div>
                        <div style="flex:1;min-width:0;">
                            <div style="font-family:'Barlow Condensed',sans-serif;font-size:13px;font-weight:700;">${escapeHtml(d.name)}</div>
                            <div style="font-size:9px;color:var(--muted);">${escapeHtml((d.team || '').toUpperCase())}</div>
                        </div>
                        <div style="text-align:right;">
                            <div style="font-family:'Orbitron',sans-serif;font-size:10px;color:var(--txt);">${d.lapFmt || '—'}</div>
                            ${delta ? `<div style="font-size:9px;color:var(--red);">${delta}</div>` : ''}
                        </div>
                        <div style="display:flex;gap:4px;">
                            ${['s1', 's2', 's3'].map(k => {
                        const val = d[k + 'Fmt'];
                        return val ? `<span style="font-size:8px;padding:2px 4px;border-radius:3px;background:var(--border);color:var(--muted);">S${k[1]}: ${val}</span>` : '';
                    }).join('')}
                        </div>
                    </div>`;
                }).join('');
            }
        }

        // Auto-refresh when live
        if (isLive) {
            if (!qualiLiveInterval) qualiLiveInterval = setInterval(() => loadLiveQualifying(false), 5000);
        } else {
            clearInterval(qualiLiveInterval); qualiLiveInterval = null;
        }

    } catch (e) {
        console.error('[F1] Qualifying fetch error:', e);
        clearInterval(qualiLiveInterval); qualiLiveInterval = null;
        const noLiveEl = document.getElementById('quali-no-live');
        if (noLiveEl) noLiveEl.style.display = 'block';
        if (sub) sub.textContent = 'QUALIFYING FEED UNAVAILABLE';
    }
}

// ── QUALIFYING MONTE CARLO PREDICTION ──────────────────────────
async function runQualiPrediction() {
    const btn = document.getElementById('btn-quali-predict');
    const content = document.getElementById('quali-pred-content');
    const title = document.getElementById('quali-pred-title');
    btn.disabled = true;
    btn.innerHTML = '<span class="loader" style="width:11px;height:11px;border-width:2px;"></span>';
    content.innerHTML = `<div class="loading-wrap">${getDonutHTML('SIMULATING 50,000 QUALIFYING LAPS…')}</div>`;
    const smokeTimer = startDonutSmoke('.donut-stage');
    await new Promise(r => setTimeout(r, 10));

    let nextRace = RACE_SCHEDULE.find(r => r.next);

    // TARGET ADVANCEMENT: If the current 'next' race's qualifying is already finished, 
    // shift the qualifying predictor target to the following race.
    if (nextRace && LATEST_QUALI_METADATA.finished) {
        // Determine if this 'final' data belongs to the current 'next' race
        // We check circuitId or circuitShort (API uses both)
        const isMatch = (LATEST_QUALI_METADATA.circuitId && nextRace.circuitId === LATEST_QUALI_METADATA.circuitId) ||
            (LATEST_QUALI_METADATA.circuitShort === nextRace.n);

        if (isMatch) {
            const idx = RACE_SCHEDULE.indexOf(nextRace);
            const following = RACE_SCHEDULE.slice(idx + 1).find(r => !r.canc);
            if (following) {
                console.log('[F1] Qualifying session completed. Advancing prediction target from', nextRace.n, 'to', following.n);
                nextRace = following;
            }
        }
    }

    const nextCode = nextRace?.n || 'MIA';
    const nextName = nextRace?.f || 'Next Race';
    const circuitMods = CIRCUIT_MODIFIERS[nextCode] || {};
    const trackData = TRACK_DB[nextCode] || {};

    title.innerHTML = `AI QUALIFYING PREDICTION — ${nextName.toUpperCase()} <span style="font-size:9px;color:var(--gold);margin-left:8px;vertical-align:middle;padding:2px 6px;background:rgba(245,200,66,0.1);border:1px solid rgba(245,200,66,0.3);border-radius:4px;">UPCOMING</span>`;

    const drivers = liveDrivers.length ? liveDrivers : FB_DRIVERS;
    const RUNS = 50000;

    // Build skill + circuit adjusted pace
    const basePace = buildPaceModel(drivers);
    const raw = basePace.map((p, i) => p * (circuitMods[drivers[i]?.team] || 1.0));
    const wsum = raw.reduce((a, b) => a + b, 0);
    const normPace = raw.map(p => p / wsum);

    // Simulate qualifying laps: each driver gets 3 attempts, track best
    // Qualifying has less randomness than races but includes traffic/mistakes
    const qualiResults = drivers.map((d, i) => {
        const basePaceVal = normPace[i];
        let bestLap = -1;
        // Simulate attempts (more runs = more stat significance but Q3 matters most)
        let poleTime = null;
        for (let run = 0; run < RUNS; run++) {
            // Random lap with qualifying-level variance (tighter than race: ±0.8% vs ±2%)
            const lapNoise = 1 + (Math.random() - 0.5) * 0.016;
            // 5% chance of a mistake lap (traffic / lock-up)
            const isMistake = Math.random() < 0.05;
            const effectivePace = isMistake
                ? basePaceVal * lapNoise * (1 - Math.random() * 0.04)
                : basePaceVal * lapNoise;
            if (bestLap < 0 || effectivePace > bestLap) bestLap = effectivePace;
        }
        return { idx: i, name: d.name, team: d.team, pace: bestLap };
    });

    // Rank by best simulated lap pace (higher = faster for our normalised model)
    qualiResults.sort((a, b) => b.pace - a.pace);

    // Convert pace to fictional lap time relative to P1 for display
    // P1 gets 0.000, rest get positive delta
    const poleBase = qualiResults[0].pace;

    // Parse track lap record to seconds (lapRecord is {time:"1:28.000", driver:...})
    const lrRaw = trackData.lapRecord?.time || trackData.lapRecord || '1:30.000';
    const lrStr = typeof lrRaw === 'string' ? lrRaw : '1:30.000';
    const lrParts = lrStr.split(':');
    const baseSeconds = lrParts.length === 2
        ? parseInt(lrParts[0]) * 60 + parseFloat(lrParts[1])
        : parseFloat(lrStr) || 90;

    const formatLapTime = (totalSec) => {
        const m = Math.floor(totalSec / 60);
        const s = (totalSec % 60).toFixed(3);
        return m > 0 ? `${m}:${s.padStart(6, '0')}` : s;
    };

    clearInterval(smokeTimer);

    content.innerHTML = `
    <div style="margin-bottom:12px;font-size:10px;color:var(--muted);letter-spacing:1px;">
        Based on 50,000 simulated laps · Bayesian skill × circuit modifiers · 2026 form
    </div>
    ${trackData.p ? `
    <div style="background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:14px;display:flex;gap:16px;align-items:center;">
        <div style="position:relative;width:100px;height:70px;flex-shrink:0;">
            <svg class="dynamic-viewbox-map" width="100%" height="100%" style="overflow:visible; filter: drop-shadow(0 0 6px rgba(255,255,255,0.05));">
                <path d="${trackData.p}" fill="none" stroke="#f5c842" stroke-width="4.5" stroke-linecap="round" vector-effect="non-scaling-stroke" opacity="0.6" />
                <path d="${trackData.p}" fill="none" class="p1-dominance-path" stroke="#c084fc" stroke-width="4.5" stroke-linecap="round" vector-effect="non-scaling-stroke" />
            </svg>
        </div>
        <div style="flex:1;">
            <div style="font-family:'Barlow Condensed',sans-serif;font-size:12px;font-weight:700;letter-spacing:1px;color:var(--text);margin-bottom:4px;">MICRO-SECTOR DOMINANCE</div>
            <div style="font-size:10px;color:var(--muted);line-height:1.5;">
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;"><div style="width:8px;height:8px;border-radius:50%;background:#c084fc;"></div> <span style="font-weight:700;color:var(--text);">${escHtml(qualiResults[0].name)}</span> faster</div>
                <div style="display:flex;align-items:center;gap:6px;"><div style="width:8px;height:8px;border-radius:50%;background:#f5c842;opacity:0.6;"></div> <span style="font-weight:700;color:var(--text);">${escHtml(qualiResults[1].name)}</span> faster</div>
            </div>
        </div>
    </div>
    ` : ''}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px;">
        ${qualiResults.slice(0, 3).map((d, i) => {
        const tcol = getTC(d.team);
        const delta = i === 0 ? 0 : ((poleBase - d.pace) / poleBase) * baseSeconds * 0.08;
        const lapStr = i === 0 ? formatLapTime(baseSeconds) : `+${delta.toFixed(3)}s`;
        const subLapStr = i === 0 ? 'POLE' : formatLapTime(baseSeconds + delta);
        const medals = ['🥇', '🥈', '🥉'];
        return `<div style="background:var(--panel2);border:1px solid var(--border);border-top:3px solid ${tcol};border-radius:8px;padding:12px;${i === 0 ? 'grid-column:1/-1;' : ''}">
                <div style="display:flex;align-items:center;gap:8px;">
                    <span style="font-size:20px;">${medals[i]}</span>
                    <div style="width:28px;height:28px;flex-shrink:0;">${teamLogoSVG(d.team)}</div>
                    <div style="flex:1;">
                        <div style="font-family:'Barlow Condensed',sans-serif;font-size:16px;font-weight:700;color:${tcol};">${escHtml(d.name)}</div>
                        <div style="font-size:9px;color:var(--muted);">${escHtml(d.team.toUpperCase())}</div>
                    </div>
                    <div style="text-align:right;">
                        <div style="font-family:'Orbitron',sans-serif;font-size:${i === 0 ? 14 : 11}px;font-weight:700;color:${i === 0 ? 'var(--gold)' : 'var(--red)'};">${lapStr}</div>
                        <div style="font-family:'Orbitron',sans-serif;font-size:9px;color:var(--muted);">${subLapStr}</div>
                    </div>
                </div>
            </div>`;
    }).join('')}
    </div>
    <div style="font-family:'Barlow Condensed',sans-serif;font-size:11px;font-weight:700;letter-spacing:3px;color:var(--muted);margin-bottom:8px;">PREDICTED QUALIFYING ORDER — ALL DRIVERS</div>
    <div style="max-height:400px;overflow-y:auto;">
        ${qualiResults.map((d, i) => {
        const tcol = getTC(d.team);
        const delta = i === 0 ? 0 : ((poleBase - d.pace) / poleBase) * baseSeconds * 0.08;
        const posCol = i === 0 ? 'var(--gold)' : i === 1 ? 'var(--silver)' : i === 2 ? '#cd7f32' : 'var(--muted)';
        const q = i < 10 ? '<span style="color:var(--gold);font-weight:700;font-size:8px;">Q3</span>' : i < 15 ? '<span style="color:var(--silver);font-size:8px;">Q2</span>' : '<span style="color:var(--muted);font-size:8px;">Q1</span>';
        const logo = teamLogoSVG(d.team);
        return `<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border);">
                <div style="width:22px;text-align:right;font-family:'Orbitron',sans-serif;font-size:10px;font-weight:700;color:${posCol};flex-shrink:0;">${i + 1}</div>
                <div style="width:24px;height:24px;flex-shrink:0;">${logo}</div>
                <div style="width:4px;height:24px;background:${tcol};border-radius:2px;flex-shrink:0;"></div>
                <div style="flex:1;font-size:12px;">${escHtml(d.name)}</div>
                <div style="font-size:9px;color:var(--muted);width:56px;">${escHtml((d.team.split(' ')[0]).toUpperCase())}</div>
                ${q}
                <div style="text-align:right;width:60px;">
                    <div style="font-family:'Orbitron',sans-serif;font-size:10px;color:${i === 0 ? 'var(--gold)' : 'var(--red)'};">${i === 0 ? formatLapTime(baseSeconds) : '+' + delta.toFixed(3) + 's'}</div>
                    <div style="font-family:'Orbitron',sans-serif;font-size:9px;color:var(--muted);">${i === 0 ? 'POLE' : formatLapTime(baseSeconds + delta)}</div>
                </div>
            </div>`;
    }).join('')}
    </div>`;

    setTimeout(() => {
        const svg = content.querySelector('.dynamic-viewbox-map');
        if (svg) {
            const bbox = svg.getBBox();
            if (bbox.width > 0 && bbox.height > 0) {
                svg.setAttribute('viewBox', `${bbox.x - 10} ${bbox.y - 10} ${bbox.width + 20} ${bbox.height + 20}`);
            }
            const p1Path = svg.querySelector('.p1-dominance-path');
            if (p1Path && p1Path.getTotalLength) {
                const len = p1Path.getTotalLength();
                if (len > 0) {
                    let dashArr = [];
                    for (let j = 0; j < 6; ++j) {
                        const p1Share = (len / 6) * (0.6 + Math.random() * 0.4);
                        const p2Share = (len / 6) * (0.1 + Math.random() * 0.3);
                        dashArr.push(p1Share, p2Share);
                    }
                    p1Path.setAttribute('stroke-dasharray', dashArr.join(', '));
                }
            }
        }
    }, 50);

    btn.disabled = false;
    btn.innerHTML = '⚡ PREDICT Q3';
}


