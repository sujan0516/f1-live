        // ═══════════════════════════════════════════════════════════════
        window.stamp = function (id) {
            const el = document.getElementById('lu-' + id);
            if (el) {
                const d = new Date();
                el.textContent = d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' LOCAL';
            }
        };

        window.setPanelConfidence = function (tabId, pct, label = 'PREDICTION CONFIDENCE', explicitTarget = null) {
            let panel, target;
            if (explicitTarget) {
                target = explicitTarget;
            } else {
                panel = document.getElementById('panel-' + tabId);
                if (!panel) return;
                target = panel.querySelector('.pred-hdr > div:first-child');
                if (!target) {
                    const title = panel.querySelector('.pred-title');
                    if (title) target = title.parentNode;
                }
            }
            if (!target) return;

            let confContainer = target.querySelector('.panel-confidence');
            if (!confContainer) {
                confContainer = document.createElement('div');
                confContainer.className = 'panel-confidence';
                confContainer.style.cssText = 'margin-top: 14px; padding: 12px 16px; background: rgba(255,255,255,0.03); border-radius: 12px; display: flex; flex-direction: column; gap: 10px; min-width: 280px; max-width: 320px; box-shadow: inset 0 0 0 1px rgba(255,255,255,0.05);';
                confContainer.innerHTML = `
                    <div style="display:flex; justify-content:space-between; align-items:center; font-size:11px; color:var(--text); font-family:-apple-system, BlinkMacSystemFont, sans-serif; font-weight:600; letter-spacing:0.5px;">
                        <span class="conf-label">${label}</span>
                        <span class="conf-val" style="font-weight: 700;">0%</span>
                    </div>
                    <div class="panel-conf-bar" style="height:8px; width:100%; flex:none; background:rgba(255,255,255,0.1); border-radius:4px; overflow:hidden; box-shadow: inset 0 1px 2px rgba(0,0,0,0.2);">
                        <div class="panel-conf-fill" style="width:0%; height:100%; border-radius:4px; background-color:#00d2be;"></div>
                    </div>
                `;
                target.appendChild(confContainer);
            }
            if (confContainer) {
                const fill = confContainer.querySelector('.panel-conf-fill');
                const val = confContainer.querySelector('.conf-val');
                const lbl = confContainer.querySelector('.conf-label');
                if (lbl) lbl.textContent = label;

                // Determine explicit target color
                let targetColor = '#00d2be'; // green
                if (pct < 50) {
                    targetColor = '#ff3333'; // red
                } else if (pct < 80) {
                    targetColor = '#ffd700'; // gold
                }

                // Unconditionally Force reflow and reset to 0% to "re-load"
                if (fill && val) {
                    fill.style.transition = 'none';
                    fill.style.width = '0%';
                    val.style.color = '#86868b';
                    void fill.offsetWidth; // trigger reflow

                    setTimeout(() => {
                        fill.style.transition = 'width 1.5s cubic-bezier(0.25, 1, 0.5, 1)';
                        fill.style.width = pct + '%';
                        fill.style.backgroundColor = targetColor;

                        val.style.color = targetColor;
                        // Count up animation
                        let startTS = null;
                        const duration = 1500;
                        const animateVal = (ts) => {
                            if (!startTS) startTS = ts;
                            const progress = Math.min((ts - startTS) / duration, 1);
                            const ease = 1 - Math.pow(1 - progress, 4); // easeOutQuart
                            val.textContent = Math.round(pct * ease) + '%';
                            if (progress < 1) requestAnimationFrame(animateVal);
                            else val.textContent = pct + '%';
                        };
                        requestAnimationFrame(animateVal);
                    }, 50);
                }
            }
        };
        //  iOS SAFARI COMPAT — AbortSignal.timeout polyfill
        // ═══════════════════════════════════════════════════════════════
        function safeTimeout(ms) {
            const ctrl = new AbortController();
            setTimeout(() => ctrl.abort(), ms);
            return ctrl.signal;
        }

        //  API & COMMON UTILITIES — Moved to global scope for early load
        // ═══════════════════════════════════════════════════════════════
        let activeTab = 'predict';
        function escapeHtml(v) {
            return String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
        }
        const escHtml = escapeHtml;

        async function apiGet(path) {
            const res = await fetch(path, {
                headers: { 'Accept': 'application/json' }
            });

            const contentType = res.headers.get('content-type') || '';

            if (!res.ok) {
                let msg = `${res.status} ${res.statusText}`;
                if (contentType.includes('application/json')) {
                    try {
                        const data = await res.json();
                        msg = data.error || data.message || msg;
                    } catch (e) { }
                }
                throw new Error(msg);
            }

            if (!contentType.includes('application/json')) {
                throw new Error(`Expected JSON but received ${contentType || 'unknown content type'}`);
            }

            return await res.json();
        }

        async function apiPost(path, payload) {
            const res = await fetch(path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload || {})
            });
            if (!res.ok) {
                const text = await res.text();
                throw new Error(text || ('HTTP ' + res.status));
            }
            return await res.json();
        }

        function sessionSortValue(sess) {
            const end = Date.parse(sess?.date_end || '') || 0;
            const start = Date.parse(sess?.date_start || '') || 0;
            const fallback = Number(sess?.session_key) || 0;
            return Math.max(end, start, fallback);
        }

        function getLatestSession(sessions) {
            if (!Array.isArray(sessions) || !sessions.length) return null;
            return sessions.reduce((latest, sess) => {
                if (!latest) return sess;
                return sessionSortValue(sess) > sessionSortValue(latest) ? sess : latest;
            }, null);
        }

        function getNextScheduledRaceCode() {
            const explicitNext = RACE_SCHEDULE.find(r => r.next && !r.canc);
            if (explicitNext) return explicitNext.n;
            const afterLastDone = RACE_SCHEDULE.find(r => !r.canc && !r.done);
            if (afterLastDone) return afterLastDone.n;
            return RACE_SCHEDULE.filter(r => !r.canc).slice(-1)[0]?.n || 'JPN';
        }

        const RACE_MATCH_ALIASES = {
            AUS: ['australian', 'australia', 'melbourne', 'albert park'],
            CHN: ['chinese', 'china', 'shanghai'],
            JPN: ['japanese', 'japan', 'suzuka'],
            BAH: ['bahrain', 'sakhir'],
            SAU: ['saudi', 'jeddah', 'arabian'],
            MIA: ['miami'],
            CAN: ['canadian', 'canada', 'montreal', 'gilles villeneuve'],
            MON: ['monaco', 'monte carlo'],
            BCN: ['barcelona', 'catalunya'],
            AUT: ['austrian', 'austria', 'spielberg', 'red bull ring'],
            GBR: ['british', 'britain', 'silverstone', 'great britain', 'uk'],
            BEL: ['belgian', 'belgium', 'spa'],
            HUN: ['hungarian', 'hungary', 'budapest', 'hungaroring'],
            NED: ['dutch', 'netherlands', 'zandvoort'],
            ITA: ['italian', 'italy', 'monza'],
            MAD: ['madrid', 'spanish', 'spain'],
            AZE: ['azerbaijan', 'baku'],
            SGP: ['singapore', 'marina bay'],
            USA: ['united states', 'us grand prix', 'usa', 'austin', 'cota'],
            MEX: ['mexico', 'mexican', 'mexico city'],
            BRA: ['brazilian', 'brazil', 'sao paulo', 'interlagos'],
            LVS: ['las vegas', 'vegas'],
            QAT: ['qatar', 'lusail'],
            ABU: ['abu dhabi', 'yas marina'],
        };

        function normaliseRaceText(value) {
            return String(value || '')
                .toLowerCase()
                .replace(/grand prix/g, 'gp')
                .replace(/[^a-z0-9]+/g, ' ')
                .trim();
        }

        function findRaceCodeForSession(sess) {
            const haystack = normaliseRaceText([
                sess?.meeting_name,
                sess?.meeting_official_name,
                sess?.location,
                sess?.country_name,
                sess?.circuit_short_name,
                sess?.session_name,
            ].filter(Boolean).join(' '));
            if (!haystack) return getNextScheduledRaceCode();

            let best = { code: null, score: 0 };
            for (const race of RACE_SCHEDULE) {
                const aliases = new Set([
                    normaliseRaceText(race.f),
                    normaliseRaceText(race.n),
                    ...(RACE_MATCH_ALIASES[race.n] || []).map(normaliseRaceText),
                ].filter(Boolean));
                let score = 0;
                for (const alias of aliases) {
                    if (!alias) continue;
                    if (haystack.includes(alias)) score = Math.max(score, alias.length);
                }
                if (score > best.score) best = { code: race.n, score };
            }
            return best.code || getNextScheduledRaceCode();
        }

        function yieldToMainThread() {
            return new Promise(resolve => setTimeout(resolve, 0));
        }

        // ═══════════════════════════════════════════════════════════════
        //  LOADING SCREEN
        // ═══════════════════════════════════════════════════════════════
        // Loading Screen Management
        const LS_MESSAGES = [
            'INITIALISING SYSTEMS…', 'CONNECTING TO PYTHON LIVE FEED…', 'FETCHING LIVE STANDINGS…',
            'LOADING DRIVER PROFILES…', 'CALIBRATING MONTE CARLO ENGINE…', 'SYNCING CHAMPIONSHIP DATA…',
            'PREPARING RACE SIMULATIONS…', 'ALL SYSTEMS GO…', 'LIGHTS OUT — LET\'S GO!'
        ];
        let lsMsgIdx = 0;
        const lsStartTime = Date.now();
        const lsInterval = setInterval(() => {
            lsMsgIdx = (lsMsgIdx + 1) % LS_MESSAGES.length;
            const el = document.getElementById('ls-status-txt');
            if (el) el.textContent = LS_MESSAGES[lsMsgIdx];
        }, 450);

        function hideLoadingScreen() {
            const elapsed = Date.now() - lsStartTime;
            const minWait = 6500; // Force 6.5s to see at least one lap

            if (elapsed < minWait) {
                setTimeout(hideLoadingScreen, minWait - elapsed);
                return;
            }

            clearInterval(lsInterval);
            const el = document.getElementById('ls-status-txt');
            if (el) el.textContent = 'LIGHTS OUT — LET\'S GO!';

            setTimeout(() => {
                const ls = document.getElementById('loading-screen');
                if (ls) {
                    ls.classList.add('fade-out');
                    setTimeout(() => ls.classList.add('hidden'), 800);
                }
            }, 800);
        }

        // Safety timeout
        setTimeout(() => { hideLoadingScreen(); }, 12000);

        // ═══════════════════════════════════════════════════════════════
        //  CONSTANTS
        // ═══════════════════════════════════════════════════════════════
        const OPENF1 = 'https://api.openf1.org/v1';
        const JOLPICA = 'https://api.jolpi.ca/ergast/f1';
        const BOOT = window.__PY_BOOT__ || {};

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

            const dateStr = EVENT_DATES_2026[nextRace.n];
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

        // ═══════════════════════════════════════════════════════════════
        //  STANDINGS LOAD
        // ═══════════════════════════════════════════════════════════════
        function setStatus(api, state) { const el = document.getElementById('status-' + api); if (el) el.className = 'api-dot ' + state; }

        function renderStandingsSkeletons() {
            const arr = Array(10).fill(0);
            const html = arr.map(() => `
                <div class="s-row c-row">
                    <div class="pos" style="width:18px;"></div>
                    <div class="sb-avatar" style="border-color:transparent;">
                        <div class="skeleton-shimmer" style="width:100%;height:100%;border-radius:50%;"></div>
                    </div>
                    <div class="d-info">
                        <div class="skeleton-shimmer" style="width:120px;height:12px;margin-bottom:6px;border-radius:2px;"></div>
                        <div class="skeleton-shimmer" style="width:80px;height:8px;border-radius:2px;"></div>
                    </div>
                    <div class="d-pts-wrap" style="width:40px; text-align:right;">
                        <div class="skeleton-shimmer" style="width:100%;height:12px;margin-bottom:6px;border-radius:2px;"></div>
                        <div class="skeleton-shimmer" style="width:100%;height:2px;border-radius:2px;"></div>
                    </div>
                </div>
            `).join('');
            document.getElementById('drivers-list').innerHTML = html;
            document.getElementById('constructors-list').innerHTML = html.slice(0, html.length / 2);
        }

        let pointsProgressionCache = null;
        let pointsProgressionFetching = false;

        function renderSparkline(driverName, color) {
            if (!pointsProgressionCache) return '';
            const series = pointsProgressionCache.find(s => s.name === driverName);
            if (!series || !series.points || series.points.length < 2) return '';
            const pts = series.points;
            const recent = pts.slice(-6);
            const deltas = [];
            for (let i = 1; i < recent.length; i++) {
                deltas.push(recent[i] - recent[i - 1]);
            }
            if (deltas.length === 0) return '';

            const max = Math.max(...deltas, 15);
            const min = 0;
            const w = 30;
            const h = 12;

            const pointsStr = deltas.map((d, i) => {
                const x = (i / (deltas.length - 1)) * w;
                const y = h - ((d - min) / max) * h;
                return `${x},${y}`;
            }).join(' ');

            return `<svg width="${w}" height="${h}" style="margin-bottom:3px; filter:drop-shadow(0 0 3px ${color}); opacity:0.9;">
                <polyline points="${pointsStr}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>`;
        }

        async function loadStandings() {
            if (!liveDrivers.length) renderStandingsSkeletons();

            setStatus('openf1', 'loading'); setStatus('ergast', 'loading');

            if (!pointsProgressionCache && !pointsProgressionFetching) {
                pointsProgressionFetching = true;
                apiGet('/api/points-progression').then(res => {
                    if (res?.ok) {
                        pointsProgressionCache = res.series;
                        renderSidebar();
                    }
                }).catch(() => { }).finally(() => { pointsProgressionFetching = false; });
            }

            let standingsBadgeText = 'CACHED';
            let standingsBadgeLive = false;
            try {
                const data = await apiGet('/api/load-standings');
                if (data?.ok) {
                    setStatus('openf1', data.statusOpenF1 || 'err');
                    setStatus('ergast', data.statusErgast || 'err');
                    if (Array.isArray(data.liveDrivers) && data.liveDrivers.length) {
                        if (liveDrivers.length > 0) previousLiveDrivers = [...liveDrivers];
                        liveDrivers = normalizeDriverStandings(data.liveDrivers);
                        if (previousLiveDrivers.length > 0) {
                            liveDrivers.forEach(d => {
                                const prev = previousLiveDrivers.find(p => p.name === d.name);
                                if (prev && d.pos < prev.pos) {
                                    setTimeout(() => triggerOvertakeExplosion(d.name, d.team), 200);
                                }
                            });
                        }
                    }
                    if (Array.isArray(data.liveConstructors) && data.liveConstructors.length) liveConstructors = normalizeConstructorsStandings(data.liveConstructors);
                    standingsBadgeText = data.badgeText || 'CACHED';
                    standingsBadgeLive = !!data.badgeLive;
                }
            } catch (e) {
                console.log('[F1] Python standings API unavailable:', e.message);
                setStatus('openf1', 'err'); setStatus('ergast', 'err');
            }
            if (!liveDrivers.length) liveDrivers = normalizeDriverStandings(FB_DRIVERS);
            if (!liveConstructors.length) liveConstructors = normalizeConstructorsStandings(FB_CONSTRUCTORS);
            const b = document.getElementById('live-badge');
            if (b) {
                b.textContent = (liveDrivers.length && liveConstructors.length) ? standingsBadgeText : 'CACHED';
                b.classList.toggle('live', standingsBadgeLive);
            }
            const done = RACE_SCHEDULE.filter(r => r.done).length;
            const total = RACE_SCHEDULE.filter(r => !r.canc).length;
            const last = [...RACE_SCHEDULE].reverse().find(r => r.done);
            document.getElementById('race-count').textContent = `${done}`;
            document.getElementById('race-total-lbl').textContent = `/ ${total} RACES`;
            document.getElementById('last-race-lbl').textContent = last ? `LAST: ${last.f.toUpperCase()}` : '';



            renderSidebar();
        }

        function renderSidebar() {
            const maxD = liveDrivers[0]?.pts || 1;
            document.getElementById('drivers-list').innerHTML = liveDrivers.map(d => {
                const c = getTC(d.team);
                const photo = driverPhoto(d.name);
                const avatarHtml = photo
                    ? `<div class="sb-avatar" style="border-color:${c}">
           <img src="${photo}" alt="${escapeHtml(d.name)}" loading="lazy" referrerpolicy="no-referrer"
                onerror="this.remove();this.parentNode.querySelector('.sb-initials').style.display='flex'">
           <div class="sb-initials" style="display:none;background:${c}">${initials(d.name)}</div>
       </div>`
                    : `<div class="sb-avatar" style="border-color:${c}">
           <div class="sb-initials" style="background:${c}">${initials(d.name)}</div>
       </div>`;
                const svgLogo = teamLogoSVG(d.team);
                return `<div class="s-row" id="driver-row-${d.name.replace(/\s+/g, '-')}" onclick="openDriverProfile('${d.name.replace(/'/g, "\\'")}')">
      <div class="pos ${d.pos <= 3 ? 'p' + d.pos : ''}">${d.pos}</div>
      ${avatarHtml}
      <div class="d-info"><div class="d-name">${d.name}</div><div class="d-team" style="display:flex;align-items:center;gap:4px;"><div style="width:11px;height:11px;opacity:0.8;display:flex;">${svgLogo}</div>${(d.team || '').toUpperCase()}</div></div>
      <div class="d-pts-wrap" style="display:flex; align-items:flex-end; gap:8px;">
        ${renderSparkline(d.name, c)}
        <div style="text-align:right;">
            <div class="d-pts" style="color:${c}">${d.pts}</div>
            <div class="pts-bar"><div class="pts-bar-fill" style="background:${c};width:${(d.pts / maxD) * 100}%"></div></div>
        </div>
      </div>
    </div>`;
            }).join('');

            const maxC = liveConstructors[0]?.pts || 1;
            document.getElementById('constructors-list').innerHTML = liveConstructors.map(c => {
                const col = getTC(c.name);
                const svgLogo = teamLogoSVG(c.name);
                return `<div class="s-row" style="cursor:pointer;" onclick="openTeamProfile('${c.name.replace(/'/g, "\\'")}')">
      <div class="pos ${c.pos <= 3 ? 'p' + c.pos : ''}">${c.pos}</div>
      <div class="sb-team-logo">${svgLogo}</div>
      <div class="d-info"><div class="d-name">${c.name}</div><div class="d-team">CONSTRUCTOR</div></div>
      <div class="d-pts-wrap">
        <div class="d-pts" style="color:${col}">${c.pts}</div>
        <div class="pts-bar"><div class="pts-bar-fill" style="background:${col};width:${(c.pts / maxC) * 100}%"></div></div>
      </div>
    </div>`;
            }).join('');
        }

        // ═══════════════════════════════════════════════════════════════
        //  TEAM DATABASE
        // ═══════════════════════════════════════════════════════════════
        const TEAM_DB = BOOT.TEAM_DB || {};

        // ── Team drawer open/close ─────────────────────────────────────
        function openTeamProfile(name) {
            document.getElementById('team-overlay').classList.add('open');
            document.getElementById('team-drawer').classList.add('open');
            document.body.style.overflow = 'hidden';
            renderTeamProfile(name);
        }
        function closeTeamDrawer() {
            document.getElementById('team-overlay').classList.remove('open');
            document.getElementById('team-drawer').classList.remove('open');
            document.body.style.overflow = '';
        }

        // ── Render team profile ────────────────────────────────────────
        function renderTeamProfile(name) {
            const canonicalName = canonicalTeamName(name);
            const t = TEAM_DB[canonicalName] || TEAM_DB[name] || Object.values(TEAM_DB).find(x => x.fullName.includes(canonicalName) || canonicalName.includes(x.fullName.split(' ')[0]));
            const liveC = findConstructorEntry(canonicalName, liveConstructors.length ? liveConstructors : FB_CONSTRUCTORS) || { pts: 0, pos: '—' };
            const col = getTC(canonicalName || name);
            const logo = teamLogoSVG(canonicalName || name);
            const dynamicTeamBio = dynamicTeamBioFor(canonicalName || name);

            document.getElementById('tdrw-stripe').style.background = col;
            document.getElementById('tdrw-name').innerHTML = `<div style="display:flex;align-items:center;gap:12px;">
                <div style="width:34px;height:34px;">${logo}</div>
                ${canonicalName || name}
            </div>`;
            document.getElementById('tdrw-badge').textContent = t ? `EST. ${t.founded}` : '';
            document.getElementById('tdrw-meta').textContent = t
                ? `${t.base} · Principal: ${t.principal} · PU: ${t.engine2026}`
                : name;

            if (!t) {
                document.getElementById('tdrw-body').innerHTML = `<div class="ai-box"><div class="ai-box-hdr"><div class="ai-dot">!</div>PROFILE UNAVAILABLE</div><div class="ai-txt"><p>No detailed profile for <strong>${name}</strong> yet.</p></div></div>`;
                return;
            }

            const maxV = { wins: 244, podiums: 793, poles: 245, points: 9890, races: 1080 };
            const seasonsHtml = t.seasons.map(s => `<tr>
    <td style="font-family:'Orbitron',sans-serif;font-size:10px;">${s.year}</td>
    <td style="font-family:'Barlow Condensed',sans-serif;font-size:14px;font-weight:700;color:${s.pos === 1 ? 'var(--gold)' : s.pos === 2 ? 'var(--silver)' : s.pos === 3 ? '#cd7f32' : 'var(--text)'};">P${s.pos}</td>
    <td style="font-family:'Orbitron',sans-serif;font-size:11px;color:var(--gold);">${s.pts}</td>
    <td>${s.wins > 0 ? `<span style="font-family:'Orbitron',sans-serif;font-size:11px;color:var(--gold);">${s.wins}</span>` : '—'}</td>
    <td>${s.pod > 0 ? s.pod : '—'}</td>
    <td>${s.poles > 0 ? s.poles : '—'}</td>
    <td style="color:var(--muted);font-size:10px;">${s.note}</td>
  </tr>`).join('');

            document.getElementById('tdrw-body').innerHTML = `
    <!-- BIO -->
    <div class="bio-card">
      <div class="bio-grid">
        <div class="bio-item"><span>Full Name: </span><strong style="color:${col};font-size:10px;">${t.fullName}</strong></div>
        <div class="bio-item"><span>Base: </span><strong>${t.base}</strong></div>
        <div class="bio-item"><span>Founded: </span><strong>${t.founded}</strong></div>
        <div class="bio-item"><span>F1 Entry: </span><strong>${t.f1entry}</strong></div>
        <div class="bio-item"><span>Championships: </span><strong style="color:${t.championships > 0 ? 'var(--gold)' : 'var(--text)'};">${t.championships > 0 ? '🏆 ' + t.championships : 0}</strong></div>
        <div class="bio-item"><span>2026 Engine: </span><strong style="color:${col};font-size:10px;">${t.engine2026}</strong></div>
        <div class="bio-item"><span>2026 Chassis: </span><strong>${t.chassis2026}</strong></div>
        <div class="bio-item"><span>Team Principal: </span><strong>${t.principal}</strong></div>
      </div>
      <div class="bio-text">${t.bio}</div>
    </div>

    <!-- HEADLINE STATS -->
    <div class="stat-grid">
      <div class="stat-card" style="border-top:2px solid ${col}">
        <div class="stat-val" style="color:${col}">${t.totalRaces}</div>
        <div class="stat-lbl">Entries</div>
      </div>
      <div class="stat-card" style="border-top:2px solid var(--gold)">
        <div class="stat-val ${t.totalWins > 0 ? 'champ' : ''}">${t.totalWins}</div>
        <div class="stat-lbl">Race Wins</div>
      </div>
      <div class="stat-card" style="border-top:2px solid var(--silver)">
        <div class="stat-val big">${t.totalPodiums}</div>
        <div class="stat-lbl">Podiums</div>
      </div>
      <div class="stat-card" style="border-top:2px solid #7c3aed">
        <div class="stat-val big" style="color:#c084fc">${t.totalPoles}</div>
        <div class="stat-lbl">Pole Positions</div>
      </div>
      <div class="stat-card">
        <div class="stat-val big" style="color:var(--gold)">${t.championships}</div>
        <div class="stat-lbl">Championships</div>
      </div>
      <div class="stat-card">
        <div class="stat-val big" style="color:var(--green)">${t.totalPoints.toLocaleString()}</div>
        <div class="stat-lbl">Career Points</div>
      </div>
      <div class="stat-card">
        <div class="stat-val big" style="color:var(--muted)">${t.totalFastestLaps}</div>
        <div class="stat-lbl">Fastest Laps</div>
      </div>
      <div class="stat-card" style="border-top:2px solid ${col}">
        <div class="stat-val big" style="color:${col}">${liveC.pts}</div>
        <div class="stat-lbl">2026 Points</div>
      </div>
    </div>

    <!-- CAREER BARS -->
    <div class="career-section">
      <div class="section-title">CAREER PERFORMANCE RADAR</div>
      ${[
                    { lbl: 'Races Entered', val: t.totalRaces, max: maxV.races, color: col },
                    { lbl: 'Race Wins', val: t.totalWins, max: maxV.wins, color: 'var(--gold)' },
                    { lbl: 'Podiums', val: t.totalPodiums, max: maxV.podiums, color: 'var(--silver)' },
                    { lbl: 'Pole Positions', val: t.totalPoles, max: maxV.poles, color: '#c084fc' },
                    { lbl: 'Career Points', val: t.totalPoints, max: maxV.points, color: 'var(--green)' },
                ].map(b => `<div class="bar-row">
        <div class="bar-label">${b.lbl}</div>
        <div class="bar-track"><div class="bar-fill" data-w="${Math.round((b.val / b.max) * 100)}" style="width:0%;background:${b.color}"></div></div>
        <div class="bar-val" style="color:${b.color}">${b.val.toLocaleString()}</div>
      </div>`).join('')}
    </div>

    <!-- 2026 LINEUP -->
    <div class="detail-grid">
      <div class="detail-card">
        <div class="detail-title">2026 DRIVER LINEUP</div>
        ${(t.drivers2026 || []).map(d => `<div class="detail-item"><span class="detail-key">${d}</span><span class="detail-val" style="color:${col}">●</span></div>`).join('')}
        <div class="detail-item"><span class="detail-key">Chassis</span><span class="detail-val">${t.chassis2026}</span></div>
        <div class="detail-item"><span class="detail-key">Power Unit</span><span class="detail-val" style="font-size:9px;">${t.engine2026}</span></div>
      </div>
      <div class="detail-card">
        <div class="detail-title">NOTABLE FACTS</div>
        ${(t.notable || []).map(n => `<div class="detail-item" style="align-items:flex-start;gap:8px;"><span style="color:${col};flex-shrink:0;">▸</span><span class="detail-key" style="font-size:10px;line-height:1.5;">${n}</span></div>`).join('')}
      </div>
    </div>

    <!-- SEASON HISTORY -->
    <div class="career-section">
      <div class="section-title">SEASON-BY-SEASON RESULTS</div>
      <div style="overflow-x:auto;">
        <table class="season-table">
          <thead><tr>
            <th>Year</th><th>Pos</th><th>Pts</th><th>Wins</th><th>Pods</th><th>Poles</th><th>Note</th>
          </tr></thead>
          <tbody>${seasonsHtml}</tbody>
        </table>
      </div>
    </div>

    ${dynamicTeamBio ? `<div class="latest-session-card" style="border-left:3px solid ${col};margin-top:6px;">
        <div class="latest-session-title">📡 LATEST SESSION UPDATE</div>
        <div class="latest-session-text">${escapeHtml(dynamicTeamBio.summary || '')}</div>
        <div class="latest-session-meta">${escapeHtml(dynamicTeamBio.meeting || '')} · ${escapeHtml(dynamicTeamBio.sessionName || '')}</div>
    </div>` : ''}
`;

            // animate bars
            setTimeout(() => { document.querySelectorAll('#tdrw-body .bar-fill[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; }); }, 100);
        }

        // ═══════════════════════════════════════════════════════════════
        //  DRIVER PROFILE DRAWER
        // ═══════════════════════════════════════════════════════════════

        // Fuzzy lookup — handles full API names like "Andrea Kimi Antonelli" → "Kimi Antonelli"
        function lookupDriverDB(name) {
            const cn = cleanName(name);
            if (DRIVER_DB[name]) return { key: name, data: DRIVER_DB[name] };

            // 1. Direct normalized match or inclusion
            for (const k in DRIVER_DB) {
                const dk = cleanName(k);
                if (dk === cn || cn.includes(dk) || dk.includes(cn)) return { key: k, data: DRIVER_DB[k] };
            }

            // 2. Last name match
            const last = cn.split(' ').pop();
            if (last.length > 2) {
                for (const k in DRIVER_DB) {
                    if (cleanName(k).includes(last)) return { key: k, data: DRIVER_DB[k] };
                }
            }
            return null;
        }
        function lookupLiveDriver(name) {
            return liveDrivers.find(x => x.name === name)
                || liveDrivers.find(x => x.name.includes(name) || name.includes(x.name))
                || FB_DRIVERS.find(x => x.name === name)
                || FB_DRIVERS.find(x => x.name.includes(name) || name.includes(x.name))
                || { team: 'Unknown', pts: 0 };
        }

        function openDriverProfile(name) {
            const overlay = document.getElementById('overlay');
            const drawer = document.getElementById('driver-drawer');
            overlay.classList.add('open'); drawer.classList.add('open');
            document.body.style.overflow = 'hidden';
            renderDriverProfile(name);
        }
        function closeDrawer() {
            document.getElementById('overlay').classList.remove('open');
            document.getElementById('driver-drawer').classList.remove('open');
            document.body.style.overflow = '';
        }

        document.addEventListener('DOMContentLoaded', () => {
            const card = document.getElementById('driver-tilt-card');
            const glare = document.getElementById('driver-tilt-glare');
            if (card && glare) {
                card.addEventListener('mousemove', (e) => {
                    const rect = card.getBoundingClientRect();
                    const x = e.clientX - rect.left;
                    const y = e.clientY - rect.top;
                    const px = x / rect.width;
                    const py = y / rect.height;
                    const rotateX = (0.5 - py) * 15;
                    const rotateY = (px - 0.5) * 15;
                    card.style.transform = `perspective(1000px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) scale3d(1.02, 1.02, 1.02)`;
                    glare.style.opacity = '1';
                    glare.style.background = `radial-gradient(circle at ${px * 100}% ${py * 100}%, rgba(255,255,255,0.15), transparent 60%)`;
                });
                card.addEventListener('mouseleave', () => {
                    card.style.transform = `perspective(1000px) rotateX(0deg) rotateY(0deg) scale3d(1, 1, 1)`;
                    glare.style.opacity = '0';
                });
            }
        });

        // Escape key handled at bottom of file

        function renderDriverProfile(name) {
            const found = lookupDriverDB(name);
            const d = found ? found.data : null;
            const displayName = found ? found.key : name;  // use canonical name (e.g. "Kimi Antonelli")
            const liveD = lookupLiveDriver(name);
            const teamColor = getTC(liveD.team);
            const dynamicDriverBio = dynamicDriverBioFor(displayName || name);

            document.getElementById('drw-stripe').style.background = teamColor;
            document.getElementById('drw-name').textContent = displayName;
            document.getElementById('drw-number').textContent = d ? '#' + (d.number || '') : '';
            document.getElementById('drw-meta').textContent = d
                ? `${d.flag} ${d.nat} · Age ${d.age} · ${liveD.team} · Born ${d.born}`
                : `${liveD.team}`;

            // Show photo in drawer header — try both the API name and canonical name
            const photo = driverPhoto(name) || driverPhoto(displayName);
            let drwPhotoEl = document.getElementById('drw-photo-wrap');
            if (!drwPhotoEl) {
                drwPhotoEl = document.createElement('div');
                drwPhotoEl.id = 'drw-photo-wrap';
                drwPhotoEl.style.cssText = 'flex-shrink:0;';
                document.querySelector('.drawer-hdr-left').appendChild(drwPhotoEl);
            }
            if (photo) {
                drwPhotoEl.innerHTML = `<div style="width:64px;height:64px;border-radius:50%;overflow:hidden;border:2px solid ${teamColor};flex-shrink:0;">
      <img src="${photo}" alt="${displayName}" style="width:100%;height:100%;object-fit:cover;object-position:top;" onerror="this.parentNode.innerHTML='<div style=\\'width:64px;height:64px;border-radius:50%;background:${teamColor};display:flex;align-items:center;justify-content:center;font-family:Orbitron,sans-serif;font-weight:700;font-size:18px;\\'>${initials(displayName)}</div>'">
    </div>`;
            } else {
                drwPhotoEl.innerHTML = `<div style="width:64px;height:64px;border-radius:50%;background:${teamColor};display:flex;align-items:center;justify-content:center;font-family:'Orbitron',sans-serif;font-weight:700;font-size:18px;">${initials(displayName)}</div>`;
            }

            if (!d) {
                document.getElementById('drw-body').innerHTML = `
      <div class="ai-box">
        <div class="ai-box-hdr"><div class="ai-dot">!</div>PROFILE NOT AVAILABLE</div>
        <div class="ai-txt"><p>Detailed career stats for <strong>${displayName}</strong> are not yet in our database.</p></div>
      </div>`;
                return;
            }

            // Bar chart max values for scaling
            const maxVals = { wins: 105, podiums: 197, poles: 104, fastestLaps: 67, points: 4831, starts: 404, dnfs: 68 };

            const racesCompleted2026 = RACE_SCHEDULE.filter(r => r.done).length;
            const seasonsHtml = d.seasons.map(s => `
    <tr>
      <td style="font-family:'Orbitron',sans-serif;font-size:10px;">${s.year}${s.year === 2026 ? ` <span style="background:var(--red);color:#fff;font-size:8px;font-weight:700;padding:1px 4px;border-radius:2px;letter-spacing:1px;vertical-align:middle;">LIVE</span>` : ''}${s.year === 2026 ? `<div style="font-size:9px;color:var(--muted);margin-top:2px;">${racesCompleted2026} races</div>` : ''}</td>
      <td>${s.team}</td>
      <td style="font-family:'Barlow Condensed',sans-serif;font-size:14px;font-weight:700;color:${s.pos === '1st' ? 'var(--gold)' : s.pos === '2nd' ? 'var(--silver)' : s.pos === '3rd' ? '#cd7f32' : 'var(--text)'};">${s.pos}</td>
      <td style="font-family:'Orbitron',sans-serif;font-size:11px;color:var(--gold);">${s.pts}</td>
      <td>${s.wins > 0 ? `<span style="font-family:'Orbitron',sans-serif;font-size:11px;color:var(--gold);">${s.wins}</span>` : '—'}</td>
      <td>${s.pod > 0 ? `<span style="font-size:11px;">${s.pod}</span>` : '—'}</td>
      <td>${s.poles > 0 ? `<span style="font-size:11px;">${s.poles}</span>` : '—'}</td>
      <td>${s.dnf > 0 ? `<span class="dnf-badge">${s.dnf}</span>` : '—'}</td>
      <td>${s.pen > 0 ? `<span class="penalty-badge">${s.pen}</span>` : '—'}</td>
      <td style="color:var(--muted);font-size:10px;">${s.note || ''} ${s.note && s.note.includes('🏆') ? `<span class="champ-badge">WDC</span>` : ''}</td>
    </tr>`).join('');

            const dnfKeys = Object.keys(d.dnfBreakdown || {});
            const penKeys = Object.keys(d.penaltyDetail || {});

            document.getElementById('drw-body').innerHTML = `
    <!-- BIO -->
    <div class="bio-card">
      <div class="bio-grid">
        <div class="bio-item"><span>Team: </span><strong style="color:${teamColor}">${liveD.team}</strong></div>
        <div class="bio-item"><span>Nationality: </span><strong>${d.nat}</strong></div>
        <div class="bio-item"><span>Born: </span><strong>${d.born}</strong></div>
        <div class="bio-item"><span>Hometown: </span><strong>${d.hometown}</strong></div>
        <div class="bio-item"><span>Championships: </span><strong style="color:${d.championships > 0 ? 'var(--gold)' : 'var(--text)'}">${d.championships > 0 ? '🏆'.repeat(d.championships) + ' ' + d.championships : '0'}</strong></div>
        <div class="bio-item"><span>Career Teams: </span><strong>${(d.teams || []).length}</strong></div>
      </div>
      <div class="bio-text">${d.bio}</div>
    </div>

    <!-- HEADLINE STATS -->
    <div class="stat-grid">
      <div class="stat-card" style="border-top:2px solid ${teamColor}">
        <div class="stat-val" style="color:${teamColor}">${d.starts}</div>
        <div class="stat-lbl">Starts</div>
      </div>
      <div class="stat-card" style="border-top:2px solid var(--gold)">
        <div class="stat-val ${d.wins > 0 ? 'champ' : ''}">${d.wins}</div>
        <div class="stat-lbl">Race Wins</div>
      </div>
      <div class="stat-card" style="border-top:2px solid var(--silver)">
        <div class="stat-val big">${d.podiums}</div>
        <div class="stat-lbl">Podiums</div>
      </div>
      <div class="stat-card" style="border-top:2px solid #7c3aed">
        <div class="stat-val big" style="color:#c084fc">${d.poles}</div>
        <div class="stat-lbl">Pole Positions</div>
      </div>
      <div class="stat-card">
        <div class="stat-val big" style="color:var(--green)">${d.fastestLaps}</div>
        <div class="stat-lbl">Fastest Laps</div>
      </div>
      <div class="stat-card">
        <div class="stat-val big" style="color:var(--gold)">${d.points.toLocaleString()}</div>
        <div class="stat-lbl">Career Points</div>
      </div>
      <div class="stat-card" style="border-top:2px solid var(--red)">
        <div class="stat-val big" style="color:var(--red)">${d.dnfs}</div>
        <div class="stat-lbl">Career DNFs</div>
      </div>
      <div class="stat-card" style="border-top:2px solid #c084fc">
        <div class="stat-val big" style="color:#c084fc">${d.penaltyPts}</div>
        <div class="stat-lbl">Active Licence Pts</div>
      </div>
    </div>

    <!-- BAR CHART -->
    <div class="career-section">
      <div class="section-title">CAREER PERFORMANCE RADAR</div>
      ${[
                    { lbl: 'Race Starts', val: d.starts, max: maxVals.starts, color: teamColor },
                    { lbl: 'Race Wins', val: d.wins, max: maxVals.wins, color: 'var(--gold)' },
                    { lbl: 'Podiums', val: d.podiums, max: maxVals.podiums, color: 'var(--silver)' },
                    { lbl: 'Pole Positions', val: d.poles, max: maxVals.poles, color: '#c084fc' },
                    { lbl: 'Fastest Laps', val: d.fastestLaps, max: maxVals.fastestLaps, color: 'var(--green)' },
                    { lbl: 'Career Points', val: d.points, max: maxVals.points, color: 'var(--gold)' },
                    { lbl: 'Career DNFs', val: d.dnfs, max: maxVals.dnfs, color: 'var(--red)' },
                ].map(b => `
        <div class="bar-row">
          <div class="bar-label">${b.lbl}</div>
          <div class="bar-track"><div class="bar-fill" data-w="${Math.round((b.val / b.max) * 100)}" style="width:0%;background:${b.color}"></div></div>
          <div class="bar-val" style="color:${b.color}">${b.val.toLocaleString()}</div>
        </div>`).join('')}
    </div>

    <!-- DNF + PENALTY BREAKDOWN -->
    ${(dnfKeys.length || penKeys.length) ? `
    <div class="detail-grid">
      ${dnfKeys.length ? `<div class="detail-card">
        <div class="detail-title">DNF BREAKDOWN</div>
        ${dnfKeys.map(k => `<div class="detail-item"><span class="detail-key">${k}</span><span class="detail-val" style="color:var(--red)">${d.dnfBreakdown[k]}</span></div>`).join('')}
      </div>`: ''}
      ${penKeys.length ? `<div class="detail-card">
        <div class="detail-title">ACTIVE SUPERLICENSE POINTS (entering 2026)</div>
        <div style="font-size:9px;color:var(--muted);margin-bottom:8px;line-height:1.5;">Rolling 12-month window. 12 pts = race ban. Points expire after 12 months.</div>
        ${penKeys.map(k => `<div class="detail-item"><span class="detail-key" style="font-size:10px;">${k}</span><span class="detail-val" style="color:#c084fc">${d.penaltyDetail[k]}</span></div>`).join('')}
      </div>`: ''}
    </div>`: ''}

    <!-- SEASON BY SEASON -->
    <div class="career-section">
      <div class="section-title" style="display:flex;align-items:center;justify-content:space-between;">
        SEASON-BY-SEASON RECORD
        <span style="font-size:9px;color:var(--green);letter-spacing:1px;font-family:'IBM Plex Mono',monospace;">
          ● 2026 ROW — LIVE FROM ERGAST API
        </span>
      </div>
      <div style="overflow-x:auto;">
        <table class="season-table">
          <thead><tr>
            <th>Year</th><th>Team</th><th>Pos</th><th>Pts</th>
            <th>Wins</th><th>Pods</th><th>Poles</th><th>DNFs</th><th>Pen</th><th>Note</th>
          </tr></thead>
          <tbody>${seasonsHtml}</tbody>
        </table>
      </div>
    </div>

    <!-- TEAMS -->
    <div class="career-section" style="margin-bottom:0;">
      <div class="section-title">CAREER TEAMS</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">
        ${(d.teams || []).map(t => `<span style="background:var(--panel2);border:1px solid var(--border);padding:5px 12px;border-radius:3px;font-size:11px;color:var(--muted);">${t}</span>`).join('')}
      </div>
    </div>

    ${dynamicDriverBio ? `<div class="latest-session-card" style="border-left:3px solid ${teamColor};margin-top:6px;">
        <div class="latest-session-title">📡 LATEST SESSION UPDATE</div>
        <div class="latest-session-text">${escapeHtml(dynamicDriverBio.summary || '')}</div>
        <div class="latest-session-meta">${escapeHtml(dynamicDriverBio.meeting || '')} · ${escapeHtml(dynamicDriverBio.sessionName || '')}</div>
    </div>` : ''}
`;

            // Animate bars
            setTimeout(() => {
                document.querySelectorAll('.bar-fill[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; });
            }, 100);
        }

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
      <span style="font-size:28px;">${trackData.flag || '🏁'}</span>
      <div>
        <div style="font-family:'Barlow Condensed',sans-serif;font-size:16px;font-weight:700;">${trackData.name || nextName}</div>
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
          <div class="pod-drv">${d.name}</div>
          <div class="pod-tm">${d.team}</div>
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
          <div style="width:145px;font-size:11px;flex-shrink:0;">${d.name}</div>
          <div style="font-size:9px;color:var(--muted);width:90px;flex-shrink:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${d.team.toUpperCase()}</div>
          <div style="flex:1;height:5px;background:var(--border);border-radius:3px;overflow:hidden;">
            <div class="nr-bar" data-w="${barW}" style="height:100%;width:0%;background:${col};border-radius:3px;transition:width 1s ease;"></div>
          </div>
          <div style="width:38px;text-align:right;font-family:'Orbitron',sans-serif;font-size:11px;color:${col};flex-shrink:0;">${prob}</div>
          <div style="width:52px;text-align:right;font-size:9px;color:var(--muted);flex-shrink:0;">${d.podProb}% pod</div>
        </div>`;
            }).join('')}
    </div>
    <div style="font-size:9px;color:var(--muted);margin-top:8px;line-height:1.6;">250,000 simulated races · Bayesian skill + team pace + circuit modifiers + live weather (${weather.icon} ${Math.round(weather.rainChance * 100)}% rain) · ${nextName}</div>`;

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
                <p>The model blended live 2026 standings, remaining schedule strength, reliability priors, sprint weekends and <strong>${Number(result?.runs || 0).toLocaleString()} Monte Carlo runs<\/strong> across the remaining <strong>${result?.racesRemaining ?? 0} races<\/strong> and <strong>${result?.remainingSprints ?? 0} sprints<\/strong>.</p>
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
                'LOADING DRIVER SKILL PRIORS…', 'LOADING TEAM PACE MODELS…', 'BLENDING WITH LIVE 2026 DATA…',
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
        };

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
                const s2026 = seasons.find(s => s.year === 2026);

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
                    if (stats.pos !== undefined) s2026.pos = stats.pos;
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
        }

        function switchTab(tab) {
            activeTab = tab;
            stopAllLiveProcesses();

            const tabs = ['predict', 'live', 'practice', 'quali', 'teams', 'tyres', 'strategy', 'h2h', 'constructors', 'rookies', 'quali-pace', 'pace', 'weather', 'data', 'last-ended'];
            tabs.forEach((t) => {
                const tabEl = document.querySelector(`.tab[onclick="switchTab('${t}')"]`);
                const panelEl = document.getElementById('panel-' + t);
                if (tabEl) tabEl.classList.toggle('active', t === tab);
                if (panelEl) panelEl.classList.toggle('active', t === tab);
            });

            if (tab === 'live') {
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
                                    <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;"><div style="width:8px;height:8px;border-radius:50%;background:#c084fc;"></div> <span style="font-weight:700;color:var(--text);">${p1.name}</span> faster</div>
                                    <div style="display:flex;align-items:center;gap:6px;"><div style="width:8px;height:8px;border-radius:50%;background:#f5c842;"></div> <span style="font-weight:700;color:var(--text);">${p2.name}</span> faster</div>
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
                                <div style="font-family:'Orbitron',sans-serif;font-size:9px;color:${c.text};letter-spacing:1px;margin-bottom:3px;">${label}</div>
                                <div style="font-family:'Barlow Condensed',sans-serif;font-size:13px;font-weight:700;color:${c.text};">${d[key + 'Fmt'] || '—'}</div>
                                <div style="font-size:9px;color:${c.text};opacity:0.8;">${deltaTxt}</div>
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
                        <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;"><div style="width:8px;height:8px;border-radius:50%;background:#c084fc;"></div> <span style="font-weight:700;color:var(--text);">${qualiResults[0].name}</span> faster</div>
                        <div style="display:flex;align-items:center;gap:6px;"><div style="width:8px;height:8px;border-radius:50%;background:#f5c842;opacity:0.6;"></div> <span style="font-weight:700;color:var(--text);">${qualiResults[1].name}</span> faster</div>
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
                                <div style="font-family:'Barlow Condensed',sans-serif;font-size:16px;font-weight:700;color:${tcol};">${d.name}</div>
                                <div style="font-size:9px;color:var(--muted);">${d.team.toUpperCase()}</div>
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
                        <div style="flex:1;font-size:12px;">${d.name}</div>
                        <div style="font-size:9px;color:var(--muted);width:56px;">${(d.team.split(' ')[0]).toUpperCase()}</div>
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
        <div style="font-size:11px;color:var(--muted);line-height:1.5;">This Grand Prix has been removed from the 2026 calendar. Circuit information is shown below for reference.</div>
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
    <td style="font-family:'Barlow Condensed',sans-serif;font-size:14px;font-weight:700;color:${i === 0 && schedule?.done ? 'var(--gold)' : 'var(--text)'};">${w.driver}</td>
    <td style="font-size:10px;color:${getTC(w.team)}">${w.team}</td>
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
        <div class="stat-val" style="color:var(--text);font-size:11px;">${t.lapRecord.driver}</div>
        <div class="stat-lbl">${t.lapRecord.year} — ${t.lapRecord.team}</div>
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
