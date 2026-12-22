// The page as a person uses it, in a hidden Chrome. Skipped where there is no Chrome.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { chrome, openPage } from './browser.mjs';
import { camera, parcel } from '../web/make-sample.mjs';
import { pack } from '../src/file.js';
import { render, lookAt } from './scene.mjs';
import { savePng } from './png-write.mjs';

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
  const cases = [{ ...good, items: [{ ...good.items[0], name: '<img src=x onerror=window.hit=1>' }] }, { ...good, items: [{ kind: '__proto__', points: [] }, { kind: 'length', points: [[1, 2]] }, null, 7] }, { ...good, ref: 'constructor' }, { ...good, unit: 'constructor' }, { ...good, items: [...good.items, { ...good.items[2], kind: 'area', points: Array.from({ length: 4000 }, (_, k) => [900 + 500 * Math.cos(k / 636), 700 + 400 * Math.sin(k / 636), 1]) }] }, { ...good, items: [{ ...good.items[2], rings: [good.items[2].rings[0].map((q, n) => n ? q : [0, -90000])] }] }, { ...good, corners: [[0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1]] }];
  for (const [n, state] of cases.entries()) {
    const f = join(p.saved, `bad${n}.png`); writeFileSync(f, pack(shell, state, photo));
    await p.run('void (window.old = photo)'); await p.upload('#file', f); await p.until('photo !== window.old && !waiting.size');
    assert.equal(await p.run('window.hit'), undefined); assert.ok(!(await p.run('$("items").textContent')).includes('NaN'));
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

page('a slip is put right or explained, not turned into a wrong size', {}, async p => {
  await p.fresh();
  const length = async (a, b) => { await p.run('setTool("length")'); await p.click(...await p.point(...a)); await p.click(...await p.point(...b)); return p.value(); };
  // Corners handed over in mirror order.
  const true_ = await length([10, 70], [110, 70]);
  await p.run('change(() => { state.corners = [1, 0, 3, 2].map(n => state.corners[n]); turnToFit(); })'); near(await p.value(), true_, 0.5, 'after mirrored corners');
  // A top pressed below the foot is asked for again, and the foot is kept.
  await p.run('setTool("height")');
  await p.click(...await p.point(...corner(w, d), up)); await p.click(...await p.point(...corner(w, d), 0));
  assert.match(await p.run('$("hint").textContent'), /top has to be above/); assert.equal(await p.run('points.length'), 1);
  // An area whose sides cross, and Undo taking back a point at a time.
  await p.run('setTool("area")');
  for (const c of [[0, 65], [40, 65], [0, 85], [40, 85]]) await p.click(...await p.point(...c));
  await p.run('finishShape()'); assert.match(await p.run('$("hint").textContent'), /would cross/);
  await p.run('$("undo").click()'); assert.equal(await p.run('points.length'), 3); await p.run('setTool("move")');
  // A known size that cannot be right is named and left out.
  await p.run('chosen = state.items[0].id; change(() => { item(chosen).known = 12; })');
  assert.match(await p.run('$("fit").textContent'), /for Length 1 does not fit/); near(await p.value(), true_, 0.5, 'with a wrong known size');
  // Escape in the middle of a drag, and a pinch that starts on a corner, change nothing.
  const before = await p.run('JSON.stringify(state)'), [u, v] = await p.point(110, 70);
  await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: u, y: v, button: 'left', clickCount: 1 }); await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: u + 60, y: v, button: 'left', buttons: 1 });
  assert.notEqual(await p.run('JSON.stringify(state)'), before);
  await p.key('Escape'); await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: u + 60, y: v, button: 'left' });
  assert.equal(await p.run('JSON.stringify(state)'), before);
});

