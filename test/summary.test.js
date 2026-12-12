// api/summary.js + api/notify.js against the in-memory Firestore (test/fake-firestore.js). V32 + V33 (AUDIT-2026-11).
const test = require('node:test');
const assert = require('node:assert/strict');
const { install, call } = require('./fake-firestore.js');

const { main, chub } = install();
main.store.set('settings/schedule', { mode: 'open' }); // V42: these tests are about the app, not the usage schedule
const summary = require('../api/summary.js');
const notify = require('../api/notify.js');

const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
const slip = (o = {}) => ({ importer: 'ดิเรก', goodsType: 'หอม', origin: 'จีน', declarationNo: 'A018-06909-07124', period: '', dateIso: today, declaredWeight: '44,000', netWeight: '44120', vehicles: [], ...o });
let token;
const api = (action, body = {}, opt = {}) => call(summary, { action, ...body }, { token, ...opt });
const logs = (action) => [...main.store].filter(([k, v]) => k.startsWith('log/') && v.action === action).map(([, v]) => v);

test('login: wrong PIN counts down, right PIN gives a token; counters carry expireAt; old ones are cleaned (WR-DATA-04)', async () => {
  main.store.set('pin_attempts/stale1', { fails: 3, windowStart: Date.now() - 3600e3 });
  const bad = await api('login', { pin: '0000' });
  assert.equal(bad.status, 401); assert.match(bad.body.error, /เหลืออีก/);
  const counters = [...main.store].filter(([k]) => k.startsWith('pin_attempts/summary_'));
  assert.ok(counters.length === 2 && counters.every(([, v]) => v.expireAt instanceof Date));
  assert.equal(main.store.has('pin_attempts/stale1'), false, 'a counter whose window passed long ago is removed');
  const ok = await api('login', { pin: '1234' });
  assert.equal(ok.status, 200); token = ok.body.token;
  assert.equal([...main.store.keys()].filter((k) => k.startsWith('pin_attempts/summary_')).length, 0);
});

test('V32: one store — a customshub-only shift is neither seen nor filed into; submit waits, a new shift takes it in one batch', async () => {
  chub.store.set('team/main/wshifts/hubS', { startDate: today, endDate: today, createdAt: 9e15 });
  const a = await api('submit', slip());
  assert.equal(a.status, 200); assert.equal(a.body.shiftId, null);
  const before = main.stats.batches;
  const sh = await api('createShift', { startDate: today });
  assert.equal(sh.body.attached, 1);
  assert.equal(main.stats.batches - before, 1, 'shift + waiting slip in one batch (WR-DATA-05)');
  const ld = await api('load', {});
  assert.deepEqual([ld.body.shift.id, ld.body.records.map((r) => r.id), 'chubNote' in ld.body], [sh.body.id, [a.body.id], false]);
  assert.equal(logs('submit').length, 1); assert.equal(logs('createShift')[0].after.attached, 1);
});

test('edit: a number another slip already has is refused (WR-DATA-03); the change is logged with before/after (WR-DATA-02)', async () => {
  const sid = (await api('load', {})).body.shift.id;
  const b = await api('createRecord', { ...slip({ declarationNo: 'B-2' }), shiftId: sid });
  assert.equal(b.status, 200);
  const clash = await api('updateRecord', { id: b.body.id, ...slip() }); // A018-06909-07124 is the first slip
  assert.equal(clash.status, 409); assert.match(clash.body.error, /มีอยู่แล้ว/);
  const same = await api('updateRecord', { id: b.body.id, ...slip({ declarationNo: 'B-2', netWeight: '43000' }) }); // its own number
  assert.equal(same.status, 200);
  const [l] = logs('updateRecord');
  assert.deepEqual([l.id, l.before.netWeight, l.after.netWeight, l.by, typeof l.ip], [b.body.id, 44120, 43000, 'weight-report · device-0001', 'string']);
  assert.equal('vehicles' in l.before, false);
});

test('delete a slip and a shift: trash copy + delete in one batch each (WR-DATA-05), logged', async () => {
  const st = (await api('load', {})).body;
  const one = st.records.find((r) => r.declarationNo === 'B-2');
  let n = main.stats.batches;
  assert.equal((await api('deleteRecord', { id: one.id })).status, 200);
  assert.equal(main.stats.batches - n, 1);
  assert.equal(main.store.has(`records/${one.id}`), false);
  n = main.stats.batches;
  const del = await api('deleteShift', { id: st.shift.id, pin: '1234' });
  assert.deepEqual([del.status, del.body.deletedRecords, main.stats.batches - n], [200, 1, 1]);
  const trash = [...main.store].filter(([k]) => k.startsWith('trash/')).map(([, v]) => v.kind).sort();
  assert.deepEqual(trash, ['record', 'shift']);
  assert.deepEqual([logs('deleteRecord').length, logs('deleteShift').length], [1, 1]);
  assert.equal((await api('deleteShift', { id: 'hubS', pin: '1234' })).status, 404, 'a customshub shift id is not ours');
});

test('plates (WR-SEC-05): only from our page; customshub read at most once per 5 minutes', async () => {
  chub.store.set('team/main/plates/p1', { plate: '71-5778', count: 3, empties: [{ w: 9840, at: 1 }], scale: [{ w: 10200, d: '2026-05-07', type: 'ตู้ทึบ', img: 'IMG_1.JPG' }] });
  assert.equal((await api('plates', {}, { origin: null })).status, 403);
  assert.equal((await api('plates', {}, { origin: 'https://evil.example' })).status, 403);
  const p = await api('plates');
  assert.deepEqual([p.status, p.body.plates[0].plate, p.body.plates[0].empties, p.body.linked], [200, '71-5778', [{ w: 9840 }], true]);
  assert.deepEqual(p.body.plates[0].scale, [{ w: 10200, d: '2026-05-07' }], 'D122: scale weight + date only');
  chub.store.set('team/main/plates/p2', { plate: '70-1216', count: 1, empties: [] });
  assert.equal((await api('plates')).body.plates.length, 1, 'cached');
});

