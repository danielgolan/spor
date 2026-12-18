// Core SPOR transit operations simulation engine (decoupled from DOM/Canvas)

import {
  MONTHS_NO,
  WEATHER_TYPES,
  SEASON_WEATHER_WEIGHTS,
  STATIONS_DEF,
  LINES_DEF,
  POLICIES_DEF,
  SEASONAL_PREPS_DEF,
  INCIDENT_TEMPLATES,
  SKILLS_DEF,
  getSkillCost,
} from './data.js';

export const DAYS_PER_MONTH = 30;
export const SECONDS_PER_DAY_1X = 2.1; // ~63 seconds per month at 1x speed

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function dist(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

// Construct clean Mini Metro octilinear waypoints (0°, 45°, 90°) between two points
export function octilinearSegment(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  if (adx < 4 || ady < 4 || Math.abs(adx - ady) < 4) {
    return [a, b];
  }
  const diag = Math.min(adx, ady);
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);
  // Go straight first on the longer axis, then 45° diagonal into target
  let mid;
  if (adx > ady) {
    mid = { x: a.x + sx * (adx - diag), y: a.y };
  } else {
    mid = { x: a.x, y: a.y + sy * (ady - diag) };
  }
  return [a, mid, b];
}

// Build complete polyline for a line's currently unlocked stations, with station arc-length anchors
export function buildLineGeometry(line, stationsMap) {
  const activeIds = line.stations.filter((id) => {
    const st = stationsMap[id];
    return st && st.unlocked;
  });

  // For loop lines, ensure start and end connect if >= 3 stations
  const seq = [];
  for (let i = 0; i < activeIds.length; i++) {
    if (i === 0 || activeIds[i] !== activeIds[i - 1]) {
      seq.push(activeIds[i]);
    }
  }
  if (line.loop && seq.length >= 3 && seq[0] !== seq[seq.length - 1]) {
    seq.push(seq[0]);
  }
  if (seq.length < 2) {
    return { stationIds: seq, points: [], totalLength: 0, stationDistances: [] };
  }

  const offset = (line.offsetIndex || 0) * 5;
  const points = [];
  const stationDistances = [];
  let accDist = 0;

  for (let i = 0; i < seq.length - 1; i++) {
    const sA = stationsMap[seq[i]];
    const sB = stationsMap[seq[i + 1]];
    const pA = { x: sA.x + offset, y: sA.y + offset * 0.5 };
    const pB = { x: sB.x + offset, y: sB.y + offset * 0.5 };
    const segPts = octilinearSegment(pA, pB);

    if (i === 0) {
      points.push(segPts[0]);
      stationDistances.push({ stationId: seq[0], distance: 0, x: pA.x, y: pA.y });
    }
    for (let k = 1; k < segPts.length; k++) {
      const prev = points[points.length - 1];
      const next = segPts[k];
      const d = dist(prev, next);
      if (d > 0.5) {
        accDist += d;
        points.push(next);
      }
    }
    stationDistances.push({
      stationId: seq[i + 1],
      distance: accDist,
      x: pB.x,
      y: pB.y,
    });
  }

  return {
    stationIds: seq,
    points,
    totalLength: accDist,
    stationDistances,
  };
}

// Sample position + heading angle at a given arc distance along a polyline
export function samplePolyline(geometry, distance) {
  const { points, totalLength } = geometry;
  if (!points || points.length < 2 || totalLength <= 0) {
    return { x: 0, y: 0, angle: 0 };
  }
  const target = clamp(distance, 0, totalLength);
  let acc = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const segLen = dist(a, b);
    if (acc + segLen >= target || i === points.length - 2) {
      const t = segLen > 0 ? clamp((target - acc) / segLen, 0, 1) : 0;
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        angle: Math.atan2(b.y - a.y, b.x - a.x),
      };
    }
    acc += segLen;
  }
  const last = points[points.length - 1];
  return { x: last.x, y: last.y, angle: 0 };
}

export class SporSimulation {
  constructor(options = {}) {
    this.rng = options.rng || Math.random;
    this.listeners = new Set();
    this.reset();
  }

  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(type, payload = {}) {
    for (const fn of this.listeners) {
      try {
        fn(type, payload);
      } catch {
        // Keep simulation resilient to listener errors
      }
    }
  }

  reset() {
    this.speed = 1; // 0 = paused, 1, 2, 3
    this.totalDays = 0;
    this.monthNumber = 1; // 1-indexed monotonic month count
    this.dayOfMonth = 1; // 1..30
    this.dayProgress = 0; // 0..1 within current day

    // Economy & Progression
    this.budget = 260; // in k kr (260k kr starting capital)
    this.ep = 12; // Driftspoeng (start with enough for 1 early upgrade!)
    this.totalPassengersDelivered = 0;
    this.totalIncidentsResolved = 0;
    this.punctuality = 94.0;
    this.trust = 88.0;

    // Core delayed-effect systemic meters
    this.vehicleWear = 20.0; // 0 (mint) .. 100 (failing)
    this.infraHealth = 84.0; // 100 (mint) .. 0 (crumbling)
    this.crewFatigue = 16.0; // 0 (fresh) .. 100 (exhausted)

    // Policy choices
    this.policies = {
      vehicleMaintenance: 'normal',
      infraMaintenance: 'normal',
      staffing: 'balanced',
    };

    // Seasonal preparedness toggles
    this.preps = {
      leafPrep: false,
      winterPrep: false,
      heatPrep: false,
    };

    // Track recent policy days so root-cause messages cite authentic delayed choices
    this.policyTracker = {
      lowVehDays: 0,
      lowInfraDays: 0,
      tightStaffDays: 0,
      proactiveVehDays: 0,
      proactiveInfraDays: 0,
    };

    // Weather
    this.weather = 'clear';
    this.weatherDaysLeft = 7;

    // Skills (id -> level 0..5)
    this.skills = {};
    for (const s of SKILLS_DEF) {
      this.skills[s.id] = 0;
    }

    // Stations
    this.stations = {};
    for (const st of STATIONS_DEF) {
      this.stations[st.id] = {
        ...st,
        unlocked: st.unlockedAtMonth <= 1,
        queue: [], // array of { id, destShape, waitedDays }
        crowding: 0, // 0..1 radial ring
      };
    }

    // Lines
    this.lines = {};
    this.geometries = {};
    for (const ln of LINES_DEF) {
      this.lines[ln.id] = {
        ...ln,
        stations: [...ln.stations],
        vehicleCount: ln.unlocked ? ln.baseVehicles : 0,
      };
    }

    this.vehicles = [];
    this.shuttles = []; // Buss-for-tog active shuttle vehicles
    this.incidents = [];
    this.nextId = 1;
    this.spawnAccumulator = 0;
    this.incidentCooldownDays = 5.5;

    // Monthly accounting
    this.monthStats = this._freshMonthStats();
    this.lastReport = null;
    this.reportHistory = [];
    this.notifications = [];

    this._rebuildGeometries();
    for (const ln of Object.values(this.lines)) {
      if (ln.unlocked) {
        this._syncLineVehicles(ln.id);
      }
    }

    // Seed a few initial passengers so the map feels alive immediately
    for (let i = 0; i < 6; i++) {
      this._spawnPassenger();
    }
  }

