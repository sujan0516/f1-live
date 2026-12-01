// core.js — Shared helpers: API calls, escaping, panel stamps, loading screen.
// Classic script sharing global scope; load order is set in the template.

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

// Optional admin token for protected actions on a public deploy. Set it once
// in the browser console:  localStorage.setItem('f1-admin-token', '<token>')
function adminHeaders() {
    try {
        const t = localStorage.getItem('f1-admin-token');
        return t ? { 'X-Admin-Token': t } : {};
    } catch (e) { return {}; }
}

async function apiPost(path, payload) {
    const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...adminHeaders() },
        body: JSON.stringify(payload || {})
    });
    if (!res.ok) {
        const text = await res.text();
        try {
            const j = JSON.parse(text);
            if (j && j.error) throw new Error(j.error);
        } catch (parseErr) {
            if (!(parseErr instanceof SyntaxError)) throw parseErr;
        }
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
            // From the live calendar, so new or moved venues match without code changes.
            ...[race.city, race.country, race.circuitName].map(normaliseRaceText),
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



// ── Data-source status: one summary pill, details in a menu ───────────────
function toggleStatusMenu(ev) {
    if (ev) ev.stopPropagation();
    const menu = document.getElementById('status-menu');
    const btn = document.getElementById('status-summary');
    if (!menu) return;
    // The header clips its children (overflow + backdrop-filter), so the menu
    // lives on <body> and is positioned under the button.
    if (menu.parentNode !== document.body) document.body.appendChild(menu);
    if (menu.hidden && btn) {
        const r = btn.getBoundingClientRect();
        menu.style.top = `${r.bottom + 8}px`;
        menu.style.left = `${r.left}px`;
    }
    menu.hidden = !menu.hidden;
    if (btn) btn.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true');
}
document.addEventListener('click', (e) => {
    const menu = document.getElementById('status-menu');
    if (menu && !menu.hidden && !e.target.closest('.status-menu-wrap') && !e.target.closest('#status-menu')) toggleStatusMenu();
});

function updateStatusSummary() {
    const dots = [...document.querySelectorAll('#status-menu .api-dot')].filter(d => !d.dataset.optional);
    const state = d => (d.classList.contains('ok') ? 'ok' : (d.classList.contains('err') || d.classList.contains('error')) ? 'err' : 'loading');
    const states = dots.map(state);
    const down = states.filter(s => s === 'err').length;
    const loading = states.filter(s => s === 'loading').length;
    const dot = document.getElementById('status-summary-dot');
    const text = document.getElementById('status-summary-text');
    if (!dot || !text) return;
    if (down) {
        dot.className = 'status-summary-dot err';
        text.textContent = `${down} data source${down > 1 ? 's' : ''} down`;
    } else if (loading === states.length) {
        dot.className = 'status-summary-dot loading';
        text.textContent = 'Checking data…';
    } else {
        dot.className = 'status-summary-dot ok';
        text.textContent = 'Data OK';
    }
}
(function watchStatusDots() {
    const menu = document.getElementById('status-menu');
    if (!menu || !window.MutationObserver) return;
    new MutationObserver(updateStatusSummary).observe(menu, { attributes: true, subtree: true, attributeFilter: ['class'] });
    updateStatusSummary();
})();
