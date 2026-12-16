// V42 (customshub D134): the usage schedule on the server. settings/schedule is written by Hub › Setting › แอปพลิเคชัน › Weight-report;
// this app only reads it (once a minute per instance) and decides by itself. Closed → the Gemini read and submit answer like a real
// quota-out (429 {quota:true}) — the page shows its usual sad-sloth popup — and the attempt goes to the log + Telegram (≤ 5 per device
// per Thai day). สรุปผล / รายงาน / Export stay usable while closed (V42 Q10).
const crypto = require('crypto');
const { db, ipTag } = require('./guard.js');
const S = require('./schedule.js');

const TTL_MS = 60 * 1000;
let cache = null, cacheAt = 0;

/** The schedule now (defaults when nothing is saved or the database cannot be read). */
async function loadSchedule(now = Date.now()) {
  if (cache && now - cacheAt < TTL_MS) return cache;
  let saved = null;
  try {
    const d = db();
    if (d) saved = (await d.collection('settings').doc('schedule').get()).data() || null;
    cacheAt = now;
  } catch (e) {
    console.warn('[schedule]', e.message); // keep the last good copy, else the defaults
    if (cache) return cache;
  }
  cache = S.normalize('weight', saved);
  return cache;
}

function deviceOf(req) {
  const d = String(req.headers['x-device-id'] || '');
  return /^[\w-]{8,64}$/.test(d) ? d : `ip-${ipTag(req)}`;
}

const KIND_TH = { read: 'อ่านใบชั่งด้วย Gemini', submit: 'ส่งใบเข้าสรุปผล', manual: 'กด Manual (กรอกเอง)' };

async function telegram(text) {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim(), chat = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !chat) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML' }),
    });
  } catch (e) { console.warn('[closed telegram]', e.message); }
}

/** Someone used the app while closed: log it, count it, Telegram the first 5 per device per day. Never throws. */
async function noteClosed(req, kind, now = Date.now(), who = '') {
  const d = db();
  const device = deviceOf(req);
  let count = 1;
  try {
    if (d) {
      const day = S.thaiDay(now);
      const ref = d.collection('closedHits').doc(`${day}_${crypto.createHash('sha256').update(device).digest('hex').slice(0, 24)}`);
      count = await d.runTransaction(async tx => {
        const n = ((await tx.get(ref)).data()?.count || 0) + 1;
        tx.set(ref, { count: n, day, expireAt: new Date(now + 3 * 86400e3) });
        return n;
      });
      await d.collection('log').doc().set({ action: 'closed', kind, id: null, at: now, by: who ? `customshub · ${who}` : `weight-report · ${device}`, ip: ipTag(req) });
    }
  } catch (e) { console.warn('[closed log]', e.message); }
  if (count <= S.ALERTS_PER_DEVICE_DAY) {
    const time = new Date(now).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' });
    const esc = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    await telegram(`🚫 <b>มีคนพยายามใช้ ${who ? 'ใบชั่งใน customshub' : 'weight-report'} ขณะระบบปิด</b>\n• ${KIND_TH[kind] || esc(kind)}\n• เวลา: ${time}\n` +
      (who ? `• ผู้ใช้: ${esc(who)}` : `• เครื่อง: ${esc(device.slice(0, 8))}`) +
      (count === S.ALERTS_PER_DEVICE_DAY ? `\n• ครบ ${count} ครั้งของเครื่องนี้วันนี้ — จะไม่แจ้งอีกจนถึงพรุ่งนี้` : ''));
  }
}

const QUOTA_MSG = 'โควตา Gemini ฟรีวันนี้หมดแล้ว ลองใหม่ภายหลัง';

/** true = closed (the caller answers 429 {quota:true}); the attempt is already logged. */
async function closedNow(req, kind, now = Date.now(), who = '') {
  const s = await loadSchedule(now);
  if (S.statusAt(s, now).open) return false;
  await noteClosed(req, kind, now, who);
  return true;
}

module.exports = { loadSchedule, closedNow, noteClosed, QUOTA_MSG, _reset: () => { cache = null; cacheAt = 0; } };
