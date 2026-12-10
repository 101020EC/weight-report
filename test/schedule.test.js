// customshub D134 / V42: usage schedule. Copy of this test lives in Kadee and customshub — keep them equal.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/schedule.js');

const at = (iso, hh = '12:00') => Date.parse(`${iso}T${hh}:00+07:00`);

test('owner dates: weight-report open 9–15 Dec 2569 and 6–12 Jan 2570; Kadee 2–8 Dec and 30 Dec–5 Jan', () => {
  const w = S.normalize('weight', null), k = S.normalize('kadee', null);
  const openDays = (s, from, n) => Array.from({ length: n }, (_, i) => S.addDays(from, i)).filter(d => S.openOn(s, d));
  assert.deepEqual(openDays(w, '2026-12-01', 50), [
    '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15',
    '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-09', '2027-01-10', '2027-01-11', '2027-01-12']);
  assert.deepEqual(openDays(k, '2026-12-01', 40), [
    '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08',
    '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05']);
});

test('Thai day boundaries: 00:00 opens, 23:59 of the last day still open, the next 00:00 closed', () => {
  const w = S.normalize('weight', null);
  assert.equal(S.statusAt(w, at('2026-12-08', '23:59')).open, false);
  assert.equal(S.statusAt(w, at('2026-12-09', '00:00')).open, true);
  assert.equal(S.statusAt(w, at('2026-12-15', '23:59')).open, true);
  assert.equal(S.statusAt(w, at('2026-12-16', '00:00')).open, false);
  assert.equal(S.thaiDay(Date.parse('2026-12-15T17:30:00Z')), '2026-12-16'); // 00:30 Thai time
});

test('status: until / next, and the line Hub shows', () => {
  const w = S.normalize('weight', null), k = S.normalize('kadee', null);
  const now = at('2026-12-10');
  assert.deepEqual(S.statusAt(w, now), { open: true, mode: 'auto', today: '2026-12-10', until: '2026-12-15', next: null });
  assert.deepEqual(S.statusAt(k, now), { open: false, mode: 'auto', today: '2026-12-10', until: null, next: '2026-12-30' });
  assert.equal(S.statusText(S.statusAt(w, now)), '🟢 เปิดอยู่ ถึง 15 ธ.ค. 69');
  assert.equal(S.statusText(S.statusAt(k, now)), '⚪ ปิด เปิดอีกครั้ง 30 ธ.ค. 69');
  assert.equal(S.statusText(S.statusAt(k, at('2027-01-05'))), '🟢 เปิดอยู่ ถึง 5 ม.ค. 70');
});

test('modes override the cycle', () => {
  const k = S.normalize('kadee', { mode: 'open' });
  assert.equal(S.statusAt(k, at('2026-12-10')).open, true);
  assert.equal(S.statusText(S.statusAt(k, at('2026-12-10'))), '🟢 เปิดตลอด');
  const w = S.normalize('weight', { mode: 'closed' });
  assert.equal(S.statusAt(w, at('2026-12-10')).open, false);
  assert.equal(S.statusText(S.statusAt(w, at('2026-12-10'))), '⚪ ปิดตลอด');
});

test('normalize: bad values fall back, openDays never above cycleDays, switches default on', () => {
  assert.deepEqual(S.normalize('weight', { mode: 'x', start: '2026-02-30', openDays: 40, cycleDays: 14, manual: false }),
    { mode: 'auto', start: '2026-12-09', openDays: 14, cycleDays: 14, manual: false, teamPull: true });
  assert.deepEqual(S.normalize('kadee', { start: '2027-01-01', openDays: '3', cycleDays: 10 }),
    { mode: 'auto', start: '2027-01-01', openDays: 3, cycleDays: 10 });
  assert.equal('manual' in S.normalize('kadee', {}), false);
});

test('windows repeat before the start date too', () => {
  const w = S.normalize('weight', null);
  assert.equal(S.openOn(w, '2026-11-11'), true); // 9 Dec − 28
  assert.equal(S.openOn(w, '2026-11-18'), false);
});
