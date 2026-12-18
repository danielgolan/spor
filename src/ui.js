// Reactive portrait UI controller for SPOR

import {
  POLICIES_DEF,
  SEASONAL_PREPS_DEF,
  INCIDENT_CATEGORIES,
  SKILL_BRANCHES,
  SKILLS_DEF,
  getSkillCost,
} from './data.js';
import { DAYS_PER_MONTH } from './simulation.js';

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtKr(v) {
  const n = Math.round(v);
  return `${n}k`;
}

export class SporUI {
  constructor(sim, renderer, sound, callbacks = {}) {
    this.sim = sim;
    this.renderer = renderer;
    this.sound = sound;
    this.callbacks = callbacks;

    this.activeTab = 'map';
    this.selectedIncidentId = null;
    this.selectedStationId = null;
    this.unreadReport = false;
    this.toastTimer = null;
    this.darkMode = false;

    this.els = {
      shell: document.getElementById('app-shell'),
      metaTheme: document.getElementById('meta-theme-color'),
      dateText: document.getElementById('hud-date-text'),
      monthBar: document.getElementById('hud-month-bar'),
      kpiPunctuality: document.getElementById('kpi-punctuality'),
      kpiBudget: document.getElementById('kpi-budget'),
      kpiNet: document.getElementById('kpi-net'),
      kpiEp: document.getElementById('kpi-ep'),
      btnTheme: document.getElementById('btn-theme'),
      btnMute: document.getElementById('btn-mute'),
      mapCanvas: document.getElementById('map-canvas'),
      mapLinePills: document.getElementById('map-line-pills'),
      mapWeatherPill: document.getElementById('map-weather-pill'),
      toast: document.getElementById('toast'),
      incidentStrip: document.getElementById('incident-strip'),
      actionSheet: document.getElementById('action-sheet'),
      views: {
        map: document.getElementById('view-map'),
        drift: document.getElementById('view-drift'),
        fleet: document.getElementById('view-fleet'),
        skills: document.getElementById('view-skills'),
        report: document.getElementById('view-report'),
      },
      dots: {
        map: document.getElementById('dot-map'),
        drift: document.getElementById('dot-drift'),
        skills: document.getElementById('dot-skills'),
        report: document.getElementById('dot-report'),
      },
      welcomeModal: document.getElementById('welcome-modal'),
      btnStartGame: document.getElementById('btn-start-game'),
    };

    this._bindStaticEvents();
    this._bindSimEvents();
  }

  _bindStaticEvents() {
    // Unlock Web Audio on first gesture
    const unlockOnce = () => {
      this.sound.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });

