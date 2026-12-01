// insights.js — Track drawer, live pace/skill/circuit modifiers, team insights, app init.
// Classic script sharing global scope; load order is set in the template.

// ═══════════════════════════════════════════════════════════════
//  TRACK PROFILE DRAWER
// ═══════════════════════════════════════════════════════════════


function openTrackProfile(code) {
    document.getElementById('track-overlay').classList.add('open');
    document.getElementById('track-drawer').classList.add('open');
    document.body.style.overflow = 'hidden';
    renderTrackProfile(code);
}
function closeTrackDrawer() {
    document.getElementById('track-overlay').classList.remove('open');
    document.getElementById('track-drawer').classList.remove('open');
    document.body.style.overflow = '';
}

function renderTrackProfile(code) {
    const t = TRACK_DB[code];
    const schedule = RACE_SCHEDULE.find(r => r.n === code);

    document.getElementById('trkdrw-flag').textContent = t ? t.flag : '🏁';
    document.getElementById('trkdrw-name').textContent = t ? t.name : (schedule?.f || code);
    document.getElementById('trkdrw-meta').textContent = t
        ? `${t.city} · ${t.country} · First GP: ${t.firstGP}`
        : 'Circuit data not yet available';

    const status = schedule?.done ? '✓ COMPLETED' : schedule?.next ? '▶ NEXT RACE' : schedule?.canc ? '✕ CANCELLED' : 'UPCOMING';
    const statusColor = schedule?.done ? 'var(--green)' : schedule?.next ? 'var(--gold)' : schedule?.canc ? '#c0392b' : 'var(--muted)';
    const cancBanner = schedule?.canc ? `
    <div style="background:rgba(192,57,43,.12);border:1px solid rgba(192,57,43,.45);border-left:4px solid #c0392b;border-radius:6px;padding:14px 16px;margin-bottom:20px;display:flex;align-items:flex-start;gap:12px;">
      <span style="font-size:22px;line-height:1;">🚫</span>
      <div>
<div style="font-family:'Barlow Condensed',sans-serif;font-weight:800;font-size:14px;letter-spacing:2px;color:#e74c3c;margin-bottom:4px;">RACE CANCELLED</div>
<div style="font-size:11px;color:var(--muted);line-height:1.5;">This Grand Prix has been removed from the ${CURRENT_SEASON} calendar. Circuit information is shown below for reference.</div>
      </div>
    </div>` : '';

    if (!t) {
        document.getElementById('trkdrw-body').innerHTML = `
      <div class="ai-box">
<div class="ai-box-hdr"><div class="ai-dot">!</div>CIRCUIT DATA UNAVAILABLE</div>
<div class="ai-txt"><p>Detailed circuit data for <strong>${schedule?.f || code}</strong> is not yet in our database.</p></div>
      </div>`;
        return;
    }

    // Characteristics pills
    const charLabels = { power: '⚡ Power Circuit', downforce: '📉 High Downforce', street: '🏙 Street Circuit', fast: '💨 High Speed', tyre: '🔥 Tyre Killer', overtake: '🔀 Overtaking Track' };
    const charHtml = t.char.map(c => `<div class="track-char-pill ${c}">${charLabels[c] || c}</div>`).join('');

    // Corner visualisation dots
    const totalCorners = t.slow + t.med + t.fast;
    const cornerDots = [
        ...Array(t.slow).fill('slow'),
        ...Array(t.med).fill('med'),
        ...Array(t.fast).fill('fast'),
        ...Array(t.smZones || 0).fill('sm'),
    ].map(type => `<div class="corner-dot ${type}" title="${type}"></div>`).join('');

    // Recent winners table
    const winnersHtml = t.recentWinners.map((w, i) => `<tr>
    <td style="font-family:'Orbitron',sans-serif;font-size:10px;color:${i === 0 ? 'var(--gold)' : 'var(--text)'};">${w.year}${i === 0 && schedule?.done ? ` <span style="background:var(--red);color:#fff;font-size:8px;padding:1px 4px;border-radius:2px;">LATEST</span>` : ''}</td>
    <td style="font-family:'Barlow Condensed',sans-serif;font-size:14px;font-weight:700;color:${i === 0 && schedule?.done ? 'var(--gold)' : 'var(--text)'};">${escHtml(w.driver)}</td>
    <td style="font-size:10px;color:${getTC(w.team)}">${escHtml(w.team)}</td>
    <td style="font-size:10px;color:var(--muted);">${w.pole}</td>
  </tr>`).join('');

    document.getElementById('trkdrw-body').innerHTML = `
    ${cancBanner}
    <!-- STATUS BADGE -->
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:18px;">
      <span style="background:${statusColor};color:#fff;font-size:10px;font-weight:700;padding:4px 10px;border-radius:3px;letter-spacing:2px;font-family:'Barlow Condensed',sans-serif;">${status}</span>
      ${schedule?.sprint ? '<span style="background:rgba(150,80,255,.15);color:#c084fc;border:1px solid rgba(150,80,255,.3);font-size:10px;font-weight:700;padding:3px 9px;border-radius:3px;letter-spacing:2px;font-family:\'Barlow Condensed\',sans-serif;">SPRINT WEEKEND</span>' : ''}
    </div>

    <!-- CHARACTERISTICS -->
    <div class="track-char">${charHtml}</div>

    <!-- HEADLINE STATS -->
    <div class="track-stat-grid">
      <div class="stat-card" style="border-top:2px solid var(--red);">
<div class="stat-val" style="color:var(--red);font-size:16px;">${t.length}km</div>
<div class="stat-lbl">Circuit Length</div>
      </div>
      <div class="stat-card" style="border-top:2px solid var(--gold);">
<div class="stat-val" style="color:var(--gold);font-size:18px;">${t.laps}</div>
<div class="stat-lbl">Race Laps</div>
      </div>
      <div class="stat-card">
<div class="stat-val big" style="color:var(--text);">${t.corners}</div>
<div class="stat-lbl">Corners</div>
      </div>
      <div class="stat-card">
<div class="stat-val big" style="color:#00b4ff;">${t.smZones || 0}</div>
<div class="stat-lbl">SM Zones (est.)</div>
      </div>
      <div class="stat-card">
<div class="stat-val big" style="color:var(--green);">${t.topSpeed}</div>
<div class="stat-lbl">Top Speed (km/h)</div>
      </div>
      <div class="stat-card">
<div class="stat-val big" style="color:var(--muted);">${t.avgSpeed}</div>
<div class="stat-lbl">Avg Speed (km/h)</div>
      </div>
      <div class="stat-card">
<div class="stat-val big" style="color:var(--gold);font-size:13px;">${t.lapRecord.time}</div>
<div class="stat-lbl">Lap Record</div>
      </div>
      <div class="stat-card">
<div class="stat-val" style="color:var(--text);font-size:11px;">${escHtml(t.lapRecord.driver)}</div>
<div class="stat-lbl">${t.lapRecord.year} — ${escHtml(t.lapRecord.team)}</div>
      </div>
    </div>

    <!-- CORNER BREAKDOWN -->
    <div class="career-section">
      <div class="section-title">CORNER PROFILE</div>
      <div class="track-corner-bar">${cornerDots}</div>
      <div style="background:rgba(0,180,255,.08);border:1px solid rgba(0,180,255,.2);border-radius:6px;padding:10px 12px;margin-bottom:12px;font-size:10px;line-height:1.7;color:var(--text);">
<span style="color:#00b4ff;font-weight:700;letter-spacing:1px;">STRAIGHT MODE (SM)</span> — Both front &amp; rear wings open to reduce drag. Available to <em>all</em> drivers on defined straights, every lap, regardless of gap. Not an overtaking aid — it exists for power unit efficiency.<br>
<span style="color:var(--gold);font-weight:700;letter-spacing:1px;">OVERTAKE MODE (OM)</span> — When within 1 second of the car ahead at the detection point (final corner), the chasing driver gets +0.5MJ extra electrical deployment on the following lap. Replaces DRS as the overtaking aid.
      </div>
      <div class="track-legend">
<div class="track-legend-item"><div class="track-legend-dot" style="background:#e8002d;"></div>Slow (${t.slow})</div>
<div class="track-legend-item"><div class="track-legend-dot" style="background:#f5c842;"></div>Medium (${t.med})</div>
<div class="track-legend-item"><div class="track-legend-dot" style="background:#00d47e;"></div>Fast (${t.fast})</div>
<div class="track-legend-item"><div class="track-legend-dot" style="background:#00b4ff;border-radius:3px;"></div>Straight Mode Zones (${t.smZones || 0}) — open to all drivers</div>
      </div>
    </div>

    <!-- BIO -->
    <div class="bio-card">
      <div class="bio-grid">
<div class="bio-item"><span>Race Distance: </span><strong>${t.raceDistance}km</strong></div>
<div class="bio-item"><span>First GP: </span><strong>${t.firstGP}</strong></div>
<div class="bio-item"><span>Elevation Change: </span><strong>${t.elevation}m</strong></div>
<div class="bio-item"><span>Tyre Wear: </span><strong style="font-size:10px;color:var(--gold);">${t.tyreWear}</strong></div>
<div class="bio-item" style="grid-column:1/-1;"><span>Key Corner: </span><strong style="font-size:10px;">${t.keyCorner}</strong></div>
<div class="bio-item" style="grid-column:1/-1;"><span>Typical Weather: </span><strong style="font-size:10px;">${t.weather}</strong></div>
      </div>
      <div class="bio-text">${t.bio}</div>
    </div>

    <!-- NOTABLE FACTS -->
    <div class="detail-card" style="margin-bottom:18px;">
      <div class="detail-title">CIRCUIT FACTS</div>
      ${t.notable.map(n => `<div class="detail-item" style="align-items:flex-start;gap:8px;">
<span style="color:var(--red);flex-shrink:0;">▸</span>
<span class="detail-key" style="font-size:10px;line-height:1.6;">${n}</span>
      </div>`).join('')}
    </div>

    <!-- RECENT WINNERS -->
    <div class="career-section" style="margin-bottom:0;">
      <div class="section-title">RECENT WINNERS</div>
      <div style="overflow-x:auto;">
<table class="track-winners">
  <thead><tr><th>Year</th><th>Winner</th><th>Team</th><th>Pole</th></tr></thead>
  <tbody>${winnersHtml}</tbody>
</table>
      </div>
    </div>`;
}

