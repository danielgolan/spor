// SPOR entrypoint – wires simulation, renderer, sound, UI, and localStorage auto-save

import { SporSimulation } from './simulation.js';
import { MapRenderer } from './renderer.js';
import { SoundEngine } from './audio.js';
import { SporUI } from './ui.js';

const SAVE_KEY = 'spor_save_v1';
const PREFS_KEY = 'spor_prefs_v1';

const sim = new SporSimulation();
const canvas = document.getElementById('map-canvas');
const renderer = new MapRenderer(canvas);
const sound = new SoundEngine();

function saveGame() {
  try {
    localStorage.setItem(SAVE_KEY, sim.serialize());
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

function savePrefs(ui) {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        darkMode: ui.darkMode,
        muted: sound.muted,
        welcomed: true,
      })
    );
  } catch {
    // Ignore
  }
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const ui = new SporUI(sim, renderer, sound, {
  onPrefsChanged: () => savePrefs(ui),
  onStarted: () => {
    savePrefs(ui);
    saveGame();
  },
  onReset: () => {
    try {
      localStorage.removeItem(SAVE_KEY);
    } catch {
      // Ignore
    }
    sim.reset();
    ui.closeSheet();
    ui.unreadReport = false;
    ui.switchTab('map');
    ui.refreshAll();
    saveGame();
  },
});

// Restore saved preferences
const prefs = loadPrefs();
if (prefs) {
  if (prefs.darkMode) ui.setDarkMode(true);
  if (prefs.muted) {
    sound.setMuted(true);
    document.getElementById('btn-mute').textContent = '🔇';
  }
}

// Restore saved simulation or show clean welcome banner
let loadedSave = false;
try {
  const saved = localStorage.getItem(SAVE_KEY);
  if (saved) {
    loadedSave = sim.deserialize(saved);
  }
} catch {
  loadedSave = false;
}

ui.refreshAll();
if (!loadedSave && (!prefs || !prefs.welcomed)) {
  ui.showWelcome();
}

// Main 60fps animation & simulation loop
let lastTs = performance.now();
let uiAccum = 0;
let saveAccum = 0;

function frame(ts) {
  const dt = Math.min(0.1, (ts - lastTs) / 1000);
  lastTs = ts;

  sim.step(dt);
  renderer.render(sim, dt);

  uiAccum += dt;
  if (uiAccum >= 0.25) {
    uiAccum = 0;
    ui.tickUI();
  }

  saveAccum += dt;
  if (saveAccum >= 5.0) {
    saveAccum = 0;
    saveGame();
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
window.addEventListener('beforeunload', saveGame);