  _freshMonthStats() {
    return {
      monthNumber: this.monthNumber,
      monthName: this.getCalendar().monthName,
      ticketRevenue: 0,
      incidentSpend: 0,
      delivered: 0,
      onTimeDeliveries: 0,
      delayedDeliveries: 0,
      delayTicks: { signal: 0, maintenance: 0, weather: 0, sickness: 0 },
      incidentsCount: { signal: 0, maintenance: 0, weather: 0, sickness: 0 },
    };
  }

  getCalendar() {
    const idx = (this.monthNumber - 1) % 12;
    const year = Math.floor((this.monthNumber - 1) / 12) + 1;
    const m = MONTHS_NO[idx];
    return {
      monthNumber: this.monthNumber,
      year,
      monthName: m.name,
      monthShort: m.short,
      season: m.season,
      seasonNo: m.seasonNo,
      day: Math.min(DAYS_PER_MONTH, Math.floor(this.dayOfMonth)),
    };
  }

  getSkillLevel(id) {
    return this.skills[id] || 0;
  }

  getWeatherInfo() {
    return WEATHER_TYPES[this.weather] || WEATHER_TYPES.clear;
  }

  isPrepCounteringWeather(weatherId = this.weather) {
    for (const prep of SEASONAL_PREPS_DEF) {
      if (this.preps[prep.id] && prep.counterWeather.includes(weatherId)) {
        return true;
      }
    }
    return false;
  }

  // Monthly budget projection (shown clearly in Drift tab & HUD)
  getMonthlyProjection() {
    const workshopDiscount = 1 - this.getSkillLevel('lean_workshop') * 0.08;
    const activeLines = Object.values(this.lines).filter((l) => l.unlocked);
    const totalVehicles = activeLines.reduce((sum, l) => sum + l.vehicleCount, 0);
    const fleetScale = Math.max(0.75, totalVehicles / 4);

    const vehOpt = POLICIES_DEF.vehicleMaintenance.options.find(
      (o) => o.id === this.policies.vehicleMaintenance
    );
    const infraOpt = POLICIES_DEF.infraMaintenance.options.find(
      (o) => o.id === this.policies.infraMaintenance
    );
    const staffOpt = POLICIES_DEF.staffing.options.find(
      (o) => o.id === this.policies.staffing
    );

    const vehicleOpCost = activeLines.reduce(
      (sum, l) => sum + l.vehicleCount * l.operatingCostPerVehicle,
      0
    );
    const vehicleMaintCost = Math.round(
      POLICIES_DEF.vehicleMaintenance.baseMonthlyCost *
        vehOpt.costFactor *
        fleetScale *
        workshopDiscount
    );
    const infraMaintCost = Math.round(
      POLICIES_DEF.infraMaintenance.baseMonthlyCost *
        infraOpt.costFactor *
        (0.75 + activeLines.length * 0.2) *
        workshopDiscount
    );
    const staffingCost = Math.round(
      POLICIES_DEF.staffing.baseMonthlyCost * staffOpt.costFactor * fleetScale
    );
    const prepsCost = SEASONAL_PREPS_DEF.reduce(
      (sum, p) => sum + (this.preps[p.id] ? p.monthlyCost : 0),
      0
    );

    const totalExpenses =
      vehicleOpCost + vehicleMaintCost + infraMaintCost + staffingCost + prepsCost;

    // Projected revenue based on ticket pace + subsidy
    const daysElapsed = Math.max(1, this.dayOfMonth - 1 + this.dayProgress);
    const projectedTickets =
      daysElapsed >= 4
        ? Math.round((this.monthStats.ticketRevenue / daysElapsed) * DAYS_PER_MONTH)
        : Math.round(145 + activeLines.length * 48 + totalVehicles * 18);

    const subsidy = this._computeSubsidy(this.punctuality);
    const totalIncome = projectedTickets + subsidy;

    return {
      vehicleOpCost,
      vehicleMaintCost,
      infraMaintCost,
      staffingCost,
      prepsCost,
      totalExpenses,
      projectedTickets,
      subsidy,
      totalIncome,
      netMonthly: totalIncome - totalExpenses,
    };
  }

  _computeSubsidy(punctuality) {
    const commsReduction = 1 - this.getSkillLevel('crisis_comms') * 0.12;
    const yieldBoost = 1 + this.getSkillLevel('fare_yield') * 0.06;
    const baseGrant = Math.round(115 * yieldBoost);
    if (punctuality >= 88) {
      return Math.round(baseGrant + (punctuality - 86) * 7.5);
    }
    if (punctuality >= 78) {
      return baseGrant;
    }
    const fine = Math.round((78 - punctuality) * 4.2 * commsReduction);
    return Math.max(15, baseGrant - fine);
  }

  _rebuildGeometries() {
    for (const ln of Object.values(this.lines)) {
      this.geometries[ln.id] = buildLineGeometry(ln, this.stations);
    }
  }

  _syncLineVehicles(lineId) {
    const line = this.lines[lineId];
    const geom = this.geometries[lineId];
    if (!line || !line.unlocked || !geom || geom.totalLength <= 0) return;

    const existing = this.vehicles.filter((v) => v.lineId === lineId && !v.temporary);
    while (existing.length < line.vehicleCount) {
      const idx = existing.length;
      const spacing = geom.totalLength / Math.max(1, line.vehicleCount);
      const v = {
        id: 'v_' + this.nextId++,
        lineId,
        distance: (idx * spacing + 20) % geom.totalLength,
        direction: idx % 2 === 0 ? 1 : -1,
        dwell: 0,
        lastStationIdx: -1,
        passengers: [],
        delayed: false,
        temporary: false,
        daysLeft: Infinity,
      };
      this.vehicles.push(v);
      existing.push(v);
    }
  }

  getVehicleCapacity(line) {
    const bonus = this.getSkillLevel('double_decker');
    const perLvl = line.mode === 'bus' ? 1 : 2;
    return line.baseCapacity + bonus * perLvl;
  }

  // Main real-time simulation step (dtSeconds = elapsed real seconds)
  step(dtSeconds) {
    if (this.speed <= 0 || dtSeconds <= 0) return;
    const clampedDt = Math.min(dtSeconds, 0.25);
    const simDays = (clampedDt * this.speed) / SECONDS_PER_DAY_1X;
    this.advanceDays(simDays);
  }

  // Advance simulation by a given amount of simulated days (also super clean for unit tests!)
  advanceDays(simDays) {
    if (simDays <= 0) return;
    // Substep if advancing large chunks (e.g. in tests)
    const maxStep = 0.2;
    let remaining = simDays;
    while (remaining > 0) {
      const dt = Math.min(remaining, maxStep);
      this._tickSubstep(dt);
      remaining -= dt;
    }
  }