// ═══════════════════════════════════════════════════════════════
//  LIVE PACE RATINGS — from qualifying gap-to-pole
//  Fetches all 2026 qualifying sessions from Ergast, calculates
//  each team's average gap to pole as %, updates TEAM_PACE live.
//  Falls back to hardcoded priors if API unavailable.
// ═══════════════════════════════════════════════════════════════

// Driver → team mapping for qualifying data (Ergast uses driverId)
const DRIVER_TEAM_MAP = BOOT.DRIVER_TEAM_MAP || {};

// Parse "1:23.456" or "83.456" → seconds
function parseQualTime(t) {
    if (!t || t === '\\N') return null;
    const parts = t.split(':');
    if (parts.length === 2) return parseFloat(parts[0]) * 60 + parseFloat(parts[1]);
    return parseFloat(t);
}

async function fetchLivePaceRatings() {
    try {
        const data = await apiPost('/api/live-pace', {
            teamPace: TEAM_PACE,
            driverSkill: DRIVER_SKILL,
            circuitModifiers: CIRCUIT_MODIFIERS,
            raceSchedule: RACE_SCHEDULE
        });
        if (data?.ok) {
            if (data.teamPace) Object.assign(TEAM_PACE, data.teamPace);
            if (data.driverSkill) DRIVER_SKILL = { ...DRIVER_SKILL, ...data.driverSkill };
            if (data.circuitModifiers) {
                for (const [k, v] of Object.entries(data.circuitModifiers)) {
                    CIRCUIT_MODIFIERS[k] = v;
                }
            }
            const el = document.getElementById('pace-src');
            if (el && data.paceLabelHtml) el.innerHTML = data.paceLabelHtml;
            console.log('[F1] Live pace ratings updated from Python backend ✓');
            return;
        }
    } catch (e) {
        console.log('[F1] Python live pace API unavailable — keeping priors:', e.message);
    }
    const el = document.getElementById('pace-src');
    if (el) el.innerHTML = `PACE RATINGS: <span style="color:var(--muted);">● HARDCODED PRIORS</span>`;
}

