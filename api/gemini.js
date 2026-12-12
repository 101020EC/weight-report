// ── Gemini models (V27) ───────────────────────────────────
const { ipTag } = require('../lib/guard.js');
const { closedNow, QUOTA_MSG } = require('../lib/gate.js');
const { orderFrom, chosenOf, nextStatus, coolOrder } = require('../lib/ai-status.js');
// โมเดลฟรีของ Google (หน้าราคา 2026-10-15) เรียงตามลำดับที่ลอง — ชุดเดียวกับ customshub D65.
// ค่าเริ่มต้นเมื่อยังไม่ได้ตั้งลำดับใน customshub (D123) — Google เปลี่ยนรุ่นฟรีเมื่อไหร่ แก้ลำดับที่ customshub ได้เลย ไม่ต้อง push
// โมเดลไหนตอบ 404 = ถูกปลดแล้ว → Telegram เตือนวันละครั้งต่อโมเดล
const FREE_MODELS = ['gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-3.5-flash-lite'];
// customshub D123 (V37): the model / order come from settings/gemini (set in customshub › Setting › ใบชั่งน้ำหนัก); GEMINI_MODEL env
// only counts while nothing is saved there. Read once a minute per instance; unreadable → FREE_MODELS as before.
function modelOrder(settings = cachedSettings) {
  return orderFrom(settings, FREE_MODELS, process.env.GEMINI_MODEL);
}
let cachedSettings = null, settingsAt = 0;
/** D127: the latest skips (fresh each read, so a model that failed a moment ago is not waited on again); unreadable → none. */
async function loadSkips() {
  try { return (await db().collection('settings').doc('aiStatus').get()).data()?.skips || {}; } catch (e) { return {}; }
}
const SETTINGS_TTL_MS = 60 * 1000;
async function loadSettings(now = Date.now()) {
  if (now - settingsAt < SETTINGS_TTL_MS) return cachedSettings;
  try {
    const snap = await db().collection('settings').doc('gemini').get();
    cachedSettings = snap.exists ? snap.data() : null;
    settingsAt = now;
  } catch (e) {
    console.warn('[GEMINI SETTINGS]', e.message); // keep the last good copy (or none)
  }
  return cachedSettings;
}
const PER_CALL_MS = 25000; // เกินนี้ข้ามไปโมเดลถัดไป
const BUDGET_MS = 55000;   // รวมทุกโมเดล (vercel.json maxDuration 60)

// ── API Key Rotation ──────────────────────────────────────
// เพิ่ม key ใน Vercel Environment Variables:
// GEMINI_API_KEY_1, GEMINI_API_KEY_2, GEMINI_API_KEY_3
const KEY_SLOTS = ['GEMINI_API_KEY_1', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'GEMINI_API_KEY']; // last = fallback key เดิม
/** D123: the keys that are set with their env names (the name and last 4 characters are shown in customshub, never the key). */
function getApiSlots() {
  return KEY_SLOTS.filter(n => process.env[n] && process.env[n].length > 0).map(slot => ({ slot, key: process.env[slot] }));
}
function getApiKeys() {
  return getApiSlots().map(s => s.key);
}