test('notify (WR-SEC-04): our Origin only, fields capped, at most 120 an hour per address', async () => {
  const sent = [];
  const real = global.fetch;
  global.fetch = async (url, init) => { sent.push(JSON.parse(init.body).text); return new Response('{}'); };
  process.env.TELEGRAM_BOT_TOKEN = 't'; process.env.TELEGRAM_CHAT_ID = 'c';
  try {
    const body = { action: 'report_created', declaration_no: 'A1', importer: 'x'.repeat(500), date: today, goods_type: 'หอม', plates: '71-1', diff_text: '+5 KG' };
    assert.equal((await call(notify, body, { origin: null })).status, 403, 'no Origin = not our page');
    assert.equal((await call(notify, body, { origin: 'https://evil.example' })).status, 403);
    const ok = await call(notify, body, { ip: '2.2.2.2' });
    assert.equal(ok.status, 200);
    assert.ok(sent[0].includes('x'.repeat(80)) && !sent[0].includes('x'.repeat(81)), 'importer capped at 80');
    for (let i = 1; i < 120; i++) await call(notify, body, { ip: '2.2.2.2' });
    assert.equal((await call(notify, body, { ip: '2.2.2.2' })).status, 429);
    assert.equal((await call(notify, body, { ip: '3.3.3.3' })).status, 200, 'another address is not affected');
    assert.equal((await call(notify, { action: 'nope' })).status, 400);
  } finally { global.fetch = real; }
});

test('V35 saveReportInfo: sacks + report goods name kept on the slip (goodsType untouched), checked, logged; deleted slips skipped', async () => {
  const st = (await api('createShift', { startDate: today })).body;
  const a = (await api('createRecord', { ...slip({ declarationNo: 'R-1' }), shiftId: st.id })).body;
  const b = (await api('createRecord', { ...slip({ declarationNo: 'R-2', goodsType: 'กระเทียม' }), shiftId: st.id })).body;
  const r = await api('saveReportInfo', { items: [{ id: a.id, sacks: '1,400', reportGoods: ' หอมแดง ' }, { id: b.id, sacks: '', reportGoods: '' }, { id: 'gone_1', sacks: 5 }] });
  assert.deepEqual([r.status, r.body], [200, { saved: 2, missing: 1 }]);
  const da = main.store.get(`records/${a.id}`), dbb = main.store.get(`records/${b.id}`);
  assert.deepEqual([da.sacks, da.reportGoods, da.goodsType], [1400, 'หอมแดง', 'หอม']);
  assert.deepEqual([dbb.sacks, dbb.reportGoods], [null, null]);
  const day = (await api('recordsByDate', { dateIso: today })).body.records.find((x) => x.id === a.id);
  assert.deepEqual([day.sacks, day.reportGoods], [1400, 'หอมแดง'], 'pulling again shows them');
  assert.equal(logs('saveReportInfo').length, 1, 'only the slip that changed is logged');
  for (const bad of [{ id: a.id, sacks: '1.5' }, { id: a.id, sacks: -1 }, { id: a.id, sacks: 2_000_000 }, { id: "x'", sacks: 1 }, { id: a.id, reportGoods: 'ก'.repeat(81) }]) {
    assert.equal((await api('saveReportInfo', { items: [bad] })).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal((await api('saveReportInfo', { items: [] })).status, 400);
  assert.equal((await api('saveReportInfo', { items: Array(101).fill({ id: a.id }) })).status, 400);
  assert.equal((await call(summary, { action: 'saveReportInfo', items: [{ id: a.id }] })).status, 401, 'needs the สรุปผล token');
});

test('D125 (V38): a slip read by Gemini leaves a read log next to it; one typed by hand does not', async () => {
  const aiRead = { model: 'gemini-2.5-flash', fields: { importer: 'ดิเรค', goodsType: 'หอม', origin: 'จีน', declarationNo: 'A018-06909-09999', period: '', dateIso: today, declaredWeight: 44000, extra: 'x' },
    vehicles: [{ plate: '91-5778', empty: 12000, gross: 32000 }], fixes: [{ row: 0, from: '91-5778', to: '71-5778' }], scaleTaps: [{ row: 0, w: 12540 }],
    dropped: [{ plate: 'A018-06909-09999', empty: '9999', x: 1 }] };
  const r = await api('submit', slip({ declarationNo: 'A018-06909-09999', vehicles: [{ plate: '71-5778', empty: 12540, gross: 32000, net: 19460 }], aiRead }));
  assert.equal(r.status, 200);
  const log = main.store.get(`readlog/${r.body.id}`);
  assert.equal(log.source, 'weight-report');
  assert.equal(log.model, 'gemini-2.5-flash');
  assert.match(log.by, /^weight-report · /);
  assert.deepEqual(log.changes.map((c) => [c.field, c.how]), [['importer', 'person'], ['plate', 'plates'], ['empty', 'scale']]);
  assert.equal(log.changes[1].kept, true);
  assert.deepEqual(log.dropped, [{ plate: 'A018-06909-09999', empty: '9999' }], 'V44');
  const typed = await api('submit', slip({ declarationNo: 'A018-06909-09998' }));
  assert.equal(main.store.has(`readlog/${typed.body.id}`), false);
});

test('D129: the สรุปผล token lasts 90 days', async () => {
  const before = Date.now();
  const ok = await api('login', { pin: '1234' });
  const days = (ok.body.expiresAt - before) / 864e5;
  assert.ok(days > 89.9 && days < 90.1, String(days));
});
