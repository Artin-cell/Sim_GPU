/* DEIF AGC 150 PMS Lite Panel UI */
window.GPU = window.GPU || {};

GPU.DeifPanel = (function() {
  const State = GPU.State;
  const DATA = GPU.DATA;

  let unsub = null;

  const els = {};

  function cacheElements() {
    els.rpm = document.getElementById('rpm-value');
    els.tcyl = document.getElementById('tcyl-value');
    els.toil = document.getElementById('toil-value');
    els.pact = document.getElementById('pact-value');
    els.texhaust = document.getElementById('texhaust-value');
    els.toilPre = document.getElementById('toil-pre-value');
    els.toilPost = document.getElementById('toil-post-value');
    els.oilPressure = document.getElementById('oil-pressure-value');
    els.setpoint = document.getElementById('setpoint-value');
    els.gasDown = document.getElementById('btn-gas-down');
    els.gasUp = document.getElementById('btn-gas-up');
    els.gasValue = document.getElementById('gas-value');
    els.gasValueLarge = document.getElementById('gas-value-large');

    els.indReady = document.getElementById('ind-ready').querySelector('.led');
    els.indSync = document.getElementById('ind-sync').querySelector('.led');
    els.indCba = document.getElementById('ind-cba').querySelector('.led');
    els.indAlarm = document.getElementById('ind-alarm').querySelector('.led');

    els.btnStarter = document.getElementById('btn-starter');
    els.btnStart = document.getElementById('btn-start');
    els.btnStarterOff = document.getElementById('btn-starter-off');
    els.btnStop = document.getElementById('btn-stop');
    els.btnBreaker = document.getElementById('btn-breaker');
    els.btnBreakerOff = document.getElementById('btn-breaker-off');
    els.btnEmergency = document.getElementById('btn-emergency');
    els.btnAlarmReset = document.getElementById('btn-alarm-reset');
    els.btnSetpointUp = document.getElementById('btn-setpoint-up');
    els.btnSetpointDown = document.getElementById('btn-setpoint-down');
    els.btnSetpointConfirm = document.getElementById('btn-setpoint-confirm');
    els.btnGoTp = document.getElementById('btn-go-tp');
  }

  function bindEvents() {
    els.btnStarter.addEventListener('click', () => State.actionStarters());
    els.btnStart.addEventListener('click', () => State.actionDeifStart());
    els.btnStarterOff.addEventListener('click', () => State.actionStartersOff());
    els.btnStop.addEventListener('click', () => State.actionBreakerOff());
    els.btnBreaker.addEventListener('click', () => State.actionSync());
    els.btnBreakerOff.addEventListener('click', () => State.actionBreakerOff());
    els.btnEmergency.addEventListener('click', () => State.actionEmergency());
    els.btnAlarmReset.addEventListener('click', () => State.actionAlarmReset());
    els.btnSetpointUp.addEventListener('click', () => State.actionSetpointUp());
    els.btnSetpointDown.addEventListener('click', () => State.actionSetpointDown());
    els.btnSetpointConfirm.addEventListener('click', () => State.actionSetpoint1000());
    els.btnGoTp.addEventListener('click', () => State.actionGotoTP());

    els.gasDown.addEventListener('click', () => State.setGas(State.getSnapshot().gas - DATA.gas.step));
    els.gasUp.addEventListener('click', () => State.setGas(State.getSnapshot().gas + DATA.gas.step));
  }

  function update(snap) {
    // Readouts
    els.rpm.textContent = Math.round(snap.rpm);
    els.tcyl.textContent = `${Math.round(snap.tCyl)}°C`;
    els.texhaust.textContent = `${Math.round(snap.tExhaust)}°C`;
    els.toilPre.textContent = snap.tOilPre == null ? '—' : `${Math.round(snap.tOilPre)}°C`;
    els.toilPost.textContent = snap.tOilPost == null ? '—' : `${Math.round(snap.tOilPost)}°C`;
    els.oilPressure.textContent = snap.oilPressure == null ? '—' : `${snap.oilPressure}`;
    els.pact.textContent = `${Math.round(snap.pAct)} kW`;
    els.setpoint.textContent = `${snap.setpoint} kW`;

    const gasText = snap.gas.toFixed(3).replace('.', ',');
    els.gasValue.textContent = gasText;
    els.gasValueLarge.textContent = gasText;


    // Indicators
    els.indReady.classList.toggle('active', snap.currentStep >= State.STEPS.SYNC && !snap.syncing && !snap.inGroup);
    els.indReady.classList.toggle('blink', false);
    els.indSync.classList.toggle('active', snap.syncing);
    els.indSync.classList.toggle('blink', snap.syncing);
    els.indCba.classList.toggle('active', snap.cbaClosed);
    els.indCba.classList.toggle('blink', false);
    els.indAlarm.classList.toggle('active', snap.alarmActive);
    els.indAlarm.classList.toggle('blink', snap.alarmActive);

    // Buttons state
    const step = snap.currentStep;

    // Starters (ввод в цепь): only step 0 (IDLE)
    els.btnStarter.disabled = step !== State.STEPS.IDLE;
    els.btnStarter.title = step === State.STEPS.IDLE ? 'Ввести стартеры в цепь (Шаг 1)' : 'Доступно только в начале сценария';

    // DEIF Start (запуск двигателя): step 1 (STARTERS_ENGAGED)
    els.btnStart.disabled = step !== State.STEPS.STARTERS_ENGAGED;
    els.btnStart.title = step === State.STEPS.STARTERS_ENGAGED ? 'Запуск двигателя на DEIF (Шаг 2)' : 'Доступно после ввода стартеров в цепь';

    // Отключение стартеров разрешено в рабочем диапазоне 800–1500 RPM.
    const starterOffAllowed = step === State.STEPS.ENGINE_STARTING || step === State.STEPS.STARTERS_OFF;
    els.btnStarterOff.disabled = !starterOffAllowed || snap.rpm < 800 || snap.rpm > 1500;
    els.btnStarterOff.title = els.btnStarterOff.disabled
      ? 'Отключение разрешено только при 800–1500 об/мин'
      : 'Отключить стартеры (допустимый диапазон 800–1500 об/мин)';

    // Подтвердить уставку 1000 кВт (шаг 4)
    els.btnSetpointConfirm.disabled = step !== State.STEPS.SETPOINT_1000 || snap.setpoint !== DATA.setpointPreGroup;
    els.btnSetpointConfirm.title = 'Подтвердить уставку 1000 кВт';

    // Переход в ТП (шаг 10)
    els.btnGoTp.disabled = step !== State.STEPS.GOTO_TP;
    els.btnGoTp.title = step === State.STEPS.GOTO_TP ? 'Перейти в трансформаторную подстанцию' : 'Доступно на шаге 10';

    // Stop: when in group
    els.btnStop.disabled = !snap.inGroup;
    els.btnStop.title = snap.inGroup ? 'Вывести из группы' : 'ГПУ не в группе';

    // Единственная операция синхронизации и замыкания генераторного автомата.
    const syncAvailable = step === State.STEPS.GAS_ADJUST || step === State.STEPS.SYNC;
    els.btnBreaker.disabled = !syncAvailable;
    els.btnBreaker.title = syncAvailable ? 'Ввод в группу: автосинхронизация и замыкание CBA' : 'Сначала дождитесь шага 6';

    // Breaker off: when in group
    els.btnBreakerOff.disabled = !snap.cbaClosed;
    els.btnBreakerOff.title = snap.cbaClosed ? 'Разомкнуть автомат' : 'Автомат разомкнут';

    // Emergency: always enabled after start
    els.btnEmergency.disabled = step === State.STEPS.IDLE;
    els.btnEmergency.title = 'Аварийный останов (сброс сценария)';

    // Alarm reset: when alarm active
    els.btnAlarmReset.disabled = !snap.alarmActive;
    els.btnAlarmReset.title = snap.alarmActive ? `Сбросить аварию: ${snap.alarmText}` : 'Нет активных аварий';

    // Setpoint controls
    const canAdjustSetpoint = step === State.STEPS.SETPOINT_1000 || step === State.STEPS.INCREASE_SETPOINT || step === State.STEPS.SWAP_NATIVE;
    els.btnSetpointUp.disabled = !canAdjustSetpoint || snap.setpoint >= (step === State.STEPS.SETPOINT_1000 ? DATA.setpointPreGroup : DATA.setpointMax);
    els.btnSetpointDown.disabled = !canAdjustSetpoint || snap.setpoint <= (step === State.STEPS.SETPOINT_1000 ? 0 : DATA.setpointPreGroup);
    els.btnSetpointUp.title = canAdjustSetpoint ? '+50 кВт' : 'Изменение уставки доступно на шагах 4, 13, 14';
    els.btnSetpointDown.title = canAdjustSetpoint ? '−50 кВт' : 'Изменение уставки доступно на шагах 4, 13, 14';

    // Газ регулирует только скорость прогрева и доступен на шаге 6.
    const gasEnabled = step === State.STEPS.GAS_ADJUST || step === State.STEPS.HEAT_WAIT;
    els.gasDown.disabled = !gasEnabled || snap.gas <= DATA.gas.min;
    els.gasUp.disabled = !gasEnabled || snap.gas >= DATA.gas.max;
  }

  function init() {
    cacheElements();
    bindEvents();
    unsub = State.subscribe(update);
    update(State.getSnapshot());
  }

  return { init };
})();