const CIRCUIT_ID_MAP = BOOT.CIRCUIT_ID_MAP || {};

function updateRaceScheduleFromResults(races) {
    if (!races || !races.length) return;

    // Which circuit codes have completed race results?
    const completedCodes = new Set();
    for (const race of races) {
        const circId = race.Circuit?.circuitId || '';
        const code = CIRCUIT_ID_MAP[circId];
        if (code) completedCodes.add(code);
    }

    if (!completedCodes.size) return;

    // Update RACE_SCHEDULE flags
    let foundNext = false;
    for (const r of RACE_SCHEDULE) {
        if (r.canc) continue;
        if (completedCodes.has(r.n)) {
            r.done = true;
            delete r.next;
        } else if (!foundNext) {
            r.next = true;
            foundNext = true;
            delete r.done;
        } else {
            delete r.done;
            delete r.next;
        }
    }

    console.log(`[F1] Race schedule auto-updated: ${completedCodes.size} done, next = ${RACE_SCHEDULE.find(r => r.next)?.n || '?'} ✓`);

    // If the currently selected/active track is now done, advance to the next race automatically
    const currentCode = normalizeTrackCode(selectedRaceCode || activeTrackCode || '');
    if (currentCode && completedCodes.has(currentCode)) {
        console.log(`[F1] Current track ${currentCode} is now completed — advancing to next race.`);
        selectedRaceCode = null;
        activeTrackCode = null;
        const newCode = getActiveTrackCode();
        activeTrackCode = newCode;
        if (typeof activeTab !== 'undefined' && activeTab === 'live') {
            resetLiveTrackMap();
            loadTrackShape(true);
        }
        if (typeof activeTab !== 'undefined' && activeTab === 'strategy') {
            if (typeof loadRaceStrategy === 'function') loadRaceStrategy(true);
        }
        if (typeof activeTab !== 'undefined' && activeTab === 'tyres') {
            if (typeof loadTyres === 'function') loadTyres(true);
        }
    }

    // Re-render calendar with updated flags
    renderCalendar();
}