page('work done while a slow job runs is not lost or crossed', {}, async p => {
  await p.fresh();
  await p.run('setTool("outline")'); await p.drag(await p.point(8, 60), await p.point(112, 128)); await p.until('item(chosen)?.kind === "outline"');
  // Undo the outline while it is being traced again; the next thing made must not inherit the thickness.
  await p.run('void retrace(chosen, () => ({ up: 9 })); travel(past, future); setTool("length")');
  await p.click(...await p.point(10, 70)); await p.click(...await p.point(110, 70)); await p.until('!busy && !waiting.size');
  assert.equal(await p.run('state.items.length'), 1); assert.equal(await p.run('state.items[0].up'), 0);
  // A box that cuts through the thing says so.
  await p.run('setTool("outline")'); await p.drag(await p.point(30, 60), await p.point(80, 128)); await p.until('!busy && !waiting.size && state.items.length === 2'); assert.match(await p.run('$("hint").textContent'), /edge of your box/); await p.run('travel(past, future)');
  // Two corrections in quick succession both count.
  await p.run('setTool("outline")'); await p.drag(await p.point(8, 60), await p.point(112, 128)); await p.until('item(chosen)?.kind === "outline"');
  await p.run('for (const m of [[1, 1, 0], [2, 2, 0]]) void retrace(chosen, now => ({ marks: [...now.marks, m] }))'); await p.until('item(chosen).marks.length === 2');
  // A file that is not a photo, dropped during a search, does not stop it.
  await p.run('window.old = photo; void 0'); await p.upload('#file', here('../web/sample.jpg')); await p.until('photo !== window.old');
  await p.run('void open(new Blob(["no"]))'); await p.until('state?.guess === 0 && camera');
});

page('find the others, name them, and print one at full size', {}, async p => {
  const size = { width: 1200, height: 900 }, view = lookAt({ at: [40, 30], far: 330, tilt: 10, focal: 1000, size }), disc = (x, y) => [Array.from({ length: 50 }, (_, i) => [x + 11 * Math.cos(i * Math.PI / 25), y + 11 * Math.sin(i * Math.PI / 25)])];
  const spots = [[60, -10], [100, 0], [60, 60], [0, 70], [-40, 60]], file = join(p.saved, 'washers.png');
  mkdirSync(p.saved, { recursive: true });
  savePng(file, render({ camera: view, surface: 'pale', over: 1, sheets: [{ x: -60, y: -40, w: 85.6, h: 54, round: 3.2, colour: [36, 66, 140], print: 'card' }], things: spots.map(q => ({ rings: disc(...q), up: 1, colour: [90, 60, 40] })) }));
  await p.upload('#file', file); await p.until('photo.image.width === 1200 && state?.guess === 0 && camera');
  assert.match(await p.run('$("hint").textContent'), /yellow frame, taken as a bank/); assert.equal(await p.run('$("wrong").hidden'), false);
  const at = async (x, y) => p.run(`(() => { const r = board.getBoundingClientRect(), q = toScreen(${JSON.stringify(view.toPhoto(x, y))}); return [q[0] + r.left, q[1] + r.top]; })()`), press = name => p.run(`[...document.querySelectorAll("#items button")].find(b => b.textContent === ${JSON.stringify(name)}).click()`);
  await p.run('setTool("outline")'); await p.drag(await at(44, -26), await at(76, 6)); await p.until('item(chosen)?.kind === "outline" && !busy');
  await p.run('item(chosen).name = "Coin 1"'); await press('Find others like it'); await p.until('state.items.length === 5 && !busy');
  assert.deepEqual(await p.run('state.items.map(i => i.name)'), ['Coin 1', 'Coin 2', 'Coin 3', 'Coin 4', 'Coin 5']);
  for (const n of [0, 1, 2, 3, 4]) near(await p.run(`results.get(state.items[${n}].id).values[0]`), 22, 1.5, `coin ${n + 1}`);
  assert.match(await p.run('$("tally").textContent'), /^5 outlines/);
  await press('Full-size print'); assert.ok(readFileSync(await p.file('coin-1.pdf')).toString('latin1').startsWith('%PDF-1.4'));
  await p.run('travel(past, future)'); assert.equal(await p.run('state.items.length'), 1);
  // Its thickness is changed while the search runs: nothing is added at the wrong one.
  await p.run('void findOthers(state.items[0].id); change(() => { state.items[0].up = 8; })'); await p.until('!busy && !waiting.size'); assert.equal(await p.run('state.items.length'), 1); assert.match(await p.run('$("hint").textContent'), /changed while looking/);
});

