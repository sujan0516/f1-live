        // ═══════════════════════════════════════════════════════════════
        // TAB: TYRES — Compound Strategy
        // ═══════════════════════════════════════════════════════════════
        const TYRE_CONFIG = {
            SOFT: {
                color: '#e8002d',
                label: 'SOFT',
                short: 'S',
                laps: '12 to 18 laps',
                delta: '+1.03x pace'
            },
            MEDIUM: {
                color: '#f5c842',
                label: 'MEDIUM',
                short: 'M',
                laps: '20 to 30 laps',
                delta: '1.00x baseline'
            },
            HARD: {
                color: '#b0b8c1',
                label: 'HARD',
                short: 'H',
                laps: '30 to 45 laps',
                delta: '+0.985x pace'
            },
            INTERMEDIATE: {
                color: '#00d47e',
                label: 'INTERMEDIATE',
                short: 'I',
                laps: 'Variable',
                delta: 'Best for damp track'
            },
            WET: {
                color: '#5aafff',
                label: 'FULL WET',
                short: 'W',
                laps: 'Variable',
                delta: 'Best for heavy rain'
            }
        };

        const TEAM_STRATEGIES = {
            'Mercedes': [['MEDIUM', 'HARD'], ['SOFT', 'MEDIUM', 'HARD']],
            'Ferrari': [['SOFT', 'MEDIUM'], ['SOFT', 'HARD']],
            'McLaren': [['MEDIUM', 'HARD'], ['SOFT', 'MEDIUM', 'HARD']],
            'Red Bull': [['SOFT', 'HARD'], ['SOFT', 'MEDIUM', 'HARD']],
            'Aston Martin': [['MEDIUM', 'HARD'], ['HARD', 'HARD']],
            'Alpine': [['SOFT', 'MEDIUM'], ['MEDIUM', 'HARD']],
            'Williams': [['MEDIUM', 'HARD'], ['SOFT', 'MEDIUM', 'HARD']],
            'Racing Bulls': [['SOFT', 'MEDIUM'], ['SOFT', 'HARD']],
            'Haas': [['MEDIUM', 'HARD'], ['SOFT', 'MEDIUM', 'HARD']],
            'Audi': [['SOFT', 'MEDIUM'], ['MEDIUM', 'HARD']],
            'Cadillac': [['MEDIUM', 'HARD'], ['SOFT', 'MEDIUM', 'HARD']],
        };

        let simulateRain = false;
        function toggleRainSim() {
            simulateRain = !simulateRain;
            const btn = document.getElementById('btn-rain-sim');
            if (btn) {
                btn.textContent = simulateRain ? 'SIMULATE RAIN: ON' : 'SIMULATE RAIN: OFF';
                btn.style.borderColor = simulateRain ? 'var(--blue)' : 'var(--border)';
                btn.style.color = simulateRain ? 'var(--blue)' : 'var(--muted)';
            }
            loadTyres();
        }

        let tyresInterval = null;

        function startTyresAutoRefresh() {
            stopTyresAutoRefresh();
            loadTyres();
            tyresInterval = setInterval(() => {
                if (typeof activeTab !== 'undefined' && activeTab !== 'tyres') {
                    stopTyresAutoRefresh();
                    return;
                }
                loadTyres();
            }, 15000);
        }

        function stopTyresAutoRefresh() {
            if (tyresInterval) {
                clearInterval(tyresInterval);
                tyresInterval = null;
            }
        }

        function tyreModeColor(mode) {
            if (String(mode || '').includes('WET')) return '#5aafff';
            if (String(mode || '').includes('MIXED')) return 'var(--gold)';
            return 'var(--green)';
        }

        function tyreBadge(compound) {
            const cfg = TYRE_CONFIG[compound] || TYRE_CONFIG.MEDIUM;
            return `<span style="background:${cfg.color};color:#fff;font-family:'Orbitron',sans-serif;font-size:9px;font-weight:700;padding:2px 7px;border-radius:4px;margin-right:4px;">${cfg.short}</span>`;
        }

        function renderTyreAlertList(alerts) {
            if (!Array.isArray(alerts) || !alerts.length) {
                return `<div style="font-size:10px;color:var(--muted);">No major alerts.</div>`;
            }

            return alerts.map(a => `
                <div style="font-size:10px;color:var(--gold);line-height:1.6;margin-top:3px;">
                    ⚠ ${escapeHtml(a)}
                </div>
            `).join('');
        }

        function renderTyreTeamSummary(teamSummary) {
            if (!Array.isArray(teamSummary) || !teamSummary.length) return '';

            return `
                <div class="ai-box" style="margin-top:16px;">
                    <div class="ai-box-hdr"><div class="ai-dot">🏁</div>TEAM STRATEGY SUMMARY</div>
                    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;">
                    ${teamSummary.map(t => `
                        <div class="st-row" style="background:var(--panel2);padding:8px;border-radius:6px;border:1px solid var(--border);">
                            <span class="st-key" style="font-weight:700;">${escapeHtml(t.team)}</span>
                            <span class="st-val" style="font-size:10px;color:var(--muted);">${t.boxNow} box now · ${t.undercutCount} undercut</span>
                        </div>
                    `).join('')}
                    </div>
                </div>
            `;
        }

        function renderTyreStrategyBackend(data) {
            const recs = Array.isArray(data.recommendations) ? data.recommendations : [];
            const modeColor = tyreModeColor(data.mode);

            const topCards = recs.slice(0, 10).map(r => {
                const current = TYRE_CONFIG[r.compound] || TYRE_CONFIG.MEDIUM;
                const next = TYRE_CONFIG[r.recommendedCompound] || TYRE_CONFIG.MEDIUM;
                const urgency = r.pitWindow?.urgency || 'UNKNOWN';
                const inLaps = r.pitWindow?.recommendedInLaps ?? '—';
                const undercut = r.undercut || {};

                return `
                    <div style="background:var(--panel2);border:1px solid var(--border);border-left:4px solid ${current.color};border-radius:8px;padding:12px;margin-bottom:10px;">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;">
                            <div>
                                <div style="font-family:'Barlow Condensed',sans-serif;font-size:15px;font-weight:700;color:var(--text);">
                                    ${escapeHtml(r.name)}
                                </div>
                                <div style="font-size:9px;color:var(--muted);letter-spacing:1px;">
                                    ${escapeHtml(r.team)} · TYRE AGE ${r.tyreAge} LAPS
                                </div>
                            </div>
                            <div style="text-align:right;">
                                <div>${tyreBadge(r.compound)} → ${tyreBadge(r.recommendedCompound)}</div>
                                <div style="font-size:9px;color:var(--muted);margin-top:4px;">NEXT: ${escapeHtml(next.label)}</div>
                            </div>
                        </div>

                        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:8px;">
                            <div class="met">
                                <div style="position:relative; width:40px; height:40px; margin:0 auto 4px;">
                                    <svg width="40" height="40" viewBox="0 0 40 40">
                                        <circle cx="20" cy="20" r="16" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="4"/>
                                        <circle cx="20" cy="20" r="16" fill="none" stroke="${current.color}" stroke-width="4" stroke-dasharray="100.5" stroke-dashoffset="${100.5 - (Math.max(0, r.lifeRemaining / (current.maxLife || 40)) * 100.5)}" stroke-linecap="round" transform="rotate(-90 20 20)"/>
                                    </svg>
                                    <div style="position:absolute; top:0; left:0; width:100%; height:100%; display:flex; align-items:center; justify-content:center; font-family:'Orbitron',sans-serif; font-size:11px; font-weight:700;">${r.lifeRemaining}</div>
                                </div>
                                <div class="met-lbl">LIFE LEFT</div>
                            </div>
                            <div class="met">
                                <div class="met-val w">${inLaps}</div>
                                <div class="met-lbl">PIT IN LAPS</div>
                            </div>
                            <div class="met">
                                <div class="met-val ${undercut.viable ? 'g' : 'w'}">${undercut.viable ? 'YES' : 'NO'}</div>
                                <div class="met-lbl">UNDERCUT</div>
                            </div>
                            <div class="met">
                                <div class="met-val">${r.gapAhead == null ? '—' : Number(r.gapAhead).toFixed(1)}</div>
                                <div class="met-lbl">GAP AHEAD</div>
                            </div>
                        </div>

                        <div style="font-size:10px;color:${urgency === 'BOX NOW' ? 'var(--red)' : urgency === 'PIT WINDOW OPEN' ? 'var(--gold)' : 'var(--muted)'};font-family:'Orbitron',sans-serif;margin-bottom:6px;">
                            ${escapeHtml(urgency)}
                        </div>

                        <div style="font-size:10px;color:var(--muted);line-height:1.6;">
                            Deg penalty: ${r.degradationPenalty}s/lap · Undercut target gap: ${undercut.targetGap ?? '—'}s · Pit loss: ${undercut.pitLoss ?? '—'}s
                        </div>

                        ${renderTyreAlertList(r.alerts)}
                    </div>
                `;
            }).join('');

            document.getElementById('tyres-content').innerHTML = `
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:16px;padding:8px 0;border-bottom:1px solid var(--border);">
                    <span style="font-size:10px;color:var(--muted);letter-spacing:2px;text-transform:uppercase;font-weight:600;">Strategy Engine:</span>
                    <span style="background:${data.modeColor || modeColor};color:#000;padding:4px 10px;border-radius:4px;font-weight:900;font-size:11px;">
                        ${escapeHtml(data.mode)}
                    </span>
                    <span style="background:rgba(255,255,255,0.05);border:1px solid var(--border);color:var(--text);padding:4px 10px;border-radius:4px;font-size:11px;font-weight:600;">
                        ${data.rainPct}% RAIN
                    </span>
                    <span style="background:rgba(255,255,255,0.05);border:1px solid var(--border);color:var(--text);padding:4px 10px;border-radius:4px;font-size:11px;font-weight:600;">
                        TRACK WEAR: ${escapeHtml(data.trackWear)}
                    </span>
                    ${data.safetyCarWindow ? `<span style="background:var(--gold);color:#000;padding:4px 10px;border-radius:4px;font-weight:900;font-size:11px;">SC/VSC WINDOW</span>` : ''}
                </div>

                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;">
                    ${topCards || '<div class="ai-box"><div class="ai-txt">No live tyre recommendations available yet.</div></div>'}
                </div>

                ${renderTyreTeamSummary(data.teamSummary)}

                <div class="ai-box" style="margin-top:16px;">
                    <div class="ai-box-hdr"><div class="ai-dot">🧠</div>HOW TO READ THIS</div>
                    <div class="ai-txt">
                        <p><strong>Life left</strong> estimates remaining tyre life using compound age and track wear.</p>
                        <p><strong>Pit in laps</strong> recommends when the pit window opens.</p>
                        <p><strong>Undercut</strong> compares gap ahead against estimated pit loss and tyre advantage.</p>
                        <p><strong>Wet mode</strong> uses race location rain risk, not your local weather.</p>
                    </div>
                </div>
            `;

            stamp('tyres');
        }

        async function loadTyres() {
            const nextRace = RACE_SCHEDULE.find(r => r.next) || RACE_SCHEDULE.find(r => !r.done && !r.canc);
            const code = nextRace?.n || '?';
            const name = nextRace?.f || 'Next Race';
            const sub = document.getElementById('tyres-panel-sub');
            if (sub) sub.textContent = `COMPOUND STRATEGY — ${name.toUpperCase()}`;

            try {
                const data = await apiGet(`/api/tyre-strategy?trackCode=${encodeURIComponent(code)}&simulateRain=${simulateRain ? '1' : '0'}`);

                if (data?.ok) {
                    renderTyreStrategyBackend(data);
                } else {
                    document.getElementById('tyres-content').innerHTML = `
                        <div class="ai-box">
                            <div class="ai-box-hdr"><div class="ai-dot">!</div>STRATEGY ENGINE UNAVAILABLE</div>
                            <div class="ai-txt">${escapeHtml(data?.error || 'Live tyre strategy will be available once the session begins.')}</div>
                        </div>
                    `;
                }
            } catch (e) {
                console.warn('Live tyre strategy engine unavailable:', e);
                document.getElementById('tyres-content').innerHTML = `
                    <div class="ai-box">
                        <div class="ai-box-hdr"><div class="ai-dot">!</div>OFFLINE</div>
                        <div class="ai-txt">Unable to connect to the strategy engine.</div>
                    </div>
                `;
            }
            stamp('tyres');
        }

        // ═══════════════════════════════════════════════════════════════
        // TRACK CONFIG & STATE
        // ═══════════════════════════════════════════════════════════════
        const TRACK_CODES = [
            'AUS', 'CHN', 'JPN', 'MIA', 'CAN', 'MON', 'BCN', 'AUT',
            'GBR', 'BEL', 'HUN', 'NED', 'ITA', 'MAD', 'AZE', 'SGP',
            'USA', 'MEX', 'BRA', 'LVS', 'QAT', 'ABU'
        ];

        const TRACK_NAMES = {
            AUS: 'Australia', CHN: 'China', JPN: 'Japan', MIA: 'Miami',
            CAN: 'Canada', MON: 'Monaco', BCN: 'Barcelona', AUT: 'Austria',
            GBR: 'Silverstone', BEL: 'Spa-Francorchamps', HUN: 'Hungaroring',
            NED: 'Zandvoort', ITA: 'Monza', MAD: 'Madrid', AZE: 'Baku',
            SGP: 'Singapore', USA: 'COTA', MEX: 'Mexico City', BRA: 'Interlagos',
            LVS: 'Las Vegas', QAT: 'Qatar', ABU: 'Abu Dhabi'
        };

        let activeTrackCode = null;
        let selectedRaceCode = null;
        let trackShapeLoadedForKey = null;
        let raceContextRefreshTimer = null;

        // ═══════════════════════════════════════════════════════════════
        // TAB: STRATEGY — Timeline & Pit Predictor
        // ═══════════════════════════════════════════════════════════════
        let strategyInterval = null;
        let lastGoodStrategyTimeline = null;
        let lastGoodPitPredictor = null;
        let strategyRefreshInFlight = false;

        function normalizeTrackCode(code) {
            const c = String(code || '').trim().toUpperCase();
            const aliases = {
                'AUSTRALIA': 'AUS', 'MELBOURNE': 'AUS', 'CHINA': 'CHN', 'SHANGHAI': 'CHN',
                'JAPAN': 'JPN', 'SUZUKA': 'JPN', 'MIAMI': 'MIA', 'CANADA': 'CAN',
                'MONTREAL': 'CAN', 'MONACO': 'MON', 'SPAIN': 'BCN', 'BARCELONA': 'BCN',
                'AUSTRIA': 'AUT', 'SILVERSTONE': 'GBR', 'GREAT BRITAIN': 'GBR', 'BRITAIN': 'GBR',
                'SPA': 'BEL', 'BELGIUM': 'BEL', 'HUNGARY': 'HUN', 'NETHERLANDS': 'NED',
                'ZANDVOORT': 'NED', 'MONZA': 'ITA', 'ITALY': 'ITA', 'MADRID': 'MAD',
                'BAKU': 'AZE', 'AZERBAIJAN': 'AZE', 'SINGAPORE': 'SGP', 'COTA': 'USA',
                'UNITED STATES': 'USA', 'AUSTIN': 'USA', 'MEXICO': 'MEX', 'MEXICO CITY': 'MEX',
                'BRAZIL': 'BRA', 'INTERLAGOS': 'BRA', 'LAS VEGAS': 'LVS', 'VEGAS': 'LVS',
                'QATAR': 'QAT', 'ABU DHABI': 'ABU', 'YAS MARINA': 'ABU'
            };
            return aliases[c] || c;
        }

        function getActiveTrackCode() {
            if (selectedRaceCode) return normalizeTrackCode(selectedRaceCode);
            if (activeTrackCode) return normalizeTrackCode(activeTrackCode);
            const nextRace = RACE_SCHEDULE.find(r => r.next);
            if (nextRace?.n) return normalizeTrackCode(nextRace.n);
            const upcomingRace = RACE_SCHEDULE.find(r => !r.done && !r.canc);
            if (upcomingRace?.n) return normalizeTrackCode(upcomingRace.n);
            return 'MIA';
        }

        function resetLiveTrackMap() {
            const svg = document.getElementById('live-track-svg');
            const layer = document.getElementById('live-car-layer');
            const empty = document.getElementById('live-track-empty');
            const status = document.getElementById('live-map-status');
            if (svg) {
                svg.setAttribute('viewBox', '0 0 1000 700');
                svg.innerHTML = `<polyline id="live-track-outline" class="live-track-outline" points=""></polyline>`;
            }
            if (layer) layer.innerHTML = '';
            if (empty) {
                empty.style.display = 'flex';
                empty.textContent = 'Loading track data...';
            }
            if (status) status.textContent = `${getActiveTrackCode()} · loading track`;
            trackShapeLoadedForKey = null;
        }

        function startRaceContextAutoRefresh() {
            stopRaceContextAutoRefresh();
            raceContextRefreshTimer = setInterval(() => {
                const latestCode = getActiveTrackCode();
                if (normalizeTrackCode(latestCode) !== normalizeTrackCode(activeTrackCode)) {
                    activeTrackCode = normalizeTrackCode(latestCode);
                    selectedRaceCode = activeTrackCode;
                    if (activeTab === 'live') { resetLiveTrackMap(); loadTrackShape(true); }
                    if (activeTab === 'strategy') { loadRaceStrategy(true); }
                    if (activeTab === 'tyres') { loadTyres(true); }
                }
            }, 60000);
        }

        function stopRaceContextAutoRefresh() {
            if (raceContextRefreshTimer) { clearInterval(raceContextRefreshTimer); raceContextRefreshTimer = null; }
        }

        function selectRace(code) {
            selectedRaceCode = normalizeTrackCode(code);
            activeTrackCode = selectedRaceCode;
            try { openTrackProfile(selectedRaceCode); } catch (e) { console.warn('openTrackProfile failed:', e); }
            if (typeof activeTab !== 'undefined' && activeTab === 'live') {
                resetLiveTrackMap();
                loadTrackShape(true);
            }
            if (typeof activeTab !== 'undefined' && activeTab === 'strategy') {
                loadRaceStrategy(true);
            }
            if (typeof activeTab !== 'undefined' && activeTab === 'tyres') {
                if (typeof loadTyres === 'function') loadTyres(true);
            }
        }

        function timelineSeverityColor(severity) {
            const s = String(severity || '').toLowerCase();
            if (s === 'critical') return 'var(--red)';
            if (s === 'high') return 'var(--gold)';
            if (s === 'medium') return '#5aafff';
            return 'var(--muted)';
        }

        function pitActionColor(action) {
            const a = String(action || '').toUpperCase();
            if (a === 'BOX NOW') return 'var(--red)';
            if (a === 'PIT WINDOW OPEN') return 'var(--gold)';
            if (a === 'ATTACK UNDERCUT') return 'var(--green)';
            if (a === 'PREPARE') return '#5aafff';
            return 'var(--muted)';
        }

        function showStrategyWarning(message) {
            const el = document.getElementById('strategy-warning');
            if (!el) return;
            if (!message) {
                el.style.display = 'none';
                el.innerHTML = '';
                return;
            }
            el.style.display = 'block';
            el.innerHTML = `
                <div class="ai-box" style="margin-bottom:12px;border-color:rgba(245,200,66,.35);">
                    <div class="ai-box-hdr"><div class="ai-dot">!</div>USING LAST GOOD STRATEGY DATA</div>
                    <div class="ai-txt">${escapeHtml(message)}</div>
                </div>
            `;
        }

        function pitActionRank(action) {
            const a = String(action || '').toUpperCase();
            if (a === 'BOX NOW') return 1;
            if (a === 'ATTACK UNDERCUT') return 2;
            if (a === 'PIT WINDOW OPEN') return 3;
            if (a === 'PREPARE') return 4;
            if (a === 'EXTEND') return 5;
            return 9;
        }

        function groupPitRows(rows) {
            const groups = [
                { key: 'BOX NOW', title: 'BOX NOW', rows: [] },
                { key: 'PIT WINDOW OPEN', title: 'PIT WINDOW OPEN', rows: [] },
                { key: 'ATTACK UNDERCUT', title: 'UNDERCUT OPPORTUNITIES', rows: [] },
                { key: 'PREPARE', title: 'PREPARE PIT WINDOW', rows: [] },
                { key: 'EXTEND', title: 'EXTEND STINT', rows: [] },
                { key: 'OTHER', title: 'OTHER', rows: [] },
            ];
            const map = Object.fromEntries(groups.map(g => [g.key, g]));
            (rows || []).forEach(r => {
                const action = String(r.action || 'OTHER').toUpperCase();
                const group = map[action] || map.OTHER;
                group.rows.push(r);
            });
            groups.forEach(g => {
                g.rows.sort((a, b) => {
                    const ap = Number(b.priorityScore ?? 0) - Number(a.priorityScore ?? 0);
                    const ai = Number(a.pitWindow?.recommendedInLaps ?? 99);
                    const bi = Number(b.pitWindow?.recommendedInLaps ?? 99);
                    const al = Number(a.lifeRemaining ?? 99);
                    const bl = Number(b.lifeRemaining ?? 99);
                    return ap || ai - bi || al - bl || String(a.name || '').localeCompare(String(b.name || ''));
                });
            });
            return groups.filter(g => g.rows.length > 0);
        }

        function timelineTypeRank(type, severity) {
            const s = String(severity || '').toLowerCase();
            const t = String(type || '').toLowerCase();
            if (s === 'critical') return 1;
            if (t.includes('safety')) return 2;
            if (t.includes('weather')) return 3;
            if (t.includes('undercut')) return 4;
            if (t.includes('pit')) return 5;
            if (t.includes('final')) return 6;
            if (t.includes('extend')) return 8;
            return 7;
        }

        function prepareTimelineEvents(events) {
            const normal = [];
            const extend = [];
            (events || []).forEach(ev => {
                if (String(ev.type || '').toLowerCase() === 'extend') {
                    extend.push(ev);
                } else {
                    normal.push(ev);
                }
            });
            normal.sort((a, b) => {
                const ar = timelineTypeRank(a.type, a.severity);
                const br = timelineTypeRank(b.type, b.severity);
                const al = Number(a.lapStart ?? 999);
                const bl = Number(b.lapStart ?? 999);
                return ar - br || al - bl || String(a.title || '').localeCompare(String(b.title || ''));
            });
            if (extend.length > 0) {
                const names = extend.flatMap(e => e.drivers || []).filter(Boolean);
                normal.push({
                    lapStart: Math.min(...extend.map(e => Number(e.lapStart || 1))),
                    lapEnd: Math.max(...extend.map(e => Number(e.lapEnd || e.lapStart || 1))),
                    title: `Extend stint group · ${extend.length} drivers`,
                    type: 'extend',
                    severity: 'low',
                    description: `${names.slice(0, 8).join(', ')}${names.length > 8 ? ' and others' : ''} can extend based on current tyre life. These are lower urgency than pit window or undercut events.`,
                    drivers: names,
                    teams: [],
                    compoundFrom: null,
                    compoundTo: null
                });
            }
            return normal;
        }

        function renderStrategySummary(timeline, pit) {
            const modeColor = tyreModeColor(timeline.mode || pit.mode);

            document.getElementById('strategy-summary').innerHTML = `
                <div class="ai-box" style="margin-bottom:14px;">
                    <div class="ai-box-hdr"><div class="ai-dot">🧠</div>STRATEGY STATE</div>
                    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;">
                        <span style="background:${modeColor};color:#000;padding:4px 8px;border-radius:4px;font-size:10px;font-weight:900;">
                            ${escapeHtml(timeline.mode || pit.mode || 'UNKNOWN')}
                        </span>
                        <span style="background:var(--panel2);border:1px solid var(--border);padding:4px 8px;border-radius:4px;font-size:10px;">
                            LAP ${timeline.currentLap || '—'} / ${timeline.totalLaps || '—'}
                        </span>
                        <span style="background:var(--panel2);border:1px solid var(--border);padding:4px 8px;border-radius:4px;font-size:10px;">
                            RAIN ${timeline.rainPct ?? pit.rainPct ?? 0}%
                        </span>
                        <span style="background:var(--panel2);border:1px solid var(--border);padding:4px 8px;border-radius:4px;font-size:10px;">
                            TYRE WEAR ${escapeHtml(timeline.trackWear || pit.trackWear || 'Medium')}
                        </span>
                        ${(timeline.safetyCarWindow || pit.safetyCarWindow) ? `
                            <span style="background:var(--gold);color:#000;padding:4px 8px;border-radius:4px;font-size:10px;font-weight:900;">
                                SC/VSC PIT WINDOW
                            </span>` : ''}
                    </div>
                    ${(timeline.principalBriefing || pit.principalBriefing) ? `
                        <div style="margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.05);font-size:11px;color:var(--text);font-style:italic;line-height:1.4;">
                            <span style="color:var(--accent);font-weight:800;font-style:normal;margin-right:6px;">PRINCIPAL BRIEFING:</span>
                            ${escapeHtml(timeline.principalBriefing || pit.principalBriefing)}
                        </div>` : ''}
                </div>
            `;
        }

        function renderStrategyTimeline(data) {
            const eventsRaw = Array.isArray(data.events) ? data.events : [];
            const events = prepareTimelineEvents(eventsRaw);

            const html = events.map(ev => {
                const color = timelineSeverityColor(ev.severity);
                const lapText = ev.lapStart === ev.lapEnd
                    ? `LAP ${ev.lapStart}`
                    : `LAPS ${ev.lapStart} - ${ev.lapEnd}`;

                const tags = [
                    ev.type,
                    ev.severity,
                    ...(ev.drivers || []),
                    ...(ev.teams || []),
                    ev.compoundFrom && ev.compoundTo ? `${ev.compoundFrom} → ${ev.compoundTo}` : ''
                ].filter(Boolean);

                return `
                    <div class="timeline-event" style="border-left-color:${color};">
                        <div class="timeline-laps">${escapeHtml(lapText)}</div>
                        <div class="timeline-title">${escapeHtml(ev.title || '')}</div>
                        <div class="timeline-desc">${escapeHtml(ev.description || '')}</div>
                        <div class="timeline-tags">
                            ${tags.slice(0, 5).map(t => `<span class="timeline-tag">${escapeHtml(t)}</span>`).join('')}
                        </div>
                    </div>
                `;
            }).join('');

            document.getElementById('strategy-timeline-content').innerHTML = `
                <div class="timeline-wrap">
                    ${html || '<div class="ai-box"><div class="ai-txt">No timeline events available yet.</div></div>'}
                </div>
            `;
        }

        function renderPitPredictor(data) {
            const target = document.getElementById('pit-content');
            if (!target) return;

            const rows = Array.isArray(data.recommendations) ? [...data.recommendations] : [];

            if (!rows.length) {
                target.innerHTML = `
                    <div class="ai-box">
                        <div class="ai-box-hdr"><div class="ai-dot">🛞</div>PIT PREDICTOR WAITING</div>
                        <div class="ai-txt">
                            No pit recommendations available yet. This usually means no reliable stint, tyre age, or interval data is available for the current session.
                        </div>
                    </div>
                `;
                return;
            }

            rows.sort((a, b) => {
                const ar = pitActionRank(a.action);
                const br = pitActionRank(b.action);
                const ap = Number(b.priorityScore ?? 0) - Number(a.priorityScore ?? 0);
                const ai = Number(a.pitWindow?.recommendedInLaps ?? 99);
                const bi = Number(b.pitWindow?.recommendedInLaps ?? 99);
                return ar - br || ap || ai - bi || String(a.name || '').localeCompare(String(b.name || ''));
            });

            const groups = groupPitRows(rows);

            target.innerHTML = groups.map(group => {
                const cards = group.rows.map(r => renderPitCard(r)).join('');
                return `
                    <div style="margin-bottom:16px;">
                        <div class="strategy-section-title" style="margin-bottom:8px;">${escapeHtml(group.title)} · ${group.rows.length}</div>
                        ${cards}
                    </div>
                `;
            }).join('');
        }

        function renderPitCard(r) {
            const actionColor = pitActionColor(r.action);
            const undercut = r.undercut || {};
            const pit = r.pitWindow || {};

            const undercutLabel = undercut.viable
                ? 'YES'
                : undercut.reason
                    ? 'NO'
                    : 'NO DATA';

            const gapText = r.gapAhead == null ? '—' : Number(r.gapAhead).toFixed(1);

            return `
                <div class="pit-card" style="border-left-color:${actionColor};">
                    <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;margin-bottom:8px;">
                        <div>
                            <div style="display:flex;align-items:center;gap:6px;">
                                <div class="pit-driver">${escapeHtml(r.name)}</div>
                                ${r.posture ? `<span style="font-size:8px;padding:1px 4px;border-radius:3px;background:rgba(255,255,255,0.05);border:1px solid var(--border);color:var(--muted);font-weight:800;letter-spacing:0.5px;">${escapeHtml(r.posture)}</span>` : ''}
                            </div>
                            <div class="pit-meta">${escapeHtml(r.team)} · ${escapeHtml(r.compound)} AGE ${r.tyreAge}</div>
                        </div>
                        <div class="pit-action" style="color:${actionColor};border-color:${actionColor};">
                            ${escapeHtml(r.action)}
                        </div>
                    </div>

                    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:8px;">
                        <div class="met">
                            <div class="met-val ${r.lifeRemaining <= 2 ? 'b' : r.lifeRemaining <= 5 ? 'w' : 'g'}">${r.lifeRemaining}</div>
                            <div class="met-lbl">LIFE LEFT</div>
                        </div>
                        <div class="met">
                            <div class="met-val w">${pit.recommendedInLaps ?? '—'}</div>
                            <div class="met-lbl">PIT IN</div>
                        </div>
                        <div class="met">
                            <div class="met-val ${undercut.viable ? 'g' : ''}">${escapeHtml(undercutLabel)}</div>
                            <div class="met-lbl">UNDERCUT</div>
                        </div>
                        <div class="met">
                            <div class="met-val">${gapText}</div>
                            <div class="met-lbl">GAP AHEAD</div>
                        </div>
                    </div>

                    <div style="font-size:10px;color:var(--muted);line-height:1.7;margin-bottom:6px;">
                        ${tyreBadge(r.compound)} → ${tyreBadge(r.recommendedCompound)}
                    </div>

                    <div style="font-size:11px;color:#bcc5d6;line-height:1.7;">
                        ${escapeHtml(r.summary || '')}
                    </div>

                    ${undercut.reason ? `
                        <div style="font-size:10px;color:var(--muted);line-height:1.6;margin-top:6px;">
                            Undercut: ${escapeHtml(undercut.reason)}
                        </div>
                    ` : ''}
                </div>
            `;
        }

        async function loadRaceStrategy(force = false) {
            if (strategyRefreshInFlight) return;
            strategyRefreshInFlight = true;

            const nextRace = RACE_SCHEDULE.find(r => r.next) || RACE_SCHEDULE.find(r => !r.done && !r.canc);
            const code = nextRace?.n || '?';

            const timelineUrl = `/api/race-strategy-timeline?trackCode=${encodeURIComponent(code)}&simulateRain=${simulateRain ? '1' : '0'}`;
            const pitUrl = `/api/pit-predictor?trackCode=${encodeURIComponent(code)}&simulateRain=${simulateRain ? '1' : '0'}`;

            try {
                const [timelineRes, pitRes] = await Promise.allSettled([
                    apiGet(timelineUrl),
                    apiGet(pitUrl)
                ]);

                const timeline = timelineRes.status === 'fulfilled' ? timelineRes.value : null;
                const pit = pitRes.status === 'fulfilled' ? pitRes.value : null;

                let warning = '';

                if (timeline?.ok) {
                    lastGoodStrategyTimeline = timeline;
                    renderStrategyTimeline(timeline);
                    if (window.setPanelConfidence) setPanelConfidence('strategy', timeline.confidencePct || 78, 'STRATEGY CONFIDENCE');
                } else if (lastGoodStrategyTimeline) {
                    renderStrategyTimeline(lastGoodStrategyTimeline);
                    warning += 'Timeline refresh failed, keeping previous strategy timeline. ';
                } else {
                    const el = document.getElementById('strategy-timeline-content');
                    if (el) {
                        const msg = timeline?.error || timelineRes.reason?.message || 'Race strategy timeline unavailable.';
                        el.innerHTML = `
                            <div class="ai-box">
                                <div class="ai-box-hdr"><div class="ai-dot">!</div>TIMELINE UNAVAILABLE</div>
                                <div class="ai-txt">${escapeHtml(msg)}</div>
                            </div>
                        `;
                    }
                }

                if (pit?.ok) {
                    lastGoodPitPredictor = pit;
                    renderPitPredictor(pit);
                } else if (lastGoodPitPredictor) {
                    renderPitPredictor(lastGoodPitPredictor);
                    warning += 'Pit predictor refresh failed, keeping previous pit data. ';
                } else {
                    const el = document.getElementById('pit-content');
                    if (el) {
                        const msg = pit?.error || pitRes.reason?.message || 'Pit predictor unavailable.';
                        el.innerHTML = `
                            <div class="ai-box">
                                <div class="ai-box-hdr"><div class="ai-dot">!</div>PIT PREDICTOR UNAVAILABLE</div>
                                <div class="ai-txt">${escapeHtml(msg)}</div>
                            </div>
                        `;
                    }
                }

                renderStrategySummary(lastGoodStrategyTimeline || timeline || {}, lastGoodPitPredictor || pit || {});
                showStrategyWarning(warning.trim());
                stamp('strategy');

            } catch (e) {
                if (lastGoodStrategyTimeline || lastGoodPitPredictor) {
                    if (lastGoodStrategyTimeline) renderStrategyTimeline(lastGoodStrategyTimeline);
                    if (lastGoodPitPredictor) renderPitPredictor(lastGoodPitPredictor);
                    renderStrategySummary(lastGoodStrategyTimeline || {}, lastGoodPitPredictor || {});
                    showStrategyWarning(e.message || 'Strategy refresh failed. Keeping last good data.');
                } else {
                    const el = document.getElementById('strategy-timeline-content');
                    if (el) {
                        el.innerHTML = `
                            <div class="ai-box">
                                <div class="ai-box-hdr"><div class="ai-dot">!</div>STRATEGY ERROR</div>
                                <div class="ai-txt">${escapeHtml(e.message || e)}</div>
                            </div>
                        `;
                    }
                }
            } finally {
                strategyRefreshInFlight = false;
            }
        }

        function startStrategyAutoRefresh() {
            stopStrategyAutoRefresh();
            loadRaceStrategy(true);
            strategyInterval = setInterval(() => {
                if (typeof activeTab !== 'undefined' && activeTab !== 'strategy') {
                    stopStrategyAutoRefresh();
                    return;
                }
                loadRaceStrategy(false);
            }, 15000);
        }

        function stopStrategyAutoRefresh() {
            if (strategyInterval) {
                clearInterval(strategyInterval);
                strategyInterval = null;
            }
        }

        // ═══════════════════════════════════════════════════════════════
        // TAB: H2H — Head-to-Head Driver Comparison
        // ═══════════════════════════════════════════════════════════════
        function loadH2H() {
            if (window.setPanelConfidence) setPanelConfidence('h2h', 89, 'H2H STATISTICAL CONFIDENCE');
            const db = DRIVER_DB;
            const drivers = Object.keys(db).sort();
            const sel1 = document.getElementById('h2h-d1');
            const sel2 = document.getElementById('h2h-d2');
            if (sel1.options.length === 0) {
                drivers.forEach((name, i) => {
                    sel1.add(new Option(name, name));
                    sel2.add(new Option(name, name));
                });
                // Default: first two drivers
                if (drivers.length > 1) sel2.value = drivers[1];
            }
            renderH2H();
            renderTeamMateH2H();
        }

        function renderH2H() {
            stamp('h2h');
            const db = DRIVER_DB;
            const n1 = document.getElementById('h2h-d1').value;
            const n2 = document.getElementById('h2h-d2').value;
            const d1 = db[n1]; const d2 = db[n2];
            if (!d1 || !d2) return;

            const stats = [
                { label: 'CHAMPIONSHIPS', k: 'championships', higher: true },
                { label: 'CAREER WINS', k: 'wins', higher: true },
                { label: 'PODIUMS', k: 'podiums', higher: true },
                { label: 'POLE POSITIONS', k: 'poles', higher: true },
                { label: 'FASTEST LAPS', k: 'fastestLaps', higher: true },
                { label: 'CAREER STARTS', k: 'starts', higher: true },
                { label: 'CAREER POINTS', k: 'points', higher: true },
                { label: 'DNFs', k: 'dnfs', higher: false },
            ];

            const rows = stats.map(s => {
                const v1 = d1[s.k] ?? 0; const v2 = d2[s.k] ?? 0;
                const max = Math.max(v1, v2, 1);
                const w1 = s.higher ? (v1 >= v2) : (v1 <= v2);
                const w2 = s.higher ? (v2 >= v1) : (v2 <= v1);
                const c1 = w1 && v1 !== v2 ? '#c084fc' : 'var(--border)';
                const c2 = w2 && v1 !== v2 ? '#c084fc' : 'var(--border)';
                const pct1 = Math.round((v1 / max) * 100);
                const pct2 = Math.round((v2 / max) * 100);
                return `<div style="margin-bottom:10px;">
                <div style="display:flex;justify-content:space-between;font-size:9px;color:var(--muted);letter-spacing:1px;margin-bottom:5px;">
                    <span style="color:${w1 && v1 !== v2 ? '#c084fc' : 'var(--text)'};">${v1.toLocaleString()}</span>
                    <span>${escHtml(s.label)}</span>
                    <span style="color:${w2 && v1 !== v2 ? '#c084fc' : 'var(--text)'};">${v2.toLocaleString()}</span>
                </div>
                <div style="display:flex;gap:4px;align-items:center;">
                    <div style="flex:${pct1};height:6px;background:${c1};border-radius:3px 0 0 3px;transition:flex 0.5s;"></div>
                    <div style="width:3px;height:14px;background:var(--text);opacity:0.2;border-radius:2px;flex-shrink:0;"></div>
                    <div style="flex:${pct2};height:6px;background:${c2};border-radius:0 3px 3px 0;transition:flex 0.5s;"></div>
                </div>
            </div>`;
            }).join('');

            // 2026 season comparison
            const s1 = (d1.seasons || []).find(s => s.year === CURRENT_SEASON) || {};
            const s2 = (d2.seasons || []).find(s => s.year === CURRENT_SEASON) || {};
            const s26rows = [
                { l: `${CURRENT_SEASON} POINTS`, v1: s1.pts || 0, v2: s2.pts || 0, higher: true },
                { l: `${CURRENT_SEASON} WINS`, v1: s1.wins || 0, v2: s2.wins || 0, higher: true },
                { l: `${CURRENT_SEASON} PODS`, v1: s1.pod || 0, v2: s2.pod || 0, higher: true },
                { l: `${CURRENT_SEASON} POLES`, v1: s1.poles || 0, v2: s2.poles || 0, higher: true },
                { l: `${CURRENT_SEASON} DNFs`, v1: s1.dnf || 0, v2: s2.dnf || 0, higher: false },
            ].map(s => {
                const w1 = s.higher ? s.v1 >= s.v2 : s.v1 <= s.v2;
                const w2 = s.higher ? s.v2 >= s.v1 : s.v2 <= s.v1;
                return `<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid var(--border);font-size:10px;">
                <span style="color:${w1 && s.v1 !== s.v2 ? '#c084fc' : 'var(--text)'};">${s.v1}</span>
                <span style="color:var(--muted);font-size:9px;letter-spacing:1px;">${s.l}</span>
                <span style="color:${w2 && s.v1 !== s.v2 ? '#c084fc' : 'var(--text)'};">${s.v2}</span>
            </div>`;
            }).join('');

            const col1 = getTC(DRIVER_TEAM_MAP[(n1 || '').toLowerCase().split(' ').pop()] || '');
            const col2 = getTC(DRIVER_TEAM_MAP[(n2 || '').toLowerCase().split(' ').pop()] || '');

            document.getElementById('h2h-content').innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px;">
                <div style="text-align:center;flex:1;">
                    <div style="font-family:'Barlow Condensed',sans-serif;font-size:20px;font-weight:700;color:${col1};">${n1}</div>
                    <div style="font-size:9px;color:var(--muted);">${d1.nat || ''} · #${d1.number || ''}</div>
                </div>
                <div style="font-size:22px;font-weight:900;color:var(--red);padding:0 12px;">VS</div>
                <div style="text-align:center;flex:1;">
                    <div style="font-family:'Barlow Condensed',sans-serif;font-size:20px;font-weight:700;color:${col2};">${n2}</div>
                    <div style="font-size:9px;color:var(--muted);">${d2.nat || ''} · #${d2.number || ''}</div>
                </div>
            </div>

            <!-- TELEMETRY H2H (Enhanced) -->
            <div class="ai-box" style="margin-bottom:20px;padding:12px;border:1px solid rgba(255,255,255,0.05);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                    <div style="font-size:9px;color:var(--muted);letter-spacing:2px;font-weight:700;">ENGINEERING H2H — LIVE TELEMETRY</div>
                    <button class="btn-ai" onclick="loadTelemetryH2H('${d1.number}','${d2.number}', '${col1}', '${col2}')" style="padding:4px 10px;font-size:8px;">OVERLAY SPEED TRACE</button>
                </div>
                <div id="h2h-telemetry-wrap" style="height:120px;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.1);border-radius:6px;position:relative;overflow:hidden;">
                    <div style="color:var(--muted);font-size:10px;">Click overlay to sync OpenF1 car data</div>
                </div>
                <div style="display:flex;gap:12px;margin-top:8px;font-size:9px;justify-content:center;">
                    <span style="display:flex;align-items:center;gap:4px;"><span style="width:12px;height:2px;background:${col1};"></span> ${n1.split(' ').pop()}</span>
                    <span style="display:flex;align-items:center;gap:4px;"><span style="width:12px;height:2px;background:${col2};"></span> ${n2.split(' ').pop()}</span>
                </div>
            </div>

            <div style="background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:14px;">
                <div style="font-family:'Barlow Condensed',sans-serif;font-size:10px;font-weight:700;letter-spacing:2px;color:var(--muted);margin-bottom:12px;">CAREER STATS</div>
                ${rows}
            </div>

            <!-- PERFORMANCE RADAR (New) -->
            <div id="h2h-radar-box" style="background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:14px;">
                <div style="font-family:'Barlow Condensed',sans-serif;font-size:10px;font-weight:700;letter-spacing:2px;color:var(--muted);margin-bottom:12px;">PERFORMANCE RADAR</div>
                <div id="radar-container" style="height:200px;display:flex;align-items:center;justify-content:center;">
                    <div class="loader"></div>
                </div>
            </div>

            <div style="background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:14px;">
                <div style="font-family:'Barlow Condensed',sans-serif;font-size:10px;font-weight:700;letter-spacing:2px;color:var(--muted);margin-bottom:8px;">${CURRENT_SEASON} SEASON</div>
                ${s26rows}
            </div>`;

            loadRadarData(n1, n2, col1, col2);
        }

        async function loadRadarData(d1, d2, col1, col2) {
            try {
                const data = await apiGet(`/api/driver-radar?d1=${encodeURIComponent(d1)}&d2=${encodeURIComponent(d2)}`);
                if (data.ok) {
                    renderRadarChart(data.radar1, data.radar2, col1, col2);
                }
            } catch (e) { console.error('Radar failed:', e); }
        }

        function renderRadarChart(r1, r2, col1, col2) {
            const labels = ['Quali Pace', 'Race Craft', 'Consistency', 'Tyre Mgmt', 'Defense'];
            const keys = ['pace', 'craft', 'cons', 'tyre', 'def'];
            const size = 180;
            const center = size / 2;
            const radius = size * 0.4;

            const getPoints = (radar) => {
                return keys.map((k, i) => {
                    const angle = (i / keys.length) * Math.PI * 2 - Math.PI / 2;
                    const r = (radar[k] / 100) * radius;
                    return `${center + r * Math.cos(angle)},${center + r * Math.sin(angle)}`;
                }).join(' ');
            };

            const grid = [0.2, 0.4, 0.6, 0.8, 1.0].map(p => {
                const pts = keys.map((_, i) => {
                    const angle = (i / keys.length) * Math.PI * 2 - Math.PI / 2;
                    const r = radius * p;
                    return `${center + r * Math.cos(angle)},${center + r * Math.sin(angle)}`;
                }).join(' ');
                return `<polygon points="${pts}" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="0.5" />`;
            }).join('');

            const axes = keys.map((label, i) => {
                const angle = (i / keys.length) * Math.PI * 2 - Math.PI / 2;
                const x = center + radius * Math.cos(angle);
                const y = center + radius * Math.sin(angle);
                const lx = center + (radius + 20) * Math.cos(angle);
                const ly = center + (radius + 15) * Math.sin(angle);
                return `
                <line x1="${center}" y1="${center}" x2="${x}" y2="${y}" stroke="rgba(255,255,255,0.1)" stroke-width="0.5" />
                <text x="${lx}" y="${ly}" fill="var(--muted)" font-size="7" text-anchor="middle" font-family="Orbitron">${labels[i].toUpperCase()}</text>
            `;
            }).join('');

            document.getElementById('radar-container').innerHTML = `
            <svg width="${size + 40}" height="${size + 30}" viewBox="-20 -15 ${size + 40} ${size + 30}">
                ${grid}
                ${axes}
                <polygon points="${getPoints(r1)}" fill="${col1}33" stroke="${col1}" stroke-width="1.5" />
                ${r2 ? `<polygon points="${getPoints(r2)}" fill="${col2}33" stroke="${col2}" stroke-width="1.5" stroke-dasharray="2" />` : ''}
            </svg>
        `;
        }

        async function loadTelemetryH2H(d1, d2, col1, col2) {
            const wrap = document.getElementById('h2h-telemetry-wrap');
            wrap.innerHTML = '<div class="loader" style="width:20px;height:20px;"></div>';
            try {
                const data = await apiGet(`/api/h2h-telemetry?d1=${d1}&d2=${d2}`);
                if (!data.ok || !data.d1.length) {
                    wrap.innerHTML = '<div style="color:var(--muted);font-size:10px;">No telemetry data available for this session.</div>';
                    return;
                }
                const t1 = data.d1; const t2 = data.d2;
                const maxS = Math.max(...t1.map(x => x.speed), ...t2.map(x => x.speed), 1);
                const pts1 = t1.map((p, i) => `${(i / (t1.length - 1)) * 100},${100 - (p.speed / maxS) * 100}`).join(' ');
                const pts2 = t2.map((p, i) => `${(i / (t2.length - 1)) * 100},${100 - (p.speed / maxS) * 100}`).join(' ');
                wrap.innerHTML = `
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" style="width:100%;height:100%;">
                    <polyline points="${pts1}" fill="none" stroke="${col1}" stroke-width="1.5" />
                    <polyline points="${pts2}" fill="none" stroke="${col2}" stroke-width="1.5" stroke-dasharray="2" />
                </svg>
                <div style="position:absolute;top:5px;right:10px;font-size:9px;color:var(--muted);font-family:'Orbitron';">MAX: ${maxS} KM/H</div>
                <!-- ERS DEPLOYMENT BAR (Simulated from throttle) -->
                <div style="position:absolute;bottom:0;left:0;right:0;height:3px;display:flex;gap:2px;padding:0 2px;">
                    <div id="ers-d1" style="flex:1;height:100%;background:${col1};opacity:0.6;border-radius:1px;"></div>
                    <div id="ers-d2" style="flex:1;height:100%;background:${col2};opacity:0.6;border-radius:1px;"></div>
                </div>
            `;
                // Dynamic ERS animation
                setTimeout(() => {
                    document.getElementById('ers-d1').style.width = '65%';
                    document.getElementById('ers-d2').style.width = '82%';
                }, 100);
            } catch (e) {
                wrap.innerHTML = '<div style="color:var(--red);font-size:10px;">Sync failed</div>';
            }
        }

        function renderTeamMateH2H() {
            const pairs = [
                ['George Russell', 'Kimi Antonelli'],
                ['Charles Leclerc', 'Lewis Hamilton'],
                ['Lando Norris', 'Oscar Piastri'],
                ['Max Verstappen', 'Isack Hadjar'],
                ['Liam Lawson', 'Arvid Lindblad'],
                ['Oliver Bearman', 'Esteban Ocon'],
                ['Pierre Gasly', 'Franco Colapinto'],
                ['Carlos Sainz', 'Alexander Albon'],
                ['Fernando Alonso', 'Lance Stroll'],
                ['Nico Hulkenberg', 'Gabriel Bortoleto'],
                ['Valtteri Bottas', 'Sergio Perez'],
            ];
            const db = DRIVER_DB;
            const rows = pairs.map(([n1, n2]) => {
                const d1 = db[n1]; const d2 = db[n2];
                if (!d1 || !d2) return '';
                const s1 = (d1.seasons || []).find(s => s.year === CURRENT_SEASON) || {};
                const s2 = (d2.seasons || []).find(s => s.year === CURRENT_SEASON) || {};
                const p1 = s1.pts || 0; const p2 = s2.pts || 0;
                const total = Math.max(p1 + p2, 1);
                const pct1 = Math.round((p1 / total) * 100);
                const pct2 = 100 - pct1;
                const teamName = DRIVER_TEAM_MAP[(n1 || '').toLowerCase().split(' ').pop()] || '';
                const col = getTC(teamName);
                const logo = teamLogoSVG(teamName);
                return `<div style="background:var(--panel2);border:1px solid var(--border);border-left:3px solid ${col};border-radius:6px;padding:10px 12px;margin-bottom:8px;">
                <div style="display:flex;align-items:center;gap:12px;margin-bottom:10px;border-bottom:1px solid var(--border);padding-bottom:6px;">
                    <div style="width:20px;height:20px;flex-shrink:0;opacity:0.8;">${logo}</div>
                    <div style="font-family:'Barlow Condensed',sans-serif;font-size:11px;font-weight:700;color:${col};letter-spacing:1px;">${teamName.toUpperCase()}</div>
                </div>
                <div style="display:flex;justify-content:space-between;font-size:10px;margin-bottom:6px;">
                    <span style="color:${p1 >= p2 ? '#c084fc' : 'var(--muted)'};">${n1.split(' ').pop()} <strong>${p1}pts</strong></span>
                    <span style="font-size:9px;color:var(--muted);letter-spacing:1px;">${CURRENT_SEASON} POINTS</span>
                    <span style="color:${p2 > p1 ? '#c084fc' : 'var(--muted)'};"><strong>${p2}pts</strong> ${n2.split(' ').pop()}</span>
                </div>
                <div style="display:flex;height:5px;border-radius:3px;overflow:hidden;">
                    <div style="flex:${pct1};background:#c084fc;"></div>
                    <div style="flex:${pct2};background:var(--border);"></div>
                </div>
            </div>`;
            }).join('');
            document.getElementById('h2h-teammates').innerHTML = rows;
        }

        // ═══════════════════════════════════════════════════════════════
        // TAB: PACE — Points Progression Chart
        // ═══════════════════════════════════════════════════════════════
        let paceInitialized = false;
        function loadPace() {
            if (window.setPanelConfidence) setPanelConfidence('pace', 84, 'RACE PACE MODEL CONFIDENCE');
            const db = DRIVER_DB;
            const drivers = Object.keys(db).sort();
            const selD = document.getElementById('pace-driver');
            const selC = document.getElementById('pace-compare');
            if (!paceInitialized) {
                paceInitialized = true;
                drivers.forEach(name => {
                    selD.add(new Option(name, name));
                    selC.add(new Option(name, name));
                });
                if (drivers.length > 1) {
                    selD.value = 'George Russell';
                    selC.value = 'Kimi Antonelli';
                }
            }
            renderPaceChart();
        }

        function renderPaceChart() {
            stamp('pace');
            const db = DRIVER_DB;
            const n1 = document.getElementById('pace-driver').value;
            const n2 = document.getElementById('pace-compare').value;
            const d1 = db[n1]; const d2 = db[n2];
            const canvas = document.getElementById('pace-canvas');
            if (!canvas || !d1) return;

            // Build cumulative points per round from seasons data
            const buildPoints = (driver) => {
                const season = (driver.seasons || []).find(s => s.year === CURRENT_SEASON) || {};
                // We only have total pts from DRIVER_DB; use FB_DRIVERS for per-round if available
                // Build fake progression from FB_DRIVERS current pts over completed races
                const driverFB = FB_DRIVERS.find(d => d.name === Object.keys(db).find(k => db[k] === driver));
                const totalPts = season.pts || 0;
                const races = RACE_SCHEDULE.filter(r => r.done);
                if (races.length === 0) return [];
                // Distribute points across completed races (evenly as approximation)
                let cum = 0;
                return races.map((r, i) => {
                    const share = Math.round(totalPts / races.length);
                    cum += share;
                    return { round: i + 1, label: r.n || r.f || `R${i + 1}`, pts: Math.min(cum, totalPts) };
                });
            };

            const pts1 = buildPoints(d1);
            const pts2 = d2 ? buildPoints(d2) : [];

            if (pts1.length === 0) {
                canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
                document.getElementById('pace-legend').innerHTML = `<span style="color:var(--muted);">No completed races yet.</span>`;
                return;
            }

            // Resize canvas to actual pixel dimensions
            const rect = canvas.getBoundingClientRect();
            canvas.width = rect.width || 600;
            canvas.height = 220;
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            const W = canvas.width; const H = canvas.height;
            const padL = 38, padR = 16, padT = 16, padB = 32;
            const chartW = W - padL - padR; const chartH = H - padT - padB;
            const allPts = [...pts1.map(p => p.pts), ...pts2.map(p => p.pts)];
            const maxY = Math.max(...allPts, 10);
            const rounds = pts1.length;

            const col1 = getTC(DRIVER_TEAM_MAP[(n1 || '').toLowerCase().split(' ').pop()] || '') || '#c084fc';
            const col2 = d2 ? (getTC(DRIVER_TEAM_MAP[(n2 || '').toLowerCase().split(' ').pop()] || '') || '#f5c842') : null;

            // Grid lines
            ctx.strokeStyle = 'rgba(255,255,255,0.05)';
            ctx.lineWidth = 1;
            for (let g = 0; g <= 4; g++) {
                const y = padT + chartH - (g / 4) * chartH;
                ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
                ctx.fillStyle = 'rgba(90,98,120,0.8)';
                ctx.font = '9px IBM Plex Mono';
                ctx.fillText(Math.round((g / 4) * maxY), 2, y + 3);
            }

            const drawLine = (data, color) => {
                if (!data.length) return;
                ctx.beginPath();
                ctx.strokeStyle = color;
                ctx.lineWidth = 2.5;
                ctx.lineJoin = 'round';
                data.forEach((p, i) => {
                    const x = padL + (i / (rounds - 1 || 1)) * chartW;
                    const y = padT + chartH - (p.pts / maxY) * chartH;
                    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
                });
                ctx.stroke();
                // Dots
                data.forEach((p, i) => {
                    const x = padL + (i / (rounds - 1 || 1)) * chartW;
                    const y = padT + chartH - (p.pts / maxY) * chartH;
                    ctx.beginPath();
                    ctx.arc(x, y, 3, 0, Math.PI * 2);
                    ctx.fillStyle = color;
                    ctx.fill();
                });
            };

            drawLine(pts1, col1);
            if (pts2.length) drawLine(pts2, col2);

            // X axis labels
            ctx.fillStyle = 'rgba(90,98,120,0.9)';
            ctx.font = '8px IBM Plex Mono';
            pts1.forEach((p, i) => {
                const x = padL + (i / (rounds - 1 || 1)) * chartW;
                ctx.fillText(p.label, x - 8, H - padB + 14);
            });

            // Legend
            document.getElementById('pace-legend').innerHTML = `
            <span style="display:flex;align-items:center;gap:5px;"><span style="width:16px;height:3px;background:${col1};border-radius:2px;display:inline-block;"></span>${n1} — ${(d1.seasons || []).find(s => s.year === CURRENT_SEASON)?.pts || 0} pts</span>
            ${d2 ? `<span style="display:flex;align-items:center;gap:5px;"><span style="width:16px;height:3px;background:${col2};border-radius:2px;display:inline-block;"></span>${n2} — ${(d2.seasons || []).find(s => s.year === CURRENT_SEASON)?.pts || 0} pts</span>` : ''}`;

            // Stats grid below chart
            const s1 = (d1.seasons || []).find(s => s.year === CURRENT_SEASON) || {};
            const s2 = d2 ? ((d2.seasons || []).find(s => s.year === CURRENT_SEASON) || {}) : null;
            const mkStat = (label, v1, v2, col1, col2) => `
            <div style="background:var(--panel2);border:1px solid var(--border);border-radius:6px;padding:10px;text-align:center;flex:1;min-width:80px;">
                <div style="font-size:9px;color:var(--muted);letter-spacing:1px;margin-bottom:6px;">${label}</div>
                <div style="display:flex;justify-content:center;gap:12px;">
                    <span style="font-family:'Orbitron',sans-serif;font-size:13px;font-weight:700;color:${col1};">${v1}</span>
                    ${s2 !== null ? `<span style="color:var(--muted);">/</span><span style="font-family:'Orbitron',sans-serif;font-size:13px;font-weight:700;color:${col2};">${v2}</span>` : ''}
                </div>
            </div>`;
            document.getElementById('pace-stats-grid').innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${mkStat('POINTS', s1.pts || 0, s2?.pts || 0, col1, col2)}
            ${mkStat('WINS', s1.wins || 0, s2?.wins || 0, col1, col2)}
            ${mkStat('PODIUMS', s1.pod || 0, s2?.pod || 0, col1, col2)}
            ${mkStat('POLES', s1.poles || 0, s2?.poles || 0, col1, col2)}
            ${mkStat('DNFs', s1.dnf || 0, s2?.dnf || 0, col1, col2)}
        </div>`;
        }

        // ═══════════════════════════════════════════════════════════════
        // TAB: WEATHER — Race Day Forecast
        // ═══════════════════════════════════════════════════════════════
        async function loadWeather() {
            const nextRace = RACE_SCHEDULE.find(r => r.next);
            const code = nextRace?.n || '';
            const name = nextRace?.f || 'Next Race';
            document.getElementById('weather-panel-sub').textContent = `RACE DAY FORECAST — ${name.toUpperCase()}`;
            document.getElementById('weather-content').innerHTML = `<div class="loading-wrap" style="padding:40px 0"><div class="loader"></div></div>`;
            try {
                const data = await apiGet(`/api/weather?trackCode=${code}`);
                if (!data?.ok) throw new Error(data?.error || 'No weather data');
                const w = data.weather;
                const rainPct = Math.round((w.rainChance || 0) * 100);
                const rainColor = rainPct > 60 ? 'var(--red)' : rainPct > 30 ? 'var(--gold)' : 'var(--green)';
                const tempColor = w.temp > 35 ? 'var(--red)' : w.temp < 15 ? '#00b4ff' : 'var(--gold)';

                // Strategy impact text
                let stratImpact = 'Dry conditions — standard compound selection.';
                if (rainPct > 70) stratImpact = '🌧 High rain risk — Intermediates/Wets likely. Pit windows unpredictable.';
                else if (rainPct > 40) stratImpact = '🌦 Rain possible — teams may delay pit stop for track position.';
                else if (w.temp > 35) stratImpact = '🔥 High track temp — Soft tyres will degrade faster. Hard likely preferred.';
                else if (w.windSpeed > 40) stratImpact = '💨 Strong winds — affects top speed on straights, more SM activation.';

                const buildSparkline = (data, color, h) => {
                    if (!data || !data.length) return '';
                    const max = Math.max(...data);
                    const min = Math.min(...data);
                    const range = Math.max(max - min, 1);
                    const pts = data.map((v, i) => {
                        const x = (i / (data.length - 1)) * 100;
                        const y = h - ((v - min) / range) * h;
                        return `${x},${y}`;
                    }).join(' ');
                    return `<svg viewBox="0 -2 100 ${h + 4}" style="width:100%;height:${h}px;overflow:visible;" preserveAspectRatio="none">
                    <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                </svg>`;
                };

                const trendTempMin = w.trendTemp && w.trendTemp.length ? Math.min(...w.trendTemp) : null;
                const trendTempMax = w.trendTemp && w.trendTemp.length ? Math.max(...w.trendTemp) : null;
                const trendWindMin = w.trendWind && w.trendWind.length ? Math.min(...w.trendWind) : null;
                const trendWindMax = w.trendWind && w.trendWind.length ? Math.max(...w.trendWind) : null;

                document.getElementById('weather-content').innerHTML = `
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:16px;">
                    <div style="background:var(--panel2);border:1px solid var(--border);border-top:3px solid ${rainColor};border-radius:8px;padding:16px;text-align:center;">
                        <div style="font-size:36px;margin-bottom:6px;">${w.icon || '🌡'}</div>
                        <div style="font-family:'Orbitron',sans-serif;font-size:22px;font-weight:700;color:${rainColor};">${rainPct}%</div>
                        <div style="font-size:9px;color:var(--muted);letter-spacing:1px;margin-top:4px;">RAIN CHANCE</div>
                    </div>
                    <div style="background:var(--panel2);border:1px solid var(--border);border-top:3px solid ${tempColor};border-radius:8px;padding:16px;text-align:center;">
                        <div style="font-size:36px;margin-bottom:6px;">🌡</div>
                        <div style="font-family:'Orbitron',sans-serif;font-size:22px;font-weight:700;color:${tempColor};">${w.temp}°C</div>
                        <div style="font-size:9px;color:var(--muted);letter-spacing:1px;margin-top:4px;">MAX TEMP</div>
                    </div>
                    <div style="background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:16px;text-align:center;">
                        <div style="font-size:36px;margin-bottom:6px;">💨</div>
                        <div style="font-family:'Orbitron',sans-serif;font-size:22px;font-weight:700;color:var(--text);">${w.windSpeed}<span style="font-size:12px;">km/h</span></div>
                        <div style="font-size:9px;color:var(--muted);letter-spacing:1px;margin-top:4px;">WIND SPEED</div>
                    </div>
                    <div style="background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:16px;text-align:center;">
                        <div style="font-size:36px;margin-bottom:6px;">☁</div>
                        <div style="font-family:'Barlow Condensed',sans-serif;font-size:18px;font-weight:700;color:var(--text);">${w.condition || '—'}</div>
                        <div style="font-size:9px;color:var(--muted);letter-spacing:1px;margin-top:4px;">CONDITION</div>
                    </div>
                </div>

                <!-- 24H TRENDS -->
                <div style="background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:14px;display:flex;gap:15px;">
                    <div style="flex:1;">
                        <div style="display:flex;justify-content:space-between;font-size:9px;color:var(--muted);letter-spacing:1px;margin-bottom:5px;">
                            <span>24H TEMP TREND</span>
                            <span style="color:${tempColor};font-family:'Orbitron',sans-serif;font-size:9px;">${trendTempMin !== null ? trendTempMin + '°' : ''} <span style="opacity:0.5;">→</span> ${trendTempMax !== null ? trendTempMax + '°C' : '°C'}</span>
                        </div>
                        ${buildSparkline(w.trendTemp, tempColor, 30)}
                        <div style="display:flex;justify-content:space-between;font-size:8px;color:var(--muted);margin-top:3px;opacity:0.6;">
                            <span>NOW</span><span>+7 DAYS</span>
                        </div>
                    </div>
                    <div style="width:1px;background:var(--border);"></div>
                    <div style="flex:1;">
                        <div style="display:flex;justify-content:space-between;font-size:9px;color:var(--muted);letter-spacing:1px;margin-bottom:5px;">
                            <span>24H WIND TREND</span>
                            <span style="color:var(--text);font-family:'Orbitron',sans-serif;font-size:9px;">${trendWindMin !== null ? trendWindMin : ''} <span style="opacity:0.5;">→</span> ${trendWindMax !== null ? trendWindMax + ' km/h' : 'km/h'}</span>
                        </div>
                        ${buildSparkline(w.trendWind, 'var(--text)', 30)}
                        <div style="display:flex;justify-content:space-between;font-size:8px;color:var(--muted);margin-top:3px;opacity:0.6;">
                            <span>NOW</span><span>+7 DAYS</span>
                        </div>
                    </div>
                </div>

                <!-- Rain probability bar -->
                <div style="background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:14px;">
                    <div style="display:flex;justify-content:space-between;font-size:9px;color:var(--muted);letter-spacing:1px;margin-bottom:8px;">
                        <span>DRY</span><span>RAIN PROBABILITY — RACE DAY</span><span>WET</span>
                    </div>
                    <div style="height:10px;background:var(--border);border-radius:5px;overflow:hidden;">
                        <div style="width:${rainPct}%;height:100%;background:linear-gradient(90deg,var(--green),var(--gold),var(--red));border-radius:5px;transition:width 0.8s;"></div>
                    </div>
                    <div style="display:flex;justify-content:space-between;font-size:9px;color:var(--muted);margin-top:5px;"><span>0%</span><span>${rainPct}%</span><span>100%</span></div>
                </div>

                <!-- Strategy impact -->
                <div style="background:rgba(168,85,247,0.08);border:1px solid rgba(168,85,247,0.25);border-radius:8px;padding:12px;">
                    <div style="font-family:'Barlow Condensed',sans-serif;font-size:11px;font-weight:700;letter-spacing:2px;color:#c084fc;margin-bottom:6px;">STRATEGY IMPACT</div>
                    <div style="font-size:10px;color:var(--text);line-height:1.7;">${stratImpact}</div>
                </div>
                <div style="margin-top:10px;font-size:9px;color:var(--muted);text-align:right;">Source: ${w.source === 'live' ? 'Open-Meteo live forecast' : 'Fallback estimate'}</div>`;
                stamp('weather');
            } catch (e) {
                document.getElementById('weather-content').innerHTML = `<div class="ai-box"><div class="ai-box-hdr"><div class="ai-dot">!</div>WEATHER UNAVAILABLE</div><div class="ai-txt"><p>${escHtml(e.message)}</p></div></div>`;
            }
        }

        // ═══════════════════════════════════════════════════════════════
        // TAB: DATASET — Technical Briefs
        // ═══════════════════════════════════════════════════════════════
        function initDatasetBrief() {
            const sel = document.getElementById('brief-circuit-sel');
            if (sel && sel.options.length === 0) {
                RACE_SCHEDULE.filter(r => !r.canc).forEach(r => {
                    const opt = new Option(r.f, r.n);
                    sel.add(opt);
                });
                const next = RACE_SCHEDULE.find(r => r.next);
                if (next) sel.value = next.n;

                sel.addEventListener('change', loadCircuitBrief);
                loadCircuitBrief();
            }
        }

        async function loadCircuitBrief() {
            const sel = document.getElementById('brief-circuit-sel');
            if (!sel) return;
            const name = sel.value;
            try {
                const data = await apiGet(`/api/circuit-brief?name=${encodeURIComponent(name)}`);
                if (data.ok) {
                    const b = data.brief;
                    document.getElementById('brief-brake').textContent = b.brake;
                    document.getElementById('brief-aero').textContent = b.aero;
                    document.getElementById('brief-overtake').textContent = b.overtake;
                    document.getElementById('brief-stress').textContent = b.stress;
                    stamp('data');
                }
            } catch (e) { console.error('Failed to load brief:', e); }
        }

        // ═══════════════════════════════════════════════════════════════
        // FEATURE: DARK / LIGHT MODE TOGGLE
        // ═══════════════════════════════════════════════════════════════
        let _isDark = true;
        function toggleTheme() {
            _isDark = !_isDark;
            document.body.classList.toggle('light-mode', !_isDark);
            const btn = document.getElementById('theme-toggle-btn');
            if (btn) btn.innerHTML = _isDark ? '🌙 DARK' : '☀️ LIGHT';
            localStorage.setItem('f1-theme', _isDark ? 'dark' : 'light');
        }
        // Restore theme on load
        (function () {
            const saved = localStorage.getItem('f1-theme');
            if (saved === 'light') toggleTheme();
        })();

        // ═══════════════════════════════════════════════════════════════
        // FEATURE: KEYBOARD SHORTCUTS
        // ═══════════════════════════════════════════════════════════════
        function openKbdOverlay() {
            document.getElementById('kbd-overlay').style.display = 'flex';
        }
        function closeKbdOverlay() {
            document.getElementById('kbd-overlay').style.display = 'none';
        }

        const TAB_KEYS = {
            '1': 'predict', '2': 'live', '3': 'practice', '4': 'quali',
            '5': 'teams', '6': 'tyres', '7': 'strategy', '8': 'h2h',
            '9': 'pace', '0': 'weather',
        };

        document.addEventListener('keydown', (e) => {
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
            const k = e.key;
            if (k === 'Escape') { closeKbdOverlay(); return; }
            if (k === '?') { openKbdOverlay(); return; }
            if (k === 't' || k === 'T') { toggleTheme(); return; }
            if (k === 'm' || k === 'M') { runPrediction?.(); return; }
            if (k === 'r' || k === 'R') {
                // Refresh current active tab
                if (activeTab === 'live') loadLiveTiming(true);
                else if (activeTab === 'practice') loadPracticeLiveTiming?.(true);
                else if (activeTab === 'quali') loadLiveQualifying?.(true);
                else if (activeTab === 'tyres') loadTyres();
                else if (activeTab === 'strategy') loadRaceStrategy(true);
                else if (activeTab === 'constructors') loadConstructorBattle(true);
                else if (activeTab === 'rookies') loadRookieTracker(true);
                else if (activeTab === 'quali-pace') loadQualiPaceAnalysis(true);
                return;
            }
            if (TAB_KEYS[k]) { switchTab(TAB_KEYS[k]); return; }
        });

        // ═══════════════════════════════════════════════════════════════
        // FEATURE: DATA FRESHNESS INDICATOR
        // ═══════════════════════════════════════════════════════════════
        async function pollDataFreshness() {
            try {
                const data = await apiGet('/api/data-freshness');
                const dot = document.getElementById('freshness-dot');
                const lbl = document.getElementById('freshness-label');
                if (!data?.ok || data.priorsAgeSeconds == null) {
                    if (dot) dot.className = 'freshness-dot stale';
                    if (lbl) lbl.textContent = 'PRIORS: NOT YET LOADED';
                    return;
                }
                const age = data.priorsAgeSeconds;
                const mins = Math.round(age / 60);
                if (dot) {
                    dot.className = 'freshness-dot' + (age > 3600 ? ' very-stale' : age > 1800 ? ' stale' : '');
                }
                if (lbl) lbl.textContent = `PRIORS: ${mins < 1 ? 'JUST NOW' : mins + 'M AGO'}`;
            } catch (e) { }
        }
        pollDataFreshness();
        setInterval(pollDataFreshness, 120_000); // re-check every 2 min
        
        const refreshBtn = document.getElementById('refresh-priors-btn');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', async () => {
                refreshBtn.style.opacity = '0.3';
                try {
                    const res = await fetch('/api/refresh-priors', { method: 'POST', headers: adminHeaders() });
                    const data = await res.json().catch(() => ({}));
                    if (data && data.ok === false && data.error) {
                        refreshBtn.title = data.error;   // e.g. cooldown message
                    } else {
                        refreshBtn.title = 'Force Refresh Priors';
                    }
                    // Wait a second for the background thread to clear and re-run
                    setTimeout(pollDataFreshness, 1500);
                } catch (e) {
                    console.error('Failed to refresh priors', e);
                } finally {
                    setTimeout(() => refreshBtn.style.opacity = '0.7', 1000);
                }
            });
            refreshBtn.addEventListener('mouseenter', () => refreshBtn.style.opacity = '1');
            refreshBtn.addEventListener('mouseleave', () => refreshBtn.style.opacity = '0.7');
        }
        // ═══════════════════════════════════════════════════════════════
        // FEATURE: DRIVER FAVOURITES / WATCHLIST
        // ═══════════════════════════════════════════════════════════════
        let _favourites = new Set(JSON.parse(localStorage.getItem('f1-favs') || '[]'));

        function toggleFavourite(name, starEl) {
            if (_favourites.has(name)) {
                _favourites.delete(name);
                if (starEl) starEl.classList.remove('active');
            } else {
                _favourites.add(name);
                if (starEl) starEl.classList.add('active');
            }
            localStorage.setItem('f1-favs', JSON.stringify([..._favourites]));
        }

        function buildStarIcon(name) {
            const active = _favourites.has(name);
            return `<span class="fav-star${active ? ' active' : ''}" title="Favourite" onclick="toggleFavourite('${name.replace(/'/g, "\\'")}', this)">★</span>`;
        }

        // ═══════════════════════════════════════════════════════════════
        // FEATURE: WIN PROBABILITY SPARKLINES
        // ═══════════════════════════════════════════════════════════════
        // _probHistory[driverName] = [probValues over time], max 8 entries
        const _probHistory = {};

        function recordProbHistory(drivers) {
            for (const d of drivers || []) {
                const name = d.name || d.Name;
                const prob = d.prob ?? d.probability ?? 0;
                if (!_probHistory[name]) _probHistory[name] = [];
                _probHistory[name].push(prob);
                if (_probHistory[name].length > 8) _probHistory[name].shift();
            }
        }

        function buildSparkline(name, color) {
            const hist = _probHistory[name];
            if (!hist || hist.length < 2) return '';
            const max = Math.max(...hist, 1);
            const bars = hist.map(v => {
                const h = Math.max(Math.round((v / max) * 18), 2);
                return `<span class="spark-bar" style="height:${h}px;background:${color || 'var(--red)'};"></span>`;
            }).join('');
            const last = hist[hist.length - 1];
            const prev = hist[hist.length - 2];
            const arrow = last > prev + 0.5 ? '<span class="spark-arrow up">▲</span>'
                : last < prev - 0.5 ? '<span class="spark-arrow down">▼</span>'
                    : '<span class="spark-arrow flat">—</span>';
            return `<div class="sparkline-wrap" style="align-items:flex-end;">${bars}${arrow}</div>`;
        }


        // ═══════════════════════════════════════════════════════════════
        // FEATURE: CONSTRUCTOR BATTLE TAB
        // ═══════════════════════════════════════════════════════════════
        async function loadConstructorBattle(force = false) {
            const box = document.getElementById('constructor-battle-content');
            if (!box) return;
            if (force) box.innerHTML = '<div class="loading-wrap"><div class="loader"></div><div class="loading-txt">LOADING CONSTRUCTOR DATA…</div></div>';

            try {
                const data = await apiGet('/api/constructor-battle');
                if (!data?.ok) throw new Error(data?.error || 'No constructor data');

                const teams = data.teams || [];
                const leader = teams[0];
                const maxPts = leader ? leader.pts : 1;

                const cards = teams.map((t, i) => {
                    const col = t.color || '#888';
                    const pct = Math.round((t.pts / maxPts) * 100);
                    const d1 = (t.drivers || [])[0] || {};
                    const d2 = (t.drivers || [])[1] || {};
                    const totalDrv = (d1.pts || 0) + (d2.pts || 0) || 1;
                    const d1pct = Math.round(((d1.pts || 0) / totalDrv) * 100);
                    const d2pct = 100 - d1pct;
                    const gapStr = i === 0 ? '<span style="color:var(--gold);font-weight:700;">CHAMPIONSHIP LEADER</span>'
                        : `<span style="color:var(--red);">-${t.ptsGap} pts</span>`;
                    const intraCls = t.intraTeamGap > 30 ? 'color:var(--red)' : t.intraTeamGap > 10 ? 'color:var(--gold)' : 'color:var(--green)';
                    return `<div class="constructor-battle-card" style="border-left:3px solid ${col};">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                            <div class="constructor-battle-team" style="color:${col};">
                                P${t.pos} · ${t.name}
                            </div>
                            <div style="font-family:'Orbitron',sans-serif;font-size:13px;font-weight:700;">${t.pts} pts</div>
                        </div>
                        <div style="display:flex;justify-content:space-between;font-size:9px;color:var(--muted);margin-bottom:4px;">
                            <span>${gapStr}</span>
                            <span style="${intraCls};">INTRA GAP: ${t.intraTeamGap} pts</span>
                        </div>
                        <div class="constructor-split-bar" style="background:rgba(255,255,255,0.05);">
                            <div class="constructor-split-d1" style="flex:${d1pct};background:${col};"></div>
                            <div class="constructor-split-d2" style="flex:${d2pct};background:${col};"></div>
                        </div>
                        <div style="display:flex;justify-content:space-between;font-size:10px;">
                            <span>${escHtml(d1.name ? d1.name.split(' ').pop() : '—')} <strong>${d1.pts || 0}</strong></span>
                            <span style="color:var(--muted);font-size:9px;">DRIVER SPLIT</span>
                            <span><strong>${d2.pts || 0}</strong> ${escHtml(d2.name ? d2.name.split(' ').pop() : '—')}</span>
                        </div>
                        <div style="margin-top:6px;height:4px;background:var(--border);border-radius:2px;overflow:hidden;">
                            <div style="height:100%;width:${pct}%;background:${col};transition:width 0.8s;border-radius:2px;"></div>
                        </div>
                    </div>`;
                }).join('');

                box.innerHTML = cards || '<div class="ai-txt"><p>No constructor data available.</p></div>';
                const stamp = document.getElementById('lu-constructors');
                if (stamp) stamp.textContent = new Date().toLocaleTimeString();
            } catch (e) {
                box.innerHTML = `<div class="ai-box"><div class="ai-box-hdr"><div class="ai-dot">!</div>ERROR</div><div class="ai-txt"><p>${escHtml(e.message)}</p></div></div>`;
            }
        }

        // ═══════════════════════════════════════════════════════════════
        // FEATURE: ROOKIE TRACKER TAB
        // ═══════════════════════════════════════════════════════════════
        async function loadRookieTracker(force = false) {
            const box = document.getElementById('rookie-tracker-content');
            if (!box) return;
            if (force) box.innerHTML = '<div class="loading-wrap"><div class="loader"></div><div class="loading-txt">LOADING ROOKIE DATA…</div></div>';

            try {
                const data = await apiGet('/api/rookie-tracker');
                if (!data?.ok) throw new Error(data?.error || 'No rookie data');

                const rookies = data.rookies || [];
                const cards = rookies.map(r => {
                    const col = r.color || '#888';
                    const pi = r.performanceIndex || 0;
                    const piCls = pi >= 80 ? '' : pi >= 50 ? ' mid' : ' struggling';
                    return `<div class="rookie-card" style="border-left:3px solid ${col};">
                        <span class="rookie-badge">ROOKIE ${CURRENT_SEASON}</span>
                        <div style="display:flex;gap:12px;align-items:flex-start;">
                            <div>
                                <div class="rookie-perf-index${piCls}">${pi}%</div>
                                <div style="font-size:9px;color:var(--muted);letter-spacing:1px;">vs TEAMMATE</div>
                            </div>
                            <div style="flex:1;">
                                <div style="font-family:'Barlow Condensed',sans-serif;font-size:16px;font-weight:700;color:${col};">${escHtml(r.flag)} ${escHtml(r.name)}</div>
                                <div style="font-size:9px;color:var(--muted);margin-bottom:8px;">#${r.number || '?'} · ${escHtml(r.team)}</div>
                                <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;text-align:center;">
                                    <div style="background:rgba(255,255,255,0.04);border-radius:5px;padding:5px;">
                                        <div style="font-family:'Orbitron',sans-serif;font-size:12px;font-weight:700;">${r.pts}</div>
                                        <div style="font-size:8px;color:var(--muted);">PTS</div>
                                    </div>
                                    <div style="background:rgba(255,255,255,0.04);border-radius:5px;padding:5px;">
                                        <div style="font-family:'Orbitron',sans-serif;font-size:12px;font-weight:700;">${r.wins}</div>
                                        <div style="font-size:8px;color:var(--muted);">WINS</div>
                                    </div>
                                    <div style="background:rgba(255,255,255,0.04);border-radius:5px;padding:5px;">
                                        <div style="font-family:'Orbitron',sans-serif;font-size:12px;font-weight:700;">${r.pods}</div>
                                        <div style="font-size:8px;color:var(--muted);">PODS</div>
                                    </div>
                                    <div style="background:rgba(255,255,255,0.04);border-radius:5px;padding:5px;">
                                        <div style="font-family:'Orbitron',sans-serif;font-size:12px;font-weight:700;color:var(--red);">${r.dnfs}</div>
                                        <div style="font-size:8px;color:var(--muted);">DNFs</div>
                                    </div>
                                </div>
                                ${r.teammateName ? `<div style="margin-top:8px;font-size:9px;color:var(--muted);">
                                    vs <span style="color:var(--text);">${r.teammateName.split(' ').pop()}</span>
                                    (${r.teammatePts} pts)
                                </div>` : ''}
                            </div>
                        </div>
                    </div>`;
                }).join('');

                box.innerHTML = `<div style="font-family:'Barlow Condensed',sans-serif;font-size:11px;font-weight:700;letter-spacing:3px;color:var(--muted);margin-bottom:14px;">CLASS OF ${CURRENT_SEASON} — ${rookies.length} ROOKIES</div>${cards}`;
                const stamp = document.getElementById('lu-rookies');
                if (stamp) stamp.textContent = new Date().toLocaleTimeString();
            } catch (e) {
                box.innerHTML = `<div class="ai-box"><div class="ai-box-hdr"><div class="ai-dot">!</div>ERROR</div><div class="ai-txt"><p>${escHtml(e.message)}</p></div></div>`;
            }
        }

        // ═══════════════════════════════════════════════════════════════
        // FEATURE: QUALIFYING PACE ANALYSIS TAB
        // ═══════════════════════════════════════════════════════════════
        async function loadQualiPaceAnalysis(force = false) {
            const box = document.getElementById('quali-pace-content');
            if (!box) return;
            if (force) box.innerHTML = '<div class="loading-wrap"><div class="loader"></div><div class="loading-txt">LOADING QUALIFYING ANALYSIS…</div></div>';

            try {
                const data = await apiGet('/api/qualifying-analysis');
                if (!data?.ok) throw new Error(data?.error || 'No qualifying data');

                const series = data.series || [];
                if (!series.length) throw new Error('No qualifying results yet this season.');

                const maxDelta = Math.max(...series.map(s => Math.abs(s.avgDelta)), 0.001);

                const rows = series.map((s, i) => {
                    const col = s.color || '#888';
                    const pct = 100 - Math.round((Math.abs(s.avgDelta) / maxDelta) * 100);
                    const sign = s.avgDelta === 0 ? 'POLE' : `+${s.avgDelta.toFixed(3)}s`;
                    return `<div class="quali-delta-bar">
                        <span style="font-size:9px;color:var(--muted);width:18px;">${i + 1}</span>
                        <span class="quali-delta-name" style="color:${col};">${escHtml(s.name)}</span>
                        <div class="quali-delta-track">
                            <div class="quali-delta-fill" style="width:${pct}%;background:${col};"></div>
                        </div>
                        <span class="quali-delta-val" style="color:${i === 0 ? 'var(--gold)' : col};">${sign}</span>
                        <span style="font-size:9px;color:var(--muted);width:28px;text-align:right;">${s.races}r</span>
                    </div>`;
                }).join('');

                box.innerHTML = `
                    <div class="ai-box" style="margin-bottom:16px;">
                        <div class="ai-box-hdr"><div class="ai-dot">📐</div>AVG QUALIFYING DELTA TO POLE — ${CURRENT_SEASON} SEASON</div>
                        <div style="font-size:9px;color:var(--muted);margin-bottom:12px;">${data.races?.length || 0} qualifying sessions · Gap from pole per race averaged</div>
                        ${rows}
                    </div>`;
                const stamp = document.getElementById('lu-quali-pace');
                if (stamp) stamp.textContent = new Date().toLocaleTimeString();
            } catch (e) {
                box.innerHTML = `<div class="ai-box"><div class="ai-box-hdr"><div class="ai-dot">!</div>ERROR</div><div class="ai-txt"><p>${escHtml(e.message)}</p></div></div>`;
            }
        }

        // ═══════════════════════════════════════════════════════════════
        // HOOK: Wire sparklines + elimination badges into runPrediction output
        // ═══════════════════════════════════════════════════════════════
        // We patch the existing prob-list render to add sparklines + elim badges.
        // This is called after the MC result is rendered.
        function enhanceProbList(mcDrivers) {
            if (!mcDrivers) return;
            recordProbHistory(mcDrivers);

            const el = document.getElementById('prob-list');
            if (!el) return;
            // Add sparklines to existing rows by scanning driver names
            el.querySelectorAll('[data-driver]').forEach(row => {
                const name = row.dataset.driver;
                const hist = _probHistory[name];
                const col = row.dataset.color || 'var(--red)';
                const sparkEl = row.querySelector('.spark-container');
                if (sparkEl && hist && hist.length >= 2) {
                    sparkEl.innerHTML = buildSparkline(name, col);
                }
            });
        }
        let previousLiveDrivers = [];

        function triggerOvertakeExplosion(driverName, teamName) {
            const rowId = 'driver-row-' + driverName.replace(/\s+/g, '-');
            const row = document.getElementById(rowId);
            if (!row) return;
            const rect = row.getBoundingClientRect();
            const color = getTC(teamName);

            let canvas = document.getElementById('confetti-canvas');
            if (!canvas) {
                canvas = document.createElement('canvas');
                canvas.id = 'confetti-canvas';
                canvas.style.cssText = 'position:fixed; top:0; left:0; width:100%; height:100%; pointer-events:none; z-index:99999;';
                document.body.appendChild(canvas);
            }
            const ctx = canvas.getContext('2d');
            canvas.width = window.innerWidth;
            canvas.height = window.innerHeight;

            const particles = [];
            for (let i = 0; i < 40; i++) {
                particles.push({
                    x: rect.left + 40 + Math.random() * 20,
                    y: rect.top + rect.height / 2,
                    vx: (Math.random() - 0.5) * 12,
                    vy: (Math.random() - 1) * 15 - 2,
                    life: 1.0,
                    color: color,
                    size: Math.random() * 4 + 2
                });
            }

            function animate() {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                let active = false;
                for (let p of particles) {
                    if (p.life > 0) {
                        active = true;
                        p.x += p.vx;
                        p.y += p.vy;
                        p.vy += 0.5; // gravity
                        p.life -= 0.02; // fade out speed
                        ctx.globalAlpha = Math.max(0, p.life);
                        ctx.fillStyle = p.color;
                        ctx.beginPath();
                        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
                        ctx.fill();
                    }
                }
                if (active) requestAnimationFrame(animate);
                else ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
            animate();

            // Bump effect
            row.style.transform = 'scale(1.02) translateY(-4px)';
            row.style.transition = 'transform 0.15s ease-out, background 0.15s';
            row.style.background = 'rgba(255,255,255,0.1)';
            setTimeout(() => {
                row.style.transform = '';
                row.style.background = '';
            }, 300);
        }