// ═══════════════════════════════════════════════════════════════
//  LIVE DRIVER SKILL — blend priors with qualifying performance
//  Uses average qualifying position to adjust skill ratings
// ═══════════════════════════════════════════════════════════════
function updateLiveDriverSkill(qualRaces) {
    if (!qualRaces || !qualRaces.length) return;

    const total = RACE_SCHEDULE.filter(r => !r.canc).length;
    const done = qualRaces.length;
    const liveWeight = Math.sqrt(done / total); // sqrt for faster convergence

    // Average qualifying position per driver
    const driverQualPositions = {}; // driverId → [pos, pos, ...]

    for (const race of qualRaces) {
        for (const r of (race.QualifyingResults || [])) {
            const id = r.Driver?.driverId;
            const pos = parseInt(r.position);
            if (!id || isNaN(pos)) continue;
            if (!driverQualPositions[id]) driverQualPositions[id] = [];
            driverQualPositions[id].push(pos);
        }
    }

    let updated = 0;
    for (const [driverId, positions] of Object.entries(driverQualPositions)) {
        const driverName = DRIVER_ID_MAP[driverId];
        if (!driverName) continue;

        const avgPos = positions.reduce((a, b) => a + b, 0) / positions.length;
        // Convert qualifying position → 0-1 skill scale
        // P1 → 0.98, P10 → 0.78, P20 → 0.58
        const liveSkill = Math.max(0.98 - (avgPos - 1) * 0.02, 0.50);
        const prior = DRIVER_SKILL_PRIORS[driverName] ?? 0.70;

        DRIVER_SKILL[driverName] = Math.round((prior * (1 - liveWeight) + liveSkill * liveWeight) * 1000) / 1000;
        updated++;
    }

    if (updated > 0) {
        console.log(`[F1] Driver skill updated from ${done} qualifying session(s) — ${updated} drivers ✓`);
    }
}

