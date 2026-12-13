const targets = (await (await fetch('http://127.0.0.1:9223/json/list')).json()).filter((t) => t.type === 'page');
const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
await send('Runtime.enable');
const evalStr = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return r.result?.result?.value ?? JSON.stringify(r.result).slice(0, 400);
};
console.log('before:', await evalStr(`(() => {
  const host = [...document.querySelectorAll('*')].find(e => e.shadowRoot);
  return JSON.stringify({ tag: host?.tagName, style: host?.getAttribute('style'), pos: host ? getComputedStyle(host).position : null, pe: host ? getComputedStyle(host).pointerEvents : null });
})()`));
console.log('after manual:', await evalStr(`(() => {
  const host = [...document.querySelectorAll('*')].find(e => e.shadowRoot);
  host.style.setProperty('position', 'fixed', 'important');
  host.style.setProperty('pointer-events', 'none', 'important');
  host.style.setProperty('z-index', '2147483647', 'important');
  return JSON.stringify({ style: host.getAttribute('style'), pos: getComputedStyle(host).position, pe: getComputedStyle(host).pointerEvents, zi: getComputedStyle(host).zIndex });
})()`));
ws.close(); process.exit(0);