  _tickSubstep(dtDays) {
    const prevDayFloor = Math.floor(this.totalDays);
    this.totalDays += dtDays;
    this.dayProgress += dtDays;

    // 1. Update systemic wear, infra health, fatigue (delayed cause-and-effect!)
    this._updateSystemicHealth(dtDays);

    // 2. Spawn passengers based on active stations & rush-hour wave
    this._updatePassengerSpawning(dtDays);

    // 3. Update active incidents & incident generation
    this._updateIncidents(dtDays);

    // 4. Move vehicles & Buss-for-tog shuttles
    this._updateVehicles(dtDays);
    this._updateShuttles(dtDays);

    // 5. Update station crowding rings & trust
    this._updateStationCrowding(dtDays);

    // 6. Daily ticks (weather transitions, calendar)
    const newDayFloor = Math.floor(this.totalDays);
    if (newDayFloor > prevDayFloor) {
      this._onNewDay();
    }

    while (this.dayProgress >= 1) {
      this.dayProgress -= 1;
      this.dayOfMonth += 1;
      if (this.dayOfMonth > DAYS_PER_MONTH) {
        this._completeMonth();
      }
    }
  }

  _updateSystemicHealth(dtDays) {
    const durableSkill = 1 - this.getSkillLevel('durable_parts') * 0.11;
    const rosterSkill = 1 - this.getSkillLevel('smart_roster') * 0.12;
    const nordicSkill = 1 - this.getSkillLevel('nordic_kit') * 0.14;
    const weather = this.getWeatherInfo();
    const prepActive = this.isPrepCounteringWeather();

    const vehOpt = POLICIES_DEF.vehicleMaintenance.options.find(
      (o) => o.id === this.policies.vehicleMaintenance
    );
    const infraOpt = POLICIES_DEF.infraMaintenance.options.find(
      (o) => o.id === this.policies.infraMaintenance
    );
    const staffOpt = POLICIES_DEF.staffing.options.find(
      (o) => o.id === this.policies.staffing
    );

    // Track policy history for truthful delayed root-cause explanations
    if (this.policies.vehicleMaintenance === 'low') {
      this.policyTracker.lowVehDays = Math.min(90, this.policyTracker.lowVehDays + dtDays);
      this.policyTracker.proactiveVehDays = Math.max(0, this.policyTracker.proactiveVehDays - dtDays * 0.5);
    } else if (this.policies.vehicleMaintenance === 'proactive') {
      this.policyTracker.proactiveVehDays = Math.min(90, this.policyTracker.proactiveVehDays + dtDays);
      this.policyTracker.lowVehDays = Math.max(0, this.policyTracker.lowVehDays - dtDays * 0.8);
    } else {
      this.policyTracker.lowVehDays = Math.max(0, this.policyTracker.lowVehDays - dtDays * 0.25);
    }

    if (this.policies.infraMaintenance === 'low') {
      this.policyTracker.lowInfraDays = Math.min(90, this.policyTracker.lowInfraDays + dtDays);
      this.policyTracker.proactiveInfraDays = Math.max(0, this.policyTracker.proactiveInfraDays - dtDays * 0.5);
    } else if (this.policies.infraMaintenance === 'proactive') {
      this.policyTracker.proactiveInfraDays = Math.min(90, this.policyTracker.proactiveInfraDays + dtDays);
      this.policyTracker.lowInfraDays = Math.max(0, this.policyTracker.lowInfraDays - dtDays * 0.8);
    } else {
      this.policyTracker.lowInfraDays = Math.max(0, this.policyTracker.lowInfraDays - dtDays * 0.25);
    }

    if (this.policies.staffing === 'tight') {
      this.policyTracker.tightStaffDays = Math.min(90, this.policyTracker.tightStaffDays + dtDays);
    } else {
      this.policyTracker.tightStaffDays = Math.max(0, this.policyTracker.tightStaffDays - dtDays * 0.5);
    }

    // Vehicle wear evolution
    const wearDelta =
      vehOpt.wearDeltaPerDay > 0
        ? vehOpt.wearDeltaPerDay * durableSkill
        : vehOpt.wearDeltaPerDay;
    const weatherWear =
      weather.infraWear * (prepActive ? 0.25 : 1.0) * nordicSkill * 0.5;
    this.vehicleWear = clamp(
      this.vehicleWear + (wearDelta + weatherWear) * dtDays,
      4,
      98
    );

    // Infra health evolution
    const infraBaseDelta =
      infraOpt.healthDeltaPerDay < 0
        ? infraOpt.healthDeltaPerDay * durableSkill
        : infraOpt.healthDeltaPerDay;
    const infraWeatherPenalty =
      weather.infraWear * (prepActive ? 0.22 : 1.0) * nordicSkill;
    this.infraHealth = clamp(
      this.infraHealth + (infraBaseDelta - infraWeatherPenalty) * dtDays,
      10,
      98
    );

    // Crew fatigue evolution (flu season in autumn/winter nudges fatigue slightly up)
    const cal = this.getCalendar();
    const seasonFatigue = cal.season === 'winter' ? 0.1 : cal.season === 'autumn' ? 0.06 : 0;
    const fatDelta =
      staffOpt.fatigueDeltaPerDay > 0
        ? staffOpt.fatigueDeltaPerDay * rosterSkill
        : staffOpt.fatigueDeltaPerDay;
    this.crewFatigue = clamp(
      this.crewFatigue + (fatDelta + seasonFatigue * rosterSkill) * dtDays,
      4,
      98
    );
  }

  _onNewDay() {
    // Weather transitions
    this.weatherDaysLeft -= 1;
    if (this.weatherDaysLeft <= 0) {
      const cal = this.getCalendar();
      const table = SEASON_WEATHER_WEIGHTS[cal.season] || SEASON_WEATHER_WEIGHTS.spring;
      const totalW = table.reduce((s, x) => s + x.weight, 0);
      let r = this.rng() * totalW;
      let chosen = table[0].id;
      for (const item of table) {
        r -= item.weight;
        if (r <= 0) {
          chosen = item.id;
          break;
        }
      }
      const prevWeather = this.weather;
      this.weather = chosen;
      this.weatherDaysLeft = 5 + Math.floor(this.rng() * 6);
      if (chosen !== prevWeather && chosen !== 'clear') {
        const w = WEATHER_TYPES[chosen];
        this.pushNotice(`${w.icon} Værskifte: ${w.name}`, w.desc, 'info');
      }
    }
  }

  _updatePassengerSpawning(dtDays) {
    const activeStations = Object.values(this.stations).filter((s) => s.unlocked);
    const connectedIds = new Set();
    for (const ln of Object.values(this.lines)) {
      if (!ln.unlocked) continue;
      for (const stId of ln.stations) {
        if (this.stations[stId]?.unlocked) connectedIds.add(stId);
      }
    }
    const servedStations = activeStations.filter((s) => connectedIds.has(s.id));
    if (servedStations.length < 2) return;

    // Gentle growth over months + subtle rush-hour pulse
    const monthGrowth = 1 + Math.min(0.9, (this.monthNumber - 1) * 0.08);
    const rushWave = 1 + 0.22 * Math.sin(this.dayProgress * Math.PI * 2);
    const ratePerDay = (3.4 + servedStations.length * 0.42) * monthGrowth * rushWave;

    this.spawnAccumulator += ratePerDay * dtDays;
    while (this.spawnAccumulator >= 1) {
      this.spawnAccumulator -= 1;
      this._spawnPassenger(servedStations);
    }
  }

