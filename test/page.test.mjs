// The page as a person uses it, in a hidden Chrome. Skipped where there is no Chrome.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { chrome, openPage } from './browser.mjs';
import { camera, parcel } from '../web/make-sample.mjs';
import { pack } from '../src/file.js';

const here = f => decodeURIComponent(new URL(f, import.meta.url).pathname), url = new URL('../docs/index.html', import.meta.url).href;
if (chrome) execFileSync(process.execPath, [here('../build.mjs')]);
const jobs = [], page = (name, options, body) => jobs.push(t => t.test(name, { skip: !chrome && 'no Chrome here', timeout: 90000 }, async () => {
  const p = await openPage(url, options);
  try {
    await p.until('camera && results.size === 3 && !waiting.size');
    p.point = async (x, y, up = 0) => { const [u, v] = await p.run(`(() => { const r = board.getBoundingClientRect(), q = toScreen(${JSON.stringify(camera.toPhoto(x, y, up))}); return [q[0] + r.left, q[1] + r.top]; })()`); return [u, v]; };
    p.value = async (n = 0) => p.run(`results.get(chosen)?.values[${n}]`);
    p.file = async name => { for (let i = 0; i < 200; i++) { const f = existsSync(p.saved) && readdirSync(p.saved).find(q => q === name); if (f && statSync(join(p.saved, f)).size) { await new Promise(r => setTimeout(r, 150)); return join(p.saved, f); } await new Promise(r => setTimeout(r, 50)); } throw new Error(`${name} was never saved`); };
    p.fresh = async () => { await p.upload('#file', here('../web/sample.jpg')); await p.until('state?.guess === 0 && camera && !state.items.length'); };
    await body(p);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
}));
const near = (got, want, by, what) => assert.ok(Math.abs(got - want) <= by, `${what}: ${got} should be within ${by} of ${want}`);
const { x, y, angle, w, d, up } = parcel, corner = (a, b) => [x + a * Math.cos(angle) - b * Math.sin(angle), y + a * Math.sin(angle) + b * Math.cos(angle)];

page('a new photo: find the card, measure, undo, delete', {}, async p => {
  await p.fresh();
  assert.equal(await p.run('state.ref'), 'card');
  await p.run('setTool("box")');
  for (const [c, h] of [[corner(0, d), 0], [corner(w, d), 0], [corner(w, 0), 0], [corner(w, d), up]]) await p.click(...await p.point(...c, h));
  near(await p.value(0), w, 3, 'long'); near(await p.value(1), d, 4, 'wide'); near(await p.value(2), up, 4, 'high');
  await p.run('setTool("length")');
  await p.click(...await p.point(10, 70)); await p.click(...await p.point(110, 70));
  near(await p.value(), 100, 2.5, 'length');
  await p.run('setTool("area")');
  for (const c of [[0, 65], [40, 65], [40, 80], [0, 80], [0, 65]]) await p.click(...await p.point(...c));
  near(await p.value(), 600, 60, 'area');
  assert.equal(await p.run('state.items.length'), 3);
  await p.key('z', { modifiers: 4 }); assert.equal(await p.run('state.items.length'), 2);
  await p.key('z', { modifiers: 12 }); assert.equal(await p.run('state.items.length'), 3);
  await p.key('Escape'); await p.run('chosen = state.items[0].id; refresh()'); await p.key('Delete');
  assert.equal(await p.run('state.items.length'), 2);
});

page('trace, correct, export, and copy flat', {}, async p => {
  await p.fresh();
  await p.run('setTool("outline")');
  await p.drag(await p.point(8, 60), await p.point(112, 128));
  await p.until('item(chosen)?.kind === "outline"');
  near(await p.value(0), 78.4, 2, 'key');
  const before = await p.run('JSON.stringify(item(chosen).rings)');
  await p.run('[...document.querySelectorAll("#items button")].find(b => b.textContent === "Take a bit out").click()');
  await p.click(...await p.point(36, 82)); await p.until('item(chosen).marks.length === 1 && !busy');
  assert.notEqual(await p.run('JSON.stringify(item(chosen).rings)'), before);
  for (const [button, name, starts] of [['SVG', 'outline-1.svg', '<svg'], ['DXF', 'outline-1.dxf', '0\nSECTION'], ['STL', 'outline-1.stl', '']]) {
    await p.run(`[...document.querySelectorAll("#items button")].find(b => b.textContent === ${JSON.stringify(button)}).click()`);
    assert.ok(readFileSync(await p.file(name)).toString('latin1').startsWith(starts));
  }
  await p.run('setTool("flat")');
  await p.drag(await p.point(-10, 55), await p.point(70, 125));
  const png = readFileSync(await p.file('flat.png')), wide = png.readUInt32BE(16), tall = png.readUInt32BE(20), scale = png.readUInt32BE(png.indexOf('pHYs') + 4);
  near(Math.hypot(wide, tall) / scale * 1000, Math.hypot(80, 70), 2, 'flat copy, corner to corner in mm');
});

page('a saved picture opens again with everything in it', {}, async p => {
  const want = await p.run('JSON.stringify(state.items.map(i => [i.name, i.kind, i.up, results.get(i.id).values[0].toFixed(1)]))');
  await p.run('$("picture").click()');
  const file = await p.file('measured.png');
  await p.run('$("table").click()');
  const table = readFileSync(await p.file('sizes.csv'), 'utf8');
  assert.match(table, /^\ufeffName,What,Size,Plus or minus,Unit\r\nParcel,Long,/);
  await p.upload('#file', here('../web/sample.jpg')); await p.until('state?.guess === 0 && !state.items.length');
  await p.upload('#file', file); await p.until('state?.items.length === 3 && camera');
  assert.equal(await p.run('JSON.stringify(state.items.map(i => [i.name, i.kind, i.up, results.get(i.id).values[0].toFixed(1)]))'), want);
});

page('a tampered picture cannot run code or break the page', {}, async p => {
  const photo = new Uint8Array(readFileSync(here('../web/sample.jpg'))), good = JSON.parse(readFileSync(here('../web/sample.json'), 'utf8'));
  await p.run('$("picture").click()');
  const shell = new Uint8Array(readFileSync(await p.file('measured.png')));
  const cases = [{ ...good, items: [{ ...good.items[0], name: '<img src=x onerror=window.hit=1>' }] }, { ...good, items: [{ kind: '__proto__', points: [] }, { kind: 'length', points: [[1, 2]] }, null, 7] }, { ...good, ref: 'constructor' }, { ...good, corners: [[0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1]] }];
  for (const [n, state] of cases.entries()) {
    const f = join(p.saved, `bad${n}.png`); writeFileSync(f, pack(shell, state, photo));
    await p.run('void (window.old = photo)'); await p.upload('#file', f); await p.until('photo !== window.old && !waiting.size');
    assert.equal(await p.run('window.hit'), undefined);
  }
  await p.fresh();
});

page('everything can be done from the keyboard', {}, async p => {
  await p.fresh();
  await p.run('setTool("length"); board.focus()');
  await p.key('ArrowLeft'); await p.key('Enter');
  for (let i = 0; i < 6; i++) await p.key('ArrowRight', { modifiers: 8 });
  await p.key('Enter');
  assert.ok(await p.value() > 5);
});

page('on a phone: fits, taps and pinches', { phone: true, width: 390, height: 844 }, async p => {
  assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'));
  await p.fresh();
  const touch = (type, ...points) => p.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  await p.run('setTool("length")');
  for (const c of [[10, 70], [110, 70]]) { const at = await p.point(...c); await touch('touchStart', at); await touch('touchEnd'); }
  near(await p.value(), 100, 6, 'length by touch');
  const z = await p.run('at.z'), [u, v] = await p.point(60, 40);
  await touch('touchStart', [u - 20, v]); await touch('touchStart', [u - 20, v], [u + 20, v]); await touch('touchMove', [u - 60, v], [u + 60, v]); await touch('touchEnd');
  near(await p.run('at.z') / z, 3, 0.2, 'pinch'); assert.equal(await p.run('state.items.length + points.length'), 1);
});

test('the page', { concurrency: 3 }, t => Promise.all(jobs.map(j => j(t))));