    // Speed buttons
    document.querySelectorAll('.spd-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const spd = Number(btn.dataset.speed);
        this.sim.setSpeed(spd);
        this.updateSpeedButtons();
      });
    });

    // Theme toggle
    this.els.btnTheme.addEventListener('click', () => {
      this.setDarkMode(!this.darkMode);
      if (this.callbacks.onPrefsChanged) this.callbacks.onPrefsChanged();
    });

    // Sound toggle
    this.els.btnMute.addEventListener('click', () => {
      const muted = this.sound.toggleMute();
      this.els.btnMute.textContent = muted ? '🔇' : '🔊';
      if (this.callbacks.onPrefsChanged) this.callbacks.onPrefsChanged();
    });

    // Bottom tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.switchTab(btn.dataset.tab);
      });
    });

    // Canvas tap hit-test (incidents & stations)
    this.els.mapCanvas.addEventListener('click', (e) => {
      const hit = this.renderer.hitTest(this.sim, e.clientX, e.clientY);
      if (!hit) {
        this.closeSheet();
        return;
      }
      if (hit.type === 'incident') {
        this.openIncidentSheet(hit.id);
      } else if (hit.type === 'station') {
        this.openStationSheet(hit.id);
      }
    });

    // Event delegation for dynamic map overlays & panels
    this.els.mapLinePills.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-line-id]');
      if (!btn) return;
      const lineId = btn.dataset.lineId;
      const inc = this.sim.incidents.find((i) => i.lineId === lineId);
      if (inc) {
        this.openIncidentSheet(inc.id);
      } else {
        this.switchTab('fleet');
      }
    });

    this.els.mapWeatherPill.addEventListener('click', () => {
      this.switchTab('drift');
    });

    this.els.incidentStrip.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-inc-id]');
      if (chip) this.openIncidentSheet(chip.dataset.incId);
    });

    this.els.toast.addEventListener('click', () => {
      const incId = this.els.toast.dataset.incId;
      this.els.toast.classList.add('hidden');
      if (incId && this.sim.incidents.some((i) => i.id === incId)) {
        this.switchTab('map');
        this.openIncidentSheet(incId);
      }
    });

    this.els.actionSheet.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const act = btn.dataset.action;
      const id = btn.dataset.id;

      if (act === 'close-sheet') {
        this.closeSheet();
      } else if (act === 'repair') {
        if (this.sim.dispatchRepair(id)) {
          this.sound.playAction();
          this.refreshAll();
        }
      } else if (act === 'bus-for-train') {
        if (this.sim.deployBusForTrain(id)) {
          this.sound.playAction();
          this.refreshAll();
        }
      } else if (act === 'overtime') {
        if (this.sim.dispatchOvertime(id)) {
          this.sound.playAction();
          this.closeSheet();
          this.refreshAll();
        }
      } else if (act === 'rush-line') {
        if (this.sim.dispatchRushVehicle(id)) {
          this.sound.playAction();
          this.closeSheet();
          this.refreshAll();
        }
      }
    });

    // Drift view delegation
    this.els.views.drift.addEventListener('click', (e) => {
      const polBtn = e.target.closest('[data-policy]');
      if (polBtn) {
        if (this.sim.setPolicy(polBtn.dataset.policy, polBtn.dataset.option)) {
          this.sound.playAction();
          this.refreshAll();
        }
        return;
      }
      const prepBtn = e.target.closest('[data-prep]');
      if (prepBtn) {
        if (this.sim.togglePrep(prepBtn.dataset.prep)) {
          this.sound.playAction();
          this.refreshAll();
        }
      }
    });

    // Fleet view delegation
    this.els.views.fleet.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-fleet-action]');
      if (!btn) return;
      const act = btn.dataset.fleetAction;
      const lineId = btn.dataset.lineId;
      let ok = false;
      if (act === 'unlock') ok = this.sim.unlockLine(lineId);
      else if (act === 'buy') ok = this.sim.buyVehicle(lineId);
      else if (act === 'double') ok = this.sim.upgradeDoubleTrack(lineId);
      else if (act === 'rush') ok = this.sim.dispatchRushVehicle(lineId);
      if (ok) {
        this.sound.playUpgrade();
        this.refreshAll();
      }
    });

    // Skills view delegation
    this.els.views.skills.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-skill-id]');
      if (!btn) return;
      if (this.sim.upgradeSkill(btn.dataset.skillId)) {
        this.sound.playUpgrade();
        this.refreshAll();
      }
    });

    // Report view delegation (Reset button)
    this.els.views.report.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-reset-game]');
      if (!btn) return;
      if (window.confirm('Vil du starte en helt ny operasjonssentral? Lagret fremgang nullstilles.')) {
        if (this.callbacks.onReset) this.callbacks.onReset();
      }
    });

    // Welcome start button
    this.els.btnStartGame.addEventListener('click', () => {
      this.sound.unlock();
      this.els.welcomeModal.classList.add('hidden');
      this.sim.setSpeed(1);
      this.updateSpeedButtons();
      this.sound.playAction();
      if (this.callbacks.onStarted) this.callbacks.onStarted();
    });
  }

  _bindSimEvents() {
    this.sim.onEvent((type, payload) => {
      if (type === 'passenger_delivered') {
        this.sound.playArrival();
      } else if (type === 'incident_started') {
        this.sound.playAlert();
        this.refreshMapOverlays();
        this.updateDots();
      } else if (type === 'incident_resolved') {
        if (this.selectedIncidentId === payload.incident.id) {
          this.closeSheet();
        }
        this.refreshMapOverlays();
        this.updateDots();
      } else if (type === 'month_completed') {
        this.sound.playMonthEnd();
        this.unreadReport = this.activeTab !== 'report';
        const r = payload.report;
        const sign = r.netResult >= 0 ? '+' : '';
        this.showToast(
          `📊 Månedsrapport klar: ${r.monthName}`,
          `${r.punctuality}% punktlig · Netto ${sign}${r.netResult}k kr · +${r.epBonus} EP`,
          r.punctuality >= 85 ? 'good' : 'info'
        );
        this.refreshAll();
      } else if (type === 'notice') {
        this.showToast(payload.title, payload.body, payload.tone, payload.incidentId);
      }
    });
  }

  showWelcome() {
    this.sim.setSpeed(0);
    this.updateSpeedButtons();
    this.els.welcomeModal.classList.remove('hidden');
  }

  setDarkMode(isDark) {
    this.darkMode = !!isDark;
    this.els.shell.classList.toggle('dark-metro', this.darkMode);
    document.body.classList.toggle('dark-metro', this.darkMode);
    this.renderer.setTheme(this.darkMode ? 'dark' : 'light');
    this.els.btnTheme.textContent = this.darkMode ? '☀' : '☾';
    if (this.els.metaTheme) {
      this.els.metaTheme.setAttribute('content', this.darkMode ? '#131820' : '#F6F4EE');
    }
  }

  updateSpeedButtons() {
    document.querySelectorAll('.spd-btn').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.speed) === this.sim.speed);
    });
  }

  switchTab(tabName) {
    if (!this.els.views[tabName]) return;
    this.activeTab = tabName;
    if (tabName === 'report') {
      this.unreadReport = false;
    }

    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabName);
    });
    for (const [key, el] of Object.entries(this.els.views)) {
      el.classList.toggle('active', key === tabName);
    }

    this.refreshActivePanel();
    this.updateDots();
  }

  openIncidentSheet(incId) {
    this.selectedIncidentId = incId;
    this.selectedStationId = null;
    this.renderer.selectedIncidentId = incId;
    this.renderer.selectedStationId = null;
    this.refreshMapOverlays();
  }

  openStationSheet(stationId) {
    this.selectedStationId = stationId;
    this.selectedIncidentId = null;
    this.renderer.selectedStationId = stationId;
    this.renderer.selectedIncidentId = null;
    this.refreshMapOverlays();
  }

  closeSheet() {
    this.selectedIncidentId = null;
    this.selectedStationId = null;
    this.renderer.selectedIncidentId = null;
    this.renderer.selectedStationId = null;
    this.els.actionSheet.classList.add('hidden');
    this.refreshMapOverlays();
  }

  showToast(title, body, tone = 'info', incidentId = null) {
    const el = this.els.toast;
    el.className = `toast tone-${tone}`;
    el.dataset.incId = incidentId || '';
    el.innerHTML = `<div class="toast-title">${esc(title)}</div><div class="toast-body">${esc(body)}</div>`;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 4400);
  }

  refreshAll() {
    this.updateHUD();
    this.refreshMapOverlays();
    this.refreshActivePanel();
    this.updateDots();
  }

  // Called smoothly ~4 times/sec from main loop
  tickUI() {
    this.updateHUD();
    if (this.activeTab === 'map') {
      this.refreshMapOverlays();
    } else {
      this.refreshActivePanel();
    }
    this.updateDots();
  }

  updateHUD() {
    const cal = this.sim.getCalendar();
    const proj = this.sim.getMonthlyProjection();

    this.els.dateText.textContent = `${cal.monthShort} · Dag ${cal.day}`;
    const pct = Math.min(100, ((this.sim.dayOfMonth - 1 + this.sim.dayProgress) / DAYS_PER_MONTH) * 100);
    this.els.monthBar.style.width = `${pct.toFixed(1)}%`;

    const p = Math.round(this.sim.punctuality);
    this.els.kpiPunctuality.textContent = `${p}%`;
    this.els.kpiPunctuality.className = `kpi-val ${p >= 88 ? 'c-good' : p >= 76 ? 'c-warn' : 'c-bad'}`;

    this.els.kpiBudget.textContent = fmtKr(this.sim.budget);
    const netSign = proj.netMonthly >= 0 ? '+' : '';
    this.els.kpiNet.textContent = `${netSign}${proj.netMonthly}k`;
    this.els.kpiNet.className = `kpi-sub ${proj.netMonthly >= 0 ? 'c-good' : 'c-bad'}`;

    this.els.kpiEp.textContent = `⚡ ${Math.floor(this.sim.ep)}`;
  }

  updateDots() {
    // Map red dot if active incidents
    this.els.dots.map.classList.toggle('hidden', this.sim.incidents.length === 0);

    // Drift warning dot if systemic health is getting risky
    const driftRisk =
      this.sim.vehicleWear >= 55 || this.sim.infraHealth <= 55 || this.sim.crewFatigue >= 55;
    this.els.dots.drift.classList.toggle('hidden', !driftRisk);

    // Skills purple dot if any skill is currently affordable
    const canUpgradeSkill = SKILLS_DEF.some((def) => {
      const lvl = this.sim.getSkillLevel(def.id);
      if (lvl >= def.maxLevel) return false;
      const cost = getSkillCost(def, lvl);
      return this.sim.ep >= cost.ep && this.sim.budget >= cost.kr;
    });
    this.els.dots.skills.classList.toggle('hidden', !canUpgradeSkill);

    // Report dot if new report arrived
    this.els.dots.report.classList.toggle('hidden', !this.unreadReport);
  }

  refreshMapOverlays() {
    // Line pills
    const unlocked = Object.values(this.sim.lines).filter((l) => l.unlocked);
    const pillsHtml = unlocked
      .map((l) => {
        const alert = this.sim.incidents.some((i) => i.lineId === l.id);
        return `<button class="line-badge ${alert ? 'has-alert' : ''}" data-line-id="${l.id}" style="background:${l.color}">${l.code}</button>`;
      })
      .join('');
    if (this.els.mapLinePills.innerHTML !== pillsHtml) {
      this.els.mapLinePills.innerHTML = pillsHtml;
    }

    // Weather pill
    const w = this.sim.getWeatherInfo();
    const prepOk = w.id !== 'clear' && this.sim.isPrepCounteringWeather(w.id);
    const wText =
      w.id === 'clear'
        ? `${w.icon} ${w.name}`
        : `${w.icon} ${w.name}${prepOk ? ' · Beskyttet' : ''}`;
    if (this.els.mapWeatherPill.textContent !== wText) {
      this.els.mapWeatherPill.textContent = wText;
    }

    // Action sheet vs incident strip
    if (this.selectedIncidentId) {
      const inc = this.sim.incidents.find((i) => i.id === this.selectedIncidentId);
      if (!inc) {
        this.closeSheet();
        return;
      }
      this.els.incidentStrip.classList.add('hidden');
      this.els.actionSheet.classList.remove('hidden');
      this._renderIncidentSheet(inc);
    } else if (this.selectedStationId) {
      const st = this.sim.stations[this.selectedStationId];
      if (!st) {
        this.closeSheet();
        return;
      }
      this.els.incidentStrip.classList.add('hidden');
      this.els.actionSheet.classList.remove('hidden');
      this._renderStationSheet(st);
    } else {
      this.els.actionSheet.classList.add('hidden');
      if (this.sim.incidents.length > 0) {
        this.els.incidentStrip.classList.remove('hidden');
        this.els.incidentStrip.innerHTML = this.sim.incidents
          .map((inc) => {
            const days = Math.max(1, Math.ceil(inc.remainingDays));
            const status = inc.busForTrainActive
              ? '🚌 Buss for tog'
              : inc.repairDispatched
                ? '🔧 Rettes'
                : 'Tiltak';
            return `
              <button class="incident-chip cat-${inc.category}" data-inc-id="${inc.id}">
                <div>
                  <div class="incident-chip-title">
                    <span class="line-badge" style="background:${inc.lineColor}; padding:1px 6px; font-size:9.5px;">${inc.lineCode}</span>
                    ${esc(inc.title)}
                  </div>
                  <div class="incident-chip-sub">${esc(inc.fromName)}–${esc(inc.toName)} · ca. ${days} d igjen</div>
                </div>
                <span class="chip-cta">${status}</span>
              </button>
            `;
          })
          .join('');
      } else {
        this.els.incidentStrip.classList.add('hidden');
      }
    }
  }

  _renderIncidentSheet(inc) {
    const line = this.sim.lines[inc.lineId];
    const daysLeft = Math.max(1, Math.ceil(inc.remainingDays));
    const singleTrackNote = !line.doubleTrack && line.mode === 'rail' ? 'Enkeltspor · Følgefeil' : line.modeLabel;

    let buttonsHtml = '';
    if (inc.allowsRepair) {
      const dis = inc.repairDispatched || this.sim.budget < inc.repairCost;
      buttonsHtml += `
        <button class="act-btn ${inc.repairDispatched ? 'active-tag' : 'primary'}" data-action="repair" data-id="${inc.id}" ${dis ? 'disabled' : ''}>
          <span>${inc.repairDispatched ? '🔧 Beredskap på vei' : '🔧 Send beredskap'}</span>
          <span class="act-sub">${inc.repairDispatched ? 'Rettes 2x raskere' : `-${inc.repairCost}k kr · Halverer tid (+3 EP)`}</span>
        </button>
      `;
    }

    if (inc.allowsOvertime) {
      const freeReserve = this.sim.policies.staffing === 'generous';
      const cost = freeReserve ? 0 : inc.overtimeCost;
      const dis = inc.overtimeUsed || this.sim.budget < cost;
      buttonsHtml += `
        <button class="act-btn primary" data-action="overtime" data-id="${inc.id}" ${dis ? 'disabled' : ''}>
          <span>${freeReserve ? '👥 Bruk reservepool' : '⏱ Kall inn overtid'}</span>
          <span class="act-sub">${freeReserve ? '0 kr · Ingen utmattelse!' : `-${cost}k kr · +9% utmattelse senere`}</span>
        </button>
      `;
    }

    if (inc.allowsBusForTrain) {
      const dis = inc.busForTrainActive || this.sim.budget < inc.busForTrainCost;
      buttonsHtml += `
        <button class="act-btn ${inc.busForTrainActive ? 'active-tag' : ''}" data-action="bus-for-train" data-id="${inc.id}" ${dis ? 'disabled' : ''}>
          <span>${inc.busForTrainActive ? '🚌 Buss for tog AKTIV' : '🚌 Buss for tog'}</span>
          <span class="act-sub">${inc.busForTrainActive ? 'Skyttel kjører · -70% tillitstap' : `-${inc.busForTrainCost}k kr · Avlaster stasjonene`}</span>
        </button>
      `;
    }

    this.els.actionSheet.innerHTML = `
      <div class="sheet-head">
        <div>
          <div class="sheet-title">
            <span class="pulse-dot" style="${inc.category === 'sickness' ? 'background:var(--ep)' : ''}"></span>
            ${esc(inc.title)} · ${esc(inc.lineCode)}
          </div>
          <div class="sheet-sub">${esc(inc.fromName)}–${esc(inc.toName)} · ${singleTrackNote} · ca. ${daysLeft} d igjen</div>
        </div>
        <button class="close-btn" data-action="close-sheet" aria-label="Lukk">✕</button>
      </div>
      <div class="cause-box">
        <strong>Årsak:</strong> ${esc(inc.causeText)}
      </div>
      <div class="action-grid">
        ${buttonsHtml}
      </div>
    `;
  }

  _renderStationSheet(st) {
    const servingLines = Object.values(this.sim.lines).filter(
      (l) => l.unlocked && l.stations.includes(st.id)
    );
    const crowdPct = Math.round(st.crowding * 100);
    const lineBtns = servingLines
      .map((l) => {
        const dis = this.sim.budget < 18;
        return `
          <button class="act-btn" data-action="rush-line" data-id="${l.id}" ${dis ? 'disabled' : ''}>
            <span>⚡ Ekstra avgang ${l.code}</span>
            <span class="act-sub">-18k kr · Kjører i 10 dager</span>
          </button>
        `;
      })
      .join('');

    this.els.actionSheet.innerHTML = `
      <div class="sheet-head">
        <div>
          <div class="sheet-title">${esc(st.name)}${st.hub ? ' · Knutepunkt' : ''}</div>
          <div class="sheet-sub">${st.queue.length} ventende passasjerer · Trengsel: ${crowdPct}%</div>
        </div>
        <button class="close-btn" data-action="close-sheet" aria-label="Lukk">✕</button>
      </div>
      <div class="cause-box">
        <strong>Betjenes av:</strong> ${servingLines.length > 0 ? servingLines.map((l) => `${l.code} ${l.modeLabel}`).join(', ') : 'Ingen aktiv linje ennå (lås opp M1/B1 i Flåte)'}.
      </div>
      ${lineBtns ? `<div class="action-grid">${lineBtns}</div>` : ''}
    `;
  }

  refreshActivePanel() {
    if (this.activeTab === 'drift') this._renderDrift();
    else if (this.activeTab === 'fleet') this._renderFleet();
    else if (this.activeTab === 'skills') this._renderSkills();
    else if (this.activeTab === 'report') this._renderReport();
  }

  _renderDrift() {
    const proj = this.sim.getMonthlyProjection();
    const wear = Math.round(this.sim.vehicleWear);
    const infra = Math.round(this.sim.infraHealth);
    const fat = Math.round(this.sim.crewFatigue);
    const cal = this.sim.getCalendar();

    const wearClass = wear <= 35 ? 'c-good' : wear <= 60 ? 'c-warn' : 'c-bad';
    const infraClass = infra >= 70 ? 'c-good' : infra >= 48 ? 'c-warn' : 'c-bad';
    const fatClass = fat <= 35 ? 'c-good' : fat <= 60 ? 'c-warn' : 'c-bad';

    const policyCards = [
      { def: POLICIES_DEF.vehicleMaintenance, cost: proj.vehicleMaintCost },
      { def: POLICIES_DEF.infraMaintenance, cost: proj.infraMaintCost },
      { def: POLICIES_DEF.staffing, cost: proj.staffingCost },
    ]
      .map(({ def, cost }) => {
        const cur = this.sim.policies[def.id];
        const curOpt = def.options.find((o) => o.id === cur);
        const segs = def.options
          .map(
            (o) =>
              `<button class="seg-btn ${o.id === cur ? 'selected' : ''}" data-policy="${def.id}" data-option="${o.id}">${esc(o.label)}</button>`
          )
          .join('');
        return `
          <div class="card">
            <div class="card-head">
              <div>
                <div class="card-title">${esc(def.title)}</div>
                <div class="card-note">${esc(def.subtitle)}</div>
              </div>
              <span class="card-meta">-${cost}k / mnd</span>
            </div>
            <div class="seg-ctrl">${segs}</div>
            <div class="card-note">${esc(curOpt.note)}</div>
          </div>
        `;
      })
      .join('');

    const prepsHtml = SEASONAL_PREPS_DEF.map((p) => {
      const on = !!this.sim.preps[p.id];
      const hotSeason =
        (p.id === 'leafPrep' && cal.season === 'autumn') ||
        (p.id === 'winterPrep' && cal.season === 'winter') ||
        (p.id === 'heatPrep' && cal.season === 'summer');
      return `
        <div class="prep-row">
          <div class="prep-info">
            <div class="prep-name">
              <span>${p.icon} ${esc(p.name)}</span>
              <span class="season-tag ${hotSeason ? 'hot' : ''}">${esc(p.seasonHint)}${hotSeason ? ' · NÅ' : ''}</span>
            </div>
            <div class="card-note">${esc(p.desc)} (-${p.monthlyCost}k/mnd)</div>
          </div>
          <button class="toggle-btn ${on ? 'on' : ''}" data-prep="${p.id}">${on ? 'AKTIV' : 'AV'}</button>
        </div>
      `;
    }).join('');

    this.els.views.drift.innerHTML = `
      <div class="section-head">
        <span class="section-title">Systemtilstand (forsinket effekt)</span>
        <span class="card-meta">${cal.monthName} · ${cal.seasonNo}</span>
      </div>

      <div class="trio-grid">
        <div class="health-tile">
          <span class="health-tile-lbl">Slitasje</span>
          <span class="health-tile-val ${wearClass}">${wear}%</span>
          <div class="meter-track"><div class="meter-fill" style="width:${wear}%; background:${wear <= 35 ? '#16A34A' : wear <= 60 ? '#E59819' : '#DC2626'}"></div></div>
        </div>
        <div class="health-tile">
          <span class="health-tile-lbl">Sporhelse</span>
          <span class="health-tile-val ${infraClass}">${infra}%</span>
          <div class="meter-track"><div class="meter-fill" style="width:${infra}%; background:${infra >= 70 ? '#16A34A' : infra >= 48 ? '#E59819' : '#DC2626'}"></div></div>
        </div>
        <div class="health-tile">
          <span class="health-tile-lbl">Utmattelse</span>
          <span class="health-tile-val ${fatClass}">${fat}%</span>
          <div class="meter-track"><div class="meter-fill" style="width:${fat}%; background:${fat <= 35 ? '#16A34A' : fat <= 60 ? '#E59819' : '#8B5CF6'}"></div></div>
        </div>
      </div>

      ${policyCards}

      <div class="card">
        <div class="card-head">
          <span class="card-title">Sesongberedskap</span>
          <span class="card-meta">-${proj.prepsCost}k / mnd</span>
        </div>
        ${prepsHtml}
      </div>

      <div class="card">
        <div class="card-head">
          <span class="card-title">Forventet månedsbudsjett</span>
          <span class="card-meta ${proj.netMonthly >= 0 ? 'c-good' : 'c-bad'}">${proj.netMonthly >= 0 ? '+' : ''}${proj.netMonthly}k / mnd</span>
        </div>
        <div class="pl-grid">
          <span>Billettinntekter (estimat)</span><span class="pl-val c-good">+${proj.projectedTickets}k</span>
          <span>Tilskudd & punktlighetsbonus</span><span class="pl-val c-good">+${proj.subsidy}k</span>
          <span>Kjøretøydrift</span><span class="pl-val">-${proj.vehicleOpCost}k</span>
          <span>Vedlikehold (materiell + spor)</span><span class="pl-val">-${proj.vehicleMaintCost + proj.infraMaintCost}k</span>
          <span>Bemanning & sesongberedskap</span><span class="pl-val">-${proj.staffingCost + proj.prepsCost}k</span>
        </div>
      </div>
    `;
  }

  _renderFleet() {
    const cards = Object.values(this.sim.lines)
      .map((line) => {
        if (!line.unlocked) {
          const canAfford = this.sim.budget >= line.unlockCost;
          const perk =
            line.mode === 'metro'
              ? 'Lav sårbarhet for vær, avlaster Sentralen og binder sammen nord/vest.'
              : 'Helt immun mot signalfeil! Rimelig å drifte langs fjorden.';
          return `
            <div class="card">
              <div class="fleet-head">
                <span class="line-badge" style="background:${line.color}; font-size:12px; padding:4px 9px;">${line.code}</span>
                <div>
                  <div class="card-title">${esc(line.name)} (${line.modeLabel})</div>
                  <div class="card-note">${perk}</div>
                </div>
              </div>
              <button class="btn-primary full" data-fleet-action="unlock" data-line-id="${line.id}" ${canAfford ? '' : 'disabled'}>
                Åpne ${line.code} · ${line.unlockCost}k kr (inkl. ${line.baseVehicles} kjøretøy)
              </button>
            </div>
          `;
        }

        const cap = this.sim.getVehicleCapacity(line);
        const canBuy = line.vehicleCount < line.maxVehicles && this.sim.budget >= line.vehicleCost;
        const canDouble = !line.doubleTrack && this.sim.budget >= line.doubleTrackCost;
        const canRush = this.sim.budget >= 18;
        const trackStatus = line.doubleTrack ? line.doubleTrackLabel || 'Dobbeltspor' : 'Enkeltspor';

        return `
          <div class="card">
            <div class="card-head">
              <div class="fleet-head">
                <span class="line-badge" style="background:${line.color}; font-size:12px; padding:4px 9px;">${line.code}</span>
                <div>
                  <div class="card-title">${esc(line.name)}</div>
                  <div class="card-note">${line.vehicleCount}/${line.maxVehicles} sett · ${cap} plasser · ${trackStatus}</div>
                </div>
              </div>
              <span class="card-meta">-${line.vehicleCount * line.operatingCostPerVehicle}k/mnd</span>
            </div>

            <div class="fleet-actions">
              <button class="btn-soft" data-fleet-action="buy" data-line-id="${line.id}" ${canBuy ? '' : 'disabled'}>
                ${line.vehicleCount >= line.maxVehicles ? 'Maks flåte' : `+ Nytt sett (${line.vehicleCost}k)`}
              </button>
              <button class="btn-soft" data-fleet-action="double" data-line-id="${line.id}" ${canDouble ? '' : 'disabled'}>
                ${line.doubleTrack ? `✓ ${trackStatus}` : `⇄ ${line.doubleTrackLabel} (${line.doubleTrackCost}k)`}
              </button>
            </div>
            <button class="btn-soft" data-fleet-action="rush" data-line-id="${line.id}" ${canRush ? '' : 'disabled'}>
              ⚡ Send ekstra innsatsavgang i 10 dager (18k kr)
            </button>
          </div>
        `;
      })
      .join('');

    this.els.views.fleet.innerHTML = `
      <div class="section-head">
        <span class="section-title">Flåte & Infrastruktur</span>
        <span class="card-meta">${this.sim.vehicles.length} aktive kjøretøy</span>
      </div>
      ${cards}
    `;
  }

  _renderSkills() {
    const totalLvl = Object.values(this.sim.skills).reduce((s, v) => s + v, 0);
    const maxTotal = SKILLS_DEF.length * 5;

    const branchesHtml = SKILL_BRANCHES.map((branch) => {
      const skills = SKILLS_DEF.filter((s) => s.branch === branch.id);
      const rows = skills
        .map((def) => {
          const lvl = this.sim.getSkillLevel(def.id);
          const isMax = lvl >= def.maxLevel;
          const cost = getSkillCost(def, lvl);
          const canBuy = !isMax && this.sim.ep >= cost.ep && this.sim.budget >= cost.kr;

          let pips = '';
          for (let i = 0; i < def.maxLevel; i++) {
            pips += `<i class="${i < lvl ? 'filled' : ''}"></i>`;
          }

          return `
            <div class="skill-card">
              <div class="skill-left">
                <div class="skill-name-row">
                  <span class="skill-name">${esc(def.name)}</span>
                  <span class="pips">${pips}</span>
                </div>
                <div class="card-note">${lvl > 0 ? `Nå: ${esc(def.desc(lvl))}` : `Nivå 1: ${esc(def.desc(1))}`}</div>
              </div>
              ${
                isMax
                  ? `<span class="skill-max">MAKS</span>`
                  : `<button class="skill-up-btn" data-skill-id="${def.id}" ${canBuy ? '' : 'disabled'}>⚡${cost.ep}<br><span style="font-size:9.5px; opacity:0.82">${cost.kr}k kr</span></button>`
              }
            </div>
          `;
        })
        .join('');

      return `
        <div class="branch-header">
          <span class="branch-dot" style="background:${branch.color}"></span>
          <span style="color:${branch.color}">${esc(branch.name)}</span>
        </div>
        ${rows}
      `;
    }).join('');

    this.els.views.skills.innerHTML = `
      <div class="section-head">
        <span class="section-title">Kompetansetre (Incremental)</span>
        <span class="card-meta c-ep">⚡ ${Math.floor(this.sim.ep)} EP · ${totalLvl}/${maxTotal}</span>
      </div>
      ${branchesHtml}
    `;
  }

  _renderReport() {
    const r = this.sim.lastReport;
    const cal = this.sim.getCalendar();

    let latestHtml = `
      <div class="card">
        <div class="card-title">Første månedsrapport kommer ved månedsslutt</div>
        <div class="card-note">Du er på Dag ${cal.day} av ${DAYS_PER_MONTH} i ${cal.monthName}. Kjør på 2x/3x hvis du vil se hvordan vedlikeholdsvalgene dine slår ut raskere!</div>
      </div>
    `;

    if (r) {
      const bars = Object.values(INCIDENT_CATEGORIES)
        .map((cat) => {
          const pct = r.breakdown[cat.id] || 0;
          return `
            <div class="bar-row">
              <div class="bar-head"><span>${esc(cat.label)}</span><span>${pct}%</span></div>
              <div class="meter-track"><div class="meter-fill" style="width:${pct}%; background:${cat.color}"></div></div>
            </div>
          `;
        })
        .join('');

      latestHtml = `
        <div class="card">
          <div class="card-head">
            <span class="card-title">Månedsrapport · ${esc(r.monthName)} (År ${r.year})</span>
            <span class="card-meta ${r.punctuality >= 88 ? 'c-good' : r.punctuality >= 76 ? 'c-warn' : 'c-bad'}">${r.punctuality}% punktlig</span>
          </div>
          <div class="pl-grid">
            <span>Leverte passasjerer</span><span class="pl-val">${r.delivered}</span>
            <span>Billettinntekter</span><span class="pl-val c-good">+${r.ticketRevenue}k</span>
            <span>Tilskudd & bonus</span><span class="pl-val c-good">+${r.subsidy}k</span>
            <span>Faste drifts- og vedlikeholdskostnader</span><span class="pl-val">-${r.fixedExpenses}k</span>
            <span>Akutte tiltak (beredskap / buss)</span><span class="pl-val">-${r.incidentSpend}k</span>
            <span><strong>Månedsresultat</strong></span><span class="pl-val ${r.netResult >= 0 ? 'c-good' : 'c-bad'}">${r.netResult >= 0 ? '+' : ''}${r.netResult}k kr</span>
            <span>Opptjent punktlighets-EP</span><span class="pl-val c-ep">+${r.epBonus} ⚡</span>
          </div>
        </div>

        <div class="card">
          <div class="card-title">Hvorfor var avgangene forsinket?</div>
          ${r.hasDelays ? bars : '<div class="card-note c-good">Ingen registrerte avviksforsinkelser denne måneden!</div>'}
          <div class="cause-box"><strong>Innsikt:</strong> ${esc(r.insight)}</div>
        </div>
      `;
    }

    const historyRows =
      this.sim.reportHistory.length > 1
        ? `
        <div class="card">
          <div class="card-title">Tidligere måneder</div>
          <div class="pl-grid">
            ${this.sim.reportHistory
              .slice(1, 6)
              .map(
                (h) =>
                  `<span>${esc(h.monthName)} År ${h.year} (${h.punctuality}%)</span><span class="pl-val ${h.netResult >= 0 ? 'c-good' : 'c-bad'}">${h.netResult >= 0 ? '+' : ''}${h.netResult}k</span>`
              )
              .join('')}
          </div>
        </div>
      `
        : '';

    this.els.views.report.innerHTML = `
      <div class="section-head">
        <span class="section-title">Analyse & Nøkkeltall</span>
        <span class="card-meta">Tillit: ${Math.round(this.sim.trust)}%</span>
      </div>
      ${latestHtml}
      ${historyRows}
      <div class="card">
        <div class="card-title">Totalt i denne simuleringen</div>
        <div class="pl-grid">
          <span>Passasjerer fraktet</span><span class="pl-val">${this.sim.totalPassengersDelivered}</span>
          <span>Hendelser håndtert</span><span class="pl-val">${this.sim.totalIncidentsResolved}</span>
          <span>Måned</span><span class="pl-val">${this.sim.monthNumber} (${cal.monthName})</span>
        </div>
        <button class="btn-soft" data-reset-game="1" style="margin-top:4px; color:var(--bad);">Nullstill og start på nytt</button>
      </div>
    `;
  }
}