function normalizeOriginToThai(origin) {
  if (!origin || typeof origin !== 'string') return origin || '';
  const trimmed = origin.trim();
  const lower = trimmed.toLowerCase();

  if (lower.includes('china') || lower.includes('chinese') || lower === 'cn') return 'จีน';
  if (lower.includes('india') || lower.includes('indian') || lower === 'in') return 'อินเดีย';
  if (lower.includes('netherland') || lower.includes('holland') || lower === 'nl') return 'เนเธอร์แลนด์';
  if (lower.includes('egypt') || lower === 'eg') return 'อียิปต์';
  if (lower.includes('vietnam') || lower.includes('viet nam') || lower === 'vn') return 'เวียดนาม';
  if (lower.includes('myanmar') || lower.includes('burma') || lower === 'mm') return 'เมียนมา';
  if (lower.includes('pakistan') || lower === 'pk') return 'ปากีสถาน';
  if (lower.includes('indonesia') || lower === 'id') return 'อินโดนีเซีย';
  if (lower.includes('malaysia') || lower === 'my') return 'มาเลเซีย';
  if (lower.includes('australia') || lower === 'au') return 'ออสเตรเลีย';
  if (lower.includes('new zealand') || lower === 'nz') return 'นิวซีแลนด์';
  if (lower.includes('usa') || lower.includes('united states') || lower === 'us') return 'สหรัฐอเมริกา';
  if (lower.includes('japan') || lower === 'jp') return 'ญี่ปุ่น';
  if (lower.includes('korea') || lower === 'kr') return 'เกาหลีใต้';
  if (lower.includes('taiwan') || lower === 'tw') return 'ไต้หวัน';

  return trimmed;
}

function todayBangkokIso() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
}

class GeminiError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}

// thinking ทำให้ช้าหลายวินาที งานนี้แค่อ่านตัวเลขจากรูป — 3.x flash: low, 2.5 flash: 0, อื่นๆ ปล่อยตามโมเดล (customshub D57)
function thinkingFor(model) {
  const v = Number((model.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1]) || 0;
  if (!/flash/.test(model)) return null;
  if (v >= 3) return { thinkingLevel: 'low' };
  if (v >= 2.5) return { thinkingBudget: 0 };
  return null;
}

