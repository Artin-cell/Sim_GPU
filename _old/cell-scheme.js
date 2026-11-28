/* Cell Scheme (TP) UI */
window.GPU = window.GPU || {};

GPU.CellScheme = (function() {
  const State = GPU.State;
  const DATA = GPU.DATA;

  let unsub = null;
  let currentView = 'machinery'; // 'machinery' | 'tp'

  const els = {};

  function cacheElements() {
    els.tabMachinery = document.getElementById('tab-machinery');
    els.tabTp = document.getElementById('tab-tp');
    els.viewMachinery = document.getElementById('view-machinery');
    els.viewTp = document.getElementById('view-tp');
    els.machineryGrid = document.getElementById('machinery-view');
    els.tpScheme = document.getElementById('tp-scheme');
    els.cellLegend = document.getElementById('cell-legend');
  }

  function bindEvents() {
    els.tabMachinery.addEventListener('click', () => switchView('machinery'));
    els.tabTp.addEventListener('click', () => switchView('tp'));
  }

  function switchView(view) {
    currentView = view;
    els.tabMachinery.classList.toggle('active', view === 'machinery');
    els.tabMachinery.setAttribute('aria-selected', view === 'machinery');
    els.tabTp.classList.toggle('active', view === 'tp');
    els.tabTp.setAttribute('aria-selected', view === 'tp');
    els.viewMachinery.classList.toggle('active', view === 'machinery');
    els.viewTp.classList.toggle('active', view === 'tp');
    if (view === 'tp') renderTp();
  }

  function renderMachinery(snap) {
    const html = DATA.machines.map(m => {
      const isActive = m === snap.machine;
      const natives = DATA.native[m];
      const neighbors = DATA.neighbors[m];
      const onCount = natives.filter(c => snap.cellStates[c] === 'on').length;
      const tiedCount = neighbors.filter(c => snap.cellStates[c] === 'tied').length;
      return `
        <div class="machine-card ${isActive ? 'active' : ''}" data-machine="${m}">
          <h4>${m} ${isActive ? '<span class="machine-tag">АКТИВНАЯ</span>' : ''}</h4>
          <div class="machine-status">
            <div class="status-row"><span class="status-label">Родных ячеек включено</span><span class="status-value">${onCount}/${natives.length}</span></div>
            <div class="status-row"><span class="status-label">Соседей подвязано</span><span class="status-value">${tiedCount}/${neighbors.length}</span></div>
            <div class="status-row"><span class="status-label">Нагрузка</span><span class="status-value">${Math.round(snap.pAct)} кВт</span></div>
          </div>
        </div>
      `;
    }).join('');
    els.machineryGrid.innerHTML = html;
    // Click to select machine (only before step 10)
    if (snap.currentStep < State.STEPS.GOTO_TP) {
      els.machineryGrid.querySelectorAll('.machine-card').forEach(card => {
        card.style.cursor = 'pointer';
        card.addEventListener('click', () => {
          State.setMachine(card.dataset.machine);
        });
      });
    }
  }

  function renderTp() {
    const snap = State.getSnapshot();
    let html = '';
    DATA.machines.forEach(m => {
      const natives = DATA.native[m];
      const neighbors = DATA.neighbors[m];
      html += `
        <div class="cell-group">
          <h4><span class="machine-tag">${m}</span> Ячейки</h4>
          <div class="cells-grid">
      `;
      // Native cells
      natives.forEach((cell, idx) => {
        const state = snap.cellStates[cell];
        const isActive = m === snap.machine && snap.currentStep === State.STEPS.SWAP_NATIVE && idx === snap.nativeSwapIndex && state === 'off';
        html += `
          <div class="cell native ${state} ${isActive ? 'active' : ''} ${state !== 'off' ? 'disabled' : ''}"
               data-cell="${cell}" data-type="native" data-machine="${m}" data-index="${idx}"
               title="${getCellTitle(cell, state, isActive, snap)}">
            <div class="cell-name">${cell}</div>
            <div class="cell-state">${getStateLabel(state)}</div>
          </div>
        `;
      });
      // Neighbor cells
      neighbors.forEach((cell, idx) => {
        const state = snap.cellStates[cell];
        const isActive = m === snap.machine && snap.currentStep === State.STEPS.TIE_NEIGHBORS && idx === snap.tiedNeighborIndex && state === 'off';
        html += `
          <div class="cell neighbor ${state} ${isActive ? 'active' : ''} ${state !== 'off' ? 'disabled' : ''}"
               data-cell="${cell}" data-type="neighbor" data-machine="${m}" data-index="${idx}"
               title="${getCellTitle(cell, state, isActive, snap)}">
            <div class="cell-name">${cell}</div>
            <div class="cell-state">${getStateLabel(state)}</div>
          </div>
        `;
      });
      html += `</div></div>`;
    });
    els.tpScheme.innerHTML = html;

    // Bind clicks
    els.tpScheme.querySelectorAll('.cell').forEach(cellEl => {
      if (cellEl.classList.contains('disabled')) return;
      cellEl.addEventListener('click', () => handleCellClick(cellEl, snap));
    });

    renderLegend();
  }

  function getCellTitle(cell, state, isActive, snap) {
    const step = snap.currentStep;
    if (state === 'off') {
      if (isActive) return 'Кликните для выполнения действия';
      if (step === State.STEPS.TIE_NEIGHBORS) return 'Доступно после достижения порога нагрузки';
      if (step === State.STEPS.SWAP_NATIVE) return 'Доступно после сигнала от ЦОД';
      return 'Отключена';
    }
    if (state === 'tied') return 'Подвязана (соседняя)';
    return 'Включена (родная)';
  }

  function getStateLabel(state) {
    if (state === 'on') return 'ВКЛ';
    if (state === 'tied') return 'ПОДВЯЗ';
    return 'ОТКЛ';
  }

  function handleCellClick(cellEl, snap) {
    const cell = cellEl.dataset.cell;
    const type = cellEl.dataset.type;
    const machine = cellEl.dataset.machine;
    const idx = Number(cellEl.dataset.index);
    const step = snap.currentStep;

    if (machine !== snap.machine) {
      GPU.Log.error(`Действие недоступно: активная машина ${snap.machine}, выбрана ячейка ${machine}`);
      return;
    }

    if (type === 'neighbor' && step === State.STEPS.TIE_NEIGHBORS) {
      if (idx === snap.tiedNeighborIndex) {
        State.actionTieNeighbor(cell);
      } else {
        GPU.Log.error(`Неверный порядок: ожидается ${DATA.neighbors[machine][snap.tiedNeighborIndex]}`);
      }
    } else if (type === 'native' && step === State.STEPS.SWAP_NATIVE) {
      if (idx === snap.nativeSwapIndex) {
        State.actionToggleNative(cell);
      } else {
        GPU.Log.error(`Неверный порядок: ожидается ${DATA.native[machine][snap.nativeSwapIndex]}`);
      }
    } else if (type === 'neighbor' && step === State.STEPS.SWAP_NATIVE) {
      if (idx === snap.nativeSwapIndex) {
        State.actionToggleNeighbor(cell);
      } else {
        GPU.Log.error(`Неверный порядок: ожидается отключение ${DATA.neighbors[machine][snap.nativeSwapIndex]}`);
      }
    }
  }

  function renderLegend() {
    els.cellLegend.innerHTML = `
      <div class="legend-item"><span class="legend-swatch native"></span> Родная ячейка (вкл. на шаге 14)</div>
      <div class="legend-item"><span class="legend-swatch neighbor"></span> Соседняя ячейка (подвязка на шаге 12)</div>
      <div class="legend-item"><span class="legend-swatch tied"></span> Подвязана / Включена</div>
      <div class="legend-item"><span class="legend-swatch disabled"></span> Недоступна</div>
    `;
  }

  function update(snap) {
    if (currentView === 'machinery') {
      renderMachinery(snap);
    } else {
      renderTp();
    }
  }

  function init() {
    cacheElements();
    bindEvents();
    unsub = State.subscribe(update);
    update(State.getSnapshot());
  }

  return { init, switchView };
})();