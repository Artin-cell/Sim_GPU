/* Графики показаний: обороты, температуры, мощность.
   История пишется раз в секунду времени сценария, на экране последние 15 минут. */
window.GPU = window.GPU || {};

GPU.Charts = (function () {
  const WINDOW = 900;      // с времени сценария на экране
  const MAX_POINTS = 3600; // хранится не больше часа истории
  const DRAW_EVERY_MS = 250;

  const C = {
    grid: '#262c33', axis: '#6e7681',
    blue: '#58a6ff', green: '#3fb950', red: '#f85149',
    orange: '#f0883e', purple: '#a371f7', teal: '#39c5cf',
  };

  const DEFS = [
    {
      title: 'Обороты 5г1, об/мин', yMax: 1600, step: 400,
      series: [{ key: 'rpm', color: C.blue, label: 'Обороты', digits: 0 }],
      bands: [{ from: 800, to: 1500, color: 'rgba(210,153,34,0.12)' }],
      lines: [{ y: 1500, color: 'rgba(63,185,80,0.7)', label: '1500' }, { y: 800, color: 'rgba(210,153,34,0.6)', label: '800' }],
      note: 'жёлтая зона: стартеры можно отключать',
    },
    {
      title: 'Температуры 5г1, °C', yMax: 550, step: 100, autoMax: true,
      series: [
        { key: 'cyl', color: C.orange, label: 'Цилиндры', digits: 0 },
        { key: 'exh', color: C.red, label: 'Выхлоп', digits: 0 },
      ],
      bands: [{ from: 330, to: 400, color: 'rgba(63,185,80,0.12)' }],
      lines: [{ y: 400, color: 'rgba(248,81,73,0.6)', label: '400' }, { y: 330, color: 'rgba(63,185,80,0.6)', label: '330' }],
      note: 'зелёная зона: цилиндры 330–400 °C',
    },
    {
      title: 'Мощность, кВт', yMax: 2000, step: 500, wide: true,
      series: [
        { key: 'p1', color: C.blue, label: '5г1 P act', digits: 0, width: 2.2 },
        { key: 'target', color: C.green, label: '70 % уставки', digits: 0, dash: [5, 4] },
        { key: 'p2', color: C.purple, label: '5г2', digits: 0 },
        { key: 'p3', color: C.teal, label: '5г3', digits: 0 },
      ],
      bands: [],
      lines: [200, 600, 1000, 1300].map(y => ({ y, color: 'rgba(139,148,158,0.35)', label: String(y) })),
      note: 'серые линии: пороги подвязки соседних ячеек',
    },
  ];

  let hist = [];
  let spikeTail = 0;
  let charts = [];
  let lastDraw = 0;

  function init(container) {
    container.innerHTML = '';
    charts = DEFS.map(def => {
      const box = document.createElement('div');
      box.className = 'chart' + (def.wide ? ' wide' : '');
      box.innerHTML = `<div class="chart-head"><b>${def.title}</b><small>${def.note}</small></div>
        <div class="chart-legend"></div><canvas></canvas>`;
      container.appendChild(box);
      return { def, canvas: box.querySelector('canvas'), legend: box.querySelector('.chart-legend') };
    });
  }

  function sample(v) {
    const s = v.s, d = v.disp;
    const [m2, m3] = v.OTHERS;
    return {
      t: s.simTime,
      rpm: d.rpm,
      cyl: d.cyl,
      exh: d.exh,
      p1: d.power[v.OP],
      p2: d.power[m2],
      p3: d.power[m3],
      target: s.breaker === 'closed' ? s.setpoint * v.D.powerShare : null,
    };
  }

  function update(v) {
    const now = v.s.simTime;
    let last = hist[hist.length - 1];
    if (last && now < last.t) { hist = []; last = undefined; } // перезапуск сценария
    // Обычно точка раз в 1 с времени сценария. Во время скачка детонации и сразу после него
    // пишем каждый кадр, иначе пик 0,3 с потеряется между точками.
    const spike = v.disp.spike;
    if (!last || now - last.t >= 1 || spike || spikeTail > 0) {
      if (!last || now > last.t) {
        hist.push(sample(v));
        if (hist.length > MAX_POINTS) hist.shift();
      }
      spikeTail = spike ? 3 : Math.max(0, spikeTail - 1);
    }
    const real = Date.now();
    if (real - lastDraw < DRAW_EVERY_MS) return;
    lastDraw = real;
    const cur = sample(v);
    charts.forEach(ch => { legend(ch, cur); draw(ch, now); });
  }

  function legend(ch, cur) {
    ch.legend.innerHTML = ch.def.series.map(sr => {
      const val = cur[sr.key];
      const txt = val == null ? '—' : Math.round(val);
      return `<span><i style="background:${sr.color}"></i>${sr.label} <b>${txt}</b></span>`;
    }).join('');
  }

  function clock(sec) {
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function draw(ch, now) {
    const { def, canvas } = ch;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const L = 40, R = 34, T = 6, B = 18;
    const pw = w - L - R, ph = h - T - B;
    const xMin = Math.max(0, now - WINDOW);
    const xMax = Math.max(xMin + 60, now);
    // Шкала Y расширяется, если в окне есть выброс выше обычного предела (скачок детонации).
    let yMax = def.yMax;
    if (def.autoMax) {
      let peak = 0;
      for (const p of hist) {
        if (p.t < xMin - 1) continue;
        def.series.forEach(sr => { if (p[sr.key] != null && p[sr.key] > peak) peak = p[sr.key]; });
      }
      if (peak > yMax) yMax = Math.ceil(peak / 200) * 200;
    }
    const yStep = yMax > def.yMax ? 200 : def.step;
    const X = t => L + (t - xMin) / (xMax - xMin) * pw;
    const Y = y => T + ph - Math.min(Math.max(y, 0), yMax) / yMax * ph;

    g.font = '10px ui-monospace, Consolas, monospace';
    g.textBaseline = 'middle';

    def.bands.forEach(b => {
      g.fillStyle = b.color;
      g.fillRect(L, Y(b.to), pw, Y(b.from) - Y(b.to));
    });

    // Сетка и шкала Y
    g.lineWidth = 1;
    g.textAlign = 'right';
    for (let y = 0; y <= yMax; y += yStep) {
      const py = Math.round(Y(y)) + 0.5;
      g.strokeStyle = C.grid;
      g.beginPath(); g.moveTo(L, py); g.lineTo(L + pw, py); g.stroke();
      g.fillStyle = C.axis;
      g.fillText(String(y), L - 5, py);
    }

    // Шкала X: время сценария
    const span = xMax - xMin;
    const stepX = [10, 30, 60, 120, 300].find(st => span / st <= 6) || 300;
    g.textAlign = 'center';
    g.textBaseline = 'top';
    for (let t = Math.ceil(xMin / stepX) * stepX; t <= xMax; t += stepX) {
      const px = Math.round(X(t)) + 0.5;
      g.strokeStyle = C.grid;
      g.beginPath(); g.moveTo(px, T); g.lineTo(px, T + ph); g.stroke();
      g.fillStyle = C.axis;
      g.fillText(clock(t), px, T + ph + 4);
    }

    // Уставки и пороги
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    def.lines.forEach(l => {
      const py = Math.round(Y(l.y)) + 0.5;
      g.strokeStyle = l.color;
      g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(L, py); g.lineTo(L + pw, py); g.stroke();
      g.setLineDash([]);
      g.fillStyle = l.color;
      g.fillText(l.label, L + pw + 4, py);
    });

    // Кривые
    g.save();
    g.beginPath(); g.rect(L, T - 2, pw, ph + 4); g.clip();
    def.series.forEach(sr => {
      g.strokeStyle = sr.color;
      g.lineWidth = sr.width || 1.6;
      g.setLineDash(sr.dash || []);
      g.beginPath();
      let pen = false;
      for (let i = 0; i < hist.length; i++) {
        const p = hist[i];
        if (p.t < xMin - 1) continue;
        const val = p[sr.key];
        if (val == null) { pen = false; continue; }
        const px = X(p.t), py = Y(val);
        if (pen) g.lineTo(px, py); else { g.moveTo(px, py); pen = true; }
      }
      g.stroke();
    });
    g.restore();
    g.setLineDash([]);

    g.strokeStyle = C.axis;
    g.lineWidth = 1;
    g.strokeRect(L + 0.5, T + 0.5, pw, ph);
  }

  return { init, update };
})();