// สุ่มลำดับคีย์ แล้วไล่โมเดลตามลำดับบนคีย์นั้น — โควตาฟรีนับต่อโมเดล 429 จึงไปโมเดลถัดไปคีย์เดิม;
// คีย์หมดจริงเมื่อทุกโมเดลตอบ 429 แล้วจึงไปคีย์ถัดไป. คืน { raw, modelUsed, gone } (gone = โมเดลที่ตอบ 404)
async function callGeminiWithRotation(parts, opts = {}) {
  const fetchFn = opts.fetchFn || fetch;
  const slots = opts.slots || (opts.keys ? opts.keys.map((key, i) => ({ slot: `k${i}`, key })) : getApiSlots());
  const keys = slots.map(s => s.key);
  const models = opts.models || modelOrder();
  const events = []; // D123: what each key / model answered, for settings/aiStatus
  const perCall = opts.perCall || PER_CALL_MS;
  const budget = opts.budget || BUDGET_MS;
  if (keys.length === 0) throw new GeminiError(500, 'ไม่พบ API Key ใน Environment Variables');

  const start = Date.now();
  const shuffled = [...slots].sort(() => Math.random() - 0.5);
  const gone = new Set();
  let quota = 0, slow = 0, other = null, keyErr = null;

  for (const { slot, key } of shuffled) {
    for (const model of models) {
      if (gone.has(model)) continue;
      const left = budget - (Date.now() - start);
      if (left <= 0) throw new GeminiError(504, 'AI ตอบช้าเกินไป ลองใหม่หรือกด Manual', { gone: [...gone], events });
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), Math.min(perCall, left));
      try {
        // V33 (WR-SEC-08): the key goes in a header, never in the URL (URLs end up in logs and error texts)
        const send = (think) => fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents: [{ parts }], ...(think ? { generationConfig: { thinkingConfig: think } } : {}) }),
          signal: ctl.signal
        });
        const think = thinkingFor(model);
        let resp = await send(think);
        let err = null;
        if (!resp.ok) err = await resp.json().catch(() => ({}));
        // customshub D125 (as customshub D57): a model that does not take our thinking setting → the same model once without it
        if (!resp.ok && resp.status === 400 && think && /thinking/i.test(err?.error?.message || '')) {
          resp = await send(null);
          err = resp.ok ? null : await resp.json().catch(() => ({}));
        }
        if (!resp.ok) {
          const msg = err?.error?.message || `HTTP ${resp.status}`;
          if (resp.status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) { quota++; events.push({ slot, model, kind: 'q429' }); continue; }
          if (resp.status === 404 || err?.error?.status === 'NOT_FOUND') {
            console.warn(`[GEMINI MODEL GONE] ${model}: ${msg}`);
            gone.add(model);
            events.push({ slot, model, kind: 'gone' });
            continue;
          }
          // คีย์เสีย/ถูกปิด → คีย์ถัดไป (คีย์อื่นอาจยังดี)
          if (resp.status === 401 || resp.status === 403 || /API.?KEY/i.test(msg + (err?.error?.details?.[0]?.reason || ''))) {
            console.warn(`[GEMINI BAD KEY] ${msg}`);
            keyErr = new GeminiError(502, `คีย์ Gemini ใช้ไม่ได้: ${msg}`);
            events.push({ slot, model, kind: 'bad' });
            break;
          }
          if (resp.status >= 500) { other = new GeminiError(502, `${model}: ${msg}`); events.push({ slot, model, kind: 'err', code: resp.status, msg: String(msg).slice(0, 80) }); continue; } // โมเดลล่ม/คนแน่น → ตัวถัดไปทันที (D127: ไม่ลองซ้ำ)
          throw new GeminiError(resp.status === 400 ? 400 : 502, msg, { gone: [...gone], events, final: true }); // รูป/คำขอผิด ลองตัวอื่นก็ผิดเหมือนกัน
        }
        const data = await resp.json();
        const raw = (data.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
        if (raw) { events.push({ slot, model, kind: 'ok' }); return { raw, modelUsed: model, gone: [...gone], events }; }
        other = new GeminiError(502, `${model}: ไม่มีข้อความตอบกลับ`);
        events.push({ slot, model, kind: 'empty' });
      } catch (e) {
        if (e.final) throw e;
        if (e.name === 'AbortError') { slow++; events.push({ slot, model, kind: 'slow' }); console.warn(`[GEMINI TIMEOUT] ${model}`); continue; }
        other = e instanceof GeminiError ? e : new GeminiError(502, e.message);
        events.push({ slot, model, kind: 'other' });
      } finally {
        clearTimeout(timer);
      }
    }
  }
  const g = { gone: [...gone], events };
  if (other) throw Object.assign(other, g);
  if (quota) throw new GeminiError(429, 'โควตา Gemini ฟรีวันนี้หมดแล้ว กด Manual เพื่อกรอกเอง', { ...g, quota: true });
  if (slow) throw new GeminiError(504, 'AI ตอบช้าเกินไป ลองใหม่หรือกด Manual', g);
  if (keyErr) throw Object.assign(keyErr, g);
  throw new GeminiError(502, 'ไม่มีโมเดล Gemini ที่ใช้ได้ — ตรวจรายชื่อ FREE_MODELS', g);
}

// โมเดลใน FREE_MODELS ตอบ 404 → Telegram วันละครั้งต่อโมเดล (จำวันที่ใน Firestore settings/aiAlerts)
let _db = null;
function db() {
  if (_db) return _db;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('ยังไม่ได้ตั้งค่า FIREBASE_SERVICE_ACCOUNT');
  const { initializeApp, cert, getApps } = require('firebase-admin/app');
  const { getFirestore } = require('firebase-admin/firestore');
  if (!getApps().length) initializeApp({ credential: cert(JSON.parse(raw)) });
  _db = getFirestore();
  return _db;
}
async function alertGoneModels(gone) {
  if (!gone || !gone.length) return;
  try {
    const today = todayBangkokIso();
    const ref = db().collection('settings').doc('aiAlerts');
    const fresh = await db().runTransaction(async tx => {
      const seen = (await tx.get(ref)).data() || {};
      const list = gone.filter(m => seen[m] !== today);
      if (list.length) tx.set(ref, Object.fromEntries(list.map(m => [m, today])), { merge: true });
      return list;
    });
    if (!fresh.length) return;
    await sendTelegramNotification(
      `⚠️ <b>[GEMINI MODEL GONE]</b>\n` +
      `• โมเดลที่ Google ตอบ 404: ${escapeHtml(fresh.join(', '))}\n` +
      `• แก้ลำดับโมเดลที่ customshub › Setting › ใบชั่งน้ำหนัก › Gemini ของ weight-report (มีผลภายใน 1 นาที)`
    );
  } catch (e) {
    console.error('[GEMINI GONE ALERT ERROR]', e.message);
  }
}

