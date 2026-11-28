/* State Machine for GPU Simulator — 15-step scenario */
window.GPU = window.GPU || {};

GPU.State = (function() {
  const DATA = GPU.DATA;

  const STEPS = {
    IDLE: 0,
    STARTERS_ENGAGED: 1,     // Стартеры введены в цепь (шаг 1)
    ENGINE_STARTING: 2,      // Двигатель запускается на DEIF, RPM набирается (шаг 2)
    STARTERS_OFF: 3,         // Стартеры отключены при 1000 об/мин (шаг 3)
    SETPOINT_1000: 4,        // Уставка DEIF = 1000 кВт (шаг 4)
    HEAT_WAIT: 5,            // Прогрев (шаг 5)
    GAS_ADJUST: 6,           // Корректировка газа (шаг 6)
    SYNC: 7,                 // Ввод в группу (шаг 7)
    POWER_RAMP: 8,           // Набор мощности (шаг 8)
    STEP9_WAIT: 9,           // Ожидание 6 с (шаг 9)
    GOTO_TP: 10,             // Переход в ТП (шаг 10)
    KEY_PROTECTION: 11,      // Ключ защиты (шаг 11)
    TIE_NEIGHBORS: 12,       // Подвязка соседних (шаг 12)
    INCREASE_SETPOINT: 13,   // Повышение уставки (шаг 13)
    SWAP_NATIVE: 14,         // Обмен ячеек (шаг 14)
    COMPLETE: 15,            // Готово (шаг 15)
  };

  const STEP_NAMES = {
    [STEPS.IDLE]: 'Ожидание запуска',
    [STEPS.STARTERS_ENGAGED]: 'Стартеры введены в цепь',
    [STEPS.ENGINE_STARTING]: 'Запуск двигателя на DEIF (RPM набирается 15 с)',
    [STEPS.STARTERS_OFF]: 'Отключение стартеров при 1000 об/мин',
    [STEPS.SETPOINT_1000]: 'Уставка DEIF = 1000 кВт',
    [STEPS.HEAT_WAIT]: 'Прогрев: T цилиндров ≥ 300°C, T масла ≥ 80°C',
    [STEPS.GAS_ADJUST]: 'Корректировка газа (частота 49.8–50.2 Гц)',
    [STEPS.SYNC]: 'Ввод в группу (SYNC + замыкание автомата)',
    [STEPS.POWER_RAMP]: 'Набор мощности после замыкания',
    [STEPS.STEP9_WAIT]: 'Ожидание 6 с, сброс аварии при срабатывании',
    [STEPS.GOTO_TP]: 'Переход в ТП (схема ячеек)',
    [STEPS.KEY_PROTECTION]: 'Включение ключа защиты при ≥ 50 кВт',
    [STEPS.TIE_NEIGHBORS]: 'Подвязка соседних ячеек на порогах 200/600/1000/1300 кВт',
    [STEPS.INCREASE_SETPOINT]: 'Повышение уставки по 50 кВт до 1820 кВт',
    [STEPS.SWAP_NATIVE]: 'Включение родных ячеек и отключение соседних по сигналу ЦОД',
    [STEPS.COMPLETE]: 'Сценарий завершён',
  };

  // Internal state
  let currentStep = STEPS.IDLE;
  let machine = '5г1';
  let rpm = 0;
  let tCyl = DATA.temps.ambient;
  let tExhaust = DATA.temps.ambient;
  let tOilPre = null;
  let tOilPost = null;
  let oilPressure = null;
  let pAct = 0;
  let setpoint = 0;
  let gas = 0;
  let inGroup = false;
  let syncing = false;
  let cbaClosed = false;
  let alarmActive = false;
  let alarmText = '';
  let alarmCritical = false;
  let alarmResetTimer = null;
  let step9AlarmTimer = null;
  let step9AlarmHandled = false;
  let heating = false;
  let heatingTimer = null;
  let powerRampTimer = null;
  let simulationTimer = null;
  let startTime = Date.now();
  let stepStartTime = Date.now();
  let errors = 0;

  // Engine start timing
  let engineStartTime = 0;           // When DEIF Start was pressed
  const ENGINE_START_DURATION = 15000; // 15 seconds to reach 1000 RPM

  // Cell states: 'off' | 'tied' | 'on'
  let cellStates = {};
  DATA.allCells.forEach(c => cellStates[c] = 'off');
  // Начальная работающая система по таблице пользователя.
  // 5г2 и 5г3 отдают по 1700 кВт в свои родные и соседние ячейки.
  // Одинаковая ячейка может быть включена в несколько машинных связей:
  // это отражает распределение энергии между секциями, а не один boolean-флаг.
  const initialCellLinks = {
    '5.1.1': ['5г2', '5г3'], '5.3.1': ['5г2'], '5.1.2': ['5г2', '5г3'], '5.3.2': ['5г2'],
    '5.2.1': ['5г3'], '5.2.2': ['5г3'],
  };
  Object.keys(initialCellLinks).forEach(c => { cellStates[c] = 'tied'; });
  DATA.native['5г2'].concat(DATA.native['5г3']).forEach(c => { cellStates[c] = 'on'; });
  const otherMachinesPower = Object.freeze({ '5г1': 0, '5г2': 1700, '5г3': 1700 });
  let tiedNeighborIndex = 0;
  let nativeSwapIndex = 0;
  let dcSignalActive = false;
  let keyProtectionOn = false;
  let step9Alarmed = false;
  let gasStableSince = 0;
  let rampStartedAt = 0;
  let cellSwapTimer = null;
  let pendingCellSwap = null;

  const subscribers = new Set();

  function notify() { subscribers.forEach(cb => cb(getSnapshot())); }

  function getSnapshot() {
    return {
      currentStep,
      stepName: STEP_NAMES[currentStep],
      progress: currentStep,
      machine,
      rpm,
      tCyl,
      tExhaust,
      tOilPre,
      tOilPost,
      oilPressure,
      pAct,
      setpoint,
      gas,
      inGroup,
      syncing,
      cbaClosed,
      alarmActive,
      alarmText,
      alarmCritical,
      heating,
      cellStates: { ...cellStates },
      tiedNeighborIndex,
      nativeSwapIndex,
      dcSignalActive,
      keyProtectionOn,
      step9Alarmed,
      errors,
      elapsed: (Date.now() - startTime) / 1000,
      stepElapsed: (Date.now() - stepStartTime) / 1000,
    };
  }

  function subscribe(cb) { subscribers.add(cb); return () => subscribers.delete(cb); }

  function setStep(step) {
    currentStep = step;
    stepStartTime = Date.now();
    notify();
  }

  function addError(msg) {
    errors++;
    GPU.Log.error(msg);
  }

  function logStep(msg) { GPU.Log.step(msg); }

  // --- Simulation loop ---
  function simLoop() {
    const now = Date.now();
    const dt = Math.min((now - (simulationTimer || now)) / 1000, 0.5);
    simulationTimer = now;

    // RPM simulation
    if (currentStep === STEPS.STARTERS_ENGAGED) {
      // Starters engaged but engine not started yet - just cranking speed
      rpm = DATA.rpm.crank; // ~180 RPM cranking
    }
    else if (currentStep === STEPS.ENGINE_STARTING) {
      // Engine starting: RPM ramps from crank (180) to starterOff (1000) over 15 seconds
      const elapsed = now - engineStartTime;
      const progress = Math.min(elapsed / ENGINE_START_DURATION, 1);
      // За первые 15 секунд двигатель набирает 180→1000 об/мин.
      // После 15 секунд продолжает разгоняться, пока оператор не отключит стартеры.
      const eased = 1 - Math.pow(1 - progress, 2);
      const baseRpm = DATA.rpm.crank + (DATA.rpm.starterOff - DATA.rpm.crank) * eased;
      rpm = progress < 1
        ? baseRpm
        : Math.min(DATA.rpm.starterOff + ((elapsed - ENGINE_START_DURATION) / 1000) * 120, DATA.rpm.starterOverspeed + 300);

      // Стартеры не отключаются автоматически: оператор должен отключить их
      // вручную в диапазоне 800–1500 об/мин.
      if (rpm >= 1500) {
        triggerAlarm('Стартеры не отключены до 1500 об/мин', true);
        addError('Перекрут стартера: отключите стартеры в диапазоне 800–1500 об/мин');
        resetToIdle();
        return;
      }
    }
    else if (currentStep === STEPS.STARTERS_OFF) {
      // After starter off, accelerate to nominal (1500 RPM)
      rpm = Math.min(rpm + 200 * dt, DATA.rpm.nominal);
    }
    else if (currentStep > STEPS.STARTERS_OFF && currentStep < STEPS.SYNC) {
      // Warming up, accelerating to nominal
      rpm = Math.min(rpm + 200 * dt, DATA.rpm.nominal);
    }
    else if (inGroup) {
      // In group, RPM locked to grid frequency (1500 RPM = 50 Hz)
      rpm = DATA.rpm.nominal;
    }

    // Прогрев начинается после нажатия «Старт».
    // Газ не меняет RPM: он лишь немного ускоряет нагрев цилиндров.
    if (heating && currentStep >= STEPS.ENGINE_STARTING) {
      // Газ пока опционален и не влияет на модель прогрева.
      const heatRate = 15;
      tCyl = Math.min(tCyl + heatRate * dt, DATA.temps.cylMax);
      tExhaust = Math.min(tExhaust + (heatRate * 0.9) * dt, DATA.temps.exhaustReady + 80);
    }

    // Учебная экспоненциальная кривая: примерно 1 кВт за первые 20 с,
    // затем ускорение до 70% уставки за 180 с (1000 → 700 кВт).
    if (currentStep === STEPS.POWER_RAMP) {
      const target = setpoint * DATA.ramp.targetShare;
      if (!rampStartedAt) rampStartedAt = now;
      const progress = Math.min((now - rampStartedAt) / (DATA.ramp.targetTimeSec * 1000), 1);
      const curve = Math.pow(progress, 3);
      pAct = target * curve;
      if (progress >= 1) {
        setStep(STEPS.STEP9_WAIT);
        logStep(`Шаг 8: Активная мощность достигла ${Math.round(pAct)} кВт.`);
        startStep9Wait();
      }
    }

    // Другие два агрегата уже находятся в работающей системе с момента старта.
    // Их мощность не является частью переходов 5г1 и не запускается кнопкой оператора.
    // После шага 9 мощность 5г1 продолжает следовать 70% от Setpoint.
    if (currentStep >= STEPS.GOTO_TP && inGroup) {
      const target = setpoint * DATA.ramp.targetShare;
      const rate = DATA.ramp.rate;
      if (pAct < target) pAct = Math.min(pAct + rate * dt, target);
      else if (pAct > target) pAct = Math.max(pAct - rate * dt, target);
    }

    // Check step transitions
    checkTransitions();

    notify();
    requestAnimationFrame(simLoop);
  }

  function checkTransitions() {
    // Step 3: starter off at 1000 RPM - check overspeed
    if (currentStep === STEPS.STARTERS_OFF) {
      if (rpm >= DATA.rpm.starterOverspeed) {
        triggerAlarm('Перекрут стартера (RPM > 1200)', true);
        addError('Перекрут стартера: стартеры не отключены вовремя');
        resetToIdle();
      }
    }

    // Step 5: heat wait
    if (currentStep === STEPS.HEAT_WAIT) {
      if (tCyl >= DATA.temps.cylMin && tExhaust >= DATA.temps.exhaustReady) {
        setStep(STEPS.GAS_ADJUST);
        logStep('Шаг 6: Температуры достигнуты. Ввод в группу доступен при 1500 RPM.');
      }
    }

    // Step 11: key protection at 50 kW
    if (currentStep >= STEPS.POWER_RAMP && currentStep < STEPS.TIE_NEIGHBORS && pAct >= DATA.keyLoad && !keyProtectionOn) {
      addError('Ключ защиты не включён при нагрузке 50 кВт');
      triggerAlarm('Потеря защиты: ключ не включён при 50 кВт', true);
    }

    // Шаг 11: ключ защиты обязательно включается на пороге 50 кВт.
    if (currentStep >= STEPS.POWER_RAMP && currentStep < STEPS.TIE_NEIGHBORS && pAct >= DATA.keyLoad && !keyProtectionOn) {
      addError('Пропущено включение ключа защиты при 50 кВт');
      triggerAlarm('Потеря защиты', true);
    }

    // Step 12: neighbor tying at thresholds
    if (currentStep === STEPS.TIE_NEIGHBORS) {
      const nextThreshold = DATA.thresholds[tiedNeighborIndex];
      if (pAct >= nextThreshold + DATA.tieMissMargin) {
        addError(`Пропущен порог ${nextThreshold} кВт: соседняя ячейка не подвязана`);
        triggerAlarm(`Неверная схема: пропуск порога ${nextThreshold} кВт`, true);
      }
    }
  }

  // --- Actions ---
  function actionStarters() {
    if (currentStep !== STEPS.IDLE) { addError('Стартеры можно включить только в начале сценария'); return; }
    setStep(STEPS.STARTERS_ENGAGED);
    heating = true;
    logStep('Шаг 1: Стартеры введены в цепь. RPM = 180 об/мин (прокрутка). Нажмите «Старт» на DEIF для запуска двигателя.');
  }

  function actionDeifStart() {
    if (currentStep !== STEPS.STARTERS_ENGAGED) { addError('Запуск на DEIF доступен только после ввода стартеров в цепь'); return; }
    // pre-start fault check
    if (Math.random() < DATA.preStartFaultProb) {
      const fault = DATA.preStartFaults[Math.floor(Math.random() * DATA.preStartFaults.length)];
      triggerAlarm(fault, true);
      addError(`Предпусковая авария: ${fault}`);
      return;
    }
    // Start engine - RPM will ramp over 15 seconds
    engineStartTime = Date.now();
    setStep(STEPS.ENGINE_STARTING);
    logStep('Шаг 2: Запуск на DEIF. Двигатель начинает разгон — RPM наберут 1000 об/мин за 15 секунд.');
  }

  function actionStartersOff() {
    if (currentStep !== STEPS.STARTERS_OFF && currentStep !== STEPS.ENGINE_STARTING) { addError('Стартеры отключаются только при RPM ≥ 1000'); return; }
    if (rpm < 800) { addError(`RPM ${Math.round(rpm)} < 800 — рано отключать стартеры`); return; }
    if (rpm > 1500) { addError(`RPM ${Math.round(rpm)} > 1500 — стартеры уже нельзя безопасно отключать`); triggerAlarm('Перекрут стартера', true); return; }
    setStep(STEPS.SETPOINT_1000);
    logStep(`Шаг 4: Стартеры отключены при ${Math.round(rpm)} об/мин. Установите уставку DEIF = 1000 кВт.`);
  }

  function actionSetpoint1000() {
    if (currentStep !== STEPS.SETPOINT_1000) return;
    if (setpoint !== DATA.setpointPreGroup) { addError(`Уставка должна быть ${DATA.setpointPreGroup} кВт`); return; }
    if (rpm < DATA.rpmReady) { addError(`RPM ${Math.round(rpm)} ниже ${DATA.rpmReady} — двигатель ещё не вышел на режим`); return; }
    setStep(STEPS.HEAT_WAIT);
    logStep('Шаг 5: Уставка 1000 кВт установлена. Ожидаем прогрев: T_цилиндров ≥ 300°C, T_масла ≥ 80°C.');
  }

  function actionSync() {
    // Кнопка «Ввод в группу» становится доступной после шага 6.
    // Нажатие запускает проверку и автосинхронизацию.
    if (currentStep !== STEPS.GAS_ADJUST && currentStep !== STEPS.SYNC) {
      addError('Ввод в группу доступен после достижения температур и 1500 RPM');
      return;
    }
    if (setpoint !== DATA.setpointPreGroup) { addError('Уставка должна быть 1000 кВт'); return; }
    if (rpm < DATA.rpmReady) { addError(`RPM ${Math.round(rpm)} — нужно 1500 об/мин для ввода в группу`); return; }
    if (tCyl < DATA.temps.cylMin || tCyl > DATA.temps.cylMax) { addError(`Температура цилиндров ${Math.round(tCyl)}°C вне диапазона 330–400°C`); triggerAlarm('Недопустимая температура цилиндров', true); return; }
    if (tExhaust < DATA.temps.exhaustReady) { addError(`Температура выхлопа ${Math.round(tExhaust)}°C ниже 400°C`); return; }

    syncing = true;
    GPU.Log.info('Автосинхронизатор запущен...');
    setTimeout(() => {
      syncing = false;
      cbaClosed = true;
      inGroup = true;
      rampStartedAt = Date.now();
      setStep(STEPS.POWER_RAMP);
      logStep('Шаг 8: Синхронизация прошла, автомат замыкнут. Мощность начинает расти.');
    }, DATA.timers.sync);
  }

  function actionBreakerOff() {
    if (!cbaClosed) return;
    cbaClosed = false; inGroup = false; syncing = false;
    setStep(STEPS.SYNC);
    logStep('ГПУ выведена из группы.');
  }

  function actionEmergency() {
    triggerAlarm('Аварийный останов нажат оператором', true);
    addError('Аварийный останов');
    resetToIdle();
  }

  function actionAlarmReset() {
    if (!alarmActive) return;
    if (currentStep === STEPS.STEP9_WAIT && step9Alarmed) {
      step9Alarmed = false;
      alarmActive = false;
      alarmText = '';
      alarmCritical = false;
      if (alarmResetTimer) clearTimeout(alarmResetTimer);
      logStep('Авария на шаге 9 сброшена вовремя. Продолжаем.');
    } else if (currentStep === STEPS.STARTERS_ENGAGED || currentStep === STEPS.ENGINE_STARTING) {
      alarmActive = false;
      alarmText = '';
      alarmCritical = false;
      setStep(STEPS.STARTERS_ENGAGED);
      logStep('Предпусковая авария сброшена. Повторите запуск на DEIF.');
    } else {
      alarmActive = false; alarmText = ''; alarmCritical = false;
      logStep('Авария сброшена.');
    }
    notify();
  }

  function startStep9Wait() {
    step9Alarmed = false;
    step9AlarmHandled = false;
    if (Math.random() < DATA.step9AlarmProb) {
      const delay = 500 + Math.random() * 3000;
      step9AlarmTimer = setTimeout(() => {
        const alarm = DATA.step9Alarms[Math.floor(Math.random() * DATA.step9Alarms.length)];
        triggerAlarm(alarm.text, alarm.critical);
        step9Alarmed = true;
        alarmResetTimer = setTimeout(() => {
          if (step9Alarmed && alarmActive) {
            addError('Авария на шаге 9 не сброшена за 3 с — сценарий остановлен');
            resetToIdle();
          }
        }, DATA.timers.alarmReset);
      }, delay);
    }
    setTimeout(() => {
      if (currentStep === STEPS.STEP9_WAIT) {
        if (step9Alarmed && alarmActive) return;
        setStep(STEPS.GOTO_TP);
        logStep('Шаг 10: 6 секунд прошли без аварий (или авария сброшена). Переходите в ТП.');
      }
    }, DATA.timers.step9);
  }

  function actionGotoTP() {
    if (currentStep !== STEPS.GOTO_TP) return;
    setStep(STEPS.KEY_PROTECTION);
    logStep('Шаг 11: Вы в ТП. При нагрузке ≥ 50 кВт включите ключ защиты.');
  }

  function actionKeyProtection(on) {
    if (currentStep !== STEPS.KEY_PROTECTION) return;
    if (on && pAct < DATA.keyLoad) { addError(`Нагрузка ${Math.round(pAct)} кВт < 50 — преждевременно`); triggerAlarm('Преждевременное включение защиты', false); return; }
    keyProtectionOn = on;
    if (on) {
      setStep(STEPS.TIE_NEIGHBORS);
      tiedNeighborIndex = 0;
      logStep('Шаг 12: Ключ защиты включён при 50 кВт. Подтверждайте подвязку соседних ячеек на порогах 200/600/1000/1300 кВт.');
    } else {
      addError('Ключ защиты выключен — сброс');
    }
    notify();
  }

  function actionTieNeighbor(cellId) {
    if (currentStep !== STEPS.TIE_NEIGHBORS) return;
    const neighbors = DATA.neighbors[machine];
    const expected = neighbors[tiedNeighborIndex];
    if (cellId !== expected) { addError(`Неверная ячейка: ожидалась ${expected}, выбрана ${cellId}`); triggerAlarm('Неверная схема подвязки', true); return; }
    // В работающей системе соседние ячейки уже могут быть подвязаны.
    // В этом случае действие оператора подтверждает готовность связи для 5г1.
    if (cellStates[cellId] !== 'tied') cellStates[cellId] = 'tied';
    tiedNeighborIndex++;
    logStep(`Соседняя ячейка ${cellId} подвязана (порог ${DATA.thresholds[tiedNeighborIndex-1]} кВт).`);
    if (tiedNeighborIndex >= neighbors.length) {
      setStep(STEPS.INCREASE_SETPOINT);
      logStep('Шаг 13: Все соседние ячейки подвязаны. Начинайте повышать уставку по 50 кВт до 1820 кВт.');
    }
    notify();
  }

  function actionSetpointUp() {
    if (currentStep !== STEPS.SETPOINT_1000 && currentStep !== STEPS.INCREASE_SETPOINT && currentStep !== STEPS.SWAP_NATIVE) return;
    const next = setpoint + DATA.setpointStep;
    if (next > DATA.setpointMax) { addError(`Превышение макс. уставки ${DATA.setpointMax} кВт`); return; }
    setpoint = next;
    logStep(`Уставка повышена до ${setpoint} кВт.`);
    if (setpoint >= DATA.setpointMax && currentStep === STEPS.INCREASE_SETPOINT) {
      setStep(STEPS.SWAP_NATIVE);
      dcSignalActive = true;
      nativeSwapIndex = 0;
      dcSignalActive = true;
      logStep(`Шаг 14: ЦОД сообщает: включена родная ячейка ${DATA.native[machine][0]}. Включите её и отключите ${DATA.neighbors[machine][0]} в течение 30 секунд.`);
    }
    notify();
  }

  function actionSetpointDown() {
    if (currentStep !== STEPS.SETPOINT_1000 && currentStep !== STEPS.INCREASE_SETPOINT && currentStep !== STEPS.SWAP_NATIVE) return;
    const next = setpoint - DATA.setpointStep;
    if (next < (currentStep === STEPS.INCREASE_SETPOINT ? DATA.setpointPreGroup : 0)) { addError('Уставка не может быть ниже текущей стадии'); return; }
    setpoint = next;
    logStep(`Уставка снижена до ${setpoint} кВт.`);
    notify();
  }

  function actionToggleNative(cellId) {
    if (currentStep !== STEPS.SWAP_NATIVE) return;
    const natives = DATA.native[machine];
    const neighbors = DATA.neighbors[machine];
    const idx = natives.indexOf(cellId);
    if (idx === -1) { addError('Это не родная ячейка текущей машины'); return; }
    if (idx !== nativeSwapIndex) { addError(`Неверный порядок: ожидается ${natives[nativeSwapIndex]}`); return; }
    if (cellStates[cellId] !== 'off') { addError('Ячейка уже включена'); return; }
    cellStates[cellId] = 'on';
    const neighborId = neighbors[idx];
    if (cellStates[neighborId] !== 'tied') { addError(`Соседняя ${neighborId} не подвязана`); return; }
    const timer = setTimeout(() => {
      if (cellStates[neighborId] === 'tied') {
        addError(`Кольцевание: родная ${cellId} включена, но соседняя ${neighborId} не отключена за 30 с`);
        triggerAlarm('Кольцевание', true);
      }
    }, DATA.ramp.cellSwapWindowMs);
    cellStates[`__timer_${cellId}`] = timer;
    logStep(`Родная ячейка ${cellId} включена. Отключите соседнюю ${neighborId} в течение 2 с.`);
    notify();
  }

  function actionToggleNeighbor(cellId) {
    if (currentStep !== STEPS.SWAP_NATIVE) return;
    const neighbors = DATA.neighbors[machine];
    const natives = DATA.native[machine];
    const idx = neighbors.indexOf(cellId);
    if (idx === -1) { addError('Это не соседняя ячейка для текущей машины'); return; }
    if (idx !== nativeSwapIndex) { addError(`Неверный порядок: ожидается отключение ${neighbors[nativeSwapIndex]}`); return; }
    const nativeId = natives[idx];
    if (cellStates[nativeId] !== 'on') { addError(`Сначала включите родную ${nativeId}`); triggerAlarm('Потеря связи: соседняя отключена до родной', true); return; }
    const timer = cellStates[`__timer_${nativeId}`];
    if (timer) clearTimeout(timer);
    delete cellStates[`__timer_${nativeId}`];
    cellStates[cellId] = 'off';
    nativeSwapIndex++;
    logStep(`Соседняя ячейка ${cellId} отключена. Пара ${nativeId} ↔ ${cellId} переключена.`);
    if (nativeSwapIndex >= natives.length) {
      setStep(STEPS.COMPLETE);
      dcSignalActive = false;
      logStep('Шаг 15: Все родные ячейки включены, соседние отключены. Сценарий завершён. ГПУ в работе.');
    } else {
      dcSignalActive = true;
      logStep(`ЦОД сообщает: включена родная ячейка ${natives[nativeSwapIndex]}. Выполните пару ${natives[nativeSwapIndex]} → ${neighbors[nativeSwapIndex]} за 30 секунд.`);
    }
    notify();
  }

  function triggerAlarm(text, critical) {
    alarmActive = true;
    alarmText = text;
    alarmCritical = critical;
    GPU.Log.error(`АВАРИЯ: ${text}`);
    notify();
  }

  function resetToIdle() {
    // Перезапуск сценария не выключает 5г2 и 5г3: они остаются работающими.
    currentStep = STEPS.IDLE;
    rpm = 0; tCyl = DATA.temps.ambient; tExhaust = DATA.temps.ambient;
    tOilPre = null; tOilPost = null; oilPressure = null;
    pAct = 0; setpoint = 0; gas = 0;
    inGroup = false; syncing = false; cbaClosed = false;
    alarmActive = false; alarmText = ''; alarmCritical = false;
    heating = false; keyProtectionOn = false; step9Alarmed = false;
    dcSignalActive = false;
    tiedNeighborIndex = 0; nativeSwapIndex = 0;
    engineStartTime = 0; rampStartedAt = 0;
    if (cellSwapTimer) clearTimeout(cellSwapTimer);
    cellSwapTimer = null; pendingCellSwap = null;
    DATA.allCells.forEach(c => cellStates[c] = 'off');
    Object.keys(initialCellLinks).forEach(c => { cellStates[c] = 'tied'; });
    DATA.native['5г2'].concat(DATA.native['5г3']).forEach(c => { cellStates[c] = 'on'; });
    startTime = Date.now();
    stepStartTime = Date.now();
    errors = 0;
    GPU.Log.info('=== СЦЕНАРИЙ СБРОШЕН ===');
    notify();
  }

  function setGas(val) {
    const clamped = Math.max(DATA.gas.min, Math.min(DATA.gas.max, val));
    gas = Math.round(clamped / DATA.gas.step) * DATA.gas.step;
    notify();
  }
  function setSetpoint(val) { setpoint = val; notify(); }
  function setMachine(m) { machine = m; notify(); }

  function init() {
    requestAnimationFrame(simLoop);
  }

  return {
    STEPS, STEP_NAMES,
    getSnapshot, subscribe, init,
    actionStarters, actionDeifStart, actionStartersOff,
    actionSetpoint1000, actionSync, actionBreakerOff,
    actionEmergency, actionAlarmReset, actionGotoTP,
    actionKeyProtection, actionTieNeighbor,
    actionSetpointUp, actionSetpointDown,
    actionToggleNative, actionToggleNeighbor,
    setGas, setSetpoint, setMachine,
    resetToIdle,
  };
})();