// ═══════════════════════════════════════════════════════════════
//  LIVE CIRCUIT MODIFIERS — from qualifying data per circuit
//  For each completed circuit, compute team's relative performance
//  vs their season average. Replaces hardcoded priors for raced circuits.
// ═══════════════════════════════════════════════════════════════
function updateCircuitModifiers(qualRaces) {
    if (!qualRaces || !qualRaces.length) return;

    // First compute season-average gap-to-pole per team
    const teamSeasonGaps = {};
    for (const race of qualRaces) {
        const results = race.QualifyingResults || [];
        let poleTime = null;
        for (const r of results) {
            const t = parseQualTime(r.Q3) || parseQualTime(r.Q2) || parseQualTime(r.Q1);
            if (t && (!poleTime || t < poleTime)) poleTime = t;
        }
        if (!poleTime) continue;

        for (const r of results) {
            const team = DRIVER_TEAM_MAP[r.Driver?.driverId];
            if (!team) continue;
            const driverTime = parseQualTime(r.Q3) || parseQualTime(r.Q2) || parseQualTime(r.Q1);
            if (!driverTime) continue;
            const gapPct = (driverTime - poleTime) / poleTime;
            if (!teamSeasonGaps[team]) teamSeasonGaps[team] = [];
            teamSeasonGaps[team].push(gapPct);
        }
    }

    // Season average per team
    const seasonAvg = {};
    for (const [team, gaps] of Object.entries(teamSeasonGaps)) {
        seasonAvg[team] = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    }

    // Now compute per-circuit modifiers for completed circuits
    let circuitsUpdated = 0;
    for (const race of qualRaces) {
        const circId = race.Circuit?.circuitId || '';
        const code = CIRCUIT_ID_MAP[circId];
        if (!code) continue;

        const results = race.QualifyingResults || [];
        let poleTime = null;
        for (const r of results) {
            const t = parseQualTime(r.Q3) || parseQualTime(r.Q2) || parseQualTime(r.Q1);
            if (t && (!poleTime || t < poleTime)) poleTime = t;
        }
        if (!poleTime) continue;

        // Calculate per-circuit modifier for each team
        const circuitMods = {};
        for (const r of results) {
            const team = DRIVER_TEAM_MAP[r.Driver?.driverId];
            if (!team) continue;
            const driverTime = parseQualTime(r.Q3) || parseQualTime(r.Q2) || parseQualTime(r.Q1);
            if (!driverTime) continue;
            const gapPct = (driverTime - poleTime) / poleTime;

            // Modifier = team performance at this circuit relative to season average
            // If team is closer to pole here than usual → modifier > 1.0
            const sAvg = seasonAvg[team] || 0.02;
            const circuitDelta = sAvg - gapPct; // positive = better than average here
            const modifier = 1.0 + circuitDelta * 5; // scale: ±0.02 gap → ±0.10 modifier

            if (!circuitMods[team]) circuitMods[team] = [];
            circuitMods[team].push(modifier);
        }

        // Average per team and blend with existing priors
        const priorMods = CIRCUIT_MODIFIERS[code] || {};
        const liveMods = {};
        for (const [team, mods] of Object.entries(circuitMods)) {
            const avgMod = mods.reduce((a, b) => a + b, 0) / mods.length;
            const prior = priorMods[team] || 1.0;
            liveMods[team] = Math.round((prior * 0.3 + avgMod * 0.7) * 1000) / 1000; // 70% live
        }

        CIRCUIT_MODIFIERS[code] = { ...priorMods, ...liveMods };
        circuitsUpdated++;
    }

    if (circuitsUpdated > 0) {
        console.log(`[F1] Circuit modifiers updated for ${circuitsUpdated} completed circuit(s) ✓`);
    }
}

