// CDP probe: waits, then inspects shadow DOM + clicks launcher + reports panel contents.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let targets = [];
  for (let i = 0; i < 40 && !targets.length; i++) {
    try {
      const res = await fetch('http://127.0.0.1:9223/json/list');
      targets = (await res.json()).filter((t) => t.type === 'page');
    } catch { /* retry */ }
    if (!targets.length) await sleep(500);
  }
  if (!targets.length) { console.log(JSON.stringify({ error: 'no page target' })); return; }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(JSON.stringify(m.params.args));
    if (m.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails));
  };
  const send = (method, params = {}) => new Promise((res) => {
    const mid = ++id; pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Runtime.enable');
  await sleep(3000);

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description ?? r;
  };

  const probe1 = await evaluate(`(() => {
    const hosts = [...document.querySelectorAll('*')].filter(e => e.shadowRoot);
    const info = hosts.map(h => ({ tag: h.tagName, html: h.shadowRoot.innerHTML.slice(0, 400) }));
    const imgs = [...document.images].map(i => ({ alt: i.alt, nw: i.naturalWidth, nh: i.naturalHeight, cw: i.clientWidth, ch: i.clientHeight, src: (i.currentSrc||'').slice(-30) }));
    return JSON.stringify({ hosts: info, imgs });
  })()`);

  const clickResult = await evaluate(`(() => {
    const host = [...document.querySelectorAll('*')].find(e => e.shadowRoot);
    const btn = host?.shadowRoot?.querySelector('button[aria-label^="Open Koma"]');
    if (!btn) return 'no-launcher-button';
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10, pointerId: 1 }));
    btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10, pointerId: 1 }));
    return 'clicked';
  })()`);
  await sleep(1200);

  const probe2 = await evaluate(`(() => {
    const host = [...document.querySelectorAll('*')].find(e => e.shadowRoot);
    const root = host?.shadowRoot;
    const txt = root?.textContent?.replace(/\\s+/g, ' ').slice(0, 600);
    const previews = root ? [...root.querySelectorAll('img')].map(i => (i.src||'').slice(-40)) : [];
    return JSON.stringify({ text: txt, previews });
  })()`);

  console.log(JSON.stringify({ probe1, clickResult, probe2, errors }, null, 1));
  ws.close();
  process.exit(0);
}
main().catch((e) => { console.log(JSON.stringify({ error: String(e) })); process.exit(1); });