  _spawnPassenger(servedStationsInput) {
    let servedStations = servedStationsInput;
    if (!servedStations) {
      const connectedIds = new Set();
      for (const ln of Object.values(this.lines)) {
        if (!ln.unlocked) continue;
        for (const stId of ln.stations) {
          if (this.stations[stId]?.unlocked) connectedIds.add(stId);
        }
      }
      servedStations = Object.values(this.stations).filter(
        (s) => s.unlocked && connectedIds.has(s.id)
      );
    }
    if (servedStations.length < 2) return;

    const totalW = servedStations.reduce((s, st) => s + st.demandWeight, 0);
    let r = this.rng() * totalW;
    let origin = servedStations[0];
    for (const st of servedStations) {
      r -= st.demandWeight;
      if (r <= 0) {
        origin = st;
        break;
      }
    }

    if (origin.queue.length >= 14) return;

    const shapes = [...new Set(servedStations.map((s) => s.shape))].filter(
      (sh) => sh !== origin.shape
    );
    if (shapes.length === 0) return;
    const destShape = shapes[Math.floor(this.rng() * shapes.length)];

    origin.queue.push({
      id: 'p_' + this.nextId++,
      destShape,
      waitedDays: 0,
    });
  }

  _updateIncidents(dtDays) {
    // Advance active incidents
    for (let i = this.incidents.length - 1; i >= 0; i--) {
      const inc = this.incidents[i];
      inc.remainingDays -= dtDays * (inc.repairDispatched ? 2.25 : 1.0);
      this.monthStats.delayTicks[inc.category] += dtDays * (inc.busForTrainActive ? 0.35 : 1.0);

      // Trust & punctuality drag from unresolved incidents
      const commsSkill = 1 - this.getSkillLevel('crisis_comms') * 0.12;
      const busMitigation = inc.busForTrainActive ? 0.25 : 1.0;
      const trustDrag =
        (inc.severity === 'high' ? 0.65 : 0.36) * commsSkill * busMitigation * dtDays;
      this.trust = clamp(this.trust - trustDrag, 20, 100);
      if (!inc.busForTrainActive) {
        const punctDrag = (inc.severity === 'high' ? 0.72 : 0.38) * dtDays;
        this.punctuality = clamp(this.punctuality - punctDrag, 35, 99.5);
      }

      if (inc.remainingDays <= 0) {
        this.incidents.splice(i, 1);
        this._clearShuttlesForIncident(inc.id);
        this.totalIncidentsResolved += 1;
        this.emit('incident_resolved', { incident: inc });
      }
    }

    // Spawn new incidents based on delayed systemic risk!
    this.incidentCooldownDays -= dtDays;
    const maxConcurrent = this.monthNumber >= 5 ? 3 : 2;
    if (this.incidentCooldownDays > 0 || this.incidents.length >= maxConcurrent) return;

    const risks = this._computeIncidentRisks();
    const totalDailyProb = risks.signal + risks.maintenance + risks.weather + risks.sickness;
    const stepProb = 1 - Math.exp(-totalDailyProb * dtDays);

    if (this.rng() < stepProb) {
      this._triggerIncidentFromRisks(risks);
      // Cooldown scales gently so crises feel dramatic but manageable
      this.incidentCooldownDays = Math.max(2.6, 5.8 - this.monthNumber * 0.18);
    }
  }

  _computeIncidentRisks() {
    const sensorSkill = 1 - this.getSkillLevel('sensor_grid') * 0.09;
    const nordicSkill = 1 - this.getSkillLevel('nordic_kit') * 0.14;
    const rosterSkill = 1 - this.getSkillLevel('smart_roster') * 0.12;
    const weather = this.getWeatherInfo();
    const prepActive = this.isPrepCounteringWeather();
    const cal = this.getCalendar();

    // 1. Signal & track risk driven directly by infraHealth (delayed effect of infraMaintenance!)
    const infraDeficit = Math.max(0, 92 - this.infraHealth) / 100; // 0..0.82
    const signalRisk =
      (0.012 + Math.pow(infraDeficit, 1.55) * 0.22) *
      (weather.id === 'rain' ? 1.3 : 1.0) *
      sensorSkill;

    // 2. Maintenance / breakdown risk driven directly by vehicleWear!
    const wearFactor = Math.max(0, this.vehicleWear - 12) / 100; // 0..0.86
    const maintRisk = 0.008 + Math.pow(wearFactor, 1.55) * 0.21;

    // 3. Weather-specific risk (freeze, snow, heat, leaves)
    let weatherRisk = 0.003;
    if (weather.id !== 'clear') {
      const prepFactor = prepActive ? 0.22 : 1.0;
      const infraMultiplier = 1 + infraDeficit * 0.9;
      weatherRisk =
        0.048 * (weather.railRisk - 0.85) * prepFactor * nordicSkill * infraMultiplier;
    }

    // 4. Crew sickness risk driven directly by crewFatigue + autumn/winter flu wave!
    const fatigueFactor = Math.max(0, this.crewFatigue - 10) / 100;
    const fluMult = cal.season === 'winter' ? 1.45 : cal.season === 'autumn' ? 1.3 : 0.85;
    const sicknessRisk =
      (0.006 + Math.pow(fatigueFactor, 1.5) * 0.19) * fluMult * rosterSkill;

    return {
      signal: Math.max(0.004, signalRisk),
      maintenance: Math.max(0.004, maintRisk),
      weather: Math.max(0.002, weatherRisk),
      sickness: Math.max(0.003, sicknessRisk),
    };
  }

  _triggerIncidentFromRisks(risks) {
    const entries = [
      ['signal', risks.signal],
      ['maintenance', risks.maintenance],
      ['weather', risks.weather],
      ['sickness', risks.sickness],
    ];
    const sum = entries.reduce((s, [, v]) => s + v, 0);
    let r = this.rng() * sum;
    let cat = 'signal';
    for (const [c, v] of entries) {
      r -= v;
      if (r <= 0) {
        cat = c;
        break;
      }
    }

    // Pick candidate lines (bus lines are immune to signal/rail incidents!)
    const unlockedLines = Object.values(this.lines).filter((l) => {
      const g = this.geometries[l.id];
      return l.unlocked && g && g.stationIds.length >= 2;
    });
    const busyLineIds = new Set(this.incidents.map((i) => i.lineId));
    let candidates = unlockedLines.filter((l) => !busyLineIds.has(l.id));
    if (candidates.length === 0) candidates = unlockedLines;

    if (cat === 'signal' || cat === 'weather') {
      const railCandidates = candidates.filter((l) => l.railVulnerability > 0);
      if (railCandidates.length > 0) candidates = railCandidates;
    }
    if (candidates.length === 0) return;

    const line = candidates[Math.floor(this.rng() * candidates.length)];
    const geom = this.geometries[line.id];
    const segCount = geom.stationDistances.length - 1;
    const segIdx = Math.floor(this.rng() * segCount);
    const stA = geom.stationDistances[segIdx];
    const stB = geom.stationDistances[segIdx + 1];
    const midDist = (stA.distance + stB.distance) * 0.5;
    const midPt = samplePolyline(geom, midDist);

    const template = this._pickIncidentTemplate(cat);
    const diagSkill = 1 - this.getSkillLevel('remote_diag') * 0.11;
    const duration = Math.max(
      2.2,
      template.baseDurationDays * diagSkill * (0.85 + this.rng() * 0.3)
    );

    const causeText = this._explainIncidentCause(template.id, cat, line);

    const incident = {
      id: 'inc_' + this.nextId++,
      templateId: template.id,
      category: template.category,
      title: template.title,
      shortLabel: template.shortLabel,
      severity: template.severity,
      lineId: line.id,
      lineCode: line.code,
      lineColor: line.color,
      fromStationId: stA.stationId,
      toStationId: stB.stationId,
      fromName: this.stations[stA.stationId].name,
      toName: this.stations[stB.stationId].name,
      segStartDist: stA.distance,
      segEndDist: stB.distance,
      x: midPt.x,
      y: midPt.y,
      speedFactor: template.speedFactor,
      totalDays: duration,
      remainingDays: duration,
      causeText,
      repairDispatched: false,
      busForTrainActive: false,
      overtimeUsed: false,
      allowsBusForTrain: template.allowsBusForTrain && line.mode !== 'bus',
      allowsRepair: template.allowsRepair,
      allowsOvertime: template.allowsOvertime,
      repairCost: Math.round((template.repairCost || 0) * diagSkill),
      busForTrainCost: Math.round(
        (template.busForTrainCost || 0) * (1 - this.getSkillLevel('bus_logistics') * 0.14)
      ),
      overtimeCost: template.overtimeCost || 0,
    };

    this.incidents.push(incident);
    this.monthStats.incidentsCount[incident.category] += 1;

    this.pushNotice(
      `⚠ ${incident.title} på ${line.code}`,
      `${incident.fromName}–${incident.toName} · Trykk for tiltak`,
      'alert',
      incident.id
    );
    this.emit('incident_started', { incident });
  }

