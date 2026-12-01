        (function () {

            window.runMonteCarlo = async function (drivers, constructors, runs = 100000, chunkSize = 2000, onProgress = null) {
                const payload = {
                    drivers,
                    constructors,
                    runs,
                    chunkSize,
                    raceSchedule: RACE_SCHEDULE,
                    reliability: RELIABILITY,
                    teamPace: TEAM_PACE,
                    driverSkill: DRIVER_SKILL,
                };
                // The server allows one on-demand simulation at a time and answers
                // 503 "still being computed" while one is running; wait and retry.
                let result;
                for (let attempt = 0; ; attempt++) {
                    try {
                        result = await apiPost('/api/monte-carlo', payload);
                        break;
                    } catch (err) {
                        const busy = /still being computed/i.test(err && err.message || '');
                        if (!busy || attempt >= 5) throw err;
                        await new Promise(r => setTimeout(r, 4000));
                    }
                }
                if (typeof onProgress === 'function') onProgress(runs, runs);
                return result;
            };
            runMonteCarlo = window.runMonteCarlo;

            window.runTeamAnalysis = async function () {
                const btn = document.getElementById('btn-teams');
                const host = document.getElementById('teams-content');
                if (!host) return;

                if (btn) {
                    btn.disabled = true;
                    btn.innerHTML = '<span class="loader" style="width:13px;height:13px;border-width:2px;"></span> ANALYSING…';
                }

                try {
                    const payload = {
                        liveDrivers,
                        liveConstructors,
                        fallbackDrivers: FB_DRIVERS,
                        fallbackConstructors: FB_CONSTRUCTORS,
                        raceSchedule: RACE_SCHEDULE,
                        latestMonteCarloResult,
                        reliability: RELIABILITY,
                        teamPace: TEAM_PACE,
                        livePitstops: LIVE_PITSTOPS,
                        teamMetrics: TEAM_METRICS,
                        teamOrder: TEAM_ORDER,
                        latestPitData: LATEST_PIT_DATA,
                    };
                    const data = await apiPost('/api/team-analysis', payload);
                    const teams = data.teams || [];
                    const maxProjected = Math.max(...teams.map(x => x.projected || 0), 1);

                    // Build Pit Lane Performance Dashboard
                    const pitAvg = LATEST_PIT_DATA.avgTimes || {};
                    const pitTeams = Object.keys(pitAvg).sort((a, b) => pitAvg[a] - pitAvg[b]);
                    const maxPit = Math.max(...Object.values(pitAvg), 4.0);
                    const pitChartHtml = pitTeams.length ? `
                        <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(130px, 1fr));gap:10px;margin-top:12px;">
                        ${pitTeams.map(t => {
                        const c = getTC(t);
                        const w = (pitAvg[t] / maxPit) * 100;
                        return `<div style="background:rgba(255,255,255,0.02);border:1px solid var(--border);border-radius:6px;padding:8px;">
                                <div style="font-size:9px;color:${c};font-weight:700;margin-bottom:4px;">${t.toUpperCase()}</div>
                                <div style="font-family:'Orbitron',sans-serif;font-size:12px;margin-bottom:6px;">${pitAvg[t]}s</div>
                                <div style="height:3px;background:var(--border);border-radius:2px;overflow:hidden;">
                                    <div style="height:100%;width:${w}%;background:${c};"></div>
                                </div>
                            </div>`;
                    }).join('')}
                        </div>` : '<div style="color:var(--muted);font-size:11px;padding:20px 0;text-align:center;">Historical pit data loading for current year...</div>';

                    host.innerHTML = `
<div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(300px, 1fr));gap:14px;margin-bottom:18px;">
    <div class="ai-box" style="margin-bottom:0;">
        <div class="ai-box-hdr"><div class="ai-dot">🔧</div>LIVE TEAM ENGINEERING ANALYSIS</div>
        <div class="ai-txt">
            <p><strong>Source:</strong> ${escapeHtml(data.sourceLabel || '')} &nbsp;·&nbsp; <strong>Projection:</strong> ${escapeHtml(data.projectionLabel || '')}</p>
            ${data.showingFallbackSummary ? `<p style="color:var(--gold);">Note: this view is currently showing some cached or hardcoded fallback data.</p>` : `<p style="color:var(--ok);">Live standings are active.</p>`}
        </div>
    </div>
    <div class="ai-box" style="margin-bottom:0;">
        <div class="ai-box-hdr"><div class="ai-dot">⏱</div>PIT LANE PERFORMANCE — ${CURRENT_SEASON} AVG</div>
        ${pitChartHtml}
    </div>
</div>
${teams.map((t, i) => {
                        const projBar = Math.round((t.projected / maxProjected) * 100);
                        const paceColor = t.paceScore >= 88 ? 'g' : t.paceScore >= 72 ? 'w' : 'b';
                        const relColor = t.relScore >= 95 ? 'g' : t.relScore >= 88 ? 'w' : 'b';
                        const pitColor = t.pitStop >= 88 ? 'g' : t.pitStop >= 80 ? 'w' : 'b';
                        const svgLogo = teamLogoSVG(t.name);

                        return `<div class="team-card${i === 0 ? ' open' : ''}" id="tc-${i}">
  <div class="tc-hdr" onclick="toggleTeamCard(this.parentElement)">
    <div class="tc-bar" style="background:${t.col}"></div>
    <div style="width:32px;height:32px;margin-right:12px;opacity:0.9;">${svgLogo}</div>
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
                        stamp('teams');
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
            };
            runTeamAnalysis = window.runTeamAnalysis;
        })();
