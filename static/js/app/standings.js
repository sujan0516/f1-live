// standings.js — Standings loading, team database and driver profile drawer.
// Classic script sharing global scope; load order is set in the template.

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
    const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const want = fold(driverName);
    const last = want.split(' ').pop();
    // Exact name first, then accent/case-insensitive, then a unique surname match.
    let series = pointsProgressionCache.find(s => s.name === driverName)
        || pointsProgressionCache.find(s => fold(s.name) === want);
    if (!series) {
        const bySurname = pointsProgressionCache.filter(s => fold(s.name).split(' ').pop() === last);
        if (bySurname.length === 1) series = bySurname[0];
    }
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

// Drivers who raced this season but aren't in a race seat now (reserve who
// stood in, or a driver replaced mid-season).
function offGridTag(name) {
    const rec = typeof lookupDriverDB === 'function' ? lookupDriverDB(name) : null;
    if (!rec || !rec.data || rec.data.active !== false) return '';
    return `<span class="off-grid-tag" title="${escHtml(rec.data.seatStatus || 'Not on the current grid')}">NOT ON GRID</span>`;
}

function renderSidebar() {
    const maxD = liveDrivers[0]?.pts || 1;
    document.getElementById('drivers-list').innerHTML = liveDrivers.map(d => {
        const c = getTC(d.team);
        const photo = driverPhoto(d.name);
        const avatarHtml = photo
            ? `<div class="sb-avatar" style="border-color:${c}">
   <img src="${photo}" alt="${escapeHtml(d.name)}" loading="lazy" referrerpolicy="no-referrer"
        onerror="const p=this.parentNode;this.remove();const i=p&&p.querySelector('.sb-initials');if(i)i.style.display='flex'">
   <div class="sb-initials" style="display:none;background:${c}">${initials(d.name)}</div>
       </div>`
            : `<div class="sb-avatar" style="border-color:${c}">
   <div class="sb-initials" style="background:${c}">${initials(d.name)}</div>
       </div>`;
        const svgLogo = teamLogoSVG(d.team);
        return `<div class="s-row" id="driver-row-${escHtml(d.name.replace(/\s+/g, '-'))}" onclick="openDriverProfile('${escHtml(d.name.replace(/'/g, "\\'"))}')">
      <div class="pos ${d.pos <= 3 ? 'p' + d.pos : ''}">${d.pos}</div>
      ${avatarHtml}
      <div class="d-info"><div class="d-name">${escHtml(d.name)}</div><div class="d-team" style="display:flex;align-items:center;gap:4px;"><div style="width:11px;height:11px;opacity:0.8;display:flex;">${svgLogo}</div>${escHtml((d.team || '').toUpperCase())}${offGridTag(d.name)}</div></div>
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
        return `<div class="s-row" style="cursor:pointer;" onclick="openTeamProfile('${escHtml(c.name.replace(/'/g, "\\'"))}')">
      <div class="pos ${c.pos <= 3 ? 'p' + c.pos : ''}">${c.pos}</div>
      <div class="sb-team-logo">${svgLogo}</div>
      <div class="d-info"><div class="d-name">${escHtml(c.name)}</div><div class="d-team">CONSTRUCTOR</div></div>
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
    <td style="color:var(--muted);font-size:10px;">${escHtml(s.note)}</td>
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
<div class="detail-title">${CURRENT_SEASON} DRIVER LINEUP</div>
${(t.drivers2026 || []).map(d => `<div class="detail-item"><span class="detail-key">${escHtml(d)}</span><span class="detail-val" style="color:${col}">●</span></div>`).join('')}
${(t.otherDrivers || []).length ? `<div class="detail-item" style="opacity:.7"><span class="detail-key">Also raced this season</span><span class="detail-val">${t.otherDrivers.map(escHtml).join(', ')}</span></div>` : ''}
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

// Superlicence points: rolling 12 months (they don't reset between seasons).
// The server hides entries older than 12 months and recalculates the total.
function renderPenaltyCard(d, penKeys) {
    const fmt = (iso) => { try { return new Date(iso + 'T12:00:00Z').toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }); } catch (e) { return iso; } };
    if (!Array.isArray(d.penaltyActive)) {
        // Older server: show the hand-entered list as it is.
        if (!penKeys.length) return '';
        return `<div class="detail-card"><div class="detail-title">SUPERLICENCE POINTS</div>
${penKeys.map(k => `<div class="detail-item"><span class="detail-key" style="font-size:10px;">${escHtml(k)}</span><span class="detail-val" style="color:#c084fc">${escHtml(d.penaltyDetail[k])}</span></div>`).join('')}</div>`;
    }
    const active = d.penaltyActive;
    const total = d.penaltyPts || 0;
    const rows = active.length ? active.map(e => `<div class="detail-item">
<span class="detail-key" style="font-size:10px;">${escHtml(e.event)}${e.reason ? ' — ' + escHtml(e.reason) : ''}
<span style="display:block;color:var(--muted);font-size:9px;margin-top:2px;">${e.expires ? 'expires ' + escHtml(fmt(e.expires)) : 'date not confirmed'}</span></span>
<span class="detail-val" style="color:#c084fc">${escHtml(e.points)}</span></div>`).join('')
        : `<div style="font-size:11px;color:var(--text);padding:6px 0;">No active penalty points ✓</div>`;
    const expired = d.penaltyExpired ? `<div style="font-size:9px;color:var(--muted);margin-top:8px;">${d.penaltyExpired} older entr${d.penaltyExpired === 1 ? 'y has' : 'ies have'} expired.</div>` : '';
    const ban = total >= 12 ? '<span style="color:var(--red);">race ban threshold reached</span>' : `${12 - total} pts from a race ban`;
    return `<div class="detail-card">
<div class="detail-title">SUPERLICENCE POINTS · ${total} ACTIVE</div>
<div style="font-size:9px;color:var(--muted);margin-bottom:8px;line-height:1.5;">Rolling 12 months — each point drops off a year after it was given, across seasons. ${ban}. Entered by hand; checked ${escHtml(fmt(d.penaltyAsOf))}.</div>
${rows}${expired}
      </div>`;
}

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
        ? `${d.flag} ${d.nat} · Age ${d.age} · ${liveD.team} · Born ${d.born}${d.active === false ? ` · ${d.seatStatus || 'Not on the current grid'}` : ''}`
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
      <td style="font-family:'Orbitron',sans-serif;font-size:10px;">${s.year}${s.year === CURRENT_SEASON ? ` <span style="background:var(--red);color:#fff;font-size:8px;font-weight:700;padding:1px 4px;border-radius:2px;letter-spacing:1px;vertical-align:middle;">LIVE</span>` : ''}${s.year === CURRENT_SEASON ? `<div style="font-size:9px;color:var(--muted);margin-top:2px;">${racesCompleted2026} races</div>` : ''}</td>
      <td>${escHtml(s.team)}</td>
      <td style="font-family:'Barlow Condensed',sans-serif;font-size:14px;font-weight:700;color:${s.pos === '1st' ? 'var(--gold)' : s.pos === '2nd' ? 'var(--silver)' : s.pos === '3rd' ? '#cd7f32' : 'var(--text)'};">${s.pos}</td>
      <td style="font-family:'Orbitron',sans-serif;font-size:11px;color:var(--gold);">${s.pts}</td>
      <td>${s.wins > 0 ? `<span style="font-family:'Orbitron',sans-serif;font-size:11px;color:var(--gold);">${s.wins}</span>` : '—'}</td>
      <td>${s.pod > 0 ? `<span style="font-size:11px;">${s.pod}</span>` : '—'}</td>
      <td>${s.poles > 0 ? `<span style="font-size:11px;">${s.poles}</span>` : '—'}</td>
      <td>${s.dnf > 0 ? `<span class="dnf-badge">${s.dnf}</span>` : '—'}</td>
      <td>${s.pen > 0 ? `<span class="penalty-badge">${s.pen}</span>` : '—'}</td>
      <td style="color:var(--muted);font-size:10px;">${escHtml(s.note || '')} ${s.note && s.note.includes('🏆') ? `<span class="champ-badge">WDC</span>` : ''}</td>
    </tr>`).join('');

    const dnfKeys = Object.keys(d.dnfBreakdown || {});
    const penKeys = Object.keys(d.penaltyDetail || {});

    document.getElementById('drw-body').innerHTML = `
    <!-- BIO -->
    <div class="bio-card">
      <div class="bio-grid">
<div class="bio-item"><span>Team: </span><strong style="color:${teamColor}">${escHtml(liveD.team)}</strong></div>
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
      ${renderPenaltyCard(d, penKeys)}
    </div>`: ''}

    <!-- SEASON BY SEASON -->
    <div class="career-section">
      <div class="section-title" style="display:flex;align-items:center;justify-content:space-between;">
SEASON-BY-SEASON RECORD
<span style="font-size:9px;color:var(--green);letter-spacing:1px;font-family:'IBM Plex Mono',monospace;">
  ● 2026 · UPDATED AFTER EVERY SESSION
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