// D123: settings/aiStatus after every call (success or not) — never fails the request
async function recordStatus({ modelUsed = '', events = [], gone = [] }, settings, now = Date.now()) {
  try {
    const tails = Object.fromEntries(getApiSlots().map(s => [s.slot, s.key.slice(-4)]));
    const ref = db().collection('settings').doc('aiStatus');
    await db().runTransaction(async tx => {
      const prev = (await tx.get(ref)).data() || null;
      tx.set(ref, nextStatus(prev, { modelUsed, chosen: chosenOf(settings), events, gone, tails }, now));
    });
  } catch (e) {
    console.warn('[GEMINI STATUS]', e.message);
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── Telegram Notification Helper ────────────────────────────
async function sendTelegramNotification(message) {
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId   = (process.env.TELEGRAM_CHAT_ID || '').trim();

  if (!botToken || !chatId) {
    console.warn(`[TELEGRAM LOG WARNING] Missing env vars. BOT_TOKEN exists: ${!!botToken}, CHAT_ID exists: ${!!chatId}`);
    return { success: false, error: 'Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID' };
  }

  try {
    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
    let resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        parse_mode: 'HTML'
      })
    });

    if (!resp.ok) {
      const errRes = await resp.text();
      console.warn(`[TELEGRAM HTML ERROR] HTTP ${resp.status}: ${errRes} — Attempting Plaintext Fallback...`);
      // ถ้า HTML parse error ให้ส่งแบบ Plaintext ไม่ใส่ parse_mode
      const plainText = message.replace(/<[^>]*>/g, '');
      resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: plainText
        })
      });
    }

    if (!resp.ok) {
      const errRes = await resp.text();
      console.error(`[TELEGRAM API ERROR] HTTP ${resp.status}: ${errRes}`);
      return { success: false, error: errRes };
    } else {
      console.log('[TELEGRAM LOG SUCCESS] Message sent to Telegram successfully');
      return { success: true };
    }
  } catch (err) {
    console.error('[TELEGRAM LOG ERROR]', err.message);
    return { success: false, error: err.message };
  }
}

// V33 (WR-SEC-08): the page gets a plain Thai message; Google's own text stays in the log and the team's Telegram
function clientMessage(err) {
  if (err.status === 429 || err.status === 504) return err.message; // our own Thai texts (quota / too slow)
  if (err.status === 400) return 'อ่านรูปนี้ไม่ได้ ลองถ่ายใหม่หรือกด Manual';
  return 'AI อ่านไม่สำเร็จ ลองใหม่หรือกด Manual';
}

