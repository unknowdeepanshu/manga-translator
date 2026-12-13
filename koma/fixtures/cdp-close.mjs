// Reproduce/fix check: real mouse events (CDP Input.dispatchMouseEvent) on the
// launcher and the panel close button. Synthetic .click() hides pointer-capture
// bugs, so this uses OS-level input.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const targets = await (await fetch('http://127.0.0.1:9223/json/list')).json();
const pageTarget = targets.find((t) => t.type === 'page');
const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
await send('Runtime.enable');
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return r.result?.result?.value ?? ('ERR:' + JSON.stringify(r.result?.exceptionDetails ?? r).slice(0, 300));
};
const mouseClick = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
};
const rectOf = (selector) => evaluate(`(() => {
  const host = [...document.querySelectorAll('*')].find(e => e.shadowRoot);
  const el = host?.shadowRoot?.querySelector(${JSON.stringify(selector)});
  if (!el) return { missing: true };
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
})()`);
const panelExists = () => evaluate(`(() => {
  const host = [...document.querySelectorAll('*')].find(e => e.shadowRoot);
  return !!host?.shadowRoot?.querySelector('[data-koma-ui="panel"]');
})()`);
const waitFor = async (fn, label, timeoutMs = 20000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v && !v.missing) return v;
    await sleep(400);
  }
  throw new Error('timeout waiting for ' + label);
};

// Ensure panel starts closed.
await evaluate(`(() => {
  const host = [...document.querySelectorAll('*')].find(e => e.shadowRoot);
  const close = host?.shadowRoot?.querySelector('button[aria-label="Close panel"]');
  close?.click();
  return 'reset';
})()`);
await sleep(300);

const launcher = await waitFor(() => rectOf('button[aria-label^="Open Koma"]'), 'launcher');
console.log('[close-check] launcher rect:', launcher);
if (!launcher) { console.log('[close-check] FAIL: launcher not found'); ws.close(); process.exit(1); }
await mouseClick(launcher.x, launcher.y);
await sleep(500);
console.log('[close-check] panel after launcher click (expect true):', await panelExists());

// Dragging the panel must move the launcher with it, and vice versa.
const panelRect = () => evaluate(`(() => {
  const host = [...document.querySelectorAll('*')].find(e => e.shadowRoot);
  const panel = host?.shadowRoot?.querySelector('[data-koma-ui="panel"]');
  if (!panel) return { missing: true };
  const r = panel.getBoundingClientRect();
  return { x: r.x, y: r.y };
})()`);
const launcherRect = () => evaluate(`(() => {
  const host = [...document.querySelectorAll('*')].find(e => e.shadowRoot);
  const btn = host?.shadowRoot?.querySelector('button[aria-label^="Open Koma"], button[aria-label^="Close Koma"]');
  if (!btn) return { missing: true };
  const r = btn.getBoundingClientRect();
  return { x: r.x, y: r.y };
})()`);
const drag = async (from, to) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y, button: 'none' });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to.x, y: to.y, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
};

// 1) Drag the panel: launcher should follow by the same delta.
let pBefore = await panelRect();
let lBefore = await launcherRect();
await drag({ x: pBefore.x + 40, y: pBefore.y + 14 }, { x: pBefore.x - 30, y: pBefore.y - 31 });
await sleep(300);
let pAfter = await panelRect();
let lAfter = await launcherRect();
const sameDelta = (a, b, c, d) => Math.abs((c.x - a.x) - (d.x - b.x)) < 3 && Math.abs((c.y - a.y) - (d.y - b.y)) < 3;
const panelDragOk = !pAfter.missing && !lAfter.missing &&
  Math.abs(pAfter.x - pBefore.x) > 20 && Math.abs(pAfter.y - pBefore.y) > 20 &&
  sameDelta(pBefore, lBefore, pAfter, lAfter);
console.log('[close-check] panel drag moves both (expect true):', panelDragOk, { pBefore, pAfter, lBefore, lAfter });

// 2) Drag the launcher: panel should follow by the same delta.
pBefore = await panelRect();
lBefore = await launcherRect();
const lCenter = { x: lBefore.x + 26, y: lBefore.y + 26 };
await drag(lCenter, { x: lCenter.x - 60, y: lCenter.y - 40 });
await sleep(300);
pAfter = await panelRect();
lAfter = await launcherRect();
const launcherDragOk = !pAfter.missing && !lAfter.missing &&
  Math.abs(lAfter.x - lBefore.x) > 20 && Math.abs(lAfter.y - lBefore.y) > 15 &&
  sameDelta(lBefore, pBefore, lAfter, pAfter);
console.log('[close-check] launcher drag moves both (expect true):', launcherDragOk, { pBefore, pAfter, lBefore, lAfter });

const groupOk = panelDragOk && launcherDragOk;
if (!groupOk) console.log('[close-check] FAIL: drag does not move both components together');

// A real sub-pixel-free click might need a second move for layout; wait then close.
await sleep(300);
const closeBtn = await rectOf('button[aria-label="Close panel"]');
console.log('[close-check] close button rect:', closeBtn);
if (!closeBtn) { console.log('[close-check] FAIL: close button not found'); ws.close(); process.exit(1); }
await mouseClick(closeBtn.x, closeBtn.y);
await sleep(600);
const stillOpen = await panelExists();
console.log('[close-check] panel after real close click (expect false):', stillOpen);
const pass = groupOk && !stillOpen;
console.log(pass ? '[close-check] PASS: group drag + close work' : '[close-check] FAIL');
ws.close();
process.exit(pass ? 0 : 1);
