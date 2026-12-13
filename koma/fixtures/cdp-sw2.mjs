const targets = (await (await fetch('http://127.0.0.1:9223/json/list')).json());
const sw = targets.find((t) => t.type === 'service_worker' && t.url.includes('admccjkmockfdflocgggjfgdacdodkdf'));
console.log('SW:', sw?.url);
if (!sw) process.exit(0);
const ws = new WebSocket(sw.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
await send('Runtime.enable');
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return r.result?.result?.value ?? JSON.stringify(r.result?.exceptionDetails ?? r).slice(0, 600);
};
console.log('id:', await evaluate(`chrome.runtime.id`));
console.log('manifest:', await evaluate(`JSON.stringify(chrome.runtime.getManifest())`));
console.log('tabs:', await evaluate(`chrome.tabs.query({}).then(ts=>ts.map(t=>t.id+' '+t.url).join(' | '))`));
console.log('sendMessage to tabs:', await evaluate(`chrome.tabs.query({}).then(async ts=>{ const out=[]; for(const t of ts){ try{ const r=await chrome.tabs.sendMessage(t.id,{type:'ping'}); out.push(t.id+':'+JSON.stringify(r)); }catch(e){ out.push(t.id+':ERR '+e.message); } } return out.join(' | '); })`));
ws.close(); process.exit(0);
