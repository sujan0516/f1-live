// data.js — Constants, bootstrap data, driver/team databases, calendar.
// Classic script sharing global scope; load order is set in the template.

// ═══════════════════════════════════════════════════════════════
//  CONSTANTS
// ═══════════════════════════════════════════════════════════════
const OPENF1 = 'https://api.openf1.org/v1';
const JOLPICA = 'https://api.jolpi.ca/ergast/f1';
const BOOT = window.__PY_BOOT__ || {};
// Season shown (follows the server: switches to the new year in March).
const CURRENT_SEASON = BOOT.SEASON_YEAR || new Date().getFullYear();

let liveDrivers = [], liveConstructors = [], latestMonteCarloResult = null;
let liveTimingInterval = null;

// ─── Dynamic Bios Global State ───────────────────────────────────
let DYNAMIC_BIOS = { drivers: {}, teams: {} };

function normalizeBioLookupName(name = '') {
    return String(name || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function dynamicDriverBioFor(name) {
    const raw = String(name || '').trim();
    if (DYNAMIC_BIOS?.drivers?.[raw]) return DYNAMIC_BIOS.drivers[raw];
    const norm = normalizeBioLookupName(raw);
    for (const [k, v] of Object.entries(DYNAMIC_BIOS?.drivers || {})) {
        if (normalizeBioLookupName(k) === norm) return v;
    }
    return null;
}

function dynamicTeamBioFor(name) {
    const raw = String(name || '').trim();
    if (DYNAMIC_BIOS?.teams?.[raw]) return DYNAMIC_BIOS.teams[raw];
    const norm = normalizeBioLookupName(raw);
    for (const [k, v] of Object.entries(DYNAMIC_BIOS?.teams || {})) {
        if (normalizeBioLookupName(k) === norm) return v;
    }
    return null;
}

async function loadDynamicBios() {
    try {
        const res = await apiGet('/api/dynamic-bios');
        if (res?.ok && res.data) {
            DYNAMIC_BIOS = {
                drivers: res.data.drivers || {},
                teams: res.data.teams || {}
            };
        }
    } catch (e) {
        console.warn('Dynamic bios unavailable:', e);
    }
}

async function manualUpdateBios() {
    const el = document.getElementById('bio-update-status');
    if (el) el.textContent = 'Updating bios from latest completed session…';
    try {
        const res = await apiPost('/api/update-bios', { force: true });
        if (res?.ok) {
            await loadDynamicBios();
            if (el) {
                el.textContent = res.skipped
                    ? `Already up to date. Session ${res.sessionKey || ''} was already processed.`
                    : `Updated ${res.updatedDrivers || 0} drivers and ${res.updatedTeams || 0} teams from ${res.sessionKey || 'latest session'}.`;
            }
        } else {
            if (el) el.textContent = res?.error || 'Bio update failed. No completed session found.';
        }
    } catch (e) {
        if (el) el.textContent = 'Bio update failed. Check backend logs.';
        console.warn('Manual bio update failed:', e);
    }
}

const TC = {
    mercedes: '#00d2be', ferrari: '#e8002d', mclaren: '#ff8000', 'red bull': '#3671c6',
    'racing bulls': '#6692ff', alpine: '#0090ff', williams: '#37bedd', 'aston martin': '#006f62',
    haas: '#b6babd', audi: '#c0c0c0', cadillac: '#b50000'
};
// Colours published for the latest session (new teams, livery changes) override the defaults.
try {
    Object.entries(BOOT.TEAM_COLORS_LIVE || {}).forEach(([team, colour]) => { TC[team.toLowerCase()] = colour; });
} catch (e) { /* keep defaults */ }
function getTC(name = '') { const k = name.toLowerCase(); for (const key in TC) if (k.includes(key)) return TC[key]; return '#5a6278'; }

// Data Models
const RACE_SCHEDULE = (BOOT.RACE_SCHEDULE || []).map(r => ({ ...r }));
const TRACK_DB = BOOT.TRACK_DB || {};

const EVENT_DATES_2026 = {
    "AUS": "2026-03-06T00:00:00Z",
    "CHN": "2026-03-13T00:00:00Z",
    "JPN": "2026-03-27T00:00:00Z",
    "MIA": "2026-05-01T00:00:00Z",
    "CAN": "2026-05-22T00:00:00Z",
    "MON": "2026-06-05T00:00:00Z",
    "BCN": "2026-06-12T00:00:00Z",
    "AUT": "2026-06-26T00:00:00Z",
    "GBR": "2026-07-03T00:00:00Z",
    "BEL": "2026-07-17T00:00:00Z",
    "HUN": "2026-07-24T00:00:00Z",
    "NED": "2026-08-21T00:00:00Z",
    "ITA": "2026-09-04T00:00:00Z",
    "MAD": "2026-09-11T00:00:00Z",
    "AZE": "2026-09-24T00:00:00Z",
    "SGP": "2026-10-09T00:00:00Z",
    "USA": "2026-10-23T00:00:00Z",
    "MEX": "2026-10-30T00:00:00Z",
    "BRA": "2026-11-06T00:00:00Z",
    "LVS": "2026-11-19T00:00:00Z",
    "QAT": "2026-11-27T00:00:00Z",
    "ABU": "2026-12-04T00:00:00Z"
};

function updateNextRaceCountdown() {
    const nextRace = RACE_SCHEDULE.find(r => r.next) || RACE_SCHEDULE.find(r => !r.done && !r.canc);
    const countdownEl = document.getElementById('next-race-countdown');
    const lblEl = document.getElementById('next-race-lbl');
    if (!nextRace || !countdownEl) return;

    // Real race start from the live calendar; the fixed table is only a fallback.
    // (the fixed table is the 2026 calendar, so only use it in 2026)
    const dateStr = nextRace.raceStart || (CURRENT_SEASON === 2026 ? EVENT_DATES_2026[nextRace.n] : null);
    if (!dateStr) {
        countdownEl.textContent = 'TBD';
        lblEl.textContent = 'NEXT RACE';
        return;
    }

    const targetDate = new Date(dateStr).getTime();
    const now = new Date().getTime();
    const diff = targetDate - now;

    if (diff <= 0) {
        countdownEl.textContent = 'LIVE NOW';
        lblEl.textContent = String(nextRace.f).toUpperCase();
        return;
    }

    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    const seconds = Math.floor((diff % (1000 * 60)) / 1000);

    countdownEl.textContent = `${days}D ${String(hours).padStart(2, '0')}H ${String(minutes).padStart(2, '0')}M ${String(seconds).padStart(2, '0')}S`;
    lblEl.textContent = String(nextRace.f).toUpperCase();
}
setInterval(updateNextRaceCountdown, 1000);
setTimeout(updateNextRaceCountdown, 100);

function updateOpeningTrack() {
    const nextRace = RACE_SCHEDULE.find(r => r.next) || RACE_SCHEDULE.find(r => !r.done) || RACE_SCHEDULE[0] || { f: 'F1', n: 'JPN' };

    // Dynamically load the exact track layout mapped in the internal F1 database
    // If a track misses vector data, it softly falls back to a continuous loop to prevent rendering bugs
    const dbTrack = TRACK_DB[nextRace?.n];
    const fallbackPath = "M 50 150 C 50 50 350 50 350 150 C 350 250 50 250 50 150 Z";
    const track = { p: (dbTrack && dbTrack.p) ? dbTrack.p : fallbackPath };

    const container = document.getElementById('ls-track-container');
    if (!container) return;

    container.innerHTML = `
        <div class="ls-track-title">${String(nextRace.f || 'F1 2026').toUpperCase()}</div>
        <svg width="450" height="320" viewBox="0 0 100 100" class="ls-track-map" preserveAspectRatio="xMidYMid meet" style="overflow:visible; filter: drop-shadow(0 0 12px rgba(255,255,255,0.08));">
            <path d="${track.p}" class="dynamic-map-path" fill="none" stroke="#252a35" stroke-width="25" stroke-linecap="round" vector-effect="non-scaling-stroke" />
            <path d="${track.p}" fill="none" stroke="#333a4a" stroke-width="18" stroke-linecap="round" vector-effect="non-scaling-stroke" />
            <path d="${track.p}" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.8" vector-effect="non-scaling-stroke" />
            <path d="${track.p}" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="10,20" opacity="1" vector-effect="non-scaling-stroke" />
            
            <circle r="12" fill="#001a30" stroke="#f5c842" stroke-width="3.5">
                <animateMotion path="${track.p}" dur="6s" repeatCount="indefinite" rotate="auto" />
            </circle>
            <circle r="11" fill="#006f62" stroke="#c4f24d" stroke-width="3" opacity="1">
                <animateMotion path="${track.p}" dur="6s" repeatCount="indefinite" rotate="auto" begin="0.4s" />
            </circle>
            <circle r="10" fill="#e8002d" stroke="#ffffff" stroke-width="2.5" opacity="1">
                <animateMotion path="${track.p}" dur="6.5s" repeatCount="indefinite" rotate="auto" begin="1.0s" />
            </circle>
        </svg>
    `;

    // Calculate bounding box natively via browser engine to ensure perfect coordinate clamping
    setTimeout(() => {
        try {
            const svg = container.querySelector('svg');
            const pathEl = svg.querySelector('.dynamic-map-path');
            if (pathEl) {
                const box = pathEl.getBBox();
                const padX = box.width * 0.15;
                const padY = box.height * 0.15;
                svg.setAttribute('viewBox', `${box.x - padX} ${box.y - padY} ${box.width + padX * 2} ${box.height + padY * 2}`);
            }
        } catch (e) { console.error("Could not calculate dynamic bbox:", e); }
    }, 30);
}
setTimeout(updateOpeningTrack, 500);

const TEAM_METRICS = BOOT.TEAM_METRICS || {};


const TEAM_ORDER = BOOT.TEAM_ORDER || ['Mercedes', 'Ferrari', 'McLaren', 'Red Bull', 'Racing Bulls', 'Haas', 'Alpine', 'Williams', 'Aston Martin', 'Audi', 'Cadillac'];
const TEAM_ENGINEERING = Object.fromEntries(
    Object.entries(TEAM_METRICS).map(([name, metrics]) => [name, {
        ...metrics,
        strengths: [],
        weaknesses: [],
        improvements: []
    }])
);

function teamKey(name = '') {
    return String(name || '')
        .toLowerCase()
        .replace(/scuderia /g, '')
        .replace(/formula 1 team/g, '')
        .replace(/f1 team/g, '')
        .replace(/team/g, '')
        .replace(/amg petronas/g, 'mercedes')
        .replace(/petronas/g, '')
        .replace(/oracle /g, '')
        .replace(/red bull racing/g, 'red bull')
        .replace(/aston martin aramco/g, 'aston martin')
        .replace(/visa cash app racing bulls/g, 'racing bulls')
        .replace(/visa cash app rb/g, 'racing bulls')
        .replace(/visa cash app /g, '')
        .replace(/cash app /g, '')
        .replace(/\brb\b/g, 'racing bulls')
        .replace(/kick sauber ferrari/g, 'audi')
        .replace(/stake sauber ferrari/g, 'audi')
        .replace(/sauber ferrari/g, 'audi')
        .replace(/stake f1 team kick sauber/g, 'audi')
        .replace(/kick sauber/g, 'audi')
        .replace(/stake sauber/g, 'audi')
        .replace(/\bsauber\b/g, 'audi')
        .replace(/atlassian /g, '')
        .replace(/williams racing/g, 'williams')
        .replace(/bwt /g, '')
        .replace(/tgr /g, '')
        .replace(/visa /g, '')
        .replace(/ hp/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function canonicalTeamName(name = '') {
    const raw = String(name || '').trim();
    if (!raw) return '';
    const key = teamKey(raw);

    if (/(^| )racing bulls($| )/.test(key) || key === 'rb') return 'Racing Bulls';
    if (/(^| )red bull($| )/.test(key)) return 'Red Bull';
    if (/(^| )mercedes($| )/.test(key)) return 'Mercedes';
    if (/(^| )audi($| )/.test(key)) return 'Audi';
    if (/(^| )ferrari($| )/.test(key)) return 'Ferrari';
    if (/(^| )mclaren($| )/.test(key)) return 'McLaren';
    if (/(^| )haas($| )/.test(key)) return 'Haas';
    if (/(^| )alpine($| )/.test(key)) return 'Alpine';
    if (/(^| )williams($| )/.test(key)) return 'Williams';
    if (/(^| )aston martin($| )/.test(key)) return 'Aston Martin';
    if (/(^| )cadillac($| )/.test(key)) return 'Cadillac';

    const direct = TEAM_ORDER.find(team => {
        const teamNorm = teamKey(team);
        return key === teamNorm || key.includes(teamNorm) || teamNorm.includes(key);
    });
    return direct || raw;
}

function normalizeConstructorsStandings(constructors = []) {
    const merged = new Map();
    (constructors || []).forEach((entry, idx) => {
        const name = canonicalTeamName(entry?.name || entry?.team_name || '');
        if (!name) return;
        const pts = Number(entry?.pts ?? entry?.points ?? 0) || 0;
        const pos = Number(entry?.pos ?? entry?.position ?? idx + 1) || idx + 1;
        const prev = merged.get(name);
        if (!prev || pts > prev.pts || (pts === prev.pts && pos < prev.pos)) {
            merged.set(name, { name, pts, pos });
        }
    });
    return Array.from(merged.values())
        .sort((a, b) => (b.pts - a.pts) || (a.pos - b.pos) || TEAM_ORDER.indexOf(a.name) - TEAM_ORDER.indexOf(b.name))
        .map((entry, idx) => ({ ...entry, pos: idx + 1 }));
}

function normalizeDriverStandings(drivers = []) {
    return (drivers || []).map((entry, idx) => ({
        ...entry,
        pos: Number(entry?.pos ?? idx + 1) || idx + 1,
        pts: Number(entry?.pts ?? entry?.points ?? 0) || 0,
        team: canonicalTeamName(entry?.team || entry?.team_name || '')
    }));
}

function findConstructorEntry(teamName, constructors = []) {
    const target = canonicalTeamName(teamName);
    return (constructors || []).find(c => canonicalTeamName(c?.name || c?.team_name || '') === target) || null;
}

function teamDriversFor(teamName, drivers = []) {
    const target = canonicalTeamName(teamName);
    return (drivers || []).filter(d => canonicalTeamName(d?.team || d?.team_name || '') === target);
}

function constructorNameForDriverTeam(teamName, constructors = []) {
    return findConstructorEntry(teamName, constructors)?.name || canonicalTeamName(teamName) || '';
}

function metricClass(val, highGood = 88, midGood = 76) {
    if (val >= highGood) return 'g';
    if (val >= midGood) return 'w';
    return 'b';
}

function toggleTeamCard(el) {
    if (!el) return;
    el.classList.toggle('open');
}

function runTeamAnalysis() {
    const btn = document.getElementById('btn-teams');
    const host = document.getElementById('teams-content');
    if (!host) return;

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="loader" style="width:13px;height:13px;border-width:2px;"></span> ANALYSING…';
    }

    try {
        generateTeamInsights();

        const constructors = normalizeConstructorsStandings(liveConstructors.length ? liveConstructors : FB_CONSTRUCTORS);
        const drivers = normalizeDriverStandings(liveDrivers.length ? liveDrivers : FB_DRIVERS);
        const done = Math.max(RACE_SCHEDULE.filter(r => r.done).length, 1);
        const total = Math.max(RACE_SCHEDULE.filter(r => !r.canc).length, done);
        const remaining = Math.max(total - done, 0);
        const mcProjectionByTeam = {};
        Object.entries(latestMonteCarloResult?.constructorMedianPts || {}).forEach(([name, pts]) => {
            const key = canonicalTeamName(name);
            if (!key) return;
            const val = Math.round(Number(pts) || 0);
            mcProjectionByTeam[key] = Math.max(mcProjectionByTeam[key] || 0, val);
        });
        const hasMonteCarloProjection = Object.keys(mcProjectionByTeam).length > 0;

        const teams = TEAM_ORDER.map(teamName => {
            const eng = TEAM_ENGINEERING[teamName] || {};
            const live = findConstructorEntry(teamName, constructors) || { name: teamName, pts: 0, pos: 11 };
            const paceModel = Number(TEAM_PACE[teamName] ?? ((eng.pace || 50) / 100)) || 0.5;
            const paceScore = Math.round(paceModel * 100);

            const teamDrivers = teamDriversFor(teamName, drivers);
            const teamPts = Number(live.pts || 0);
            const ptsPerRaceNum = done > 0 ? teamPts / done : 0;
            const ptsPerRace = done > 0 ? ptsPerRaceNum.toFixed(1) : '—';

            const reliabilityUsingFallback = !teamDrivers.length;
            const avgRel = teamDrivers.length
                ? (teamDrivers.reduce((a, d) => a + (RELIABILITY[d.name] ?? 0.93), 0) / teamDrivers.length)
                : ((eng.reliability || 93) / 100);
            const relScore = Math.round(avgRel * 100);

            const pitstopUsingFallback = !(LIVE_PITSTOPS[teamName] > 0);
            const pitStop = Math.round(LIVE_PITSTOPS[teamName] || eng.pitstop || TEAM_METRICS[teamName]?.pitstop || 78);

            const driverCount = Math.min(teamDrivers.length || 2, 2);
            const estimatedPtsPerRace = paceModel * 0.55 * 25 * avgRel * driverCount;
            const raceFraction = Math.min(done / total, 1);
            const evidenceW = raceFraction * raceFraction * (3 - 2 * raceFraction);
            const livePtsPerRace = done > 0 ? ptsPerRaceNum : estimatedPtsPerRace;
            const blendedRate = estimatedPtsPerRace * (1 - evidenceW) + livePtsPerRace * evidenceW;
            const heuristicProjected = Math.round(teamPts + blendedRate * remaining);
            const projected = hasMonteCarloProjection && Number.isFinite(mcProjectionByTeam[teamName])
                ? mcProjectionByTeam[teamName]
                : heuristicProjected;
            const projectionSource = hasMonteCarloProjection && Number.isFinite(mcProjectionByTeam[teamName])
                ? 'MONTE CARLO'
                : 'HEURISTIC FALLBACK';

            const leader = constructors[0];
            const gap = leader && canonicalTeamName(leader.name) !== canonicalTeamName(teamName) ? Math.max(0, leader.pts - teamPts) : 0;
            const gapStr = gap > 0 ? `-${gap} pts from P1` : 'CHAMPIONSHIP LEADER';

            const overperforming = live.pos <= 3 && paceModel < 0.80;
            const underperforming = live.pos > 5 && paceModel > 0.80;
            const currentStrength = overperforming
                ? 'Overperforming vs car pace — extracting maximum'
                : underperforming
                    ? 'Underperforming vs car potential — issues limiting results'
                    : eng.strengths?.[0] || 'Competitive package';

            const teamSubtitle = `P${live.pos || 11} in constructors — ${teamPts} points from ${done} race${done > 1 ? 's' : ''}`;
            const teamDriversSorted = teamDrivers.slice().sort((a, b) => (b.pts || 0) - (a.pts || 0));
            const leadDriver = teamDriversSorted[0] || null;
            const driverLine = teamDriversSorted.length
                ? teamDriversSorted.map(d => `${escapeHtml(d.name)} (${d.pts || 0})`).join(' · ')
                : 'Driver data unavailable';

            const sourceNotes = [];
            if (!liveConstructors.length) sourceNotes.push('Constructor points are cached fallback data');
            if (!liveDrivers.length) sourceNotes.push('Driver points are cached fallback data');
            if (pitstopUsingFallback) sourceNotes.push('Pit stop score is using fallback priors');
            if (reliabilityUsingFallback) sourceNotes.push('Reliability is estimated from fallback priors');
            if (projectionSource !== 'MONTE CARLO') sourceNotes.push('Projected final points are using the heuristic fallback because the constructors simulation has not been run yet');

            return {
                name: teamName,
                col: getTC(teamName),
                live,
                pace: paceModel,
                paceScore,
                relScore,
                pitStop,
                ptsPerRace,
                projected,
                projectionSource,
                gap: gapStr,
                pu: eng.pu || '—',
                chassis: eng.chassis || '—',
                currentStrength,
                teamSubtitle,
                leadDriver,
                driverLine,
                criticalWeakness: eng.weaknesses?.[0] || 'No critical weakness flagged',
                improvements: eng.improvements || [],
                strengths: (eng.strengths || []).slice(0, 4),
                weaknesses: (eng.weaknesses || []).slice(0, 4),
                sourceNotes,
                showingFallback: sourceNotes.length > 0
            };
        });

        const maxProjected = Math.max(...teams.map(x => x.projected || 0), 1);

        host.innerHTML = `
<div class="ai-box">
  <div class="ai-box-hdr">
    <div class="ai-dot">🔧</div>LIVE TEAM ENGINEERING ANALYSIS
  </div>
  <div class="ai-txt">
    <p>Constructor points in Team Analysis now use the same normalized constructor standings source as the Constructors Championship panel. Team names are canonicalized before lookup, so Mercedes, Red Bull, Racing Bulls, Audi and similar aliases resolve to one source of truth.</p>
    <p>Races completed: <strong>${done}</strong>. Constructors source: <strong>${liveConstructors.length ? 'LIVE' : 'HARDCODED FALLBACK'}</strong>. Drivers source: <strong>${liveDrivers.length ? 'LIVE' : 'HARDCODED FALLBACK'}</strong>. Projection source: <strong>${hasMonteCarloProjection ? 'MONTE CARLO' : 'HEURISTIC FALLBACK'}</strong>.</p>
    ${hasMonteCarloProjection ? `<p style="color:var(--ok);">Projected final points are synced to the Constructors Prediction simulation output.</p>` : `<p style="color:var(--gold);">Run Constructors Prediction first if you want projected team totals here to match the simulation exactly.</p>`}
    ${(!liveConstructors.length || !liveDrivers.length) ? `<p style="color:var(--gold);">Note: this view is currently showing some cached or hardcoded fallback data because one or more live standings feeds were unavailable.</p>` : `<p style="color:var(--ok);">Live standings are active. Fallback notes will appear at team level only where a metric still uses priors.</p>`}
  </div>
</div>
${teams.map((t, i) => {
            const projBar = Math.round((t.projected / maxProjected) * 100);
            const paceColor = t.paceScore >= 88 ? 'g' : t.paceScore >= 72 ? 'w' : 'b';
            const relColor = t.relScore >= 95 ? 'g' : t.relScore >= 88 ? 'w' : 'b';
            const pitColor = t.pitStop >= 88 ? 'g' : t.pitStop >= 80 ? 'w' : 'b';

            return `<div class="team-card${i === 0 ? ' open' : ''}" id="tc-${i}">
  <div class="tc-hdr" onclick="toggleTeamCard(this.parentElement)">
    <div class="tc-bar" style="background:${t.col}"></div>
    <div style="flex:1;min-width:0;">
      <div class="tc-name">${escapeHtml(t.name)}</div>
      <div style="font-size:10px;color:var(--muted);white-space:normal;">${escapeHtml(t.teamSubtitle)}</div>
    </div>
    <div style="text-align:right;min-width:150px;">
      <div class="tc-pts">${t.live.pts} PTS · P${t.live.pos}</div>
      <div style="font-size:9px;color:var(--muted);margin-top:2px;">${escapeHtml(t.ptsPerRace)} pts/race · Proj: ${t.projected} · ${escapeHtml(t.projectionSource)}</div>
    </div>
    <div class="chevron">▼</div>
  </div>
  <div class="tc-body">
    <div style="padding-top:12px;font-size:11px;color:var(--muted);line-height:1.6;">
      <div>${escapeHtml(t.driverLine)}</div>
      ${t.leadDriver ? `<div style="margin-top:4px;"><span style="color:var(--text);">Lead scorer:</span> ${escapeHtml(t.leadDriver.name)} with ${t.leadDriver.pts || 0} points</div>` : ''}
    </div>

    <div class="met-grid">
      <div class="met"><div class="met-val ${paceColor}">${t.paceScore}</div><div class="met-lbl">PACE</div></div>
      <div class="met"><div class="met-val ${relColor}">${t.relScore}</div><div class="met-lbl">RELIABILITY</div></div>
      <div class="met"><div class="met-val ${pitColor}">${t.pitStop}</div><div class="met-lbl">PIT STOP</div></div>
      <div class="met"><div class="met-val" style="font-size:13px;color:${t.col};">${Math.round(t.pace * 100)}%</div><div class="met-lbl">CAR PACE</div></div>
    </div>

    <div style="margin-bottom:12px;">
      <div style="display:flex;justify-content:space-between;font-size:10px;color:var(--muted);margin-bottom:4px;">
<span>PROJECTED FINAL PTS</span><span style="color:${t.col};font-family:'Orbitron',sans-serif;">${t.projected}</span>
      </div>
      <div style="height:4px;background:var(--border);border-radius:2px;overflow:hidden;">
<div style="height:100%;width:0%;background:${t.col};border-radius:2px;transition:width 1s ease;" data-w="${projBar}"></div>
      </div>
      <div style="font-size:9px;color:var(--muted);margin-top:3px;">${escapeHtml(t.gap)}</div>
    </div>

    <div style="font-size:9px;color:var(--muted);margin-bottom:10px;line-height:1.8;">
      <span style="color:var(--text);">PU:</span> ${escapeHtml(t.pu)} &nbsp;·&nbsp; <span style="color:var(--text);">Chassis:</span> ${escapeHtml(t.chassis)}
    </div>

    <div style="font-size:11px;color:var(--gold);margin-bottom:8px;">${escapeHtml(t.currentStrength)}</div>
    <div style="font-size:11px;color:var(--red);margin-bottom:9px;">⚠ ${escapeHtml(t.criticalWeakness)}</div>

    ${t.showingFallback ? `<div style="font-size:10px;color:var(--gold);border:1px solid rgba(255,184,77,.25);background:rgba(255,184,77,.08);padding:8px 10px;border-radius:8px;margin-bottom:10px;line-height:1.6;"><span style="color:var(--text);">Fallback note:</span> ${t.sourceNotes.map(escapeHtml).join(' · ')}</div>` : ''}

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
      <div style="border:1px solid var(--border);border-radius:10px;padding:10px;background:rgba(255,255,255,.02);">
<div style="font-size:10px;color:var(--text);margin-bottom:6px;">STRENGTHS</div>
<div style="font-size:10px;color:var(--muted);line-height:1.65;">${(t.strengths || []).map(s => `<div>• ${escapeHtml(s)}</div>`).join('') || '<div>• None flagged</div>'}</div>
      </div>
      <div style="border:1px solid var(--border);border-radius:10px;padding:10px;background:rgba(255,255,255,.02);">
<div style="font-size:10px;color:var(--text);margin-bottom:6px;">WEAKNESSES</div>
<div style="font-size:10px;color:var(--muted);line-height:1.65;">${(t.weaknesses || []).map(w => `<div>• ${escapeHtml(w)}</div>`).join('') || '<div>• None flagged</div>'}</div>
      </div>
    </div>

    <div class="imp-list">
      ${(t.improvements || []).map(imp => `<div class="imp-item"><span class="imp-tag ${escapeHtml(imp.tag || '')}">${escapeHtml(String(imp.tag || '').toUpperCase())}</span><span>${escapeHtml(imp.advice || '')}</span></div>`).join('')}
    </div>
  </div>
</div>`;
        }).join('')}
`;

        setTimeout(() => {
            document.querySelectorAll('#teams-content [data-w]').forEach(el => {
                el.style.width = (el.dataset.w || '0') + '%';
            });
        }, 100);
    } catch (err) {
        console.error('[F1] Team analysis failed', err);
        host.innerHTML = `
<div class="ai-box">
  <div class="ai-box-hdr"><div class="ai-dot">⚠️</div>TEAM ANALYSIS FAILED</div>
  <div class="ai-txt">
    <p>${escapeHtml(err?.message || 'Unknown error')}</p>
  </div>
</div>`;
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '🔧 VIEW ANALYSIS';
        }
    }
}

// ═══════════════════════════════════════════════════════════════
//  DRIVER CAREER STATS DATABASE
// ═══════════════════════════════════════════════════════════════
const DRIVER_DB = BOOT.DRIVER_DB || {};

// ═══════════════════════════════════════════════════════════════
//  FALLBACK STANDINGS DATA
// ═══════════════════════════════════════════════════════════════
const FB_DRIVERS = BOOT.FB_DRIVERS || [];
const FB_CONSTRUCTORS = BOOT.FB_CONSTRUCTORS || [];

const TEAM_LOGO_URLS = {
    "Mercedes": "https://media.formula1.com/content/dam/fom-website/teams/2024/mercedes-logo.png",
    "Ferrari": "https://media.formula1.com/content/dam/fom-website/teams/2024/ferrari-logo.png",
    "McLaren": "https://media.formula1.com/content/dam/fom-website/teams/2024/mclaren-logo.png",
    "Red Bull": "https://media.formula1.com/content/dam/fom-website/teams/2024/red-bull-racing-logo.png",
    "Racing Bulls": "https://media.formula1.com/content/dam/fom-website/teams/2024/rb-logo.png",
    "Alpine": "https://media.formula1.com/content/dam/fom-website/teams/2024/alpine-logo.png",
    "Williams": "https://media.formula1.com/content/dam/fom-website/teams/2024/williams-logo.png",
    "Aston Martin": "https://media.formula1.com/content/dam/fom-website/teams/2024/aston-martin-logo.png",
    "Haas": "https://media.formula1.com/content/dam/fom-website/teams/2024/haas-f1-team-logo.png",
    "Audi": "https://cdn.simpleicons.org/audi/white",
    "Cadillac": "https://cdn.simpleicons.org/cadillac/white",
};

function teamLogoSVG(name) {
    const k = canonicalTeamName(name);
    const url = TEAM_LOGO_URLS[k] || TEAM_LOGO_URLS["Mercedes"];
    let filterStyle = "filter:drop-shadow(0 2px 4px rgba(0,0,0,0.3));";

    // Convert logos with white backgrounds into sleek monochrome transparent logos
    if (!["Audi", "Cadillac"].includes(k)) {
        filterStyle = "filter: grayscale(1) invert(1) brightness(1.5); mix-blend-mode: screen;";
    }

    return `<div style="width:100%;height:100%;background:transparent;display:flex;align-items:center;justify-content:center;box-sizing:border-box;overflow:hidden;"><img src="${url}" style="max-width:100%;max-height:100%;object-fit:contain;display:block;${filterStyle}" alt="${k}"></div>`;
}

const DRIVER_PHOTOS = {
    "Lando Norris": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/mclaren/lannor01/2026mclarenlannor01right.webp",
    "Oscar Piastri": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/mclaren/oscpia01/2026mclarenoscpia01right.webp",
    "Pierre Gasly": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/alpine/piegas01/2026alpinepiegas01right.webp",
    "Franco Colapinto": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/alpine/fracol01/2026alpinefracol01right.webp",
    "George Russell": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/mercedes/georus01/2026mercedesgeorus01right.webp",
    "Kimi Antonelli": "https://media.formula1.com/image/upload/c_lfill,w_720/q_auto/v1740000001/common/f1/2026/mercedes/andant01/2026mercedesandant01right.webp",
    "Andrea Kimi Antonelli": "https://media.formula1.com/image/upload/c_lfill,w_720/q_auto/v1740000001/common/f1/2026/mercedes/andant01/2026mercedesandant01right.webp",
    "Charles Leclerc": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/ferrari/chalec01/2026ferrarichalec01right.webp",
    "Lewis Hamilton": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/ferrari/lewham01/2026ferrarilewham01right.webp",
    "Max Verstappen": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/redbullracing/maxver01/2026redbullracingmaxver01right.webp",
    "Isack Hadjar": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/redbullracing/isahad01/2026redbullracingisahad01right.webp",
    "Liam Lawson": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/racingbulls/lialaw01/2026racingbullslialaw01right.webp",
    "Arvid Lindblad": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/racingbulls/arvlin01/2026racingbullsarvlin01right.webp",
    "Oliver Bearman": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/haas/olibea01/2026haasolibea01right.webp",
    "Esteban Ocon": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/haas/estoco01/2026haasestoco01right.webp",
    "Carlos Sainz": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/williams/carsai01/2026williamscarsai01right.webp",
    "Alexander Albon": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/williams/alealb01/2026williamsalealb01right.webp",
    "Fernando Alonso": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/astonmartin/feralo01/2026astonmartinferalo01right.webp",
    "Lance Stroll": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/astonmartin/lanstr01/2026astonmartinlanstr01right.webp",
    "Nico Hulkenberg": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/audi/nichul01/2026audinichul01right.webp",
    "Nico Hülkenberg": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/audi/nichul01/2026audinichul01right.webp",
    "Gabriel Bortoleto": "https://media.formula1.com/image/upload/c_fill,w_720/q_auto/v1740000001/common/f1/2026/audi/gabbor01/2026audigabbor01right.webp",
    "Valtteri Bottas": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/cadillac/valbot01/2026cadillacvalbot01right.webp",
    "Sergio Perez": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/cadillac/serper01/2026cadillacserper01right.webp",
    "Sergio Pérez": "https://media.formula1.com/image/upload/c_lfill,w_440/q_auto/d_common:f1:2026:fallback:driver:2026fallbackdriverright.webp/v1740000001/common/f1/2026/cadillac/serper01/2026cadillacserper01right.webp"
};

function normalizePhotoName(name = '') {
    return String(name || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function cleanName(s) {
    return (s || '').toString().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function getDriverSkill(name) {
    if (!name) return 0.70;
    if (DRIVER_SKILL[name] !== undefined) return DRIVER_SKILL[name];
    const target = cleanName(name);
    for (let k in DRIVER_SKILL) if (cleanName(k) === target) return DRIVER_SKILL[k];
    return 0.70;
}

function getReliability(name) {
    if (!name) return 0.93;
    if (RELIABILITY[name] !== undefined) return RELIABILITY[name];
    const target = cleanName(name);
    for (let k in RELIABILITY) if (cleanName(k) === target) return RELIABILITY[k];
    return 0.93;
}

function driverPhoto(name) {
    const raw = String(name || '').trim();
    if (DRIVER_PHOTOS[raw]) return DRIVER_PHOTOS[raw];
    const target = normalizePhotoName(raw);
    for (const [k, v] of Object.entries(DRIVER_PHOTOS)) {
        if (normalizePhotoName(k) === target) return v;
    }
    if (target.includes('kimi antonelli')) return DRIVER_PHOTOS['Kimi Antonelli'] || DRIVER_PHOTOS['Andrea Kimi Antonelli'];
    if (target.includes('hulkenberg')) return DRIVER_PHOTOS['Nico Hulkenberg'] || DRIVER_PHOTOS['Nico Hülkenberg'];
    if (target.includes('perez')) return DRIVER_PHOTOS['Sergio Perez'] || DRIVER_PHOTOS['Sergio Pérez'];
    return null;
}

function initials(name) { return (name || '?').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase(); }

async function fetchDriverHeadshots() {
    try {
        const cached = JSON.parse(localStorage.getItem('f1_driver_photos') || '{}');
        Object.entries(cached).forEach(([k, v]) => { if (v && typeof v === 'string') DRIVER_PHOTOS[k] = v; });
    } catch (e) { }

    try {
        const data = await apiGet('/api/driver-headshots');
        if (data?.ok && data.photos) {
            Object.entries(data.photos).forEach(([k, v]) => { if (v && typeof v === 'string') DRIVER_PHOTOS[k] = v; });
            try { localStorage.setItem('f1_driver_photos', JSON.stringify(DRIVER_PHOTOS)); } catch (e) { }
            if (liveDrivers.length) renderSidebar();
        }
    } catch (e) { console.warn('Driver photos unavailable, using defaults/localStorage.', e); }
}

// ═══════════════════════════════════════════════════════════════
//  CALENDAR
// ═══════════════════════════════════════════════════════════════
function renderCalendar() {
    document.getElementById('cal-strip').innerHTML = RACE_SCHEDULE.map((r, i) => {
        let cls = 'race-pill', lbl = 'R' + (i + 1);
        if (r.canc) {
            cls += ' canc';
            const cancBadge = `<span class="canc-badge">✕ CNCL</span>`;
            return `<div class="${cls}" title="${r.f} — Cancelled" onclick="selectRace('${r.n}')" style="cursor:pointer;">${r.n}${cancBadge}</div>`;
        }
        if (r.done) { cls += ' done'; lbl = '✓'; }
        else if (r.next) { cls += ' next'; lbl = 'NEXT'; }
        return `<div class="race-pill ${cls.replace('race-pill', '').trim()}" title="${r.f}" onclick="selectRace('${r.n}')" style="cursor:pointer;">${r.n}<span>${lbl}</span></div>`;
    }).join('');
}

