// Drives a hidden Chrome through its debugging port, so the page can be tested as a person uses it
// without adding a test framework. Set CHROME to its path if it is somewhere unusual.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PLACES = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
export const chrome = PLACES.find(p => p && existsSync(p));

export async function openPage(url, { width = 1400, height = 900, phone = false, dark = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'giveortake-')), saved = join(home, 'saved');
  const child = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${home}`, '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--lang=en-GB', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const base = await new Promise((done, fail) => { let text = ''; child.stderr.on('data', d => { text += d; const m = /ws:\/\/([^/]+)\//.exec(text); if (m) done(`http://${m[1]}`); }); child.on('exit', () => fail(new Error(`Chrome stopped: ${text.slice(-300)}`))); });
  const target = (await (await fetch(`${base}/json`)).json()).find(t => t.type === 'page');
  const socket = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map(), errors = [], events = [];
  await new Promise(done => { socket.onopen = done; });
  let id = 0;
  const send = (method, params = {}) => new Promise((done, fail) => { waiting.set(++id, { done, fail }); socket.send(JSON.stringify({ id, method, params })); });
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.fail(new Error(m.error.message)) : w.done(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text);
    if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
    events.push(m.method);
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM']) await send(`${d}.enable`);
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: saved });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: phone ? 2 : 1, mobile: phone });
  if (phone) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  await send('Page.navigate', { url });
  const run = async code => { const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const page = {
    errors, saved, send, run,
    async until(code, ms = 20000) { const end = Date.now() + ms; for (;;) { const v = await run(code).catch(() => false); if (v) return v; if (Date.now() > end) throw new Error(`Waited too long for: ${code}`); await new Promise(r => setTimeout(r, 60)); } },
    async mouse(type, x, y, more = {}) { await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more }); },
    async click(x, y, more) { await page.mouse('mouseMoved', x, y, { button: 'none', buttons: 0 }); await page.mouse('mousePressed', x, y, more); await page.mouse('mouseReleased', x, y, more); },
    async drag(a, b, more) { await page.mouse('mousePressed', ...a, more); for (let i = 1; i <= 6; i++) await page.mouse('mouseMoved', a[0] + (b[0] - a[0]) * i / 6, a[1] + (b[1] - a[1]) * i / 6, more); await page.mouse('mouseReleased', ...b, more); },
    async key(key, more = {}) { const code = { Enter: 13, Escape: 27, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Tab: 9 }[key] || key.toUpperCase().charCodeAt(0); await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key.length > 1 ? key : `Key${key.toUpperCase()}`, windowsVirtualKeyCode: code, ...more }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code, ...more }); },
    async upload(selector, file) { const { root } = await send('DOM.getDocument'), { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector }); await send('DOM.setFileInputFiles', { nodeId, files: [file] }); },
    async shot(full = false) { return Buffer.from((await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full })).data, 'base64'); },
    async close() {
      const gone = new Promise(done => child.on('exit', done));
      send('Browser.close').catch(() => child.kill()); await gone; socket.close();
      // Chrome's helpers can go on writing for a moment after it has left.
      for (let i = 0; i < 25; i++) try { return rmSync(home, { recursive: true, force: true }); } catch { await new Promise(r => setTimeout(r, 200)); }
    },
  };
  await page.until("document.readyState === 'complete' && location.href !== 'about:blank'");
  return page;
}
