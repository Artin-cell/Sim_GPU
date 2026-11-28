/* Data Center Panel UI */
window.GPU = window.GPU || {};

GPU.DataCenter = (function() {
  const State = GPU.State;
  const DATA = GPU.DATA;

  let unsub = null;

  const els = {};

  function cacheElements() {
    els.signalLed = document.getElementById('dc-signal-led');
    els.keyProtection = document.getElementById('key-protection');
    els.loadBarFill = document.getElementById('load-bar-fill');
    els.loadValue = document.getElementById('load-value');
  }

  function bindEvents() {
    els.keyProtection.addEventListener('change', (e) => {
      State.actionKeyProtection(e.target.checked);
    });
  }

  function update(snap) {
    // DC Signal
    els.signalLed.classList.toggle('active', snap.dcSignalActive);
    els.signalLed.classList.toggle('blink', snap.dcSignalActive);

    // Key protection
    // Ключ защиты доступен после перехода в ТП и остаётся доступным,
    // пока оператор его не включил (включение требуется на 50 кВт).
    const keyWindow = snap.currentStep >= State.STEPS.POWER_RAMP && snap.currentStep < State.STEPS.COMPLETE;
    els.keyProtection.disabled = !keyWindow || snap.keyProtectionOn;
    if (!els.keyProtection.matches(':focus')) {
      els.keyProtection.checked = snap.keyProtectionOn;
    }

    // Load bar
    const maxLoad = DATA.setpointMax;
    const pct = Math.min(100, (snap.pAct / maxLoad) * 100);
    els.loadBarFill.style.width = `${pct}%`;
    els.loadValue.textContent = `${Math.round(snap.pAct)} kW`;

    // Highlight markers
    document.querySelectorAll('.load-markers span').forEach(span => {
      const kw = Number(span.dataset.kw);
      span.style.color = snap.pAct >= kw ? 'var(--success)' : 'var(--text-dim)';
      span.style.fontWeight = snap.pAct >= kw ? '600' : '400';
    });
  }

  function init() {
    cacheElements();
    bindEvents();
    unsub = State.subscribe(update);
    update(State.getSnapshot());
  }

  return { init };
})();