module.exports = async function handler(req, res) {
  const startTime = Date.now();
  const clientIp = `ip#${ipTag(req)}`; // V33 (WR-SEC-09): logs keep a short hash, not the address

  // CORS — จำกัดเฉพาะโดเมนแอป กันเว็บอื่นยิง API เผา quota Gemini
  const ALLOWED_ORIGINS = [
    'https://weight-report.vercel.app',
  ];
  const origin = req.headers.origin || '';
  const isAllowedOrigin = ALLOWED_ORIGINS.includes(origin);
  if (isAllowedOrigin) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

  // ถ้าเป็น request จากเบราว์เซอร์โดเมนอื่น (มี Origin แต่ไม่อยู่ใน allowlist) ให้ปฏิเสธ
  if (origin && !isAllowedOrigin) {
    return res.status(403).json({ success: false, error: 'Origin not allowed' });
  }

  // V42 (customshub D134): closed by the usage schedule → the same answer as a real quota-out; the page shows its sloth popup
  if (await closedNow(req, 'read')) return res.status(429).json({ success: false, error: QUOTA_MSG, quota: true, manual: false });

  const keys = getApiKeys();
  if (keys.length === 0) {
    const err = 'ไม่พบ API Key ใน Environment Variables';
    console.error(`[ERROR] ${clientIp} | ${err}`);
    await sendTelegramNotification(`🚨 <b>[API ERROR]</b>\nError: ${err}`);
    return res.status(500).json({ success: false, error: 'AI ยังไม่พร้อมใช้ กด Manual เพื่อกรอกเอง' });
  }

  let settings = null;
  try {
    const { type, images } = req.body;
    console.log(`[REQUEST] ${clientIp} | Type: ${type} | Images: ${images?.length || 0}`);

    if (!images || !Array.isArray(images) || images.length === 0) {
      return res.status(400).json({ success: false, error: 'ไม่พบข้อมูลภาพ' });
    }

    // สร้าง parts จากรูปภาพ โดยใส่ป้ายกำกับแยกแต่ละภาพชัดเจน
    const parts = [];
    images.forEach((img, idx) => {
      parts.push({ text: `[ภาพเอกสารที่ ${idx + 1}]` });
      parts.push({ inline_data: { mime_type: img.mimeType, data: img.data } });
    });

    // เพิ่ม prompt ตาม type
    if (type === 'weight') {
      parts.push({ text: PROMPT_WEIGHT });
    } else { // V35: the รายงาน page pulls from สรุปผล now — no 'team' reading
      return res.status(400).json({ success: false, error: 'type ไม่ถูกต้อง' });
    }

    // เรียก Gemini ด้วย key rotation (D123: model / order from customshub's settings)
    settings = await loadSettings();
    // customshub D127: a model that just failed (slow / server error / gone / no answer) rests for 30 min — tried after the others
    const { raw, modelUsed, gone, events } = await callGeminiWithRotation(parts, { models: coolOrder(modelOrder(settings), await loadSkips(), Date.now()) });
    await Promise.all([alertGoneModels(gone), recordStatus({ modelUsed, events, gone }, settings)]);
    const duration = Date.now() - startTime;
    const isFallback = (modelUsed !== modelOrder(settings)[0]);

    // ประมวลผลตาม type
    // helper: extract JSON จาก response ที่อาจมี text อื่นปน
    function extractJSON(rawText) {
      try { return JSON.parse(rawText.trim()); } catch(e) {}
      let clean = rawText.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
      try { return JSON.parse(clean); } catch(e) {}
      const match = rawText.match(/\{[\s\S]*\}/);
      if (match) {
        try { return JSON.parse(match[0]); } catch(e) {}
      }
      throw new Error('อ่าน JSON ไม่ได้ raw: ' + rawText.slice(0, 120));
    }

    if (type === 'weight') {
      const parsed = extractJSON(raw);
      if (parsed.declared_weight != null) {
        let str = String(parsed.declared_weight).trim();
        if (str.includes('.')) str = str.split('.')[0];
        const numOnly = str.replace(/[^0-9]/g, '');
        parsed.declared_weight = numOnly ? Number(numOnly) : null;
      }
      if (parsed.origin) {
        parsed.origin = normalizeOriginToThai(parsed.origin);
      }
      console.log(`[SUCCESS weight] ${clientIp} | Model: ${modelUsed}${isFallback ? ' (FALLBACK)' : ''} | Duration: ${duration}ms`);

      // ส่ง Telegram แจ้งเตือนสำเร็จ
      try {
        const dateStr = escapeHtml(parsed.date || '-');
        const importerStr = escapeHtml(parsed.importer || '-');
        const declNoStr = escapeHtml(parsed.declaration_no || '-');
        const goodsTypeStr = escapeHtml(parsed.goods_type || 'สินค้า');
        const numWeight = parseFloat(String(parsed.declared_weight || '').replace(/,/g, ''));
        const declWeightStr = !isNaN(numWeight) && numWeight > 0 ? numWeight.toLocaleString('en-US') + ' KG' : '-';
        const vehCount = Array.isArray(parsed.vehicles) ? parsed.vehicles.length : 0;

        const tgMsg = `⚖️ <b>[อ่านใบชั่งน้ำหนักสำเร็จ]</b>\n` +
                      `• โมเดลที่ใช้: ${modelUsed}${isFallback ? ' ⚠️ (Fallback)' : ''}\n` +
                      `• วันที่: ${dateStr}\n` +
                      `• ผู้นำเข้า: ${importerStr}\n` +
                      `• เลขที่ใบขน: <code>${declNoStr}</code>\n` +
                      `• ประเภทสินค้า: ${goodsTypeStr}\n` +
                      `• จำนวนรถ: ${vehCount} คัน\n` +
                      `⏱ เวลาประมวลผล: ${(duration / 1000).toFixed(2)}s`;
        await sendTelegramNotification(tgMsg);
      } catch (tgErr) {
        console.error('[TELEGRAM WEIGHT LOG ERROR]', tgErr.message);
      }

      return res.status(200).json({ 
        success: true, 
        data: parsed, 
        model_used: modelUsed, 
        is_fallback: isFallback 
      });

    }

  } catch (err) {
    const duration = Date.now() - startTime;
    console.error(`[ERROR] ${clientIp} | Duration: ${duration}ms | Msg: ${String(err.message || '').slice(0, 300)}`);

    const tgMsg = `🚨 <b>[API ERROR]</b>\n` +
                  `• Error: ${escapeHtml(String(err.message || 'เกิดข้อผิดพลาด').slice(0, 300))}\n` +
                  `⏱ เวลาใช้ไป: ${(duration / 1000).toFixed(2)}s`;
    await sendTelegramNotification(tgMsg);
    await alertGoneModels(err.gone);
    if (err.events) await recordStatus({ events: err.events, gone: err.gone }, settings);

    return res.status(err.status || 500).json({ success: false, error: clientMessage(err), ...(err.quota ? { quota: true } : {}) });
  }
}
module.exports._test = { callGeminiWithRotation, thinkingFor, modelOrder, FREE_MODELS, loadSettings, resetSettingsCache: () => { cachedSettings = null; settingsAt = 0; } };

