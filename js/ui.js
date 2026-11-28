/* Интерфейс тренажёра: панель DEIF, машзал, ТП, ЦОД, журнал.
   Только отображает Engine.view() и передаёт действия в Engine. */
(function () {
  const E = GPU.Engine;
  const Log = GPU.Log;
  const $ = id => document.getElementById(id);

  let tab = 'hall';
  let lastCellsKey = '';
  let lastStepsKey = '';

  const fmt = (n, d = 0) => Number(n).toFixed(d).replace('.', ',');
  const kw = n => fmt(Math.round(n));

  function esc(text) {
    return String(text).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  }

  /* ---------- журнал ---------- */
  function addLogLine(entry) {
    const box = $('log');
    if (entry.type === 'clear') { box.innerHTML = ''; return; }
    const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 20;
    const div = document.createElement('div');
    div.className = entry.type;
    const t = new Date(entry.time).toLocaleTimeString('ru-RU', { hour12: false });
    div.innerHTML = `<span class="t">${t}</span>${esc(entry.message)}`;
    box.appendChild(div);
    while (box.children.length > 400) box.firstChild.remove();
    if (stick) box.scrollTop = box.scrollHeight;
  }

  /* ---------- ожидаемое действие (подсветка) ---------- */
  function expected(v) {
    const s = v.s;
    if (s.failed || s.done) return {};
    if (s.alarm) return { btn: 'b-reset' };
    switch (s.step) {
      case 1: return { btn: 'b-starters-in' };
      case 2: return { btn: 'b-start' };
      case 3: return v.can.startersOff ? { btn: 'b-starters-off' } : {};
      case 4: return s.setpoint === 1000 ? { btn: 'sp-confirm' } : { btn: 'sp-up' };
      case 6: return { btn: 'b-enter' };
      case 10: return { btn: 'b-go-tp' };
      case 11: return s.p1 >= v.D.keyLoad ? { key: true } : {};
      case 12: {
        const th = v.D.thresholds[s.tieIndex];
        return s.p1 >= th ? { cell: v.D.neighbors[v.OP][s.tieIndex], act: 'tie' } : { btn: s.keyOn ? 'sp-up' : null };
      }
      case 13: return { btn: 'sp-up' };
      case 14: {
        if (!s.dc.active) return {};
        const i = s.dc.index;
        const nat = v.D.native[v.OP][i];
        if (!s.meterSeen[nat]) return { cell: nat, act: 'meter' };
        return s.nativeOn[nat] ? { cell: v.D.neighbors[v.OP][i], act: 'untie' } : { cell: nat, act: 'native' };
      }
      default: return {};
    }
  }

  /* ---------- панель DEIF ---------- */
  function renderDeif(v, exp) {
    const s = v.s, D = v.D;
    $('r-rpm').textContent = Math.round(s.rpm);
    const dv = v.disp;
    $('r-cyl').textContent = Math.round(dv.cyl);
    $('r-exh').textContent = Math.round(dv.exh);
    $('r-pact').textContent = dv.p1 < 10 && dv.p1 > 0 ? fmt(dv.p1, 1) : kw(dv.p1);
    $('r-starters').textContent = s.startersIn ? 'в цепи' : 'отключены';

    const cylBox = $('r-cyl').parentElement;
    const cylOk = dv.cyl >= D.temps.cylMin && dv.cyl <= D.temps.cylMax;
    cylBox.className = 'readout ' + (cylOk ? 'ok' : dv.cyl > D.temps.cylMax ? 'bad' : '');
    $('r-exh').parentElement.className = 'readout ' + (dv.exh >= D.temps.exhaustReady ? 'ok' : '');
    $('r-rpm').parentElement.className = 'readout ' +
      (s.startersIn && s.rpm >= 1300 ? 'bad' : s.startersIn && s.rpm >= D.rpm.starterOffMin ? 'warn' : s.rpm >= D.rpm.nominal ? 'ok' : '');
    $('r-starters').parentElement.className = 'readout ' + (s.startersIn && s.engine === 'running' ? 'warn' : '');

    const led = (id, cls) => { $(id).className = 'led ' + cls; };
    led('led-engine', s.engine === 'running' ? (s.rpm >= D.rpm.nominal ? 'green' : 'green blink') : (s.startersIn ? 'yellow' : 'red'));
    led('led-gen', s.engine === 'running' && s.rpm >= D.rpm.nominal ? 'green' : s.engine === 'running' ? 'green blink' : '');
    led('led-cb', s.breaker === 'closed' ? 'green' : s.breaker === 'sync' ? 'green blink' : '');
    led('led-alarm', s.alarm ? 'red blink' : '');

    // Уставка: поле принимает любое число, кнопки меняют на 50.
    const inp = $('sp-input');
    if (document.activeElement !== inp) inp.value = s.setpoint;
    inp.disabled = !v.can.setpoint;
    $('sp-up').disabled = !v.can.setpoint || s.setpoint >= D.setpoint.max;
    $('sp-down').disabled = !v.can.setpoint || s.setpoint <= 0;
    $('sp-confirm').disabled = !v.can.confirm;
    $('sp-note').textContent = v.setpointMode === 'group'
      ? `В группе: P act = 70 % уставки → ${kw(s.setpoint * D.powerShare)} кВт. Шаг 50 кВт, максимум ${D.setpoint.max}.`
      : v.setpointMode === 'pre'
        ? (s.confirmed ? 'Уставка 1000 кВт подтверждена.' : 'Перед вводом в группу нужна уставка 1000 кВт и «Готово».')
        : 'Уставка доступна после отключения стартеров, в группе — после ключа защиты.';

    $('gas-value').textContent = (v.gas > 0 ? '+' : '') + fmt(v.gas, 3);
    $('gas-down').disabled = !v.can.gas || v.gas <= D.gas.min;
    $('gas-up').disabled = !v.can.gas || v.gas >= D.gas.max;

    const btns = {
      'b-starters-in': v.can.startersIn, 'b-start': v.can.start, 'b-starters-off': v.can.startersOff,
      'b-stop': v.can.stop, 'b-enter': v.can.enter, 'b-reset': v.can.reset,
      'b-emergency': v.can.emergency, 'b-go-tp': v.can.goTP,
    };
    Object.keys(btns).forEach(id => { $(id).disabled = !btns[id]; });
    ['b-starters-in', 'b-start', 'b-starters-off', 'b-enter', 'b-reset', 'b-go-tp', 'sp-up', 'sp-confirm']
      .forEach(id => $(id).classList.toggle('target', exp.btn === id));
    $('b-enter').textContent = s.breaker === 'sync' ? 'Синхронизация…' : s.breaker === 'closed' ? 'В группе' : 'Ввод в группу';

    const box = $('alarm-box');
    if (s.alarm) {
      box.hidden = false;
      box.textContent = `АВАРИЯ: ${s.alarm.text}` + (v.alarmLeft ? ` · сбросить за ${fmt(v.alarmLeft, 1)} с` : '');
    } else box.hidden = true;

    // PMS lite: обзор станции (как страница PMS lite overview).
    const rows = v.D.machines.map(m => {
      const st = m === v.OP
        ? (s.breaker === 'closed' ? 'в группе' : s.breaker === 'sync' ? 'синхр.' : s.engine === 'running' ? 'работает' : 'стоп')
        : 'в группе';
      const pw = v.disp.power[m];
      const pct = pw / v.D.genNominal * 100;
      return `<tr><td>${m}${m === v.OP ? ' (вы)' : ''}</td><td>${st}</td><td>${kw(pw)}</td><td>${fmt(pct)} %</td></tr>`;
    }).join('');
    $('pms-table').innerHTML = `<table><tr><th>ГПУ</th><th>Состояние</th><th>P, кВт</th><th>Загрузка</th></tr>${rows}
      <tr><td>Станция</td><td></td><td>${kw(v.load)}</td><td>из ${kw(v.available)}</td></tr></table>`;
  }

  /* ---------- машзал ---------- */
  function renderMachines(v) {
    const s = v.s;
    $('machines').innerHTML = v.D.machines.map(m => {
      const op = m === v.OP;
      let state = 'run', label = 'В работе';
      if (op) {
        if (s.breaker === 'closed') { state = 'run'; label = 'В группе'; }
        else if (s.engine === 'running') { state = 'start'; label = s.breaker === 'sync' ? 'Синхронизация' : 'Прогрев'; }
        else { state = 'stop'; label = 'Остановлена'; }
      }
      const nativeOn = v.D.native[m].filter(c => s.nativeOn[c]).length;
      const links = s.links[m].length ? s.links[m].join(', ') : 'нет';
      return `<div class="machine ${op ? 'op' : ''}">
        <h3>${m}<span class="state ${state}">${label}</span></h3>
        <div class="big">${kw(v.disp.power[m])} кВт</div>
        <div class="row"><span>Родные ячейки включены</span><b>${nativeOn}/4</b></div>
        <div class="row"><span>Подвязаны соседние</span><b>${s.links[m].length}/4</b></div>
        <div class="row"><span>Подвязки</span><b>${links}</b></div>
        ${op ? `<div class="row"><span>Обороты</span><b>${Math.round(s.rpm)}</b></div>` : ''}
      </div>`;
    }).join('');
  }

  /* ---------- ТП ---------- */
  function renderCells(v, exp) {
    const s = v.s, D = v.D, OP = v.OP;
    renderMeters(v, exp);
    const key = JSON.stringify([s.nativeOn, s.links, v.powered, exp.cell, exp.act, v.can.tie, v.can.swap, s.inTP, s.failed]);
    if (key === lastCellsKey) return;
    lastCellsKey = key;

    $('tp-note').textContent = s.inTP
      ? 'Вы в ТП. Подвязка и отвязка соседних ячеек — кнопками в карточках ячеек.'
      : 'Просмотр схемы. Действия с ячейками доступны после шага 10 «Бежим в ТП».';

    $('cells').innerHTML = D.machines.map(owner => {
      const cards = D.native[owner].map(cell => {
        const on = v.powered[cell];
        const feeders = v.feeders[cell];
        const own = s.nativeOn[cell] ? `своя машина ${owner}: вкл` : `своя машина ${owner}: откл`;
        const fed = feeders.length ? `подвязана: ${feeders.join(', ')}` : 'подвязок нет';
        const target = exp.cell === cell;
        let actions = '';
        if (D.neighbors[OP].includes(cell)) {
          const linked = s.links[OP].includes(cell);
          actions += linked
            ? `<button class="btn btn-sm btn-warning" data-act="untie" data-cell="${cell}" ${v.can.swap ? '' : 'disabled'}>Отвязать от ${OP}</button>`
            : `<button class="btn btn-sm btn-primary" data-act="tie" data-cell="${cell}" ${v.can.tie ? '' : 'disabled'}>Подвязать к ${OP}</button>`;
        }
        if (owner === OP && !s.nativeOn[cell]) {
          actions += `<button class="btn btn-sm btn-success" data-act="native" data-cell="${cell}" ${v.can.swap ? '' : 'disabled'}>Включить</button>`;
        }
        const meter = owner === OP ? `<div class="meter" data-cell="${cell}">
            <div class="meter-screen"><span class="meter-val">----</span><span class="meter-unit">Вт</span></div>
            <div class="meter-row">
              <button class="btn btn-sm meter-btn" data-meter="${cell}" ${s.inTP && !s.failed ? '' : 'disabled'}>Удерживать 3 с</button>
              <span class="meter-note"></span>
            </div>
            <div class="meter-hold"><div></div></div>
          </div>` : '';
        return `<div class="cell ${on ? 'on' : 'off'} ${target ? 'target' : ''}">
          <div class="cell-head">${cell}<span class="pw ${on ? 'on' : 'off'}">${on ? 'питание есть' : 'нет питания'}</span></div>
          <div class="cell-info">${own}<br>${fed}</div>
          ${meter}
          ${actions ? `<div class="cell-actions">${actions}</div>` : ''}
        </div>`;
      }).join('');
      return `<div class="cell-group"><h4>${owner}<small>родные ячейки</small></h4>${cards}</div>`;
    }).join('');
    renderMeters(v, exp);
  }

  /* Счётчики на родных ячейках 5г1: обновляются каждый тик без перерисовки карточек,
     чтобы не сбить удержание кнопки. */
  function renderMeters(v, exp) {
    const s = v.s;
    document.querySelectorAll('#cells .meter').forEach(el => {
      const cell = el.dataset.cell;
      const m = v.meters[cell];
      const val = el.querySelector('.meter-val');
      const note = el.querySelector('.meter-note');
      const bar = el.querySelector('.meter-hold > div');
      const btn = el.querySelector('.meter-btn');
      el.classList.toggle('shown', m.mode === 'shown');
      el.classList.toggle('ok', m.mode === 'shown' && m.value >= v.D.meter.okW);
      btn.classList.toggle('target', exp.act === 'meter' && exp.cell === cell);
      btn.classList.toggle('pressed', m.mode === 'holding');
      if (m.mode === 'shown') {
        val.textContent = String(m.value);
        note.textContent = `гаснет через ${Math.ceil(m.left)} с`;
        bar.style.width = '0%';
      } else if (m.mode === 'holding') {
        val.textContent = '----';
        note.textContent = `держите… ${fmt(Math.max(0, 3 - m.pct * 3), 1)} с`;
        bar.style.width = `${m.pct * 100}%`;
      } else {
        val.textContent = '----';
        note.textContent = s.meterSeen[cell] ? 'проверено: ≥ 1000 Вт' : '';
        bar.style.width = '0%';
      }
    });
  }

  /* ---------- ЦОД ---------- */
  function renderDc(v, exp) {
    const s = v.s, D = v.D;
    const sig = $('led-dc').parentElement;
    if (s.step === 14 && s.dc.active) {
      const nat = D.native[v.OP][s.dc.index];
      $('led-dc').className = 'led yellow blink';
      $('dc-text').textContent = v.dcLeft === null
        ? `«${nat} включил» · нагрузка на ячейке растёт`
        : `«${nat} включил» · на переключение ${Math.ceil(v.dcLeft)} с`;
      sig.classList.add('active');
    } else {
      $('led-dc').className = 'led' + (s.done ? ' green' : '');
      $('dc-text').textContent = s.done ? 'Все ячейки 5г1 в работе' : s.step === 14 ? 'ЦОД готовит команду…' : 'Команд нет';
      sig.classList.remove('active');
    }
    const key = $('key');
    key.checked = s.keyOn;
    key.disabled = !v.can.key;
    key.closest('.key-panel').classList.toggle('target', !!exp.key);
    $('key-note').textContent = s.keyOn
      ? 'Ключ защиты включён'
      : !s.inTP
        ? 'Доступен в ТП после шага 10'
        : s.breaker !== 'closed'
          ? '5г1 не в группе'
          : `Включить при P act 50 кВт (сейчас ${kw(s.p1)} кВт), не позже 200 кВт`;
    $('dc-load').textContent = kw(v.load);
    $('loadbar-fill').style.width = Math.min(100, v.disp.p1 / 1400 * 100) + '%';
    $('loadbar-text').textContent = `${kw(v.disp.p1)} кВт`;
  }

  /* ---------- шапка, шаги, подвал ---------- */
  function renderFrame(v) {
    const s = v.s;
    $('progress-fill').style.width = `${(s.done ? 15 : s.step - 1) / 15 * 100}%`;
    $('step-label').textContent = s.failed ? `Остановлено на шаге ${s.step}` : `Шаг ${s.step} из 15: ${v.titles[s.step]}`;
    const hint = $('hint');
    hint.textContent = v.hint;
    hint.className = 'hint-bar' + (s.failed || s.alarm ? ' bad' : s.done ? ' good' : '');
    const sec = Math.floor(v.elapsed);
    $('elapsed').textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
    $('errors').textContent = s.errors;

    const stepsKey = `${s.step}|${s.done}`;
    if (stepsKey !== lastStepsKey) {
      lastStepsKey = stepsKey;
      $('steps-list').innerHTML = v.titles.slice(1).map((t, i) => {
        const n = i + 1;
        const cls = s.done || n < s.step ? 'done' : n === s.step ? 'now' : '';
        return `<li data-n="${n}" class="${cls}">${esc(t)}</li>`;
      }).join('');
    }
  }

  function setTab(name) {
    tab = name;
    $('tab-hall').classList.toggle('active', name === 'hall');
    $('tab-tp').classList.toggle('active', name === 'tp');
    $('view-hall').hidden = name !== 'hall';
    $('view-tp').hidden = name !== 'tp';
  }

  function render(v) {
    const exp = expected(v);
    renderFrame(v);
    renderDeif(v, exp);
    renderMachines(v);
    renderCells(v, exp);
    renderDc(v, exp);
    GPU.Charts.update(v);
  }

  /* ---------- события ---------- */
  function bind() {
    $('b-starters-in').onclick = () => E.startersIn();
    $('b-start').onclick = () => E.start();
    $('b-starters-off').onclick = () => E.startersOff();
    $('b-stop').onclick = () => E.stop();
    $('b-enter').onclick = () => E.enterGroup();
    $('b-reset').onclick = () => E.resetAlarm();
    $('b-emergency').onclick = () => E.emergency();
    $('b-go-tp').onclick = () => { E.goTP(); setTab('tp'); };
    $('sp-up').onclick = () => E.stepSetpoint(1);
    $('sp-down').onclick = () => E.stepSetpoint(-1);
    $('sp-confirm').onclick = () => E.confirmSetpoint();
    $('sp-input').onchange = e => E.setSetpoint(e.target.value);
    $('sp-input').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
    $('gas-up').onclick = () => E.stepGas(1);
    $('gas-down').onclick = () => E.stepGas(-1);
    $('key').onchange = e => E.setKey(e.target.checked);
    $('tab-hall').onclick = () => setTab('hall');
    $('tab-tp').onclick = () => setTab('tp');
    $('speed').onchange = e => E.setSpeed(Number(e.target.value));
    $('btn-restart').onclick = () => { if (confirm('Начать сценарий заново?')) { E.restart(); setTab('hall'); } };
    $('log-clear').onclick = () => Log.clear();
    $('log-save').onclick = () => Log.download();
    // Кнопка счётчика: держать мышью/пальцем или клавишей Пробел/Enter.
    $('cells').addEventListener('pointerdown', e => {
      const b = e.target.closest('button[data-meter]');
      if (!b || b.disabled) return;
      e.preventDefault();
      E.meterPress(b.dataset.meter);
    });
    window.addEventListener('pointerup', () => E.meterRelease());
    window.addEventListener('pointercancel', () => E.meterRelease());
    window.addEventListener('blur', () => E.meterRelease());
    $('cells').addEventListener('keydown', e => {
      const b = e.target.closest('button[data-meter]');
      if (!b || b.disabled || (e.key !== ' ' && e.key !== 'Enter')) return;
      e.preventDefault();
      if (!e.repeat) E.meterPress(b.dataset.meter);
    });
    $('cells').addEventListener('keyup', e => {
      if (e.target.closest('button[data-meter]') && (e.key === ' ' || e.key === 'Enter')) E.meterRelease();
    });
    $('cells').addEventListener('contextmenu', e => { if (e.target.closest('button[data-meter]')) e.preventDefault(); });

    $('cells').addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (!b || b.disabled) return;
      const cell = b.dataset.cell;
      if (b.dataset.act === 'tie') E.tie(cell);
      else if (b.dataset.act === 'untie') E.untie(cell);
      else if (b.dataset.act === 'native') E.switchNative(cell);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    Log.subscribe(addLogLine);
    GPU.Charts.init($('charts'));
    bind();
    E.init();
    Log.info('Тренажёр загружен. 5г2 и 5г3 в работе по 1700 кВт и питают свои и соседние ячейки. 5г1 остановлена.');
    E.subscribe(render);
  });
})();
