import test from 'node:test';
import assert from 'node:assert/strict';
import { SporSimulation } from '../src/simulation.js';

function makeSeededRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('Delayed causality: cutting maintenance saves money initially but causes higher wear, lower infra health, and more incidents later', () => {
  const lowSim = new SporSimulation({ rng: makeSeededRng(101) });
  lowSim.setPolicy('vehicleMaintenance', 'low');
  lowSim.setPolicy('infraMaintenance', 'low');

  const proSim = new SporSimulation({ rng: makeSeededRng(101) });
  proSim.setPolicy('vehicleMaintenance', 'proactive');
  proSim.setPolicy('infraMaintenance', 'proactive');

  // Proactive costs significantly more per month upfront
  const lowProj = lowSim.getMonthlyProjection();
  const proProj = proSim.getMonthlyProjection();
  assert.ok(
    proProj.vehicleMaintCost + proProj.infraMaintCost >
      lowProj.vehicleMaintCost + lowProj.infraMaintCost,
    'Proactive maintenance should cost more per month upfront'
  );

  // Advance 90 simulated days (3 months)
  let lowIncidents = 0;
  let proIncidents = 0;
  lowSim.onEvent((t) => {
    if (t === 'incident_started') lowIncidents++;
  });
  proSim.onEvent((t) => {
    if (t === 'incident_started') proIncidents++;
  });

  lowSim.advanceDays(90);
  proSim.advanceDays(90);

  assert.ok(lowSim.vehicleWear > proSim.vehicleWear + 25, `Expected higher wear (${lowSim.vehicleWear} vs ${proSim.vehicleWear})`);
  assert.ok(lowSim.infraHealth < proSim.infraHealth - 25, `Expected lower infraHealth (${lowSim.infraHealth} vs ${proSim.infraHealth})`);
  assert.ok(lowIncidents > proIncidents, `Expected more incidents under low maintenance (${lowIncidents} vs ${proIncidents})`);
});

test('Staffing policy affects fatigue and Reservepool resolves sickness for free without fatigue', () => {
  const tightSim = new SporSimulation({ rng: makeSeededRng(7) });
  tightSim.setPolicy('staffing', 'tight');
  tightSim.advanceDays(45);

  const genSim = new SporSimulation({ rng: makeSeededRng(7) });
  genSim.setPolicy('staffing', 'generous');
  genSim.advanceDays(45);

  assert.ok(tightSim.crewFatigue > genSim.crewFatigue + 20, 'Tight staffing should accumulate fatigue');

  // Simulate crew sickness incident on generous staffing
  genSim.incidents.push({
    id: 'inc_test_sick',
    templateId: 'crew_sickness',
    category: 'sickness',
    title: 'Sykefravær blant mannskap',
    shortLabel: 'Sykdom',
    severity: 'medium',
    lineId: 'L1',
    lineCode: 'L1',
    lineColor: '#D63B3B',
    fromStationId: 'fjordvik',
    toStationId: 'sentralen',
    fromName: 'Fjordvik',
    toName: 'Sentralen',
    segStartDist: 0,
    segEndDist: 200,
    x: 350,
    y: 850,
    speedFactor: 0.42,
    totalDays: 5,
    remainingDays: 5,
    causeText: 'Test',
    repairDispatched: false,
    busForTrainActive: false,
    overtimeUsed: false,
    allowsBusForTrain: true,
    allowsRepair: false,
    allowsOvertime: true,
    repairCost: 0,
    busForTrainCost: 18,
    overtimeCost: 24,
  });

  const budgetBefore = genSim.budget;
  const fatigueBefore = genSim.crewFatigue;
  assert.equal(genSim.dispatchOvertime('inc_test_sick'), true);
  assert.equal(genSim.budget, budgetBefore, 'Reservepool should resolve sickness at 0 kr');
  assert.equal(genSim.crewFatigue, fatigueBefore, 'Reservepool should not add fatigue');
});

test('Buss for tog spawns shuttles and incremental skills apply real bonuses', () => {
  const sim = new SporSimulation({ rng: makeSeededRng(33) });
  sim.ep = 50;
  sim.budget = 500;

  const baseCap = sim.getVehicleCapacity(sim.lines.L1);
  assert.equal(sim.upgradeSkill('double_decker'), true);
  assert.equal(sim.getVehicleCapacity(sim.lines.L1), baseCap + 2);

  const maintBefore = sim.getMonthlyProjection().vehicleMaintCost;
  assert.equal(sim.upgradeSkill('lean_workshop'), true);
  const maintAfter = sim.getMonthlyProjection().vehicleMaintCost;
  assert.ok(maintAfter < maintBefore, 'Effektivt verksted should lower monthly maintenance cost');

  // Add a signal fault and deploy Buss for tog
  sim.incidents.push({
    id: 'inc_sig',
    templateId: 'signal_fault',
    category: 'signal',
    title: 'Signalfeil',
    shortLabel: 'Signalfeil',
    severity: 'high',
    lineId: 'L1',
    lineCode: 'L1',
    lineColor: '#D63B3B',
    fromStationId: 'sentralen',
    toStationId: 'nordby',
    fromName: 'Sentralen',
    toName: 'Nordby',
    segStartDist: 200,
    segEndDist: 600,
    x: 475,
    y: 545,
    speedFactor: 0.16,
    totalDays: 5,
    remainingDays: 5,
    causeText: 'Test',
    repairDispatched: false,
    busForTrainActive: false,
    overtimeUsed: false,
    allowsBusForTrain: true,
    allowsRepair: true,
    allowsOvertime: false,
    repairCost: 32,
    busForTrainCost: 20,
    overtimeCost: 0,
  });

  assert.equal(sim.deployBusForTrain('inc_sig'), true);
  assert.equal(sim.shuttles.length, 2, 'Buss for tog should spawn 2 shuttle vehicles');
});

test('Monthly settlement unlocks new stations, creates reports, and serializes cleanly', () => {
  const sim = new SporSimulation({ rng: makeSeededRng(55) });
  assert.equal(sim.stations.hoyden.unlocked, false);

  sim.advanceDays(35);
  assert.ok(sim.monthNumber >= 2);
  assert.ok(sim.lastReport !== null, 'Monthly report should be generated');
  assert.equal(sim.stations.hoyden.unlocked, true, 'Høyden should unlock in Month 2');
  assert.ok(sim.totalPassengersDelivered > 10, 'Passengers should be delivered');

  const snapshot = sim.serialize();
  const restored = new SporSimulation({ rng: makeSeededRng(55) });
  assert.equal(restored.deserialize(snapshot), true);
  assert.equal(restored.monthNumber, sim.monthNumber);
  assert.equal(Math.round(restored.budget), Math.round(sim.budget));
  assert.equal(restored.totalPassengersDelivered, sim.totalPassengersDelivered);
});
