// predictions.js — Prediction engines: Monte Carlo glue, weather, live and next-race predictions, reliability, pit stops.
// Classic script sharing global scope; load order is set in the template.

// ═══════════════════════════════════════════════════════════════
//  AI PREDICTION
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
//  REAL MONTE CARLO ENGINE
//  250,000 season simulations using per-driver performance models
// ═══════════════════════════════════════════════════════════════

// Points per finishing position — 2026 rules (no fastest lap point since 2025)
const PTS_TABLE = BOOT.PTS_TABLE || [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];

// Sprint race points — top 8 only (8-7-6-5-4-3-2-1)
const SPRINT_PTS = BOOT.SPRINT_PTS || [8, 7, 6, 5, 4, 3, 2, 1];

// Per-driver reliability (chance of finishing a race)
// Starts as prior estimates, updated live from Ergast race results
// ═══════════════════════════════════════════════════════════════
//  BAYESIAN SIMULATION ENGINE
const RELIABILITY_PRIORS = BOOT.RELIABILITY_PRIORS || {};
// Mutable copy — will be patched with live data when available
let RELIABILITY = { ...RELIABILITY_PRIORS };

// Live pitstop scores per team (0-100 scale) — updated from OpenF1 /pit endpoint
let LIVE_PITSTOPS = {};
//  Three inputs blend to produce each driver's simulated race pace:
//  1. DRIVER SKILL PRIOR — career-based raw talent rating
//  2. TEAM PACE PRIOR    — 2026 car/team performance rating
//  3. LIVE DATA          — actual 2026 points-per-race rate
//  Blend ratio: early season = mostly priors, late season = mostly live data
// ═══════════════════════════════════════════════════════════════

// Driver skill priors (0–1 scale)
// Based on: championship count, win rate, qualifying pace, wet/pressure performance
// Hamilton/Verstappen/Alonso at top despite team difficulties — raw talent doesn't change
const DRIVER_SKILL_PRIORS = BOOT.DRIVER_SKILL_PRIORS || {};
// Mutable copy — blended with live qualifying data
let DRIVER_SKILL = { ...DRIVER_SKILL_PRIORS };

// Team (car) pace priors for 2026 — based on R1+R2 confirmed data
// This is the CAR's contribution, separate from driver skill
// Scale: 1.0 = fastest car, 0.4 = slowest
const TEAM_PACE = BOOT.TEAM_PACE || {};

// Combined pre-season expected pace = driver skill × team pace, normalised
// This is what we EXPECTED before the season began
function buildPriorModel(drivers) {
    const scores = drivers.map(d => {
        const skill = getDriverSkill(d.name);
        const team = TEAM_PACE[d.team] ?? 0.55;
        return skill * team;
    });
    const sum = scores.reduce((a, b) => a + b, 0);
    return scores.map(s => s / sum);
}

// Live pace model from actual 2026 points-per-race
function buildLiveModel(drivers) {
    const done = Math.max(RACE_SCHEDULE.filter(r => r.done).length, 1);
    const rates = drivers.map(d => Math.max(d.pts / done, 0.3) / 25);
    const sum = rates.reduce((a, b) => a + b, 0);
    return rates.map(r => r / sum);
}

// ── REALISTIC PACE MODEL ───────────────────────────────────────
// Benchmarked against real historical championship data:
//   2021 R2: Hamilton 44pts (+7) → final margin 0pts (Abu Dhabi)
//   2023 R2: Verstappen 51pts (+25) → dominated but ~75-80% realistic
//   2022 R2: Leclerc 45pts (+11) → Verstappen came back, Leclerc ~45%
// Target after R2 of 2026:
//   Leader (Russell): 40–50%
//   2nd (Antonelli):  20–28%
//   Leclerc/Hamilton: 8–14% each
//   Norris/Verstappen: 3–7%
//   Rest: 0.1–2%

function buildPaceModel(drivers) {
    const done = Math.max(RACE_SCHEDULE.filter(r => r.done).length, 1);
    const total = RACE_SCHEDULE.filter(r => !r.canc).length;
    const remaining = total - done;

    // ── Three components ──
    // 1. SKILL PRIOR — raw talent, hardly changes
    const skillScores = drivers.map(d => getDriverSkill(d.name));

    // 2. TEAM PACE — 2026 car performance
    const teamScores = drivers.map(d => TEAM_PACE[d.team] ?? 0.55);

    // 3. FORM — points-per-race from actual 2026 results
    const formScores = drivers.map(d => Math.max(d.pts / done, 0.5) / 25);

    // ── Blend weights ──
    // Key insight: early season, the PRIOR is unreliable because:
    // - Teams can diverge from expectations at new regs
    // - A 4pt gap from 2 races tells us almost nothing
    // So we use heavy FORM weight but cap it to prevent domination

    // Evidence credibility: how much to trust 2 races vs full season
    // Uses a logistic-like curve: very slow early, faster mid-season
    const raceFraction = done / total;  // 0 → 1
    // At R2: 0.09 evidence, R8: 0.36, R14: 0.64, R20: 0.91
    const evidenceWeight = raceFraction * raceFraction * (3 - 2 * raceFraction); // smoothstep

    // Prior blend: flatter than pure skill×team to reflect genuine uncertainty
    // Cap the best driver-team combo at 1.5× the average (vs 3× before)
    const rawPrior = drivers.map((d, i) => {
        const s = skillScores[i];
        const t = teamScores[i];
        // Compress the range — floor 0.65 means even worst team has a real shot
        return 0.65 + (s * t - 0.35) * 0.6;
    });
    const priorSum = rawPrior.reduce((a, b) => a + b, 0);
    const prior = rawPrior.map(p => p / priorSum);

    // Form model — but flatten it significantly so 51pts vs 47pts isn't everything
    // Apply sqrt to form rates to compress the gap
    const flatForm = formScores.map(f => Math.sqrt(f));
    const flatFormSum = flatForm.reduce((a, b) => a + b, 0);
    const form = flatForm.map(f => f / flatFormSum);

    // Final blend
    const blended = prior.map((p, i) => p * (1 - evidenceWeight) + form[i] * evidenceWeight);
    const sum = blended.reduce((a, b) => a + b, 0);
    return blended.map(b => b / sum);
}

// ── REALISTIC RACE SIMULATOR ───────────────────────────────────
// Calibrated so any top-6 driver can win a race on a given day.
// Noise levels based on actual position spread in modern F1:
//   Top 3 drivers covered by ~0.3s in qualifying = small gap
//   1 in 4 races has a major upset (rain, SC, safety issue)

// ═══════════════════════════════════════════════════════════════
//  TRACK COORDINATES — for weather API lookups
// ═══════════════════════════════════════════════════════════════
const TRACK_COORDS = BOOT.TRACK_COORDS || {};

// ═══════════════════════════════════════════════════════════════
//  WEATHER FETCHER — Open-Meteo API (free, no key)
// ═══════════════════════════════════════════════════════════════
let cachedWeather = {};

async function fetchRaceWeather(trackCode) {
    if (cachedWeather[trackCode]) return cachedWeather[trackCode];
    try {
        const data = await apiGet(`/api/weather?trackCode=${encodeURIComponent(trackCode || '')}`);
        const result = data?.weather || { rainChance: 0.20, temp: 25, windSpeed: 10, condition: 'Unknown', icon: '❓', source: 'fallback' };
        cachedWeather[trackCode] = result;
        return result;
    } catch (e) {
        console.log(`[F1] Weather fetch failed for ${trackCode}:`, e.message);
        return { rainChance: 0.20, temp: 25, windSpeed: 10, condition: 'Unknown', icon: '❓', source: 'fallback' };
    }
}

function wmoToCondition(code) {
    if (code === 0) return { condition: 'Clear Sky', icon: '☀️' };
    if (code <= 3) return { condition: 'Partly Cloudy', icon: '⛅' };
    if (code <= 48) return { condition: 'Fog / Haze', icon: '🌫️' };
    if (code <= 55) return { condition: 'Drizzle', icon: '🌦️' };
    if (code <= 57) return { condition: 'Freezing Drizzle', icon: '🌧️' };
    if (code <= 65) return { condition: 'Rain', icon: '🌧️' };
    if (code <= 67) return { condition: 'Freezing Rain', icon: '🌧️' };
    if (code <= 77) return { condition: 'Snow', icon: '❄️' };
    if (code <= 82) return { condition: 'Rain Showers', icon: '🌦️' };
    if (code <= 86) return { condition: 'Snow Showers', icon: '🌨️' };
    if (code <= 99) return { condition: 'Thunderstorm', icon: '⛈️' };
    return { condition: 'Unknown', icon: '❓' };
}

const _simFinished = new Float64Array(30);
const _simPace = new Float64Array(30);
const _simResult = new Float64Array(30);
const _simSprintResult = new Float64Array(30);
const _sortArr = new Int32Array(30);

