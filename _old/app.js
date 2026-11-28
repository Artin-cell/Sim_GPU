/* GPU Simulator — Main Application Entry Point */
import './data.js';
import './log.js';
import './state.js';
import './deif-panel.js';
import './cell-scheme.js';
import './datacenter.js';

const State = GPU.State;
const Log = GPU.Log;

// UI elements
const progressFill = document.querySelector('.progress-fill');
const stepLabel = document.getElementById('current-step-label');
const simTime = document.getElementById('sim-time');
const btnRestart = document.getElementById('btn-restart');
const btnClearLog = document.getElementById('btn-clear-log');
const btnDownloadLog = document.getElementById('btn-download-log');
const eventLog = document.getElementById('event-log');

let unsubState = null;
let unsubLog = null;
let timeTimer = null;

function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds * 10) % 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${ms}`;
}

function renderLogEntry(entry) {
  if (entry.type === 'clear') {
    eventLog.innerHTML = '';
    return;
  }
  const div = document.createElement('div');
  div.className = `log-entry ${entry.type}`;
  const time = new Date(entry.time).toLocaleTimeString('ru-RU', { hour12: false }) + '.' + String(new Date(entry.time).getMilliseconds()).padStart(3, '0');
  div.innerHTML = `<span class="log-time">[${time}]</span>${entry.message}`;
  eventLog.insertBefore(div, eventLog.firstChild);
  while (eventLog.children.length > 200) eventLog.lastChild.remove();
}

function updateUI(snap) {
  // Progress bar
  const pct = (snap.progress / 15) * 100;
  progressFill.style.width = `${pct}%`;
  progressFill.parentElement.setAttribute('aria-valuenow', snap.progress);

  // Step label
  stepLabel.textContent = `Шаг ${snap.progress}: ${snap.stepName}`;

  // Sim time
  simTime.textContent = formatTime(snap.elapsed);
}

function init() {
  // Initialize modules
  State.init();
  GPU.DeifPanel.init();
  GPU.CellScheme.init();
  GPU.DataCenter.init();

  // Subscribe to state
  unsubState = State.subscribe((snap) => {
    updateUI(snap);
  });

  // Subscribe to log
  unsubLog = Log.subscribe(renderLogEntry);

  // Render existing log entries
  Log.getAll().forEach(renderLogEntry);

  // Restart button
  btnRestart.addEventListener('click', () => {
    if (confirm('Сбросить сценарий и начать заново?')) {
      State.resetToIdle();
      Log.info('=== НОВЫЙ СЦЕНАРИЙ ===');
    }
  });

  // Log controls
  btnClearLog.addEventListener('click', () => Log.clear());
  btnDownloadLog.addEventListener('click', () => Log.download());

  // Initial log
  Log.info('GPU Simulator загружен. Нажмите «Стартеры» для начала сценария.');

  // Simulation time update
  timeTimer = setInterval(() => {
    const snap = State.getSnapshot();
    simTime.textContent = formatTime(snap.elapsed);
  }, 100);

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    const snap = State.getSnapshot();
    switch (e.key) {
      case ' ':
        e.preventDefault();
        if (snap.currentStep === State.STEPS.IDLE) State.actionStarters();
        break;
      case 'Enter':
        if (snap.currentStep === State.STEPS.STARTERS_ENGAGED) State.actionDeifStart();
        break;
      case 's':
      case 'S':
        if (snap.currentStep === State.STEPS.STARTERS_OFF || snap.currentStep === State.STEPS.ENGINE_STARTING) State.actionStartersOff();
        break;
      case 'Escape':
        State.actionEmergency();
        break;
      case 'r':
      case 'R':
        if (snap.alarmActive) State.actionAlarmReset();
        break;
    }
  });

  document.addEventListener('visibilitychange', () => {
    // sim loop uses requestAnimationFrame, auto-pauses in background
  });
}

document.addEventListener('DOMContentLoaded', init);

window.addEventListener('beforeunload', () => {
  if (unsubState) unsubState();
  if (unsubLog) unsubLog();
  if (timeTimer) clearInterval(timeTimer);
});