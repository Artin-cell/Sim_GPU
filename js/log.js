/* Event Log for GPU Simulator */
window.GPU = window.GPU || {};

GPU.Log = (function() {
  const entries = [];
  const subscribers = new Set();
  const MAX_ENTRIES = 500;

  function formatTime(ms) {
    const d = new Date(ms);
    return d.toLocaleTimeString('ru-RU', { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0');
  }

  function add(type, message) {
    const entry = { time: Date.now(), type, message };
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries.shift();
    subscribers.forEach(cb => cb(entry));
  }

  function subscribe(cb) { subscribers.add(cb); return () => subscribers.delete(cb); }

  function getAll() { return [...entries]; }

  function clear() {
    entries.length = 0;
    subscribers.forEach(cb => cb({ type: 'clear' }));
  }

  function download() {
    const lines = entries.map(e => `[${formatTime(e.time)}] ${e.type.toUpperCase()}: ${e.message}`);
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gpu-simulator-log-${new Date().toISOString().slice(0,19).replace(/:/g,'-')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const api = {
    info: (msg) => add('info', msg),
    step: (msg) => add('step', msg),
    success: (msg) => add('success', msg),
    warning: (msg) => add('warning', msg),
    error: (msg) => add('error', msg),
    subscribe, getAll, clear, download,
  };
  return api;
})();