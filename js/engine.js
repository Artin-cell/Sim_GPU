/* ScenarioEngine — модель 5г1 (запускаемая машина), работающих 5г2/5г3,
   ячеек ТП, ЦОД и регламента запуска из 15 шагов.
   Интерфейс только читает view() и вызывает действия; состояние меняет только движок. */
window.GPU = window.GPU || {};

GPU.Engine = (function () {
  const D = GPU.DATA;
  const Log = GPU.Log;
  const OP = D.operated;            // '5г1'
  const OTHERS = D.machines.filter(m => m !== OP);

  const TITLES = [
    '',
    'Включаем стартеры (ввод в цепь)',
    'Запускаем на DEIF',
    'Отключаем стартеры (800–1500 об/мин)',
    'Ставим DEIF на 1000 кВт',
    'Ждём прогрева: цилиндры 330–400 °C, выхлоп ≥ 400 °C, 1500 об/мин',
    'Корректируем газ по надобности',
    'Вводим в группу',
    'Ждём, пока начнёт вырабатываться мощность',
    'Ждём 6 с, при аварии сбрасываем её',
    'Бежим в ТП',
    'При 50 кВт включаем ключ защиты',
    'Подвязываем соседние ячейки при 200 / 600 / 1000 / 1300 кВт',
    'Повышаем уставку DEIF по 50 кВт (обычно до 1820)',
    'Включаем родные ячейки и отвязываем соседние по сигналам ЦОД',
    'Готово',
  ];

  let s = null;
  let speed = 1;
  let lastReal = Date.now();
  const subs = new Set();

  function fresh() {
    const nativeOn = {};
    D.allCells.forEach(c => { nativeOn[c] = !D.native[OP].includes(c); });
    const links = {};
    D.machines.forEach(m => { links[m] = D.initialLinks[m].slice(); });
    return {
      step: 1, done: false, failed: false,
      simTime: 0,
      startersIn: false,
      engine: 'stopped',      // stopped | running
      startAt: 0,
      rpm: 0,
      tCyl: D.temps.ambient, tExh: D.temps.ambient,
      setpoint: 0, confirmed: false,
      gasMilli: 0,            // газ в тысячных (шаг 5 = 0,005)
      breaker: 'open',        // open | sync | closed
      syncEndsAt: 0, groupAt: 0, rampDone: false,
      p1: 0,
      watchEndsAt: 0, watchAlarmAt: null,
      alarm: null,            // { text, kind: prestart|entry|watch|fatal, deadline? }
      inTP: false,
      keyOn: false,
      nativeOn, links,
      tieIndex: 0,
      dc: { index: 0, active: false, cmdAtReal: 0, nextAt: 0, readyAtReal: 0 },
      meterCmd: {},   // ячейка → реальное время команды ЦОД (с него растёт нагрузка)
      meter: { cell: null, holdStart: 0, shownUntil: 0 },
      meterSeen: {},  // ячейка → оператор увидел на счётчике ≥ 1000 Вт
      dcExtraLoad: 0,
      noise: {},      // канал → { x, y }: плавный шум датчиков
      det: { nextAt: 0, startAt: 0, cyl: 0, alarmed: false, count: 0 }, // ложная детонация
      fired: {},
      errors: 0,
      startedRealAt: Date.now(), finishedRealAt: 0,
    };
  }

  /* ---------- служебное ---------- */
  function err(msg) { s.errors++; Log.error(msg); }
  function once(id, fn) { if (!s.fired[id]) { s.fired[id] = true; fn(); } }
  function advance(to, msg) {
    if (s.failed || s.step >= to) return;
    s.step = to;
    Log.step(`Шаг ${to}. ${TITLES[to]}${msg ? '. ' + msg : ''}`);
  }
  function fail(reason) {
    if (s.failed) return;
    s.failed = true;
    s.alarm = { text: reason, kind: 'fatal' };
    s.errors++;
    Log.error(`АВАРИЯ: ${reason}`);
    if (s.breaker !== 'open') Log.warning('DEIF разомкнул генераторный автомат 5г1, нагрузку приняли 5г2 и 5г3.');
    s.breaker = 'open'; s.p1 = 0; s.engine = 'stopped'; s.startersIn = false;
    Log.warning('Сценарий остановлен. Нажмите «Перезапуск», чтобы начать заново.');
  }
  function approach(cur, target, tau, dt) { return target + (cur - target) * Math.exp(-dt / tau); }
  function tempsOk() {
    return s.tCyl >= D.temps.cylMin && s.tCyl <= D.temps.cylMax && s.tExh >= D.temps.exhaustReady;
  }

  /* ---------- физика ---------- */
  function physics(dt) {
    // Обороты: 0 → 1000 за 15 с после «Старт», затем до 1500 (двигатель набирает сам).
    if (s.engine === 'running') {
      const t = s.simTime - s.startAt;
      const r = D.rpm;
      s.rpm = t < r.startRampSec
        ? r.startTarget * (t / r.startRampSec)
        : Math.min(r.startTarget + (t - r.startRampSec) * r.afterRate, r.nominal);
    } else {
      s.rpm = Math.max(0, s.rpm - 150 * dt);
    }

    // Температуры: растут после пуска, с нагрузкой немного выше. Газ пока не влияет.
    const T = D.temps;
    if (s.engine === 'running') {
      const lf = Math.min(s.p1 / 1400, 1.2);
      s.tCyl = approach(s.tCyl, T.cylIdle + T.cylLoadAdd * lf, T.cylTau, dt);
      s.tExh = approach(s.tExh, T.exhaustIdle + T.exhaustLoadAdd * lf, T.exhaustTau, dt);
    } else {
      s.tCyl = approach(s.tCyl, T.ambient, 240, dt);
      s.tExh = approach(s.tExh, T.ambient, 180, dt);
    }

    // Автосинхронизация → замыкание CBA.
    if (s.breaker === 'sync' && s.simTime >= s.syncEndsAt) {
      s.breaker = 'closed';
      s.groupAt = s.simTime;
      s.rampDone = false;
      Log.success('Синхронизация выполнена, генераторный автомат 5г1 замкнут. 5г1 в группе.');
      advance(8, 'Мощность набирается медленно, первые киловатты примерно через 20 с');
    }

    // P act = 70 % уставки. Первый набор: кубическая кривая, ~3 мин до 700 кВт.
    if (s.breaker === 'closed') {
      const target = D.powerShare * s.setpoint;
      if (!s.rampDone) {
        const t = s.simTime - s.groupAt;
        const first = D.powerShare * D.setpoint.preGroup; // 700 кВт
        const cap = first * Math.pow(t / D.ramp.initialSec, 3);
        const lim = Math.min(target, first);
        if (cap >= lim) { s.rampDone = true; s.p1 = lim; } else s.p1 = cap;
      } else {
        const step = D.ramp.followRate * dt;
        s.p1 = s.p1 < target ? Math.min(s.p1 + step, target) : Math.max(s.p1 - step, target);
      }
    } else {
      s.p1 = 0;
    }
  }

  /* ---------- шум датчиков ---------- */
  function gauss() {
    const u = Math.max(Math.random(), 1e-9), v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  // Процесс Орнштейна — Уленбека с дополнительным сглаживанием: медленные плавные колебания
  // со средним отклонением около 1. Масштаб каждого канала задаётся при чтении.
  function noiseStep(name, tau, dt) {
    const n = s.noise[name] || (s.noise[name] = { x: 0, y: 0 });
    n.x += (-n.x / tau) * dt + Math.sqrt(2 * dt / tau) * gauss();
    n.y += (n.x - n.y) * Math.min(1, dt / (tau * 0.4));
  }
  function noise(name) { return s.noise[name] ? s.noise[name].y : 0; }

  function noiseTick(dt) {
    const N = D.noise;
    noiseStep('cyl', N.cyl.tau, dt);
    noiseStep('exh', N.exh.tau, dt);
    noiseStep('p1', N.p1.tau, dt);
    OTHERS.forEach(m => noiseStep('p_' + m, N.other.tau, dt));
    noiseStep('meter', N.meter.tau, dt);
  }

  // Амплитуда шума температуры растёт по мере прогрева.
  function tempSd(t, ch) {
    const k = Math.min(Math.max((t - D.temps.ambient) / (400 - D.temps.ambient), 0), 1);
    return ch.sdCold + (ch.sdHot - ch.sdCold) * k;
  }

  /* ---------- ложная детонация (сбой датчика) ---------- */
  function detSchedule(nowReal) {
    const G = D.detonation;
    s.det.nextAt = nowReal + (G.minGapSec + Math.random() * (G.maxGapSec - G.minGapSec)) * 1000;
  }

  // Добавка к показанию T цилиндров во время скачка, °C.
  function detOffset(nowReal) {
    const d = s.det, G = D.detonation;
    if (!d.startAt) return 0;
    const t = nowReal - d.startAt;
    const peak = G.peakC - s.tCyl;
    if (t < G.riseMs) return peak * (t / G.riseMs);
    if (t < G.riseMs + G.holdMs) return peak;
    if (t < G.riseMs + G.holdMs + G.fallMs) return peak * (1 - (t - G.riseMs - G.holdMs) / G.fallMs);
    return 0;
  }

  function detTick(nowReal) {
    const d = s.det, G = D.detonation;
    const eligible = !s.failed && !s.done && s.engine === 'running' && s.tCyl >= G.minTempC;
    if (!eligible) { if (!d.startAt) d.nextAt = 0; }
    else if (!d.nextAt && !d.startAt) detSchedule(nowReal);
    else if (!d.startAt && nowReal >= d.nextAt) {
      d.startAt = nowReal;
      d.alarmed = false;
      d.cyl = 1 + Math.floor(Math.random() * G.cylinders);
      d.count++;
    }
    if (!d.startAt) return;
    const t = nowReal - d.startAt;
    if (!d.alarmed && t >= G.riseMs) {
      d.alarmed = true;
      if (!s.alarm) s.alarm = { text: `Детонация, цилиндр ${d.cyl}`, kind: 'sensor' };
      Log.error(`АВАРИЯ: Детонация, цилиндр ${d.cyl}. T цилиндров на датчике ${G.peakC} °C. Сбросьте аварию.`);
    }
    if (t >= G.riseMs + G.holdMs + G.fallMs) {
      d.startAt = 0;
      Log.warning(`T цилиндров вернулась к ${Math.round(s.tCyl)} °C за доли секунды: похоже на сбой датчика детонации.`);
      detSchedule(nowReal);
    }
  }

  // Показания, которые видит оператор: истинное значение + шум (+ скачок детонации).
  function display(nowReal, power) {
    const N = D.noise;
    const sdP1 = s.p1 > 0.5 ? s.p1 * N.p1.sdRel + N.p1.sdMin : 0;
    const p1 = s.p1 > 0 ? Math.max(0, s.p1 + noise('p1') * sdP1) : 0;
    const disp = {
      rpm: s.rpm,
      cyl: s.tCyl + noise('cyl') * tempSd(s.tCyl, N.cyl) + detOffset(nowReal),
      exh: s.tExh + noise('exh') * tempSd(s.tExh, N.exh),
      p1,
      power: { [OP]: p1 },
      spike: !!s.det.startAt,
    };
    OTHERS.forEach(m => { disp.power[m] = Math.max(0, power[m] + noise('p_' + m) * N.other.sd); });
    return disp;
  }

  /* ---------- проверки регламента ---------- */
  function checks(nowReal) {
    // Стартеры сгорают, если их не отключили до 1500 об/мин.
    if (s.startersIn && s.engine === 'running' && s.rpm >= D.rpm.starterOffMax) {
      fail('Стартеры не отключены до 1500 об/мин: стартеры сгорели');
      return;
    }

    if (s.step === 5 && s.confirmed && s.rpm >= D.rpm.nominal && tempsOk()) {
      advance(6, 'Прогрев завершён. Газ по надобности, затем «Ввод в группу»');
    }

    if (s.step === 8 && s.p1 >= 1) {
      s.watchEndsAt = s.simTime + D.timers.watchSec;
      s.watchAlarmAt = Math.random() < D.watchAlarmProb ? s.simTime + 1 + Math.random() * 4 : null;
      advance(9, 'Мощность пошла, наблюдаем 6 с');
    }

    if (s.step === 9) {
      if (s.watchAlarmAt !== null && s.simTime >= s.watchAlarmAt && !s.alarm) {
        const text = D.watchAlarms[Math.floor(Math.random() * D.watchAlarms.length)];
        s.alarm = { text, kind: 'watch', deadline: nowReal + D.timers.alarmResetMs };
        s.watchAlarmAt = null;
        Log.error(`АВАРИЯ: ${text}. Сбросьте её в течение 3 с.`);
      }
      if (s.alarm && s.alarm.kind === 'watch' && nowReal > s.alarm.deadline) {
        fail(`Авария «${s.alarm.text}» не сброшена за 3 с`);
        return;
      }
      if (s.simTime >= s.watchEndsAt && !s.alarm && s.watchAlarmAt === null) {
        advance(10, 'Нажмите «Перейти в ТП»');
      }
    }

    // Ключ защиты: включается с 50 кВт, к 200 кВт обязан быть включён.
    if (s.breaker === 'closed' && !s.keyOn) {
      if (s.p1 >= D.keyLoad) once('key50', () => Log.warning('P act ≥ 50 кВт: включите ключ защиты.'));
      if (s.p1 >= D.keyDeadline) { fail('Ключ защиты не включён до 200 кВт: потеря защиты'); return; }
    }

    // Подвязка соседних ячеек по порогам P act.
    if (s.keyOn && s.tieIndex < D.thresholds.length) {
      const th = D.thresholds[s.tieIndex];
      const cell = D.neighbors[OP][s.tieIndex];
      if (s.p1 >= th) once('th' + th, () => Log.warning(`P act ≥ ${th} кВт: подвяжите ячейку ${cell} к 5г1.`));
      if (s.p1 > th + D.thresholdMargin) {
        fail(`Неверная схема: пропущен порог ${th} кВт, ячейка ${cell} не подвязана`);
        return;
      }
    }
    if (s.step === 12 && s.tieIndex >= D.thresholds.length) {
      advance(13, 'Все соседние ячейки подвязаны');
    }

    if (s.step === 13 && s.setpoint >= 1820 && s.rampDone &&
        Math.abs(s.p1 - D.powerShare * s.setpoint) < 5) {
      s.dc.nextAt = s.simTime + D.timers.dcFirstDelaySec;
      advance(14, `Уставка ${s.setpoint} кВт, P act ${Math.round(s.p1)} кВт. Ждите команду ЦОД`);
    }

    // Команды ЦОД.
    if (s.step === 14 && s.dc.index < 4) {
      const i = s.dc.index;
      const nat = D.native[OP][i];
      const nb = D.neighbors[OP][i];
      if (!s.dc.active && s.simTime >= s.dc.nextAt) {
        s.dc.active = true;
        s.dc.cmdAtReal = nowReal;
        s.dc.readyAtReal = 0;
        s.meterCmd[nat] = nowReal;
        Log.warning(`ЦОД: «${nat} включил». Проверьте счётчик на ${nat}: переключаем только при ≥ 1000 Вт.`);
      }
      // 30 с на переключение пары отсчитываются с момента, когда нагрузка ячейки дошла до 1000 Вт.
      if (s.dc.active && !s.dc.readyAtReal && meterValue(nat, nowReal) >= D.meter.okW) {
        s.dc.readyAtReal = nowReal;
      }
      if (s.dc.active && s.dc.readyAtReal && nowReal - s.dc.readyAtReal > D.timers.swapWindowMs) {
        fail(s.nativeOn[nat]
          ? `Кольцевание: ${nb} не отвязана от 5г1 за 30 с`
          : `Ячейка ${nat} не включена за 30 с после выхода нагрузки на 1000 Вт`);
      }
    }
  }

  /* ---------- счётчик на ячейке ---------- */
  // Нагрузка на родной ячейке 5г1 в ваттах. Растёт после команды ЦОД.
  function meterValue(cell, nowReal) {
    const t0 = s.meterCmd[cell];
    if (!t0) return 0;
    const M = D.meter;
    const t = (nowReal - t0) / 1000;
    const base = M.maxW * Math.min(t / M.rampSec, 1);
    const ripple = base > 0 ? noise('meter') * D.noise.meter.sd : 0;
    return Math.max(0, Math.round(base + ripple));
  }

  function meterTick(nowReal) {
    const m = s.meter;
    if (m.holdStart && nowReal - m.holdStart >= D.meter.holdMs) {
      m.holdStart = 0;
      m.shownUntil = nowReal + D.meter.showMs;
      Log.info(`Счётчик ${m.cell} показывает ${meterValue(m.cell, nowReal)} Вт.`);
    }
    if (m.shownUntil && nowReal > m.shownUntil) {
      m.shownUntil = 0;
    }
    if (m.shownUntil && !s.meterSeen[m.cell] && meterValue(m.cell, nowReal) >= D.meter.okW) {
      s.meterSeen[m.cell] = true;
      const i = D.native[OP].indexOf(m.cell);
      Log.success(`На ${m.cell} ≥ 1000 Вт. Можно включать ${m.cell} и отвязывать ${D.neighbors[OP][i]}.`);
    }
  }

  function meterPress(cell) {
    if (!D.native[OP].includes(cell)) return;
    const m = s.meter;
    if (m.cell !== cell) m.shownUntil = 0;
    m.cell = cell;
    if (!m.holdStart) m.holdStart = Date.now();
    emit();
  }

  function meterRelease() {
    const m = s.meter;
    if (m.holdStart) {
      m.holdStart = 0;
      emit();
    }
  }

  function meterView(cell, nowReal) {
    const m = s.meter;
    const mine = m.cell === cell;
    if (mine && m.shownUntil) {
      return { mode: 'shown', value: meterValue(cell, nowReal), left: (m.shownUntil - nowReal) / 1000 };
    }
    if (mine && m.holdStart) {
      return { mode: 'holding', pct: Math.min(1, (nowReal - m.holdStart) / D.meter.holdMs) };
    }
    return { mode: 'hidden' };
  }

  function tick() {
    const nowReal = Date.now();
    const dtReal = Math.min((nowReal - lastReal) / 1000, 0.5);
    lastReal = nowReal;
    s.simTime += dtReal * speed;
    physics(dtReal * speed);
    noiseTick(dtReal);
    detTick(nowReal);
    meterTick(nowReal);
    if (!s.failed && !s.done) checks(nowReal);
    emit();
  }

  /* ---------- действия оператора ---------- */
  function startersIn() {
    if (s.failed) return;
    if (s.engine !== 'stopped' || s.startersIn) { err('Стартеры уже в цепи или двигатель работает'); return; }
    s.startersIn = true;
    Log.info('Стартеры введены в цепь. Двигатель не вращается, пуск — кнопкой «Старт» на DEIF.');
    advance(2, 'Нажмите «Старт»');
    emit();
  }

  function start() {
    if (s.failed) return;
    if (s.alarm) { err('Активная авария: сначала сбросьте её'); return; }
    if (!s.startersIn) { err('Пуск невозможен: стартеры не введены в цепь'); return; }
    if (s.engine === 'running') return;
    if (Math.random() < D.preStartFaultProb) {
      const text = D.preStartFaults[Math.floor(Math.random() * D.preStartFaults.length)];
      s.alarm = { text, kind: 'prestart' };
      Log.error(`Пуск заблокирован DEIF: ${text}. Сбросьте аварию и повторите «Старт».`);
      emit();
      return;
    }
    s.engine = 'running';
    s.startAt = s.simTime;
    Log.info('DEIF: пуск. Обороты наберут 1000 об/мин примерно за 15 с.');
    advance(3, 'Отключите стартеры, когда обороты будут 800–1500 об/мин');
    emit();
  }

  function startersOff() {
    if (s.failed || !s.startersIn || s.engine !== 'running') return;
    if (s.rpm < D.rpm.starterOffMin) { err(`Рано: ${Math.round(s.rpm)} об/мин, стартеры отключаем с 800 об/мин`); return; }
    s.startersIn = false;
    Log.success(`Стартеры отключены при ${Math.round(s.rpm)} об/мин.`);
    advance(4, 'Наберите 1000 кВт кнопкой «+50» и нажмите «Готово»');
    emit();
  }

  function stop() {
    if (s.failed || s.engine !== 'running') return;
    if (s.breaker !== 'open') { err('Остановка в группе недоступна: сначала разгрузка и вывод из группы'); return; }
    s.engine = 'stopped'; s.startersIn = false; s.confirmed = false;
    s.step = 1;
    Log.warning('Двигатель 5г1 остановлен кнопкой «Стоп». Сценарий начинается с шага 1.');
    emit();
  }

  function setpointMode() {
    if (s.failed) return null;
    if (s.breaker === 'closed') return s.keyOn ? 'group' : null;
    if (s.engine === 'running' && !s.startersIn && s.breaker === 'open' && s.step >= 4) return 'pre';
    return null;
  }

  function setSetpoint(value) {
    const mode = setpointMode();
    if (!mode) {
      err(s.breaker === 'closed' ? 'Уставку в группе меняем после включения ключа защиты' : 'Уставка сейчас недоступна');
      emit(); return;
    }
    let v = Math.round(Number(value));
    if (!Number.isFinite(v)) { err('Введите число'); emit(); return; }
    if (v < 0 || v > D.setpoint.max) { err(`Уставка должна быть от 0 до ${D.setpoint.max} кВт`); emit(); return; }
    if (mode === 'group' && Math.abs(v - s.setpoint) > D.setpoint.step) {
      err(`В группе уставку меняем шагами по ${D.setpoint.step} кВт (сейчас ${s.setpoint} кВт)`); emit(); return;
    }
    if (v === s.setpoint) return;
    s.setpoint = v;
    if (mode === 'pre' && s.confirmed && v !== D.setpoint.preGroup) {
      s.confirmed = false;
      Log.warning('Уставка изменена после подтверждения: снова наберите 1000 кВт и нажмите «Готово».');
    }
    if (mode === 'group') Log.info(`Уставка DEIF ${v} кВт → P act будет ${Math.round(v * D.powerShare)} кВт.`);
    emit();
  }

  function stepSetpoint(sign) { setSetpoint(s.setpoint + sign * D.setpoint.step); }

  function confirmSetpoint() {
    if (setpointMode() !== 'pre') return;
    if (s.setpoint !== D.setpoint.preGroup) { err(`Перед вводом в группу уставка должна быть 1000 кВт, сейчас ${s.setpoint}`); emit(); return; }
    s.confirmed = true;
    Log.success('Уставка DEIF 1000 кВт подтверждена.');
    advance(5, 'Двигатель прогревается');
    emit();
  }

  function stepGas(sign) {
    if (s.failed || s.engine !== 'running') return;
    const g = s.gasMilli + sign * 5;
    if (g < D.gas.min * 1000 || g > D.gas.max * 1000) return;
    s.gasMilli = g;
    emit();
  }

  function enterGroup() {
    if (s.failed || s.breaker !== 'open') return;
    if (s.alarm) { err('Активная авария: сначала сбросьте её'); emit(); return; }
    const reasons = [];
    if (s.engine !== 'running') reasons.push('двигатель не запущен');
    if (s.startersIn) reasons.push('стартеры в цепи');
    if (!s.confirmed || s.setpoint !== D.setpoint.preGroup) reasons.push('уставка 1000 кВт не подтверждена');
    if (s.rpm < D.rpm.nominal) reasons.push(`обороты ${Math.round(s.rpm)}, нужно 1500 об/мин`);
    if (s.tExh < D.temps.exhaustReady) reasons.push(`выхлоп ${Math.round(s.tExh)} °C, нужно ≥ 400 °C`);
    const cylBad = s.tCyl < D.temps.cylMin || s.tCyl > D.temps.cylMax;
    if (cylBad) reasons.push(`цилиндры ${Math.round(s.tCyl)} °C, нужно 330–400 °C`);
    if (reasons.length) {
      err(`Ввод в группу заблокирован: ${reasons.join('; ')}`);
      if (cylBad && s.engine === 'running' && !s.startersIn) {
        s.alarm = { text: `Температура цилиндров ${Math.round(s.tCyl)} °C вне 330–400 °C`, kind: 'entry' };
        Log.error(`АВАРИЯ: ${s.alarm.text}. Сбросьте аварию.`);
      }
      emit(); return;
    }
    s.breaker = 'sync';
    s.syncEndsAt = s.simTime + D.timers.syncSec;
    advance(6);
    advance(7, 'DEIF синхронизирует 5г1 с шинами 5г2/5г3 и замкнёт автомат');
    emit();
  }

  function resetAlarm() {
    if (!s.alarm) return;
    const a = s.alarm;
    s.alarm = null;
    if (a.kind === 'fatal') Log.info('Авария квитирована. Сценарий остановлен, нужен перезапуск.');
    else if (a.kind === 'prestart') Log.success('Авария сброшена. Повторите «Старт».');
    else if (a.kind === 'watch') Log.success('Авария сброшена вовремя.');
    else Log.success('Авария сброшена.');
    emit();
  }

  function emergency() {
    if (s.failed) return;
    fail('Аварийный останов нажат оператором');
    emit();
  }

  function goTP() {
    if (s.failed || s.step !== 10) return;
    s.inTP = true;
    Log.info('Вы в ТП.');
    advance(11, 'При P act 50 кВт включите ключ защиты');
    emit();
  }

  function setKey(on) {
    if (s.failed) return;
    if (!on) { if (s.keyOn) err('Ключ защиты при работе не отключаем'); emit(); return; }
    if (s.keyOn) return;
    if (!s.inTP || s.breaker !== 'closed') { err('Ключ защиты включаем в ТП, когда 5г1 в группе'); emit(); return; }
    if (s.p1 < D.keyLoad) {
      err(`Преждевременно: P act ${Math.round(s.p1)} кВт, ключ включаем при 50 кВт`);
      emit(); return;
    }
    s.keyOn = true;
    Log.success(`Ключ защиты включён при ${Math.round(s.p1)} кВт.`);
    advance(12, `Первая подвязка: ${D.neighbors[OP][0]} при 200 кВт`);
    emit();
  }

  function tie(cell) {
    if (s.failed) return;
    if (!s.inTP || !s.keyOn) { err('Подвязка ячеек — в ТП после включения ключа защиты'); emit(); return; }
    if (s.tieIndex >= D.thresholds.length) return;
    const expected = D.neighbors[OP][s.tieIndex];
    const th = D.thresholds[s.tieIndex];
    if (cell !== expected) { err(`Не та ячейка: по схеме сейчас ${expected} (порог ${th} кВт), а не ${cell}`); emit(); return; }
    if (s.p1 < th) { err(`Рано: ${cell} подвязываем при ${th} кВт, сейчас ${Math.round(s.p1)} кВт`); emit(); return; }
    s.links[OP].push(cell);
    s.tieIndex++;
    Log.success(`Ячейка ${cell} подвязана к 5г1 при ${Math.round(s.p1)} кВт.`);
    if (s.tieIndex === 2) Log.info('Для порогов 1000 и 1300 кВт поднимайте уставку DEIF по 50 кВт (P act = 70 % уставки).');
    emit();
  }

  function switchNative(cell) {
    if (s.failed) return;
    const i = s.dc.index;
    if (s.step !== 14 || !s.dc.active || cell !== D.native[OP][i]) {
      err(`ЦОД не давал команды на ${cell}. Родные ячейки включаем только по сигналу ЦОД`); emit(); return;
    }
    if (s.nativeOn[cell]) return;
    if (!s.meterSeen[cell]) {
      err(`Сначала проверьте счётчик на ${cell}: включаем только после ≥ 1000 Вт`); emit(); return;
    }
    s.nativeOn[cell] = true;
    Log.success(`Ячейка ${cell} включена. Отвяжите ${D.neighbors[OP][i]} от 5г1.`);
    emit();
  }

  function untie(cell) {
    if (s.failed) return;
    const i = s.dc.index;
    if (s.step !== 14 || !s.dc.active || cell !== D.neighbors[OP][i]) {
      err(`Отвязка ${cell} сейчас не по схеме. Отвязываем по сигналу ЦОД после включения родной ячейки`); emit(); return;
    }
    const nat = D.native[OP][i];
    if (!s.meterSeen[nat]) {
      err(`Сначала проверьте счётчик на ${nat}: отвязываем только после ≥ 1000 Вт`); emit(); return;
    }
    if (!s.nativeOn[nat]) { fail(`Потеря связи: ${cell} отвязана раньше, чем включена ${nat}`); emit(); return; }
    s.links[OP] = s.links[OP].filter(c => c !== cell);
    s.dcExtraLoad += D.loadPerDcCell;
    s.dc.index++;
    s.dc.active = false;
    s.dc.nextAt = s.simTime + D.timers.dcNextDelaySec;
    Log.success(`Пара ${nat} ↔ ${cell} переключена. Нагрузка ЦОД ${D.baseLoad + s.dcExtraLoad} кВт.`);
    if (s.dc.index >= 4) {
      advance(15);
      s.done = true;
      s.finishedRealAt = Date.now();
      const sec = Math.round((s.finishedRealAt - s.startedRealAt) / 1000);
      Log.success(`Сценарий завершён. ГПУ в работе. Время ${Math.floor(sec / 60)} мин ${sec % 60} с, ошибок: ${s.errors}.`);
    } else {
      Log.info('ЦОД готовит следующую ячейку.');
    }
    emit();
  }

  function restart() {
    s = fresh();
    Log.info('=== Новый сценарий. 5г2 и 5г3 в работе по 1700 кВт, 5г1 остановлена. ===');
    emit();
  }

  function setSpeed(v) { speed = v; emit(); }

  /* ---------- представление для интерфейса ---------- */
  function hint() {
    if (s.failed) return 'Сценарий остановлен аварией. Нажмите «Перезапуск».';
    if (s.done) return 'Сценарий завершён. ГПУ в работе.';
    if (s.alarm && s.alarm.kind === 'sensor') {
      return `${s.alarm.text}: скачок на датчике и мгновенный возврат, это сбой датчика. Нажмите «Сброс аварии».`;
    }
    switch (s.step) {
      case 1: return 'Нажмите «Ввести стартеры».';
      case 2: return s.alarm ? 'Сбросьте аварию и снова нажмите «Старт».' : 'Нажмите «Старт» на DEIF.';
      case 3: return `Отключите стартеры при 800–1500 об/мин (сейчас ${Math.round(s.rpm)}).`;
      case 4: return `Наберите 1000 кВт кнопкой «+50» (сейчас ${s.setpoint}) и нажмите «Готово».`;
      case 5: return `Прогрев: цилиндры ${Math.round(s.tCyl)} °C (330–400), выхлоп ${Math.round(s.tExh)} °C (≥ 400), ${Math.round(s.rpm)} об/мин.`;
      case 6: return 'Газ по надобности, затем «Ввод в группу».';
      case 7: return 'Идёт синхронизация.';
      case 8: return `Ждём выработки мощности: P act ${s.p1.toFixed(1)} кВт.`;
      case 9: return s.alarm ? 'Сбросьте аварию!' : 'Наблюдаем 6 с после выхода на мощность.';
      case 10: return 'Нажмите «Перейти в ТП».';
      case 11: return `Ключ защиты при 50 кВт (P act ${Math.round(s.p1)} кВт).`;
      case 12: {
        const th = D.thresholds[s.tieIndex];
        const need = th > D.powerShare * s.setpoint ? ` Поднимите уставку до ${Math.ceil(th / D.powerShare / 50) * 50} кВт и выше.` : '';
        return `Подвязать ${D.neighbors[OP][s.tieIndex]} при ${th} кВт (P act ${Math.round(s.p1)}).${need}`;
      }
      case 13: return `Поднимайте уставку по 50 кВт до 1820 и выше (сейчас ${s.setpoint}).`;
      case 14: {
        const i = s.dc.index;
        if (!s.dc.active) return 'Ждите команду ЦОД.';
        const nat = D.native[OP][i];
        if (!s.meterSeen[nat]) {
          return `ЦОД включил ${nat}. Зажмите кнопку счётчика на ${nat} на 3 с и дождитесь ≥ 1000 Вт.`;
        }
        return s.nativeOn[nat]
          ? `Отвяжите ${D.neighbors[OP][i]} от 5г1.`
          : `На ${nat} ≥ 1000 Вт: включите ${nat}, затем отвяжите ${D.neighbors[OP][i]}.`;
      }
      default: return '';
    }
  }

  function view() {
    const nowReal = Date.now();
    const load = D.baseLoad + s.dcExtraLoad;
    const opInGroup = s.breaker === 'closed';
    const share = Math.max(0, (load - (opInGroup ? s.p1 : 0)) / OTHERS.length);
    const power = { [OP]: s.p1 };
    OTHERS.forEach(m => { power[m] = share; });

    const feeders = {};
    D.allCells.forEach(c => { feeders[c] = D.machines.filter(m => s.links[m].includes(c)); });
    const running = { [OP]: opInGroup };
    OTHERS.forEach(m => { running[m] = true; });
    const powered = {};
    D.allCells.forEach(c => { powered[c] = s.nativeOn[c] || feeders[c].some(m => running[m]); });

    const live = !s.failed && !s.done;
    const mode = setpointMode();
    const disp = display(nowReal, power);
    return {
      s, D, OP, OTHERS, titles: TITLES, speed,
      load, power, running, feeders, powered, disp,
      available: (opInGroup ? 3 : 2) * D.genNominal,
      hint: hint(),
      gas: s.gasMilli / 1000,
      setpointMode: mode,
      elapsed: ((s.finishedRealAt || nowReal) - s.startedRealAt) / 1000,
      dcLeft: s.dc.active && s.dc.readyAtReal
        ? Math.max(0, D.timers.swapWindowMs - (nowReal - s.dc.readyAtReal)) / 1000 : null,
      meters: Object.fromEntries(D.native[OP].map(c => [c, meterView(c, nowReal)])),
      alarmLeft: s.alarm && s.alarm.deadline ? Math.max(0, s.alarm.deadline - nowReal) / 1000 : 0,
      can: {
        startersIn: live && s.step === 1 && s.engine === 'stopped' && !s.startersIn,
        start: live && s.startersIn && s.engine === 'stopped' && !s.alarm,
        startersOff: live && s.startersIn && s.engine === 'running' && s.rpm >= D.rpm.starterOffMin,
        stop: live && s.engine === 'running' && s.breaker === 'open',
        setpoint: live && !!mode,
        confirm: live && mode === 'pre' && !s.confirmed,
        gas: live && s.engine === 'running',
        enter: live && s.engine === 'running' && !s.startersIn && s.breaker === 'open',
        reset: !!s.alarm,
        emergency: live && (s.engine === 'running' || s.startersIn),
        goTP: live && s.step === 10,
        key: live && s.inTP && opInGroup && !s.keyOn,
        tie: live && s.inTP && s.keyOn && s.tieIndex < D.thresholds.length,
        swap: live && s.step === 14,
      },
    };
  }

  function emit() { const v = view(); subs.forEach(cb => cb(v)); }
  function subscribe(cb) { subs.add(cb); cb(view()); return () => subs.delete(cb); }

  function init() {
    s = fresh();
    lastReal = Date.now();
    setInterval(tick, 50); // 50 мс: чтобы скачок детонации 0,3 с был виден по кадрам
  }

  return {
    init, subscribe, view,
    startersIn, start, startersOff, stop,
    setSetpoint, stepSetpoint, confirmSetpoint, stepGas,
    enterGroup, resetAlarm, emergency, goTP, setKey,
    tie, untie, switchNative, restart, setSpeed,
    meterPress, meterRelease,
  };
})();
