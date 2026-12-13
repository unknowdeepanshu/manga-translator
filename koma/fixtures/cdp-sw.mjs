const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const targets = (await (await fetch('http://127.0.0.1:9223/json/list')).json());
const sw = targets.find((t) => t.type === 'service_worker' && t.url.includes('background.js'));
console.log('SW target:', sw?.url);
const ws = new WebSocket(sw.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
await send('Runtime.enable');
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return r.result?.result?.value ?? JSON.stringify(r.result?.exceptionDetails ?? r).slice(0, 800);
};
console.log('manifest:', await evaluate(`fetch(chrome.runtime.getURL('manifest.json')).then(r=>r.text())`));
console.log('tabs:', await evaluate(`chrome.tabs.query({}).then(ts=>ts.map(t=>t.url).join(' | '))`));
console.log('content.js fetch:', await evaluate(`fetch(chrome.runtime.getURL('content-scripts/content.js')).then(r=>r.status+' len='+(r.headers.get('content-length')||'?')).catch(e=>'ERR '+e)`));
console.log('lastError:', await evaluate(`chrome.runtime.lastError ? chrome.runtime.lastError.message : 'none'`));
ws.close(); process.exit(0);