// ═══════════════════════════════════════════════════════════════
//  AUTO TEAM INSIGHTS — generate strengths/weaknesses from data
//  Replaces hardcoded narrative with dynamic analysis
// ═══════════════════════════════════════════════════════════════
function generateTeamInsights() {
    const drvs = liveDrivers.length ? liveDrivers : FB_DRIVERS;
    const cons = liveConstructors.length ? liveConstructors : FB_CONSTRUCTORS;
    const done = Math.max(RACE_SCHEDULE.filter(r => r.done).length, 1);

    const ORDER = TEAM_ORDER;

    for (const teamName of ORDER) {
        const eng = TEAM_ENGINEERING[teamName];
        if (!eng) continue;

        const live = findConstructorEntry(teamName, cons) || { pts: 0, pos: 11 };
        const pace = TEAM_PACE[teamName] || 0.50;
        const teamDrivers = teamDriversFor(teamName, drvs);

        const teamPts = live.pts;
        const ptsPerRace = done > 0 ? (teamPts / done).toFixed(1) : 0;
        const avgRel = teamDrivers.length
            ? teamDrivers.reduce((a, d) => a + (RELIABILITY[d.name] ?? 0.93), 0) / teamDrivers.length
            : 0.93;
        const pitScore = LIVE_PITSTOPS[teamName] || eng.pitstop || 78;

        // Auto-generate strengths
        const strengths = [];
        if (live.pos <= 3) strengths.push(`P${live.pos} in constructors — ${teamPts} points from ${done} race${done > 1 ? 's' : ''}`);
        if (pace >= 0.90) strengths.push(`Top-tier car pace (${Math.round(pace * 100)}/100)`);
        if (avgRel >= 0.95) strengths.push(`Excellent reliability (${Math.round(avgRel * 100)}%)`);
        if (pitScore >= 88) strengths.push(`Elite pit stop execution (${pitScore}/100)`);
        if (ptsPerRace >= 20) strengths.push(`${ptsPerRace} points per race — championship pace`);
        teamDrivers.forEach(d => {
            if (d.pts >= teamPts * 0.6 && d.pts > 10) strengths.push(`${d.name.split(' ').pop()} carrying the team with ${d.pts} points`);
        });
        if (live.pos <= 5 && pace < 0.75) strengths.push(`Overperforming vs car pace — extracting maximum`);
        if (!strengths.length) strengths.push('Competitive midfield package');

        // Auto-generate weaknesses
        const weaknesses = [];
        if (avgRel < 0.88) weaknesses.push(`Reliability concern — ${Math.round((1 - avgRel) * 100)}% DNF rate`);
        if (pitScore < 78) weaknesses.push(`Pit stops below average (${pitScore}/100)`);
        if (live.pos > 7 && pace > 0.60) weaknesses.push(`P${live.pos} in standings — underperforming vs car potential`);
        if (pace < 0.55) weaknesses.push(`Lowest car pace in the field (${Math.round(pace * 100)}/100)`);
        const leader = cons[0];
        if (leader && leader.pts - teamPts > 50) weaknesses.push(`${leader.pts - teamPts} points behind ${leader.name || 'P1'}`);
        teamDrivers.forEach(d => {
            if (d.pts === 0 && done >= 2) weaknesses.push(`${d.name.split(' ').pop()} yet to score in ${done} races`);
        });
        if (!weaknesses.length) weaknesses.push('No major weaknesses identified');

        // Auto-generate improvements
        const improvements = [];
        if (avgRel < 0.90) improvements.push({ tag: 'engine', advice: `Reliability at ${Math.round(avgRel * 100)}% needs immediate attention — target ${Math.round(Math.min(avgRel + 0.05, 0.98) * 100)}% by mid-season through PU conservation modes.` });
        if (pitScore < 82) improvements.push({ tag: 'pit', advice: `Pit stops averaging ${pitScore}/100 — dedicated pit crew drills and equipment audit needed before next race.` });
        if (pace < 0.70 && live.pos > 6) improvements.push({ tag: 'aero', advice: `Car pace deficit significant (${Math.round(pace * 100)}/100) — prioritise aerodynamic development, consider bold setup experiments at upcoming races.` });
        if (ptsPerRace < 5 && pace > 0.55) improvements.push({ tag: 'strat', advice: `Only ${ptsPerRace} pts/race despite decent pace — review race strategy and qualifying preparation for missed opportunities.` });
        if (!improvements.length) improvements.push({ tag: 'strat', advice: `Maintain current trajectory — ${ptsPerRace} pts/race is on target. Focus on consistency and development for second half of season.` });

        // Patch TEAM_ENGINEERING with live insights
        eng.strengths = strengths;
        eng.weaknesses = weaknesses;
        eng.improvements = improvements;
    }

    console.log(`[F1] Team insights auto-generated for ${ORDER.length} teams ✓`);
}