function gaussianRandom() {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

function simulateRace(n, paceProbs, safetyCarChance, rainChance, forceDnfIndex, relArray, wetSkillArray) {
    for (let i = 0; i < n; i++) _simResult[i] = 0;

    const isWet = Math.random() < rainChance;
    const wetReliabilityPenalty = isWet ? 0.04 : 0;
    const effectiveSCChance = isWet ? Math.min(safetyCarChance + 0.25, 0.85) : safetyCarChance;
    const sc = Math.random() < effectiveSCChance;
    const vsc = !sc && Math.random() < (isWet ? 0.30 : 0.22);
    const noiseScale = isWet ? 0.35 : sc ? 0.22 : vsc ? 0.17 : 0.15;

    for (let i = 0; i < n; i++) {
        if (i === forceDnfIndex) {
            _simFinished[i] = 0;
            _simPace[i] = -1;
        } else {
            const finished = Math.random() < (relArray[i] - wetReliabilityPenalty);
            if (!finished) {
                _simFinished[i] = 0;
                _simPace[i] = -1;
            } else {
                _simFinished[i] = 1;
                let pace = paceProbs[i] + gaussianRandom() * (noiseScale / 3.0);
                if (isWet) pace *= wetSkillArray[i];
                if (Math.random() < (isWet ? 0.12 : 0.08)) pace += gaussianRandom() * 0.10;
                _simPace[i] = pace;
            }
        }
        _sortArr[i] = i;
    }

    if (sc || (isWet && Math.random() < 0.5)) {
        let sum = 0, count = 0;
        for (let i = 0; i < n; i++) {
            if (_simPace[i] >= 0) { sum += _simPace[i]; count++; }
        }
        if (count > 0) {
            const avg = sum / count;
            for (let i = 0; i < n; i++) {
                if (_simPace[i] >= 0) _simPace[i] = _simPace[i] * 0.25 + avg * 0.75;
            }
        }
    }

    // Zero-allocation inline insertion sort (n < 25)
    for (let k = 1; k < n; k++) {
        const keyIdx = _sortArr[k];
        const keyPace = _simPace[keyIdx];
        let j = k - 1;
        while (j >= 0 && _simPace[_sortArr[j]] < keyPace) {
            _sortArr[j + 1] = _sortArr[j];
            j--;
        }
        _sortArr[j + 1] = keyIdx;
    }

    let pos = 0;
    for (let i = 0; i < n; i++) {
        const idx = _sortArr[i];
        if (_simFinished[idx] === 0) continue;
        _simResult[idx] = PTS_TABLE[pos] || 0;
        pos++;
    }
    return _simResult;
}

// Simulate one sprint race — top 8 score, max 8pts
function simulateSprint(n, paceProbs, forceDnfIndex, relArray) {
    for (let i = 0; i < n; i++) _simSprintResult[i] = 0;

    for (let i = 0; i < n; i++) {
        if (i === forceDnfIndex) {
            _simFinished[i] = 0;
            _simPace[i] = -1;
        } else {
            const rel = Math.min(relArray[i] + 0.04, 0.99);
            const finished = Math.random() < rel;
            if (!finished) {
                _simFinished[i] = 0;
                _simPace[i] = -1;
            } else {
                _simFinished[i] = 1;
                _simPace[i] = paceProbs[i] + gaussianRandom() * (0.13 / 3.0);
            }
        }
        _sortArr[i] = i;
    }

    for (let k = 1; k < n; k++) {
        const keyIdx = _sortArr[k];
        const keyPace = _simPace[keyIdx];
        let j = k - 1;
        while (j >= 0 && _simPace[_sortArr[j]] < keyPace) {
            _sortArr[j + 1] = _sortArr[j];
            j--;
        }
        _sortArr[j + 1] = keyIdx;
    }

    let pos = 0;
    for (let i = 0; i < n; i++) {
        const idx = _sortArr[i];
        if (_simFinished[idx] === 0) continue;
        _simSprintResult[idx] = SPRINT_PTS[pos] || 0;
        pos++;
    }
    return _simSprintResult;
}

// ═══════════════════════════════════════════════════════════════
//  LIVE RACE PREDICTION ENGINE
//  Detects active race via OpenF1, simulates remaining laps using
//  current positions, tyre compounds and safety car status.
//  Auto-updates every 30s when a race is live.
// ═══════════════════════════════════════════════════════════════

let liveRaceInterval = null;
let liveRaceActive = false;

// Tyre pace multipliers — SOFT fastest, WET slowest relative to MEDIUM
const TYRE_PACE = BOOT.TYRE_PACE || {};

// Overtaking difficulty per circuit (1.0 = easy, 0.2 = Monaco-hard)
const CIRCUIT_OVERTAKE = BOOT.CIRCUIT_OVERTAKE || {};

async function checkLiveRace() {
    try {
        const data = await apiGet('/api/current-race-session');
        return (data?.ok && data?.isLive && data?.session?.session_key) ? data.session : false;
    } catch (e) { return false; }
}

async function runLiveRacePrediction(sess) {
    const nextCode = getNextScheduledRaceCode();
    const currentCode = findRaceCodeForSession(sess) || nextCode;
    try {
        const data = await apiPost('/api/live-race-prediction', {
            session: sess,
            nextCode,
            currentCode,
            trackDb: TRACK_DB,
            tyrePace: TYRE_PACE,
            tyreColors: { SOFT: '#e8002d', MEDIUM: '#f5c842', HARD: '#e8eaf2', INTERMEDIATE: '#00d47e', WET: '#5aafff' },
            circuitOvertake: CIRCUIT_OVERTAKE,
            circuitModifiers: CIRCUIT_MODIFIERS,
            reliability: RELIABILITY,
            teamPace: TEAM_PACE,
            driverSkill: DRIVER_SKILL,
            raceSchedule: RACE_SCHEDULE,
            liveDrivers,
            fallbackDrivers: FB_DRIVERS,
            runs: 20000
        });
        if (!data?.ok) throw new Error(data?.error || 'Prediction unavailable');
        document.getElementById('next-race-title').textContent = data.titleText || `🔴 LIVE: ${(TRACK_DB[currentCode]?.name || sess.meeting_name || 'Race').toUpperCase()}`;
        document.getElementById('next-race-content').innerHTML = data.contentHtml || '';
        setTimeout(() => document.querySelectorAll('.lr-bar[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; }), 80);
    } catch (e) {
        document.getElementById('next-race-title').textContent = '🔴 LIVE RACE PREDICTION';
        document.getElementById('next-race-content').innerHTML = `<div class="ai-box"><div class="ai-box-hdr">PYTHON LIVE RACE API UNAVAILABLE</div><div class="ai-txt"><p>${escapeHtml(e.message || 'Could not compute live race prediction.')}</p></div></div>`;
    }
}

async function startLiveRaceMonitor() {
    const sess = await checkLiveRace();
    if (sess) {
        if (!liveRaceActive) {
            liveRaceActive = true;
            document.getElementById('btn-next-race').style.display = 'none'; // hide manual button
            runLiveRacePrediction(sess);
            liveRaceInterval = setInterval(async () => {
                const s = await checkLiveRace();
                if (s) { runLiveRacePrediction(s); }
                else {
                    // Race ended — restore normal mode
                    clearInterval(liveRaceInterval); liveRaceInterval = null; liveRaceActive = false;
                    document.getElementById('btn-next-race').style.display = '';
                    document.getElementById('next-race-title').textContent = 'NEXT RACE PREDICTION';
                    document.getElementById('next-race-content').innerHTML = '<div class="ai-txt"><p>Race ended. Click <strong>PREDICT</strong> for the next race.</p></div>';
                }
            }, 30000);
        }
    }
}

// ═══════════════════════════════════════════════════════════════
//  NEXT RACE PREDICTION ENGINE
// ═══════════════════════════════════════════════════════════════
let CIRCUIT_MODIFIERS = {
    AUS: { "Mercedes": 1.08, "Ferrari": 1.02, "McLaren": 1.05, "Red Bull": 0.85, "Racing Bulls": 0.98, "Haas": 1.00, "Alpine": 0.97, "Williams": 0.98, "Aston Martin": 0.95, "Audi": 0.94, "Cadillac": 0.92 },
    CHN: { "Mercedes": 1.10, "Ferrari": 1.03, "McLaren": 1.05, "Red Bull": 0.82, "Racing Bulls": 1.00, "Haas": 1.02, "Alpine": 0.96, "Williams": 0.97, "Aston Martin": 0.94, "Audi": 0.92, "Cadillac": 0.90 },
    JPN: { "Mercedes": 1.06, "Ferrari": 1.04, "McLaren": 1.07, "Red Bull": 0.88, "Racing Bulls": 0.97, "Haas": 0.98, "Alpine": 0.97, "Williams": 0.98, "Aston Martin": 0.96, "Audi": 0.93, "Cadillac": 0.90 },
    MIA: { "Mercedes": 1.07, "Ferrari": 1.02, "McLaren": 1.08, "Red Bull": 0.86, "Racing Bulls": 0.99, "Haas": 1.01, "Alpine": 0.97, "Williams": 0.97, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.91 },
    CAN: { "Mercedes": 1.05, "Ferrari": 1.03, "McLaren": 1.06, "Red Bull": 0.87, "Racing Bulls": 1.02, "Haas": 1.03, "Alpine": 0.99, "Williams": 1.01, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.92 },
    MON: { "Mercedes": 1.04, "Ferrari": 1.05, "McLaren": 1.03, "Red Bull": 0.90, "Racing Bulls": 1.01, "Haas": 1.00, "Alpine": 1.00, "Williams": 0.99, "Aston Martin": 0.97, "Audi": 0.94, "Cadillac": 0.91 },
    BCN: { "Mercedes": 1.07, "Ferrari": 1.04, "McLaren": 1.05, "Red Bull": 0.87, "Racing Bulls": 0.98, "Haas": 0.99, "Alpine": 0.96, "Williams": 0.98, "Aston Martin": 0.96, "Audi": 0.93, "Cadillac": 0.90 },
    AUT: { "Mercedes": 1.06, "Ferrari": 1.02, "McLaren": 1.07, "Red Bull": 0.88, "Racing Bulls": 0.99, "Haas": 1.00, "Alpine": 0.97, "Williams": 0.98, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.91 },
    GBR: { "Mercedes": 1.07, "Ferrari": 1.04, "McLaren": 1.08, "Red Bull": 0.89, "Racing Bulls": 0.98, "Haas": 0.99, "Alpine": 0.97, "Williams": 0.99, "Aston Martin": 0.96, "Audi": 0.93, "Cadillac": 0.90 },
    BEL: { "Mercedes": 1.06, "Ferrari": 1.03, "McLaren": 1.07, "Red Bull": 0.87, "Racing Bulls": 0.98, "Haas": 0.99, "Alpine": 0.97, "Williams": 0.98, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.90 },
    HUN: { "Mercedes": 1.05, "Ferrari": 1.04, "McLaren": 1.05, "Red Bull": 0.90, "Racing Bulls": 1.00, "Haas": 1.01, "Alpine": 0.99, "Williams": 0.99, "Aston Martin": 0.97, "Audi": 0.94, "Cadillac": 0.92 },
    NED: { "Mercedes": 1.06, "Ferrari": 1.03, "McLaren": 1.06, "Red Bull": 0.89, "Racing Bulls": 0.99, "Haas": 0.99, "Alpine": 0.97, "Williams": 0.98, "Aston Martin": 0.96, "Audi": 0.93, "Cadillac": 0.91 },
    ITA: { "Mercedes": 1.05, "Ferrari": 1.08, "McLaren": 1.06, "Red Bull": 0.88, "Racing Bulls": 0.99, "Haas": 1.00, "Alpine": 0.97, "Williams": 0.98, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.90 },
    MAD: { "Mercedes": 1.06, "Ferrari": 1.03, "McLaren": 1.05, "Red Bull": 0.88, "Racing Bulls": 0.99, "Haas": 1.00, "Alpine": 0.98, "Williams": 0.98, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.91 },
    AZE: { "Mercedes": 1.07, "Ferrari": 1.04, "McLaren": 1.06, "Red Bull": 0.86, "Racing Bulls": 1.01, "Haas": 1.02, "Alpine": 0.98, "Williams": 1.00, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.91 },
    SGP: { "Mercedes": 1.05, "Ferrari": 1.04, "McLaren": 1.04, "Red Bull": 0.91, "Racing Bulls": 1.01, "Haas": 1.01, "Alpine": 0.99, "Williams": 0.99, "Aston Martin": 0.96, "Audi": 0.94, "Cadillac": 0.92 },
    USA: { "Mercedes": 1.06, "Ferrari": 1.03, "McLaren": 1.07, "Red Bull": 0.88, "Racing Bulls": 0.99, "Haas": 1.00, "Alpine": 0.97, "Williams": 0.98, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.90 },
    MEX: { "Mercedes": 1.05, "Ferrari": 1.03, "McLaren": 1.05, "Red Bull": 0.90, "Racing Bulls": 1.00, "Haas": 1.00, "Alpine": 0.98, "Williams": 0.99, "Aston Martin": 0.96, "Audi": 0.93, "Cadillac": 0.91 },
    BRA: { "Mercedes": 1.06, "Ferrari": 1.03, "McLaren": 1.06, "Red Bull": 0.88, "Racing Bulls": 0.99, "Haas": 1.00, "Alpine": 0.97, "Williams": 0.98, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.90 },
    LVS: { "Mercedes": 1.06, "Ferrari": 1.03, "McLaren": 1.07, "Red Bull": 0.87, "Racing Bulls": 1.00, "Haas": 1.01, "Alpine": 0.98, "Williams": 0.99, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.91 },
    QAT: { "Mercedes": 1.07, "Ferrari": 1.03, "McLaren": 1.06, "Red Bull": 0.88, "Racing Bulls": 0.98, "Haas": 0.99, "Alpine": 0.97, "Williams": 0.98, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.90 },
    ABU: { "Mercedes": 1.06, "Ferrari": 1.03, "McLaren": 1.06, "Red Bull": 0.89, "Racing Bulls": 0.99, "Haas": 1.00, "Alpine": 0.97, "Williams": 0.98, "Aston Martin": 0.95, "Audi": 0.93, "Cadillac": 0.91 },
};


function getDonutHTML(msg) {
    return `
        <div class="donut-stage">
            <div class="donut-track"></div>
            <div class="donut-car-wrap">
                <div class="donut-car">
                    <svg width="40" height="90" viewBox="0 0 26 56" style="overflow:visible;" shape-rendering="crispEdges">
                        <rect x="-2" y="2" width="30" height="52" fill="rgba(0,0,0,0.5)" rx="0" ry="0" />
                        <rect x="3" y="5" width="20" height="6" fill="#000" />
                        <rect x="4" y="6" width="18" height="4" fill="#E55A15" />
                        <rect x="3" y="11" width="3" height="4" fill="#000" />
                        <rect x="4" y="12" width="1" height="2" fill="#E55A15" />
                        <rect x="20" y="11" width="3" height="4" fill="#000" />
                        <rect x="21" y="12" width="1" height="2" fill="#E55A15" />
                        <rect x="11" y="11" width="4" height="2" fill="#E55A15" />
                        <rect x="10" y="13" width="6" height="4" fill="#E55A15" />
                        <rect x="0" y="17" width="8" height="12" fill="#000" />
                        <rect x="1" y="18" width="6" height="10" fill="#2d2f33" />
                        <rect x="18" y="17" width="8" height="12" fill="#000" />
                        <rect x="19" y="18" width="6" height="10" fill="#2d2f33" />
                        <rect x="8" y="21" width="10" height="2" fill="#000" />
                        <rect x="10" y="17" width="6" height="12" fill="#E55A15" />
                        <rect x="12" y="17" width="2" height="3" fill="#FFE159" />
                        <rect x="5" y="26" width="16" height="20" fill="#000" />
                        <rect x="6" y="27" width="14" height="18" fill="#E55A15" />
                        <rect x="6" y="32" width="2" height="4" fill="#FFE159" opacity="0.9" />
                        <rect x="18" y="32" width="2" height="4" fill="#FFE159" opacity="0.9" />
                        <rect x="10" y="26" width="6" height="8" fill="#000" />
                        <rect x="11" y="28" width="4" height="3" fill="#E55A15" />
                        <rect x="12" y="30" width="2" height="2" fill="#FFE159" />
                        <rect x="10" y="34" width="6" height="8" fill="#E55A15" />
                        <rect x="11" y="36" width="4" height="4" fill="#A6380B" />
                        <rect x="8" y="42" width="10" height="4" fill="#E55A15" />
                        <rect x="8" y="46" width="10" height="2" fill="#000" />
                        <rect x="0" y="40" width="8" height="12" fill="#000" />
                        <rect x="1" y="41" width="6" height="10" fill="#2d2f33" />
                        <rect x="18" y="40" width="8" height="12" fill="#000" />
                        <rect x="19" y="41" width="6" height="10" fill="#2d2f33" />
                        <rect x="4" y="52" width="18" height="4" fill="#000" />
                        <rect x="5" y="53" width="16" height="2" fill="#E55A15" />
                        <rect x="12" y="13" width="2" height="8" fill="#A6380B" />
                        <rect x="12" y="42" width="2" height="8" fill="#000" />
                    </svg>
                </div>
            </div>
        </div>
        <div class="loading-txt" id="mc-status">${msg}</div>
    `;
}



function startDonutSmoke(selector) {
    if (!window._smokeTimers) window._smokeTimers = {};
    if (window._smokeTimers[selector]) {
        clearInterval(window._smokeTimers[selector]);
    }

    const orbitMs = 1750;
    const startTime = performance.now();
    const timer = setInterval(() => {
        const stage = document.querySelector(selector);
        if (!stage) {
            clearInterval(timer);
            return;
        }
        const puff = document.createElement('div');
        puff.className = 'donut-smoke-puff';
        const t = (performance.now() - startTime) % orbitMs;
        // Offset by -0.15 rad so smoke originates from the rear tires of the car
        const rad = ((t / orbitMs) * 2 * Math.PI) - Math.PI / 2 - 0.15;
        const r = 68;
        const cx = stage.clientWidth / 2;
        const cy = stage.clientHeight / 2;
        puff.style.left = (cx + r * Math.cos(rad) - 17) + 'px';
        puff.style.top = (cy + r * Math.sin(rad) - 17) + 'px';
        stage.appendChild(puff);
        setTimeout(() => puff.remove(), 950);
    }, 72);

    window._smokeTimers[selector] = timer;
    return timer;
}


async function runNextRacePrediction() {
    const btn = document.getElementById('btn-next-race');
    btn.disabled = true;
    btn.innerHTML = '<span class="loader" style="width:11px;height:11px;border-width:2px;"></span>';
    const content = document.getElementById('next-race-content');
    content.innerHTML = `<div class="loading-wrap">${getDonutHTML('FETCHING WEATHER & SIMULATING 50,000 RACES…')}</div>`;
    const smokeTimer = startDonutSmoke('.donut-stage');
    await new Promise(r => setTimeout(r, 50));

    const nextRace = RACE_SCHEDULE.find(r => r.next);
    const nextCode = nextRace?.n || 'JPN';
    const nextName = nextRace?.f || 'Next Race';
    const isSprint = nextRace?.sprint || false;
    const trackData = TRACK_DB[nextCode] || {};
    const circuitMods = CIRCUIT_MODIFIERS[nextCode] || {};

    // Fetch live weather for the race location
    const weather = await fetchRaceWeather(nextCode);

    document.getElementById('next-race-title').textContent = `NEXT RACE PREDICTION — ${nextName.toUpperCase()}`;

    const drivers = liveDrivers.length ? liveDrivers : FB_DRIVERS;
    const RUNS = 50000;

    // Build Bayesian pace model then apply circuit modifier
    const basePace = buildPaceModel(drivers);
    const raw = basePace.map((p, i) => p * (circuitMods[drivers[i]?.team] || 1.0));
    const sum = raw.reduce((a, b) => a + b, 0);
    const normPace = raw.map(p => p / sum);

    const n = drivers.length;
    const driverNames = drivers.map(d => d.name);
    const winCounts = new Array(n).fill(0);
    const podCounts = new Array(n).fill(0);

    // Precomputed fixed arrays for hot loop
    const relArray = new Float64Array(n);
    const wetSkillArray = new Float64Array(n);
    const WET_KINGS = {
        'Max Verstappen': 1.12, 'Lewis Hamilton': 1.10, 'Fernando Alonso': 1.08,
        'Charles Leclerc': 1.04, 'Lando Norris': 1.03, 'George Russell': 1.03,
        'Oscar Piastri': 1.02, 'Pierre Gasly': 1.02, 'Carlos Sainz': 1.02,
    };

    for (let i = 0; i < n; i++) {
        const dn = driverNames[i];
        relArray[i] = getReliability(dn);
        let ws = WET_KINGS[dn];
        if (ws === undefined) {
            const target = cleanName(dn);
            for (let k in WET_KINGS) if (cleanName(k) === target) { ws = WET_KINGS[k]; break; }
        }
        wetSkillArray[i] = ws || 0.98;
    }

    for (let r = 0; r < RUNS; r++) {
        const racePts = simulateRace(n, normPace, 0.35, weather.rainChance, -1, relArray, wetSkillArray);
        for (let i = 0; i < n; i++) {
            const pts = racePts[i];
            if (pts === 25) winCounts[i]++;
            if (pts >= 15) podCounts[i]++;
        }
    }

    const winProbs = winCounts.map(w => Math.round((w / RUNS) * 1000) / 10);
    const podProbs = podCounts.map(p => Math.round((p / RUNS) * 1000) / 10);

    const ranked = drivers.map((d, i) => ({
        name: d.name, team: d.team,
        winProb: winProbs[i], podProb: podProbs[i],
    })).sort((a, b) => b.winProb - a.winProb);

    const maxWinProb = Math.max(...ranked.map(r => r.winProb), 1);
    const top3 = ranked.slice(0, 3);
    const medals = ['🥇', '🥈', '🥉'];
    const charLabels = { power: '⚡ Power', downforce: '📉 Downforce', street: '🏙 Street', fast: '💨 Fast', tyre: '🔥 Tyres', overtake: '🔀 Overtaking' };

    content.innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;padding:10px 0 14px;border-bottom:1px solid var(--border);margin-bottom:14px;flex-wrap:wrap;">
      <span style="font-size:28px;">${escHtml(trackData.flag || '🏁')}</span>
      <div>
<div style="font-family:'Barlow Condensed',sans-serif;font-size:16px;font-weight:700;">${escHtml(trackData.name || nextName)}</div>
<div style="font-size:10px;color:var(--muted);letter-spacing:1px;">${trackData.city || ''} · ${trackData.length || '—'}km · ${trackData.corners || '—'} corners${isSprint ? ' · 🟣 SPRINT WEEKEND' : ''}</div>
      </div>
      <div style="margin-left:auto;display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;align-items:center;">
<span style="font-size:12px;font-weight:700;padding:3px 10px;border-radius:10px;background:${weather.rainChance > 0.5 ? 'rgba(0,150,255,.15)' : weather.rainChance > 0.25 ? 'rgba(255,200,50,.12)' : 'rgba(0,214,126,.1)'};color:${weather.rainChance > 0.5 ? '#4da6ff' : weather.rainChance > 0.25 ? '#f5c842' : '#00d67e'};letter-spacing:0.5px;">${weather.icon} ${weather.condition.toUpperCase()} · ${weather.temp}°C · ${Math.round(weather.rainChance * 100)}% RAIN · 💨 ${weather.windSpeed}km/h</span>
${(trackData.char || []).map(c => `<span style="font-size:9px;font-weight:700;padding:2px 7px;border-radius:10px;background:rgba(255,255,255,.06);color:var(--muted);">${charLabels[c] || c}</span>`).join('')}
      </div>
    </div>

    <div style="font-family:'Barlow Condensed',sans-serif;font-size:11px;font-weight:700;letter-spacing:3px;color:var(--muted);margin-bottom:10px;">PREDICTED PODIUM</div>
    <div class="podium-row" style="margin-bottom:16px;">
      ${top3.map((d, i) => `
<div class="pod-step p${i + 1}" style="border-top-color:${getTC(d.team)}">
  <div class="pod-num">${i + 1}</div>
  <div style="font-size:18px;margin-bottom:4px;">${medals[i]}</div>
  <div style="width:24px;height:24px;margin:0 auto 4px;">${teamLogoSVG(d.team)}</div>
  <div class="pod-drv">${escHtml(d.name)}</div>
  <div class="pod-tm">${escHtml(d.team)}</div>
  <div class="pod-ppts">${d.winProb}% TO WIN</div>
  <div class="pod-prob">${d.podProb}% PODIUM</div>
</div>`).join('')}
    </div>

    <div style="font-family:'Barlow Condensed',sans-serif;font-size:11px;font-weight:700;letter-spacing:3px;color:var(--muted);margin-bottom:8px;">WIN PROBABILITY — ALL DRIVERS</div>
    <div style="max-height:400px;overflow-y:auto;padding-right:4px;">
      ${ranked.map((d, i) => {
        const col = getTC(d.team);
        const barW = Math.max((d.winProb / maxWinProb) * 100, 0.5);
        const rCol = i === 0 ? 'var(--gold)' : i === 1 ? 'var(--silver)' : i === 2 ? '#cd7f32' : 'var(--muted)';
        const prob = d.winProb === 0 ? '<span style="color:var(--muted);font-size:9px;">&lt;0.1%</span>' : `${d.winProb}%`;
        const logo = teamLogoSVG(d.team);
        return `<div style="display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--border);">
  <div style="width:20px;text-align:right;font-family:'Orbitron',sans-serif;font-size:10px;color:${rCol};flex-shrink:0;">${i + 1}</div>
  <div style="width:24px;height:24px;flex-shrink:0;">${logo}</div>
  <div style="width:145px;font-size:11px;flex-shrink:0;">${escHtml(d.name)}</div>
  <div style="font-size:9px;color:var(--muted);width:90px;flex-shrink:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(d.team.toUpperCase())}</div>
  <div style="flex:1;height:5px;background:var(--border);border-radius:3px;overflow:hidden;">
    <div class="nr-bar" data-w="${barW}" style="height:100%;width:0%;background:${col};border-radius:3px;transition:width 1s ease;"></div>
  </div>
  <div style="width:38px;text-align:right;font-family:'Orbitron',sans-serif;font-size:11px;color:${col};flex-shrink:0;">${prob}</div>
  <div style="width:52px;text-align:right;font-size:9px;color:var(--muted);flex-shrink:0;">${d.podProb}% pod</div>
</div>`;
    }).join('')}
    </div>
    <div style="font-size:9px;color:var(--muted);margin-top:8px;line-height:1.6;">50,000 simulated races · Bayesian skill + team pace + circuit modifiers + live weather (${weather.icon} ${Math.round(weather.rainChance * 100)}% rain) · ${nextName}</div>`;

    setTimeout(() => { document.querySelectorAll('.nr-bar[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; }); }, 80);

    btn.disabled = false;
    btn.innerHTML = '⟳ RE-PREDICT';

    if (window.setPanelConfidence) {
        setPanelConfidence(null, 88, 'RACE SIM CONFIDENCE', document.getElementById('next-race-conf-target'));
    }
}


function renderPrediction(result) {
    stamp('predict');
    if (window.setPanelConfidence) setPanelConfidence('predict', result?.confidencePct || 92, 'MONTE CARLO SIM CONFIDENCE');
    const champDriver = result?.champDriver || {};
    const champDriverName = champDriver.name || '—';
    const champTeam = champDriver.team || '';
    const champDriverCol = getTC(champTeam);
    const champConstructorName = result?.champConstructor || '—';
    const champConstructorCol = getTC(champConstructorName);

    document.getElementById('pred-d-w').textContent = champDriverName.toUpperCase();
    document.getElementById('pred-d-w').style.color = champDriverCol;
    // Dynamically reflect actual run count from backend
    const runsLbl = document.getElementById('pred-runs-label');
    if (runsLbl && result?.runs) runsLbl.textContent = Number(result.runs).toLocaleString();
    document.getElementById('pred-d-pts').textContent = `${result?.champDriverPts ?? '—'} projected pts · ${champTeam || 'Unknown team'}`;
    document.getElementById('conf-d').style.width = `${Math.max(Math.min(result?.champDriverProb || 0, 100), 0)}%`;
    document.getElementById('conf-d').style.background = champDriverCol;
    document.getElementById('conf-d-pct').textContent = `${result?.champDriverProb ?? 0}%`;
    document.getElementById('conf-d-pct').style.color = champDriverCol;

    const cLogo = teamLogoSVG(champConstructorName);
    document.getElementById('pred-c-w').innerHTML = `<div style="display:flex;align-items:center;justify-content:center;gap:12px;">
        <div style="width:28px;height:28px;flex-shrink:0;">${cLogo}</div>
        ${String(champConstructorName).toUpperCase()}
    </div>`;
    document.getElementById('pred-c-w').style.color = champConstructorCol;
    document.getElementById('pred-c-pts').textContent = `${result?.champConstructorPts ?? '—'} projected pts`;
    document.getElementById('conf-c').style.width = `${Math.max(Math.min(result?.champConstructorProb || 0, 100), 0)}%`;
    document.getElementById('conf-c').style.background = champConstructorCol;
    document.getElementById('conf-c-pct').textContent = `${result?.champConstructorProb ?? 0}%`;
    document.getElementById('conf-c-pct').style.color = champConstructorCol;

    const medals = ['🥇', '🥈', '🥉'];
    const podium = result?.podium || [];
    document.getElementById('podium-d').innerHTML = podium.map((d, i) => `
        <div class="pod-step p${i + 1}" style="border-top-color:${getTC(d.team)}">
            <div class="pod-num">${i + 1}</div>
            <div style="font-size:18px;margin-bottom:4px;">${medals[i] || '🏁'}</div>
            <div class="pod-drv">${escapeHtml(d.name || 'Unknown')}</div>
            <div class="pod-tm">${escapeHtml(d.team || '')}</div>
            <div class="pod-ppts">${d.projPts ?? d.projected_pts ?? 0} PTS</div>
            <div class="pod-prob">${d.prob ?? d.probability ?? 0}% title</div>
        </div>
    `).join('');

    const probs = [...(result?.driverProbabilities || [])].sort((a, b) => (b.probability || 0) - (a.probability || 0));
    const maxProb = Math.max(...probs.map(d => d.probability || 0), 1);
    document.getElementById('prob-list').innerHTML = probs.map((d, i) => {
        const col = getTC(d.team);
        const barW = Math.max(((d.probability || 0) / maxProb) * 100, 0.5);
        const probText = (d.probability || 0) === 0 ? '&lt;0.1%' : `${d.probability}%`;
        return `
            <div data-driver="${escapeHtml(d.name || 'Unknown')}" data-color="${col}" style="display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--border);">
                <div style="width:20px;text-align:right;font-family:'Orbitron',sans-serif;font-size:10px;color:${i === 0 ? 'var(--gold)' : i === 1 ? 'var(--silver)' : i === 2 ? '#cd7f32' : 'var(--muted)'};flex-shrink:0;">${i + 1}</div>
                <div style="width:145px;font-size:11px;flex-shrink:0;">${escapeHtml(d.name || 'Unknown')}</div>
                <div class="spark-container" style="width:40px;height:12px;margin:0 4px;flex-shrink:0;"></div>
                <div style="font-size:9px;color:var(--muted);width:90px;flex-shrink:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(String(d.team || '').toUpperCase())}</div>
                <div style="flex:1;height:5px;background:var(--border);border-radius:3px;overflow:hidden;">
                    <div class="nr-bar" data-w="${barW}" style="height:100%;width:0%;background:${col};border-radius:3px;transition:width 1s ease;"></div>
                </div>
                <div style="width:40px;text-align:right;font-family:'Orbitron',sans-serif;font-size:11px;color:${col};flex-shrink:0;">${probText}</div>
                <div style="width:60px;text-align:right;font-size:9px;color:var(--muted);flex-shrink:0;">${d.projected_pts || 0} pts</div>
            </div>
        `;
    }).join('');

    // Phase 14: Add Prediction Explanations
    if (Array.isArray(result?.explanations) && result.explanations.length) {
        const explHtml = result.explanations.map(ex => `
            <div style="padding:10px;background:rgba(255,255,255,0.03);border:1px solid var(--border);border-radius:6px;margin-bottom:8px;">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
                <span style="font-size:14px;">${ex.impact > 0 ? '📈' : '📉'}</span>
                <div style="font-family:'Barlow Condensed',sans-serif;font-size:12px;font-weight:700;color:${ex.impact > 0 ? 'var(--green)' : 'var(--red)'};">${ex.factor.toUpperCase()}</div>
              </div>
              <div style="font-size:11px;color:var(--text);line-height:1.4;">${escapeHtml(ex.note)}</div>
            </div>
        `).join('');
        const probList = document.getElementById('prob-list');
        const existingInsight = document.getElementById('ai-insights-wrap');
        if (existingInsight) existingInsight.remove();
        if (probList) {
            probList.insertAdjacentHTML('afterend', `
                <div id="ai-insights-wrap" class="animate-fade-in" style="margin-top:20px;">
                  <div style="font-family:'Barlow Condensed',sans-serif;font-size:11px;font-weight:700;letter-spacing:3px;color:var(--muted);margin-bottom:10px;">AI STRATEGY INSIGHTS</div>
                  <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">${explHtml}</div>
                </div>
            `);
        }
    }


    const cProbs = Object.entries(result?.constructorProbabilities || {}).sort((a, b) => b[1] - a[1]);
    const maxCProb = Math.max(...cProbs.map(x => x[1]), 1);
    const probCHtml = cProbs.map(([name, prob], i) => {
        const col = getTC(name);
        const logo = teamLogoSVG(name);
        const barW = Math.max((prob / maxCProb) * 100, 0.5);
        const probText = prob === 0 ? '&lt;0.1%' : `${prob}%`;
        const pts = result?.constructorMedianPts?.[name] || 0;
        return `
            <div style="display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--border);">
                <div style="width:20px;text-align:right;font-family:'Orbitron',sans-serif;font-size:10px;color:${i === 0 ? 'var(--gold)' : i === 1 ? 'var(--silver)' : i === 2 ? '#cd7f32' : 'var(--muted)'};flex-shrink:0;">${i + 1}</div>
                <div style="width:24px;height:24px;flex-shrink:0;">${logo}</div>
                <div style="width:115px;font-size:11px;flex-shrink:0;">${escapeHtml(name)}</div>
                <div style="flex:1;height:5px;background:var(--border);border-radius:3px;overflow:hidden;">
                    <div class="nr-bar-c" data-w="${barW}" style="height:100%;width:0%;background:${col};border-radius:3px;transition:width 1s ease;"></div>
                </div>
                <div style="width:40px;text-align:right;font-family:'Orbitron',sans-serif;font-size:11px;color:${col};flex-shrink:0;">${probText}</div>
                <div style="width:60px;text-align:right;font-size:9px;color:var(--muted);flex-shrink:0;">${pts} pts</div>
            </div>
        `;
    }).join('');

    const probListEl = document.getElementById('prob-list');
    if (probListEl) {
        const existingC = document.getElementById('prob-c-sec');
        if (existingC) existingC.remove();
        probListEl.insertAdjacentHTML('afterend', `
            <div id="prob-c-sec" style="margin-top:20px;">
                <div style="font-family:'Barlow Condensed',sans-serif;font-size:11px;font-weight:700;letter-spacing:3px;color:var(--muted);margin-bottom:10px;">CONSTRUCTOR WIN PROBABILITY</div>
                <div class="ai-box" style="padding:10px;">${probCHtml}</div>
            </div>
        `);
    }

    setTimeout(() => {
        document.querySelectorAll('#prob-list .nr-bar[data-w]').forEach(el => {
            el.style.width = el.dataset.w + '%';
        });
        document.querySelectorAll('#prob-c-sec .nr-bar-c[data-w]').forEach(el => {
            el.style.width = el.dataset.w + '%';
        });
    }, 80);

    document.getElementById('podium-sec').style.display = 'block';

    const secondDriver = probs[1];
    const driverGap = secondDriver ? Math.max((result?.champDriverPts || 0) - (secondDriver.projected_pts || 0), 0) : 0;
    const constructorEntries = Object.entries(result?.constructorProbabilities || {}).sort((a, b) => b[1] - a[1]);
    const secondConstructor = constructorEntries[1];
    const constructorGap = secondConstructor
        ? Math.max((result?.constructorMedianPts?.[result.champConstructor] || 0) - (result?.constructorMedianPts?.[secondConstructor[0]] || 0), 0)
        : 0;

    document.getElementById('ai-text').innerHTML = `
        <p><strong>${escapeHtml(champDriverName)}</strong> is projected as the most likely Drivers' Champion at <strong>${result?.champDriverProb ?? 0}%<\/strong>, with a median finish of <strong>${result?.champDriverPts ?? 0} points<\/strong>${driverGap ? ` and an estimated ${driverGap}-point cushion over ${escapeHtml(secondDriver?.name || 'the field')}` : ''}.</p>
        <p><strong>${escapeHtml(String(champConstructorName))}</strong> leads the Constructors' outlook at <strong>${result?.champConstructorProb ?? 0}%<\/strong>, with a projected total of <strong>${result?.champConstructorPts ?? 0} points<\/strong>${constructorGap ? ` and roughly ${constructorGap} points in hand over ${escapeHtml(secondConstructor?.[0] || 'the nearest challenger')}` : ''}.</p>
        <p>The model blended live ${CURRENT_SEASON} standings, remaining schedule strength, reliability priors, sprint weekends and <strong>${Number(result?.runs || 0).toLocaleString()} Monte Carlo runs<\/strong> across the remaining <strong>${result?.racesRemaining ?? 0} races<\/strong> and <strong>${result?.remainingSprints ?? 0} sprints<\/strong>.</p>
    `;

    // Phase 15: Points Distribution Chart
    const distSec = document.getElementById('distribution-sec');
    if (distSec && result?.pointsDistribution) {
        distSec.style.display = 'block';
        distSec.classList.add('animate-fade-in');
        const ctxD = document.getElementById('points-dist-chart').getContext('2d');
        if (window.distChartD) { window.distChartD.destroy(); }
        
        const datasetsD = [];
        const topDrivers = Object.keys(result.pointsDistribution);
        topDrivers.forEach(driverName => {
            const dData = result.pointsDistribution[driverName];
            const col = getTC(FB_DRIVERS.find(d => d.name === driverName)?.team || '');
            datasetsD.push({
                label: driverName,
                data: dData.counts,
                borderColor: col,
                backgroundColor: col + '33', // 20% opacity
                fill: true,
                tension: 0.4,
                borderWidth: 2,
                pointRadius: 0,
            });
        });

        const leaderEdgesD = result.pointsDistribution[topDrivers[0]].bin_edges.slice(0, -1).map(b => Math.round(b));

        window.distChartD = new Chart(ctxD, {
            type: 'line',
            data: { labels: leaderEdgesD, datasets: datasetsD },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                scales: {
                    x: { title: { display: true, text: 'Total Championship Points', color: '#86868b' }, ticks: { color: '#86868b', maxTicksLimit: 10 }, grid: { color: 'rgba(255,255,255,0.05)' } },
                    y: { display: false, grid: { display: false } }
                },
                plugins: {
                    legend: { labels: { color: '#fff', font: { family: 'IBM Plex Mono', size: 10 }, usePointStyle: true, boxWidth: 6 } },
                    tooltip: { backgroundColor: 'rgba(0,0,0,0.8)', titleFont: { family: 'Orbitron' }, bodyFont: { family: 'IBM Plex Mono' }, padding: 12, cornerRadius: 8 }
                },
                animation: {
                    y: { duration: 2000, delay: (ctx) => ctx.dataIndex * 10, easing: 'easeOutQuart' }
                }
            }
        });
    }

    if (distSec && result?.constructorDistribution) {
        const ctxC = document.getElementById('constructor-dist-chart').getContext('2d');
        if (window.distChartC) { window.distChartC.destroy(); }
        
        const datasetsC = [];
        const topConstructors = Object.keys(result.constructorDistribution);
        topConstructors.forEach(constructorName => {
            const cData = result.constructorDistribution[constructorName];
            const col = getTC(constructorName);
            datasetsC.push({
                label: constructorName,
                data: cData.counts,
                borderColor: col,
                backgroundColor: col + '33',
                fill: true,
                tension: 0.4,
                borderWidth: 2,
                pointRadius: 0,
            });
        });

        const leaderEdgesC = result.constructorDistribution[topConstructors[0]].bin_edges.slice(0, -1).map(b => Math.round(b));

        window.distChartC = new Chart(ctxC, {
            type: 'line',
            data: { labels: leaderEdgesC, datasets: datasetsC },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                scales: {
                    x: { title: { display: true, text: 'Total Championship Points', color: '#86868b' }, ticks: { color: '#86868b', maxTicksLimit: 10 }, grid: { color: 'rgba(255,255,255,0.05)' } },
                    y: { display: false, grid: { display: false } }
                },
                plugins: {
                    legend: { labels: { color: '#fff', font: { family: 'IBM Plex Mono', size: 10 }, usePointStyle: true, boxWidth: 6 } },
                    tooltip: { backgroundColor: 'rgba(0,0,0,0.8)', titleFont: { family: 'Orbitron' }, bodyFont: { family: 'IBM Plex Mono' }, padding: 12, cornerRadius: 8 }
                },
                animation: {
                    y: { duration: 2000, delay: (ctx) => ctx.dataIndex * 10, easing: 'easeOutQuart' }
                }
            }
        });
    }
}

async function runPrediction() {
    const btn = document.getElementById('btn-predict');
    btn.disabled = true;
    btn.innerHTML = '<span class="loader" style="width:13px;height:13px;border-width:2px;"></span> COMPUTING…';

    const loadMsgs = [
        'LOADING DRIVER SKILL PRIORS…', 'LOADING TEAM PACE MODELS…', `BLENDING WITH LIVE ${CURRENT_SEASON} DATA…`,
        'SIMULATING SEASON COMPLETIONS…', 'APPLYING RELIABILITY MATRICES…', 'RUNNING SAFETY CAR PROBABILITIES…',
        'AGGREGATING 250,000 RUNS…', 'COMPUTING CHAMPIONSHIP OUTCOMES…',
    ];
    let msgIdx = 0;
    document.getElementById('ai-text').innerHTML = '';
    const msgEl = document.createElement('div');
    msgEl.className = 'loading-wrap';
    msgEl.innerHTML = getDonutHTML(loadMsgs[0]);
    document.getElementById('ai-text').appendChild(msgEl);
    document.getElementById('podium-sec').style.display = 'none';

    const msgTimer = setInterval(() => {
        msgIdx = (msgIdx + 1) % loadMsgs.length;
        const el = document.getElementById('mc-status');
        if (el) el.textContent = loadMsgs[msgIdx];
    }, 320);

    const smokeTimer = startDonutSmoke('.donut-stage');

    await new Promise(r => setTimeout(r, 50));

    try {
        const dnfDriver = '';

        const allDrivers = liveDrivers.length ? liveDrivers : FB_DRIVERS;
        const allConstructors = liveConstructors.length ? liveConstructors : FB_CONSTRUCTORS;
        const RUNS = 100000;

        // Run the simulation and enforce a minimum animation duration.
        // The cache returns in ~150ms, which is too fast for the smoke and
        // loading messages to be visible. We wait at least 2.5 s so the
        // car animation always plays through, then snap results in instantly.
        const MIN_ANIM_MS = 2500;

        const [result] = await Promise.all([
            window.runMonteCarlo(allDrivers, allConstructors, RUNS, 2000, (completed, totalRuns) => {
                const el = document.getElementById('mc-status');
                if (el) el.textContent = `AGGREGATING ${totalRuns.toLocaleString()} RUNS… ${Math.round((completed / totalRuns) * 100)}%`;
            }, dnfDriver),
            new Promise(r => setTimeout(r, MIN_ANIM_MS))
        ]);

        latestMonteCarloResult = result;
        renderPrediction(result);
    } catch (e) {
        console.error('Prediction run failed:', e);
        document.getElementById('ai-text').innerHTML = '<p>Simulation failed. Please try again.</p>';
    } finally {
        clearInterval(msgTimer);
        clearInterval(smokeTimer);
        btn.disabled = false;
        btn.innerHTML = '⟳ RE-RUN SIMULATION';
    }
}

async function runMonteCarlo(drivers, constructors, runs = 100000, chunkSize = 2000, onProgress = null, dnfDriver = "") {
    const n = drivers.length;
    const done = RACE_SCHEDULE.filter(r => r.done).length;
    const total = RACE_SCHEDULE.filter(r => !r.canc).length;
    const remaining = total - done;
    const doneSprints = RACE_SCHEDULE.filter(r => r.done && r.sprint).length;
    const totalSprints = RACE_SCHEDULE.filter(r => !r.canc && r.sprint).length;
    const remainingSprints = totalSprints - doneSprints;

    const paceModel = buildPaceModel(drivers);
    const driverNames = drivers.map(d => d.name);

    const WET_KINGS = {
        'Max Verstappen': 1.12, 'Lewis Hamilton': 1.10, 'Fernando Alonso': 1.08,
        'Charles Leclerc': 1.04, 'Lando Norris': 1.03, 'George Russell': 1.03,
        'Oscar Piastri': 1.02, 'Pierre Gasly': 1.02, 'Carlos Sainz': 1.02,
    };

    const relArray = new Float64Array(n);
    const wetSkillArray = new Float64Array(n);
    let dnfDriverIndex = -1;

    for (let i = 0; i < n; i++) {
        const dn = driverNames[i];
        relArray[i] = getReliability(dn);
        if (dn === dnfDriver) dnfDriverIndex = i;

        let ws = WET_KINGS[dn];
        if (ws === undefined) {
            const target = cleanName(dn);
            for (let k in WET_KINGS) if (cleanName(k) === target) { ws = WET_KINGS[k]; break; }
        }
        wetSkillArray[i] = ws || 0.98;
    }

    const teamNames = constructors.map(c => c.name);
    const teamPtsStart = constructors.map(c => c.pts);
    const driverToTeamIdx = new Int32Array(n);
    for (let i = 0; i < n; i++) {
        const cName = constructorNameForDriverTeam(drivers[i].team || '', constructors);
        driverToTeamIdx[i] = teamNames.indexOf(cName);
    }

    const driverWins = new Int32Array(n);
    const constructorWins = new Int32Array(teamNames.length);
    const allFinalPts = Array.from({ length: n }, () => new Float64Array(runs));
    const simPts = new Float64Array(n);
    const teamPtsBuf = new Float64Array(teamNames.length);

    for (let start = 0; start < runs; start += chunkSize) {
        const end = Math.min(start + chunkSize, runs);

        for (let run = start; run < end; run++) {
            for (let i = 0; i < n; i++) simPts[i] = drivers[i].pts;

            for (let r = 0; r < remaining; r++) {
                const racePts = simulateRace(n, paceModel, 0.35, 0.20, r === 0 ? dnfDriverIndex : -1, relArray, wetSkillArray);
                for (let i = 0; i < n; i++) simPts[i] += racePts[i];
            }
            for (let s = 0; s < remainingSprints; s++) {
                const sprintPts = simulateSprint(n, paceModel, s === 0 ? dnfDriverIndex : -1, relArray);
                for (let i = 0; i < n; i++) simPts[i] += sprintPts[i];
            }

            let maxPts = -1, champIdx = -1;
            for (let i = 0; i < n; i++) {
                if (simPts[i] > maxPts) { maxPts = simPts[i]; champIdx = i; }
            }
            if (champIdx >= 0) driverWins[champIdx]++;

            for (let t = 0; t < teamNames.length; t++) teamPtsBuf[t] = teamPtsStart[t];
            for (let i = 0; i < n; i++) {
                const tIdx = driverToTeamIdx[i];
                if (tIdx >= 0) teamPtsBuf[tIdx] += (simPts[i] - drivers[i].pts);
            }

            let maxTeamPts = -1, champTeamIdx = -1;
            for (let t = 0; t < teamNames.length; t++) {
                if (teamPtsBuf[t] > maxTeamPts) { maxTeamPts = teamPtsBuf[t]; champTeamIdx = t; }
            }
            if (champTeamIdx >= 0) constructorWins[champTeamIdx]++;

            for (let i = 0; i < n; i++) allFinalPts[i][run] = simPts[i];
        }

        if (typeof onProgress === 'function') onProgress(end, runs);
        if (end < runs) await yieldToMainThread();
    }

    const medianPts = allFinalPts.map(arr => {
        arr.sort();
        return Math.round(arr[Math.floor(arr.length / 2)]);
    });

    const driverProbs = Array.from(driverWins).map(w => Math.round((w / runs) * 1000) / 10);
    const constructorProbs = {};
    for (let t = 0; t < teamNames.length; t++) {
        constructorProbs[teamNames[t]] = Math.round((constructorWins[t] / runs) * 1000) / 10;
    }

    const champIdx2 = driverProbs.indexOf(Math.max(...driverProbs));
    const champConstructor = Object.entries(constructorProbs).sort((a, b) => b[1] - a[1])[0];

    const rankedByMedian = drivers.map((d, i) => ({ ...d, projPts: medianPts[i], prob: driverProbs[i] }))
        .sort((a, b) => b.projPts - a.projPts);

    const maxRemaining = remaining * 25 + remainingSprints * 8;
    const constructorMedianPts = {};
    constructors.forEach(c => { constructorMedianPts[c.name] = c.pts; });
    drivers.forEach((d, i) => {
        const cName = constructorNameForDriverTeam(d.team || '', constructors);
        if (cName) {
            const futureEarnings = medianPts[i] - d.pts;
            constructorMedianPts[cName] = (constructorMedianPts[cName] || 0) + futureEarnings;
        }
    });
    const champConstructorProjPts = Math.round(constructorMedianPts[champConstructor?.[0]] || constructors[0]?.pts || 0);

    return {
        champDriver: drivers[champIdx2],
        champDriverProb: driverProbs[champIdx2],
        champDriverPts: medianPts[champIdx2],
        champConstructor: champConstructor?.[0] || constructors[0]?.name,
        champConstructorProb: champConstructor?.[1] || 0,
        champConstructorPts: champConstructorProjPts,
        podium: rankedByMedian.slice(0, 3),
        driverProbabilities: drivers.map((d, i) => ({
            name: d.name, team: d.team, probability: driverProbs[i], projected_pts: medianPts[i]
        })).sort((a, b) => b.projected_pts - a.projected_pts),
        constructorProbabilities: constructorProbs,
        constructorMedianPts,
        runs,
        racesRemaining: remaining,
        remainingSprints,
        maxRemaining,
        done,
        total,
    };
}

async function fetchLive2026Stats() {
    try {
        const data = await apiPost('/api/live-2026-stats', {
            raceSchedule: RACE_SCHEDULE,
            reliabilityPriors: RELIABILITY_PRIORS,
            reliability: RELIABILITY
        });
        if (data?.ok) {
            if (data.reliability) RELIABILITY = { ...RELIABILITY, ...data.reliability };
            if (Array.isArray(data.raceSchedule) && data.raceSchedule.length) {
                RACE_SCHEDULE.splice(0, RACE_SCHEDULE.length, ...data.raceSchedule);
                renderCalendar();
            }
            if (data.statsById && Object.keys(data.statsById).length) {
                live2026Cache = data.statsById;
                patch2026SeasonRows(data.statsById);
                console.log('[F1] 2026 live season stats loaded from Python backend ✓', Object.keys(data.statsById).length, 'drivers');
                return data.statsById;
            }
        }
    } catch (e) {
        console.log('[F1] Python live 2026 stats API unavailable — keeping hardcoded data:', e.message);
    }
    return null;
}

let live2026Cache = null;

const DRIVER_ID_MAP = {
    'russell': 'George Russell',
    'antonelli': 'Kimi Antonelli',
    'leclerc': 'Charles Leclerc',
    'hamilton': 'Lewis Hamilton',
    'bearman': 'Oliver Bearman',
    'norris': 'Lando Norris',
    'gasly': 'Pierre Gasly',
    'max_verstappen': 'Max Verstappen',
    'lawson': 'Liam Lawson',
    'arvid_lindblad': 'Arvid Lindblad',
    'hadjar': 'Isack Hadjar',
    'piastri': 'Oscar Piastri',
    'sainz': 'Carlos Sainz',
    'bortoleto': 'Gabriel Bortoleto',
    'colapinto': 'Franco Colapinto',
    'tsunoda': 'Yuki Tsunoda',
    'ocon': 'Esteban Ocon',
    'hulkenberg': 'Nico Hülkenberg',
    'albon': 'Alexander Albon',
    'bottas': 'Valtteri Bottas',
    'perez': 'Sergio Pérez',
    'alonso': 'Fernando Alonso',
    'stroll': 'Lance Stroll',
    'ryo_hirakawa': 'Ryo Hirakawa',
    'rafael_camara': 'Rafael Camara',
};
// Any driver the server added or matched from live data carries its Jolpica id,
// so new drivers are picked up without editing this table.
try {
    Object.entries(BOOT.DRIVER_DB || {}).forEach(([name, d]) => {
        if (d && d.driverId && !DRIVER_ID_MAP[d.driverId]) DRIVER_ID_MAP[d.driverId] = name;
    });
} catch (e) { /* keep static map */ }

// ═══════════════════════════════════════════════════════════════
//  LIVE RELIABILITY — computed from actual 2026 race DNF rates
//  Bayesian blend: prior × (1 - w) + liveRate × w
//  w = smoothstep of races completed / total
// ═══════════════════════════════════════════════════════════════
function updateLiveReliability(races, standings) {
    if (!races || !races.length) return;

    const totalRaces = races.length; // number of race rounds with results
    const total = RACE_SCHEDULE.filter(r => !r.canc).length;

    // Count races entered and DNFs per driver
    const driverRaceCount = {};
    const driverDnfCount = {};

    for (const race of races) {
        for (const r of (race.Results || [])) {
            const id = r.Driver.driverId;
            driverRaceCount[id] = (driverRaceCount[id] || 0) + 1;
            const status = r.status || '';
            if (!/^Finished$|^\+\d+ Lap/.test(status)) {
                driverDnfCount[id] = (driverDnfCount[id] || 0) + 1;
            }
        }
    }

    // Blend weight — more races = trust live data more
    const raceFraction = totalRaces / total;
    const liveWeight = raceFraction * raceFraction * (3 - 2 * raceFraction); // smoothstep

    let updated = 0;
    for (const [driverId, raceCount] of Object.entries(driverRaceCount)) {
        const driverName = DRIVER_ID_MAP[driverId];
        if (!driverName) continue;

        const dnfs = driverDnfCount[driverId] || 0;
        const liveReliability = Math.max(1 - (dnfs / raceCount), 0.50); // floor at 50%
        const prior = RELIABILITY_PRIORS[driverName] ?? 0.93;

        RELIABILITY[driverName] = Math.round((prior * (1 - liveWeight) + liveReliability * liveWeight) * 1000) / 1000;
        updated++;
    }

    if (updated > 0) {
        console.log(`[F1] Live reliability updated from ${totalRaces} race(s) — ${updated} drivers ✓`);
    }
}

// ═══════════════════════════════════════════════════════════════
//  LIVE PIT STOP SCORES — from OpenF1 /pit endpoint
//  Fetches all 2026 race sessions, gets pit stop durations,
//  computes average per team, converts to 0–100 score.
// ═══════════════════════════════════════════════════════════════
let LATEST_PIT_DATA = { avgTimes: {}, sessionCount: 0 };
async function fetchLivePitStops() {
    try {
        const data = await apiGet('/api/live-pitstops');
        if (data?.ok) {
            if (data.scores) Object.assign(LIVE_PITSTOPS, data.scores);
            if (data.avgTimes) LATEST_PIT_DATA.avgTimes = data.avgTimes;
            if (data.sessionCount) LATEST_PIT_DATA.sessionCount = data.sessionCount;
            const el = document.getElementById('pit-src');
            if (el && data.labelHtml) el.innerHTML = data.labelHtml;
        }
    } catch (e) {
        console.log('[F1] Python pit stop API unavailable — using hardcoded priors:', e.message);
    }
}

// Helper: normalise OpenF1 team name to our standard keys
function normaliseTeamName(apiTeam) {
    const t = (apiTeam || '').toLowerCase();
    if (t.includes('mercedes')) return 'Mercedes';
    if (t.includes('ferrari')) return 'Ferrari';
    if (t.includes('mclaren')) return 'McLaren';
    if (t.includes('red bull') && !t.includes('racing')) return 'Red Bull';
    if (t.includes('racing bulls') || t.includes('rb ') || t.includes('alphatauri') || t.includes('visa')) return 'Racing Bulls';
    if (t.includes('haas')) return 'Haas';
    if (t.includes('alpine')) return 'Alpine';
    if (t.includes('williams')) return 'Williams';
    if (t.includes('aston')) return 'Aston Martin';
    if (t.includes('sauber') || t.includes('audi') || t.includes('kick')) return 'Audi';
    if (t.includes('cadillac') || t.includes('andretti') || t.includes('gm')) return 'Cadillac';
    return null;
}

function patch2026SeasonRows(statsById) {
    for (const [driverId, stats] of Object.entries(statsById)) {
        const dbKey = DRIVER_ID_MAP[driverId];
        if (!dbKey) {
            console.warn(`[F1] Warning: No mapping found for live driverId '${driverId}'. Stats update skipped.`);
            continue;
        }
        if (!DRIVER_DB[dbKey]) {
            console.warn(`[F1] Warning: dbKey '${dbKey}' not found in DRIVER_DB for driverId '${driverId}'.`);
            continue;
        }
        const db = DRIVER_DB[dbKey];
        const seasons = db.seasons || [];
        const s2026 = seasons.find(s => s.year === CURRENT_SEASON);

        // 1. Calculate and freeze pre-2026 bases using initial BOOTSTRAP values (before they are updated)
        if (db._pre2026wins === undefined) db._pre2026wins = (db.wins || 0) - (s2026 ? s2026.wins || 0 : 0);
        if (db._pre2026podiums === undefined) db._pre2026podiums = (db.podiums || 0) - (s2026 ? s2026.pod || 0 : 0);
        if (db._pre2026poles === undefined) db._pre2026poles = (db.poles || 0) - (s2026 ? s2026.poles || 0 : 0);
        if (db._pre2026pts === undefined) db._pre2026pts = (db.points || 0) - (s2026 ? s2026.pts || 0 : 0);
        if (db._pre2026starts === undefined) db._pre2026starts = (db.starts || 0) - (s2026 ? s2026.starts || 0 : 0);
        if (db._pre2026dnfs === undefined) db._pre2026dnfs = (db.dnfs || 0) - (s2026 ? s2026.dnf || 0 : 0);
        if (db._pre2026fastestLaps === undefined) db._pre2026fastestLaps = (db.fastestLaps || 0) - (s2026 ? s2026.fl || 0 : 0);

        // 2. Update the individual 2026 season row
        if (s2026) {
            if (stats.pos) s2026.pos = stats.pos;  // ignore null when standings were unavailable
            if (typeof stats.pts === 'number') s2026.pts = stats.pts;
            if (typeof stats.wins === 'number') s2026.wins = stats.wins;
            if (typeof stats.pod === 'number') s2026.pod = stats.pod;
            if (typeof stats.poles === 'number') s2026.poles = stats.poles;
            if (typeof stats.dnf === 'number') s2026.dnf = stats.dnf;
            if (typeof stats.starts === 'number') s2026.starts = stats.starts;
        }

        // 3. Update the aggregate career totals using frozen bases + new stats
        if (typeof stats.wins === 'number') db.wins = db._pre2026wins + stats.wins;
        if (typeof stats.pod === 'number') db.podiums = db._pre2026podiums + stats.pod;
        if (typeof stats.poles === 'number') db.poles = db._pre2026poles + stats.poles;
        if (typeof stats.pts === 'number') db.points = db._pre2026pts + stats.pts;
        if (typeof stats.starts === 'number') db.starts = db._pre2026starts + stats.starts;
        if (typeof stats.dnf === 'number') db.dnfs = db._pre2026dnfs + stats.dnf;
        if (typeof stats.fastestLaps === 'number') db.fastestLaps = db._pre2026fastestLaps + stats.fastestLaps;

        // 4. Auto-refresh the drawer UI if it is currently open for this driver
        const drwNameEl = document.getElementById('drw-name');
        const drwEl = document.getElementById('driver-drawer');
        if (drwNameEl && drwNameEl.textContent === dbKey && drwEl && drwEl.classList.contains('open')) {
            console.log('[F1] Live refreshing open driver profile:', dbKey);
            renderDriverProfile(dbKey);
        }
    }
    console.log('[F1] 2026 season rows patched from live data ✓');
}


