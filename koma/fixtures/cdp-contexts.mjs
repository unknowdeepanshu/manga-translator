const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const targets = (await (await fetch('http://127.0.0.1:9223/json/list')).json()).filter((t) => t.type === 'page');
const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map(); const contexts = []; const logs = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.executionContextCreated') contexts.push(m.params.context);
  if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
  if (m.method === 'Runtime.exceptionThrown') logs.push('EXC ctx=' + m.params.exceptionDetails.executionContextId + ': ' + (m.params.exceptionDetails.exception?.description ?? ''));
};
const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
await send('Runtime.enable'); await send('Page.enable');
await send('Page.reload', { ignoreCache: true });
await sleep(4000);
console.log('CONTEXTS:', JSON.stringify(contexts.map((c) => ({ id: c.id, name: c.name, origin: c.origin, aux: c.auxData })), null, 1));
console.log('LOGS:\n' + logs.join('\n'));
for (const c of contexts) {
  const r = await send('Runtime.evaluate', {
    contextId: c.id,
    expression: `JSON.stringify({komaRan: document.body?.getAttribute('data-koma-ran'), probeRan: document.body?.getAttribute('data-probe-ran'), chromeExt: (typeof chrome !== 'undefined' && !!chrome.runtime?.id), hosts: [...document.querySelectorAll('*')].filter(e=>e.shadowRoot).length})`,
    returnByValue: true,
  });
  console.log(`ctx ${c.id} (${c.name || 'main'}):`, r.result?.result?.value ?? JSON.stringify(r).slice(0, 300));
}
ws.close(); process.exit(0);