// ═══════════════════════════════════════════════════════════════
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeDrawer(); closeTeamDrawer(); closeTrackDrawer(); }
});
// ═══════════════════════════════════════════════════════════════
async function initApp() {
    try {
        renderCalendar();
        renderStandingsSkeletons();
        hideLoadingScreen();

        await fetchDriverHeadshots();
        await loadDynamicBios();
        await loadStandings();

        // Continue loading other sections after sidebar is stable.
        try { fetchLive2026Stats(); } catch (e) { }
        try { fetchLivePaceRatings(); } catch (e) { }
        try { fetchLivePitStops(); } catch (e) { }
        try { startLiveRaceMonitor(); } catch (e) { }
        try { startRaceContextAutoRefresh(); } catch (e) { }

    } catch (e) {
        console.error('App init failed:', e);
    } finally {
        generateTeamInsights();
    }
}

initApp();

// Auto-refresh standings and live season stats every 30 minutes
setInterval(() => {
    console.log('[F1] Triggering scheduled background stats refresh...');
    loadStandings().then(() => {
        fetchLive2026Stats();
        generateTeamInsights();
    });
}, 1800000); // 30 minutes

// Pick up calendar/results/team changes in a page that stays open (a race
// finishes, a round is added or moved, a driver changes team). Checks every
// 10 minutes; reloads only while the tab is in the background so it never
// interrupts someone reading.
(function watchSeasonChanges() {
    const loaded = BOOT.SEASON_SIGNATURE;
    if (!loaded) return;  // static data only (offline at load): nothing to compare
    let pendingReload = false;
    async function check() {
        try {
            const res = await apiGet('/api/season-signature');
            if (res && res.ok && res.signature && res.signature !== loaded) {
                pendingReload = true;
                if (document.hidden) location.reload();
            }
        } catch (e) { /* offline: try again next time */ }
    }
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && pendingReload) location.reload();
    });
    setInterval(check, 10 * 60 * 1000);
})();

// Show only the first section's tabs on load.
try { syncTabGroup(tabGroupOf(activeTab) || 'predictions'); } catch (e) { /* tabs missing */ }