  _pickIncidentTemplate(category) {
    const w = this.weather;
    if (category === 'weather') {
      if (w === 'freeze' || w === 'snow') return INCIDENT_TEMPLATES.switch_freeze;
      if (w === 'heat') return INCIDENT_TEMPLATES.sun_kink;
      if (w === 'leaves') return INCIDENT_TEMPLATES.slippery_rails;
      return INCIDENT_TEMPLATES.signal_fault;
    }
    if (category === 'maintenance') {
      return this.vehicleWear > 45 || this.rng() < 0.55
        ? INCIDENT_TEMPLATES.train_breakdown
        : INCIDENT_TEMPLATES.door_fault;
    }
    if (category === 'sickness') {
      return INCIDENT_TEMPLATES.crew_sickness;
    }
    return INCIDENT_TEMPLATES.signal_fault;
  }

  _explainIncidentCause(templateId, category, line) {
    const w = this.getWeatherInfo();
    const infra = Math.round(this.infraHealth);
    const wear = Math.round(this.vehicleWear);
    const fat = Math.round(this.crewFatigue);

    if (category === 'signal') {
      if (this.policyTracker.lowInfraDays >= 10) {
        return `Lavt sporvedlikehold over tid (tilstand ${infra}%)${w.id !== 'clear' ? ` forsterket av ${w.name.toLowerCase()}` : ''}.`;
      }
      return `Infrastruktur-tilstand på ${infra}%${!line.doubleTrack ? ' på enkeltspor skaper følgefeil.' : '.'}`;
    }
    if (category === 'maintenance') {
      if (this.policyTracker.lowVehDays >= 10) {
        return `Sparebluss på materiell-vedlikehold bygget opp ${wear}% slitasje i flåten.`;
      }
      return `Akkumulert materiellslitasje (${wear}%) utløste komponentfeil på ${line.code}.`;
    }
    if (category === 'weather') {
      const prepMissing = !this.isPrepCounteringWeather();
      if (templateId === 'switch_freeze') {
        return `${w.name} frøs sporveksel${prepMissing ? ' uten aktiv vekselvarme' : ''} (sporhelse ${infra}%).`;
      }
      if (templateId === 'sun_kink') {
        return `Hetebølge utvidet slitte skinner${prepMissing ? ' uten solslyng-overvåking' : ''} (sporhelse ${infra}%).`;
      }
      if (templateId === 'slippery_rails') {
        return `Vått løv på skinner${prepMissing ? ' uten løvrydding' : ''} reduserer bremseeffekt.`;
      }
      return `${w.name} skaper avvik på ${line.name}.`;
    }
    if (category === 'sickness') {
      if (this.policyTracker.tightStaffDays >= 10) {
        return `Stram turnus over tid ga ${fat}% utmattelse og utløste sykefravær.`;
      }
      const cal = this.getCalendar();
      return `Sykdomsbølge i ${cal.seasonNo.toLowerCase()}sesongen med ${fat}% bemanningsbelastning.`;
    }
    return `Driftsavvik på ${line.code}.`;
  }

  _updateVehicles(dtDays) {
    const ertmsSpeed = 1 + this.getSkillLevel('ertms_block') * 0.07;
    const rippleReduction = 1 - this.getSkillLevel('ertms_block') * 0.13;
    const dwellReduction = 1 - this.getSkillLevel('fast_boarding') * 0.13;
    const nordicSkill = 1 - this.getSkillLevel('nordic_kit') * 0.14;
    const weather = this.getWeatherInfo();
    const prepActive = this.isPrepCounteringWeather();

    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i];
      if (v.temporary) {
        v.daysLeft -= dtDays;
        if (v.daysLeft <= 0) {
          this.vehicles.splice(i, 1);
          continue;
        }
      }

      const line = this.lines[v.lineId];
      const geom = this.geometries[v.lineId];
      if (!line || !geom || geom.totalLength <= 0) continue;

      if (v.dwell > 0) {
        v.dwell -= dtDays;
        continue;
      }

      // Calculate effective speed considering weather, double-track, and active incidents
      let weatherPenalty = 1 - weather.speedFactor;
      if (prepActive) weatherPenalty *= 0.25;
      weatherPenalty *= line.weatherVulnerability * nordicSkill;
      let speedMult = 1 - weatherPenalty;

      if (line.doubleTrack) speedMult *= 1.12;
      speedMult *= ertmsSpeed;

      let isDelayed = weatherPenalty > 0.08;
      const lineInc = this.incidents.find((inc) => inc.lineId === v.lineId);
      if (lineInc) {
        const inSegment =
          v.distance >= lineInc.segStartDist - 25 && v.distance <= lineInc.segEndDist + 25;
        const repairBoost = lineInc.repairDispatched ? 0.22 : 0;
        if (inSegment) {
          speedMult *= Math.min(0.85, lineInc.speedFactor + repairBoost);
          isDelayed = true;
        } else if (!line.doubleTrack) {
          // Single-track ripple delay (følgefeil!)
          const ripplePenalty = (1 - lineInc.speedFactor) * 0.52 * rippleReduction;
          speedMult *= Math.max(0.32, 1 - ripplePenalty);
          isDelayed = true;
        }
      }
      v.delayed = isDelayed;

      const moveDist = line.baseSpeed * speedMult * dtDays * 3.6;
      const prevDist = v.distance;
      let nextDist = prevDist + moveDist * v.direction;

      // Check if we crossed a station anchor
      const crossedIdx = this._findCrossedStation(geom, prevDist, nextDist, v.direction);

      if (line.loop) {
        if (nextDist >= geom.totalLength) {
          nextDist -= geom.totalLength;
        } else if (nextDist < 0) {
          nextDist += geom.totalLength;
        }
      } else {
        if (nextDist >= geom.totalLength) {
          nextDist = geom.totalLength;
          v.direction = -1;
        } else if (nextDist <= 0) {
          nextDist = 0;
          v.direction = 1;
        }
      }