// ── PROMPTS ───────────────────────────────────────────────

const PROMPT_WEIGHT = `คุณคือระบบอ่านใบชั่งน้ำหนักสินค้า ปาดังเบซาร์
อ่านข้อมูลจากภาพอย่างรายละเอียด

กฎสำคัญ:
- importer: อ่านชื่อผู้นำเข้าจากเอกสาร ถ้ามีคำว่า "ดิเรก" ในชื่อให้ใส่ "ดิเรก", "ติก๊ะ" ให้ใส่ "ติก๊ะ", "ก๊ะลี" หรือ "กะลี" ให้ใส่ "ก๊ะลี" ถ้าไม่ตรงให้ใส่ชื่อจากเอกสารตามที่เห็น
- goods_type: อ่านและระบุชื่อสินค้าภาษาไทยให้ตรงตามเอกสารฉบับนั้นๆ โดยตรง ห้ามเดาหรือเปลี่ยนคำ (เช่น "หอมหัวใหญ่", "หอมสด", "หอม", "กระเทียม")
- declared_weight: ตัวเลข KG จากเอกสารเท่านั้น (ระวังจุดทศนิยม: หากเอกสารระบุ 14,000.00 หรือ 14,000.000 ให้ใช้เฉพาะส่วนจำนวนเต็ม 14000 ห้ามนำเลข 0 หลังจุดทศนิยมมารวมเป็น 14000000)
- ห้ามคำนวณ declared_weight จากน้ำหนักชั่งลบน้ำหนักรถ
- ถ้าไม่พบข้อความน้ำหนักหน้าใบขนในเอกสาร ให้ใส่ null
- อ่านทะเบียนรถให้ครบ รวมอักษรภาษาไทยนำหน้าหรือหมวดตัวเลข เช่น "พน 8580" "70-1216" "71-5778" "72-0071" "700-8492"
- เลขที่ใบขนสินค้า (ขึ้นต้นด้วย A เช่น A011-06912-10324) ที่เขียนใต้ตารางหรือในแถวล่างสุด ไม่ใช่รถ ห้ามใส่ใน vehicles และห้ามแยกตัวเลขของมันไปเป็นทะเบียนหรือน้ำหนัก ให้ใส่ใน declaration_no เท่านั้น
- ระวังลายมือทะเบียนรถ: ทะเบียนรถบรรทุกขนส่งในไทยส่วนใหญ่ใช้หมวด 70, 71, 72, 73, 80-89 (เช่น 71-5778) ลายมือเลข 7 ที่มีม้วนหัวขีดบนซ้าย ห้ามอ่านผิดเป็นเลข 9 (เช่น 71-5778 ห้ามอ่านเป็น 91-5778)
- origin: ประเทศกำเนิดสินค้า ต้องเป็นภาษาไทยเท่านั้น เช่น จีน, อินเดีย, เนเธอร์แลนด์ (ถ้าเห็นเป็นภาษาอังกฤษ เช่น CHINA ให้แปลเป็นภาษาไทย จีน) หรือ null ถ้าไม่พบ
- การอ่านตารางน้ำหนักรถ (vehicles):
  1. ช่อง "นน.รถเปล่า" ให้แมปเข้า "empty_weight"
  2. ช่อง "นน.ชั่งได้" ให้แมปเข้า "gross_weight"
  3. ช่อง "นน.สุทธิ" ให้แมปเข้า "net_weight" (ถ้าเอกสารไม่มีช่องนี้ ให้คำนวณ net_weight = gross_weight - empty_weight)
  4. ห้ามนำค่าจากช่อง "นน.ชั่งได้" ไปใส่ใน "net_weight" แล้วคำนวณย้อนสร้างตัวเลขอื่นขึ้นมาเองเด็ดขาด
  5. ระวังเรื่องลายมือตัวเลข: เลข 1 หน้าสุดในน้ำหนักรถเปล่า (เช่น 13,180 หรือ 13,390) มีขีดหัวลง ห้ามอ่านเป็นเลข 7 (เช่น 73,180) น้ำหนักรถเปล่ามักอยู่ในช่วง 10,000 - 20,000 KG

ส่งกลับเป็น JSON เท่านั้น ห้ามมีข้อความอื่น:
{
  "importer": "ชื่อผู้นำเข้า",
  "declaration_no": "เลขที่ใบขน รูปแบบ A000-00000-00000",
  "declared_weight": ตัวเลข KG จากเอกสารเท่านั้น หรือ null ถ้าไม่พบ,
  "date": "วันที่เต็ม เช่น 25 มิถุนายน 2569",
  "goods_type": "ชื่อสินค้าภาษาไทยตรงตามเอกสาร",
  "origin": "ประเทศกำเนิดสินค้าภาษาไทย หรือ null ถ้าไม่พบ",
  "period": "ชุดที่ หรือ ช่วง ถ้ามี หรือ null",
  "vehicles": [
    {
      "plate": "ทะเบียนรถเต็ม รวมอักษรนำหน้า",
      "empty_weight": KG,
      "gross_weight": KG,
      "net_weight": KG
    }
  ]
}
net_weight=gross_weight-empty_weight, ตัวเลขไม่มี comma, ไม่พบข้อมูลใส่ null`;