page('no card in the photo: no sizes until all four corners are placed', {}, async p => {
  const size = { width: 1200, height: 900 }, view = lookAt({ at: [100, 75], far: 420, tilt: 25, focal: 1000, size }), file = join(p.saved, 'plain.png'), sheet = [[40, 30], [160, 30], [160, 110], [40, 110]];
  mkdirSync(p.saved, { recursive: true });
  savePng(file, render({ camera: view, surface: 'pale', over: 1, things: [{ rings: [Array.from({ length: 50 }, (_, i) => [100 + 30 * Math.cos(i * Math.PI / 25), 160 + 30 * Math.sin(i * Math.PI / 25)])], up: 1, colour: [90, 60, 40] }] }));
  await p.upload('#file', file); await p.until('photo.image.width === 1200 && state?.unsure && !waiting.size');
  assert.match(await p.run('$("hint").textContent'), /No card or paper found/); assert.ok(await p.run('!camera && $("picture").disabled && $("table").disabled'));
  const at = q => p.run(`(() => { const r = board.getBoundingClientRect(), q = toScreen(${JSON.stringify(q)}); return [q[0] + r.left, q[1] + r.top]; })()`);
  await p.run('$("ref").value = "other"; $("ref").onchange(); $("refw").value = 12; $("refw").onchange(); $("refh").value = 8; $("refh").onchange()');
  if (await p.run('unit') === 'in') await p.run('$("unit").value = "cm"; $("unit").onchange(); $("refw").value = 12; $("refw").onchange(); $("refh").value = 8; $("refh").onchange()');
  const starts = await p.run('state.corners.map(c => c.slice(0, 2))');
  for (const [n, c] of sheet.entries()) {
    const from = starts.sort((a, b) => a[1] - b[1] || a[0] - b[0])[[0, 1, 3, 2][n]];
    assert.ok(await p.run('!camera'), `no scale after ${n} corners`);
    await p.drag(await at(from), await at(view.toPhoto(...c)), { modifiers: 1 });
  }
  await p.until('camera'); await p.run('setTool("length")');
  await p.click(...await at(view.toPhoto(70, 160))); await p.click(...await at(view.toPhoto(130, 160))); near(await p.value(), 60, 2.5, 'across, by a rectangle set by hand');
});

page('typing in the list is not lost, and nor is the keyboard\'s place', {}, async p => {
  const field = n => p.run(`document.querySelectorAll("#items input")[${n}].focus()`), text = t => p.send('Input.insertText', { text: t });
  await p.run('chosen = state.items[2].id; refresh()');
  await field(0); await p.run('document.activeElement.select()'); await text('Front door'); await p.key('Tab'); await p.until('document.activeElement === document.querySelectorAll("#items input")[1]');
  assert.equal(await p.run('state.items[2].name'), 'Front door');
  // Something else redraws the list half way through a number.
  await field(2); await text('1'); await p.run('refresh()'); await text('2'); await p.key('Enter', { text: '\r' }); near(await p.run('state.items[2].room / UNITS[unit].mm'), 12, 1e-9, 'room');
  await p.run('travel(past, future)');
  // Names stay different after something is deleted.
  await p.run('for (let k = 0; k < 2; k++) { tool = "length"; points = [[300, 900, 1], [600, 900 + 50 * k, 1]]; finishShape(); } remove(state.items.at(-2).id); tool = "length"; points = [[300, 900, 1], [700, 900, 1]]; finishShape();');
  const names = await p.run('state.items.map(i => i.name)'); assert.equal(new Set(names).size, names.length);
});

page('on a phone, one tap after typing is enough', { phone: true, width: 390, height: 844 }, async p => {
  await p.run('chosen = state.items[2].id; refresh()');
  const middle = q => p.run(`(() => { const e = ${q}; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const tap = async q => { const at = await middle(q); await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] }); await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await new Promise(r => setTimeout(r, 60)); };
  await tap('document.querySelectorAll("#items input")[2]'); await p.until('document.activeElement.tagName === "INPUT"'); await p.send('Input.insertText', { text: '3' });
  await tap('[...document.querySelectorAll("#items button")].find(b => b.textContent === "SVG")');
  assert.ok(readFileSync(await p.file('key.svg'), 'utf8').startsWith('<svg')); assert.match(await p.run('$("hint").textContent'), /It has 3 \w+ of room/);
});

test('the page', { concurrency: 3 }, t => Promise.all(jobs.map(j => j(t))));