      v.distance = nextDist;

      if (crossedIdx !== -1 && crossedIdx !== v.lastStationIdx) {
        v.lastStationIdx = crossedIdx;
        const anchor = geom.stationDistances[crossedIdx];
        v.distance = anchor.distance;
        this._handleStationStop(v, line, anchor.stationId, dwellReduction);
      }
    }
  }

  _findCrossedStation(geom, prevDist, nextDist, dir) {
    const anchors = geom.stationDistances;
    if (dir > 0) {
      for (let i = 0; i < anchors.length; i++) {
        if (anchors[i].distance > prevDist && anchors[i].distance <= nextDist) {
          return i;
        }
      }
    } else {
      for (let i = anchors.length - 1; i >= 0; i--) {
        if (anchors[i].distance < prevDist && anchors[i].distance >= nextDist) {
          return i;
        }
      }
    }
    return -1;
  }

  _handleStationStop(vehicle, line, stationId, dwellReduction) {
    const station = this.stations[stationId];
    if (!station) return;

    const lineShapes = new Set(
      this.geometries[line.id].stationIds.map((id) => this.stations[id]?.shape)
    );

    let unloaded = 0;
    let boarded = 0;

    // 1. Unload passengers who reached their destination shape OR are transferring at Sentralen
    for (let i = vehicle.passengers.length - 1; i >= 0; i--) {
      const p = vehicle.passengers[i];
      if (p.destShape === station.shape) {
        vehicle.passengers.splice(i, 1);
        unloaded += 1;
        this._recordPassengerDelivery(p, vehicle.delayed);
      } else if (station.hub && !lineShapes.has(p.destShape) && station.queue.length < 12) {
        // Transfer at hub!
        vehicle.passengers.splice(i, 1);
        station.queue.push(p);
        unloaded += 1;
      }
    }

    // 2. Board waiting passengers who can use this line (or ride to Sentralen hub to transfer)
    const cap = this.getVehicleCapacity(line);
    const hasHub = this.geometries[line.id].stationIds.includes('sentralen');
    for (let i = 0; i < station.queue.length && vehicle.passengers.length < cap; ) {
      const p = station.queue[i];
      const direct = lineShapes.has(p.destShape);
      const viaHub = !direct && hasHub && !station.hub;
      if (direct || viaHub) {
        station.queue.splice(i, 1);
        vehicle.passengers.push(p);
        boarded += 1;
      } else {
        i++;
      }
    }

    // Brief realistic dwell time
    const baseDwell = 0.09 + (unloaded + boarded) * 0.022;
    vehicle.dwell = baseDwell * dwellReduction;
    if (unloaded > 0) {
      this.emit('passenger_delivered', { count: unloaded, stationId, lineId: line.id });
    }
  }

  _recordPassengerDelivery(passenger, vehicleDelayed) {
    const fareYield = 1 + this.getSkillLevel('fare_yield') * 0.11;
    const epYield = 1 + this.getSkillLevel('fare_yield') * 0.08;
    const isOnTime = !vehicleDelayed && passenger.waitedDays < 5.5;

    const ticketKr = 1.55 * fareYield;
    this.budget += ticketKr;
    this.monthStats.ticketRevenue += ticketKr;
    this.monthStats.delivered += 1;
    this.totalPassengersDelivered += 1;

    if (isOnTime) {
      this.monthStats.onTimeDeliveries += 1;
      this.punctuality = clamp(this.punctuality * 0.98 + 99 * 0.02, 35, 99.5);
      this.trust = clamp(this.trust + 0.1, 20, 100);
      this.ep += 0.15 * epYield;
    } else {
      this.monthStats.delayedDeliveries += 1;
      this.punctuality = clamp(this.punctuality * 0.975 + 52 * 0.025, 35, 99.5);
      this.ep += 0.04 * epYield;
    }
  }

  _updateShuttles(dtDays) {
    const busCapBonus = 1 + this.getSkillLevel('bus_logistics') * 0.2;
    const cap = Math.round(5 * busCapBonus);

    for (const sh of this.shuttles) {
      sh.t += sh.dir * dtDays * 0.95;
      if (sh.t >= 1) {
        sh.t = 1;
        sh.dir = -1;
        this._shuttleExchange(sh, sh.toStationId, cap);
      } else if (sh.t <= 0) {
        sh.t = 0;
        sh.dir = 1;
        this._shuttleExchange(sh, sh.fromStationId, cap);
      }
    }
  }

  _shuttleExchange(shuttle, stationId, cap) {
    const st = this.stations[stationId];
    if (!st) return;
    // Unload
    while (shuttle.passengers.length > 0) {
      const p = shuttle.passengers.pop();
      if (p.destShape === st.shape) {
        this._recordPassengerDelivery(p, false);
      } else if (st.queue.length < 13) {
        st.queue.push(p);
      }
    }
    // Board stranded passengers to relieve crowding!
    while (shuttle.passengers.length < cap && st.queue.length > 0) {
      const p = st.queue.shift();
      shuttle.passengers.push(p);
    }
  }

  _clearShuttlesForIncident(incidentId) {
    this.shuttles = this.shuttles.filter((s) => s.incidentId !== incidentId);
  }

  _updateStationCrowding(dtDays) {
    const commsSkill = 1 - this.getSkillLevel('crisis_comms') * 0.12;
    for (const st of Object.values(this.stations)) {
      if (!st.unlocked) continue;
      for (const p of st.queue) {
        p.waitedDays += dtDays;
      }
      if (st.queue.length >= 9) {
        const pressure = (st.queue.length - 8) * 0.04 * dtDays;
        st.crowding = clamp(st.crowding + pressure, 0, 1);
        if (st.crowding > 0.6) {
          this.punctuality = clamp(this.punctuality - 0.24 * dtDays, 35, 99.5);
          this.trust = clamp(this.trust - 0.45 * commsSkill * dtDays, 20, 100);
        }
      } else {
        st.crowding = clamp(st.crowding - 0.22 * dtDays, 0, 1);
      }
    }
  }

  _completeMonth() {
    this.dayOfMonth = 1;
    const proj = this.getMonthlyProjection();
    const subsidy = this._computeSubsidy(this.punctuality);
    const fixedExpenses = proj.totalExpenses;
    const ticketRev = Math.round(this.monthStats.ticketRevenue);
    const incidentSpend = Math.round(this.monthStats.incidentSpend);

    // Apply monthly settlement (tickets were credited live; now add subsidy and deduct fixed expenses)
    this.budget += subsidy - fixedExpenses;

    // Monthly EP bonus from punctuality
    const epBonus =
      this.punctuality >= 92
        ? 14
        : this.punctuality >= 85
          ? 10
          : this.punctuality >= 75
            ? 6
            : 3;
    this.ep += epBonus;

    // Build delay cause breakdown percentages
    const dt = this.monthStats.delayTicks;
    const totalDelay = dt.signal + dt.maintenance + dt.weather + dt.sickness;
    const breakdown = {
      signal: totalDelay > 0 ? Math.round((dt.signal / totalDelay) * 100) : 0,
      maintenance: totalDelay > 0 ? Math.round((dt.maintenance / totalDelay) * 100) : 0,
      weather: totalDelay > 0 ? Math.round((dt.weather / totalDelay) * 100) : 0,
      sickness: totalDelay > 0 ? Math.round((dt.sickness / totalDelay) * 100) : 0,
    };

    const insight = this._generateMonthlyInsight(breakdown, totalDelay);
    const cal = this.getCalendar();

    const report = {
      monthNumber: this.monthNumber,
      monthName: cal.monthName,
      year: cal.year,
      punctuality: Math.round(this.punctuality),
      delivered: this.monthStats.delivered,
      ticketRevenue: ticketRev,
      subsidy,
      fixedExpenses,
      incidentSpend,
      netResult: ticketRev + subsidy - fixedExpenses - incidentSpend,
      epBonus,
      breakdown,
      hasDelays: totalDelay > 0.1,
      insight,
    };

    this.lastReport = report;
    this.reportHistory.unshift(report);
    if (this.reportHistory.length > 12) this.reportHistory.pop();

    // Advance calendar
    this.monthNumber += 1;
    this._unlockStationsForMonth(this.monthNumber);
    this.monthStats = this._freshMonthStats();

    this.emit('month_completed', { report });
  }

  _generateMonthlyInsight(breakdown, totalDelay) {
    if (totalDelay < 0.2) {
      return 'Plettfri drift denne måneden! Stabilt vedlikehold ga høy punktlighetsbonus.';
    }
    const entries = Object.entries(breakdown).sort((a, b) => b[1] - a[1]);
    const [topCat] = entries[0];
    if (topCat === 'signal') {
      return `Signal- og sporfeil sto for størst forsinkelse (${breakdown.signal}%). Forebyggende sporvedlikehold eller Sensorteknologi vil lønne seg.`;
    }
    if (topCat === 'maintenance') {
      return `Materiellslitasje (${Math.round(this.vehicleWear)}%) dominerte avvikene. Økt materiell-vedlikehold kutter togstans på sikt.`;
    }
    if (topCat === 'weather') {
      return `Værforhold skapte flest forsinkelser (${breakdown.weather}%). Husk sesongberedskap før neste væromslag.`;
    }
    return `Sykefravær og bemanningspress sto for ${breakdown.sickness}% av avvikene. Smartere turnus eller Reservepool demper effekten.`;
  }

  _unlockStationsForMonth(monthNum) {
    let changed = false;
    for (const st of Object.values(this.stations)) {
      if (!st.unlocked && st.unlockedAtMonth <= monthNum) {
        st.unlocked = true;
        changed = true;
        this.pushNotice(
          `🏙 Ny stasjon åpnet: ${st.name}`,
          'Byen vokser – økt trafikk i kollektivnettet!',
          'good'
        );
      }
    }
    if (changed) {
      this._rebuildGeometries();
    }
  }

  // ===== PLAYER ACTIONS =====

  setSpeed(speed) {
    this.speed = clamp(speed, 0, 3);
  }

  setPolicy(policyId, optionId) {
    if (!POLICIES_DEF[policyId]) return false;
    if (!POLICIES_DEF[policyId].options.some((o) => o.id === optionId)) return false;
    this.policies[policyId] = optionId;
    this.emit('policy_changed', { policyId, optionId });
    return true;
  }

  togglePrep(prepId) {
    if (!(prepId in this.preps)) return false;
    this.preps[prepId] = !this.preps[prepId];
    this.emit('prep_changed', { prepId, active: this.preps[prepId] });
    return true;
  }

  dispatchRepair(incidentId) {
    const inc = this.incidents.find((i) => i.id === incidentId);
    if (!inc || !inc.allowsRepair || inc.repairDispatched) return false;
    if (this.budget < inc.repairCost) return false;

    this.budget -= inc.repairCost;
    this.monthStats.incidentSpend += inc.repairCost;
    inc.repairDispatched = true;
    inc.remainingDays = Math.max(0.8, inc.remainingDays * 0.55);
    this.ep += 3;
    this.pushNotice('🔧 Beredskapsteam sendt', `${inc.title} på ${inc.lineCode} rettes raskere.`, 'good');
    this.emit('action_taken', { kind: 'repair', incidentId });
    return true;
  }

  deployBusForTrain(incidentId) {
    const inc = this.incidents.find((i) => i.id === incidentId);
    if (!inc || !inc.allowsBusForTrain || inc.busForTrainActive) return false;
    if (this.budget < inc.busForTrainCost) return false;

    this.budget -= inc.busForTrainCost;
    this.monthStats.incidentSpend += inc.busForTrainCost;
    inc.busForTrainActive = true;
    this.ep += 2;

    // Spawn 2 animated Buss-for-tog shuttle buses along the affected stretch!
    for (let k = 0; k < 2; k++) {
      this.shuttles.push({
        id: 'sh_' + this.nextId++,
        incidentId: inc.id,
        fromStationId: inc.fromStationId,
        toStationId: inc.toStationId,
        t: k * 0.5,
        dir: k === 0 ? 1 : -1,
        passengers: [],
      });
    }

    this.pushNotice(
      '🚌 Buss for tog aktivert',
      `Skyttelbuss kjører ${inc.fromName} ↔ ${inc.toName}.`,
      'good'
    );
    this.emit('action_taken', { kind: 'bus_for_train', incidentId });
    return true;
  }

  dispatchOvertime(incidentId) {
    const inc = this.incidents.find((i) => i.id === incidentId);
    if (!inc || !inc.allowsOvertime || inc.overtimeUsed) return false;

    const usingReserve = this.policies.staffing === 'generous';
    const cost = usingReserve ? 0 : inc.overtimeCost;
    if (this.budget < cost) return false;

    this.budget -= cost;
    this.monthStats.incidentSpend += cost;
    inc.overtimeUsed = true;
    inc.remainingDays = 0.25; // Clears almost immediately!

    if (!usingReserve) {
      // Delayed consequence: overtime pushes fatigue up!
      this.crewFatigue = clamp(this.crewFatigue + 9, 0, 98);
      this.pushNotice(
        '⏱ Ekstra overtid innkalt',
        'Avgangene reddes nå, men utmattelsen steg (+9%).',
        'info'
      );
    } else {
      this.pushNotice(
        '👥 Reservepool satt inn',
        'Vikarer dekket sykefraværet uten overtid eller kostnad!',
        'good'
      );
    }
    this.ep += 2;
    this.emit('action_taken', { kind: 'overtime', incidentId });
    return true;
  }

  unlockLine(lineId) {
    const line = this.lines[lineId];
    if (!line || line.unlocked) return false;
    if (this.budget < line.unlockCost) return false;

    this.budget -= line.unlockCost;
    line.unlocked = true;
    line.vehicleCount = line.baseVehicles;
    // Unlock at least 2 stations on this line if needed
    let unlockedCount = line.stations.filter((id) => this.stations[id]?.unlocked).length;
    if (unlockedCount < 2) {
      for (const id of line.stations) {
        if (this.stations[id] && !this.stations[id].unlocked) {
          this.stations[id].unlocked = true;
          unlockedCount++;
          if (unlockedCount >= 2) break;
        }
      }
    }
    this._rebuildGeometries();
    this._syncLineVehicles(lineId);
    this.ep += 5;
    this.pushNotice(`🚆 Ny linje åpnet: ${line.code}`, `${line.name} er i drift!`, 'good');
    this.emit('line_unlocked', { lineId });
    return true;
  }

  buyVehicle(lineId) {
    const line = this.lines[lineId];
    if (!line || !line.unlocked || line.vehicleCount >= line.maxVehicles) return false;
    if (this.budget < line.vehicleCost) return false;

    this.budget -= line.vehicleCost;
    line.vehicleCount += 1;
    this._syncLineVehicles(lineId);
    this.emit('vehicle_bought', { lineId });
    return true;
  }

  upgradeDoubleTrack(lineId) {
    const line = this.lines[lineId];
    if (!line || !line.unlocked || line.doubleTrack) return false;
    if (this.budget < line.doubleTrackCost) return false;

    this.budget -= line.doubleTrackCost;
    line.doubleTrack = true;
    this.ep += 4;
    this.pushNotice(
      `⇄ ${line.doubleTrackLabel || 'Dobbeltspor'} på ${line.code}`,
      'Følgefeil redusert og høyere topphastighet!',
      'good'
    );
    this.emit('track_upgraded', { lineId });
    return true;
  }

  dispatchRushVehicle(lineId) {
    const line = this.lines[lineId];
    const geom = this.geometries[lineId];
    if (!line || !line.unlocked || !geom || geom.totalLength <= 0) return false;
    const cost = 18;
    if (this.budget < cost) return false;

    this.budget -= cost;
    this.monthStats.incidentSpend += cost;
    // Slight wear & fatigue trade-off
    this.vehicleWear = clamp(this.vehicleWear + 2.5, 0, 98);
    this.crewFatigue = clamp(this.crewFatigue + 2.5, 0, 98);

    this.vehicles.push({
      id: 'v_rush_' + this.nextId++,
      lineId,
      distance: 15,
      direction: 1,
      dwell: 0,
      lastStationIdx: -1,
      passengers: [],
      delayed: false,
      temporary: true,
      daysLeft: 10,
    });
    this.pushNotice(
      `⚡ Ekstra avgang på ${line.code}`,
      'Kjører i 10 dager (+2.5% slitasje/utmattelse).',
      'info'
    );
    this.emit('action_taken', { kind: 'rush', lineId });
    return true;
  }

  upgradeSkill(skillId) {
    const def = SKILLS_DEF.find((s) => s.id === skillId);
    if (!def) return false;
    const current = this.getSkillLevel(skillId);
    if (current >= def.maxLevel) return false;

    const { ep, kr } = getSkillCost(def, current);
    if (this.ep < ep || this.budget < kr) return false;

    this.ep -= ep;
    this.budget -= kr;
    this.skills[skillId] = current + 1;
    this.emit('skill_upgraded', { skillId, level: current + 1 });
    return true;
  }

  pushNotice(title, body, tone = 'info', incidentId = null) {
    this.notifications.unshift({
      id: 'n_' + this.nextId++,
      title,
      body,
      tone,
      incidentId,
      createdAt: Date.now(),
    });
    if (this.notifications.length > 6) this.notifications.pop();
    this.emit('notice', this.notifications[0]);
  }

  // ===== PERSISTENCE =====

  serialize() {
    return JSON.stringify({
      version: 1,
      totalDays: this.totalDays,
      monthNumber: this.monthNumber,
      dayOfMonth: this.dayOfMonth,
      dayProgress: this.dayProgress,
      budget: this.budget,
      ep: this.ep,
      totalPassengersDelivered: this.totalPassengersDelivered,
      totalIncidentsResolved: this.totalIncidentsResolved,
      punctuality: this.punctuality,
      trust: this.trust,
      vehicleWear: this.vehicleWear,
      infraHealth: this.infraHealth,
      crewFatigue: this.crewFatigue,
      policies: this.policies,
      preps: this.preps,
      policyTracker: this.policyTracker,
      weather: this.weather,
      weatherDaysLeft: this.weatherDaysLeft,
      skills: this.skills,
      stations: Object.fromEntries(
        Object.entries(this.stations).map(([id, s]) => [
          id,
          { unlocked: s.unlocked, queue: s.queue, crowding: s.crowding },
        ])
      ),
      lines: Object.fromEntries(
        Object.entries(this.lines).map(([id, l]) => [
          id,
          { unlocked: l.unlocked, vehicleCount: l.vehicleCount, doubleTrack: l.doubleTrack },
        ])
      ),
      incidents: this.incidents,
      shuttles: this.shuttles,
      monthStats: this.monthStats,
      lastReport: this.lastReport,
      reportHistory: this.reportHistory,
    });
  }

  deserialize(jsonStr) {
    try {
      const data = JSON.parse(jsonStr);
      if (!data || data.version !== 1) return false;
      this.reset();
      this.totalDays = data.totalDays ?? 0;
      this.monthNumber = data.monthNumber ?? 1;
      this.dayOfMonth = data.dayOfMonth ?? 1;
      this.dayProgress = data.dayProgress ?? 0;
      this.budget = data.budget ?? 260;
      this.ep = data.ep ?? 12;
      this.totalPassengersDelivered = data.totalPassengersDelivered ?? 0;
      this.totalIncidentsResolved = data.totalIncidentsResolved ?? 0;
      this.punctuality = data.punctuality ?? 94;
      this.trust = data.trust ?? 88;
      this.vehicleWear = data.vehicleWear ?? 20;
      this.infraHealth = data.infraHealth ?? 84;
      this.crewFatigue = data.crewFatigue ?? 16;
      if (data.policies) this.policies = { ...this.policies, ...data.policies };
      if (data.preps) this.preps = { ...this.preps, ...data.preps };
      if (data.policyTracker) this.policyTracker = { ...this.policyTracker, ...data.policyTracker };
      this.weather = data.weather ?? 'clear';
      this.weatherDaysLeft = data.weatherDaysLeft ?? 6;
      if (data.skills) this.skills = { ...this.skills, ...data.skills };

      if (data.stations) {
        for (const [id, stData] of Object.entries(data.stations)) {
          if (this.stations[id]) {
            this.stations[id].unlocked = !!stData.unlocked;
            this.stations[id].queue = Array.isArray(stData.queue) ? stData.queue : [];
            this.stations[id].crowding = stData.crowding ?? 0;
          }
        }
      }
      if (data.lines) {
        for (const [id, lData] of Object.entries(data.lines)) {
          if (this.lines[id]) {
            this.lines[id].unlocked = !!lData.unlocked;
            this.lines[id].vehicleCount = lData.vehicleCount ?? 0;
            this.lines[id].doubleTrack = !!lData.doubleTrack;
          }
        }
      }
      this.vehicles = [];
      this._rebuildGeometries();
      for (const ln of Object.values(this.lines)) {
        if (ln.unlocked) this._syncLineVehicles(ln.id);
      }

      this.incidents = Array.isArray(data.incidents) ? data.incidents : [];
      this.shuttles = Array.isArray(data.shuttles) ? data.shuttles : [];
      if (data.monthStats) this.monthStats = { ...this._freshMonthStats(), ...data.monthStats };
      this.lastReport = data.lastReport ?? null;
      this.reportHistory = Array.isArray(data.reportHistory) ? data.reportHistory : [];
      return true;
    } catch {
      return false;
    }
  }
}
