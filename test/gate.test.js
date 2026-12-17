// V42 (customshub D134): the usage schedule on weight-report's server — closed answers like a quota-out, is logged, Telegram ≤ 5/device/day.
const test = require('node:test');
const assert = require('node:assert/strict');
const { install, call } = require('./fake-firestore.js');

const { main } = install();
process.env.GEMINI_API_KEY_1 = 'KEY-ONE';
process.env.TELEGRAM_BOT_TOKEN = 'bot'; process.env.TELEGRAM_CHAT_ID = 'chat';
const gate = require('../lib/gate.js');
const summary = require('../api/summary.js');
const gemini = require('../api/gemini.js');

async function withFetch(fn) {
  const sent = [], google = [];
  const real = { fetch: global.fetch, warn: console.warn, log: console.log };
  global.fetch = async (url, init) => {
    if (String(url).includes('api.telegram.org')) { sent.push(JSON.parse(init.body).text); return new Response('{}'); }
    google.push(String(url)); return new Response('{}', { status: 500 });
  };
  console.warn = console.log = () => {};
  try { return await fn(sent, google); } finally { global.fetch = real.fetch; console.warn = real.warn; console.log = real.log; }
}
const setSchedule = (s) => { main.store.set('settings/schedule', s); gate._reset(); };
const slip = { importer: 'ดิเรก', goodsType: 'หอม', origin: 'จีน', declarationNo: 'A999-99999-90001', period: '', dateIso: '2026-12-10', declaredWeight: '1', netWeight: '1', vehicles: [] };

test('closed: Gemini read + submit answer 429 {quota, manual:false}, Google is never called, each try is logged', async () => {
  setSchedule({ mode: 'closed' });
  await withFetch(async (sent, google) => {
    const r = await call(gemini, { type: 'weight', images: [{ mimeType: 'image/jpeg', data: 'AA' }] });
    assert.deepEqual([r.status, r.body.quota, r.body.manual], [429, true, false]);
    assert.equal(google.length, 0);
    const s = await call(summary, { action: 'submit', ...slip });
    assert.deepEqual([s.status, s.body.quota, s.body.manual], [429, true, false]);
    assert.equal([...main.store.keys()].some(k => k.startsWith('records/')), false, 'nothing saved');
    const closed = [...main.store].filter(([k, v]) => k.startsWith('log/') && v.action === 'closed').map(([, v]) => v.kind);
    assert.deepEqual(closed, ['read', 'submit']);
    assert.equal(sent.length, 2); assert.match(sent[0], /ขณะระบบปิด/); assert.match(sent[0], /อ่านใบชั่งด้วย Gemini/);
  });
});

test('Telegram at most 5 per device per day; another device still alerts; every try still logged', async () => {
  setSchedule({ mode: 'closed' });
  for (const k of [...main.store.keys()]) if (k.startsWith('closedHits/') || k.startsWith('log/')) main.store.delete(k);
  await withFetch(async (sent) => {
    for (let i = 0; i < 7; i++) await call(summary, { action: 'submit', ...slip }, { device: 'device-aaaa' });
    assert.equal(sent.length, 5); assert.match(sent[4], /จะไม่แจ้งอีกจนถึงพรุ่งนี้/);
    await call(summary, { action: 'submit', ...slip }, { device: 'device-bbbb' });
    assert.equal(sent.length, 6);
    assert.equal([...main.store.keys()].filter(k => k.startsWith('log/')).length, 8);
  });
});

test('open (auto, inside the window) lets submit through; สรุปผล login works while closed', async () => {
  setSchedule({ mode: 'closed' });
  await withFetch(async () => {
    const l = await call(summary, { action: 'login', pin: '1234' });
    assert.equal(l.status, 200, 'สรุปผล stays usable (V42 Q10)');
  });
  setSchedule({ mode: 'open' });
  await withFetch(async (sent) => {
    const s = await call(summary, { action: 'submit', ...slip, declarationNo: 'A999-99999-90002' });
    assert.equal(s.status, 200); assert.equal(sent.length, 0);
  });
});

test('flags: the two switches only (default on), never the schedule', async () => {
  setSchedule({ mode: 'closed', start: '2026-12-09', manual: false });
  const f = await call(summary, { action: 'flags' });
  assert.deepEqual(f.body, { manual: false, teamPull: true });
  main.store.delete('settings/schedule'); gate._reset();
  assert.deepEqual((await call(summary, { action: 'flags' })).body, { manual: true, teamPull: true });
});

test('attempt (Hub members): closed → 429 quota, logged under the e-mail, Telegram names customshub; open → ok', async () => {
  setSchedule({ mode: 'closed' });
  await withFetch(async (sent) => {
    const r = await call(summary, { action: 'attempt', kind: 'submit', by: 'member@x.th' }, { device: 'hub-12345678', origin: null });
    assert.deepEqual([r.status, r.body.quota], [429, true]);
    const row = [...main.store].filter(([k, v]) => k.startsWith('log/') && v.by === 'customshub · member@x.th').map(([, v]) => v);
    assert.equal(row.length, 1); assert.equal(row[0].kind, 'submit');
    assert.match(sent.at(-1), /ใบชั่งใน customshub/); assert.match(sent.at(-1), /member@x\.th/);
  });
  setSchedule({ mode: 'open' });
  assert.deepEqual((await call(summary, { action: 'attempt', kind: 'read' })).body, { ok: true });
});

test('V45 attempt kind manual: closed → 429 quota manual:false, logged as manual, Telegram says Manual; unknown kind → read', async () => {
  setSchedule({ mode: 'closed' });
  await withFetch(async (sent) => {
    const r = await call(summary, { action: 'attempt', kind: 'manual' }, { device: 'dev-manual-1' });
    assert.deepEqual([r.status, r.body.quota, r.body.manual], [429, true, false]);
    const row = [...main.store].filter(([k, v]) => k.startsWith('log/') && v.action === 'closed' && v.kind === 'manual');
    assert.equal(row.length, 1);
    assert.match(sent.at(-1), /กด Manual/);
    await call(summary, { action: 'attempt', kind: 'evil' }, { device: 'dev-manual-2' });
    assert.ok([...main.store].some(([k, v]) => k.startsWith('log/') && v.action === 'closed' && v.kind === 'read' && /dev-manual-2/.test(v.by)));
  });
  setSchedule({ mode: 'open' });
  assert.deepEqual((await call(summary, { action: 'attempt', kind: 'manual' })).body, { ok: true });
});

test('customshub D150: a change in settings/schedule counts at once (no 60 s copy); status is quiet', async () => {
  setSchedule({ mode: 'closed' });
  await withFetch(async (sent) => {
    const before = [...main.store.keys()].filter(k => k.startsWith('log/')).length;
    assert.deepEqual((await call(summary, { action: 'status' })).body, { open: false });
    main.store.set('settings/schedule', { mode: 'open' }); // Hub writes; no _reset()
    assert.deepEqual((await call(summary, { action: 'status' })).body, { open: true });
    main.store.set('settings/schedule', { mode: 'closed' });
    assert.deepEqual((await call(summary, { action: 'status' })).body, { open: false });
    assert.equal(sent.length, 0, 'no Telegram');
    assert.equal([...main.store.keys()].filter(k => k.startsWith('log/')).length, before, 'nothing logged');
  });
});
