# V45 — empty table after ดูใบชั่ง + Manual usable while closed (grill started 2026-12-16)

**Status: LIVE 2026-12-16** — weight-report 575f089 (md5 live = local; closed `attempt kind:manual` → 429 quota/manual:false checked live,
logged as device claude-v45-check + 1 Telegram), customshub D146 6f39d78 (deployed, no 🦥 in the build), Kadee 4bbde74 (pushed).
Not tried on a real iPhone / old Windows.

## Owner's ask
1. Tapping ดูใบชั่ง shows no rows in the table; stopped working "yesterday".
2. Uploading while the app is closed: Gemini fails, yet Manual can still be pressed. Check.

## Found (2026-12-16)
- Schedule (V42): weight-report was open 9–15 Dec 2569, **closed since 16 Dec 00:00**, reopens 6 Jan 2570 (hub_status).
- Log: last real submit 15 Dec 19:15; today 13:30 one "ใช้ขณะระบบปิด: อ่านใบชั่งด้วย Gemini" (device a3808c08) — the owner's own try.
- Closed → `/api/gemini` answers 429 `{quota:true, manual:false}` → sloth popup with ปิด only (popup Manual hidden). Correct.
- **But the page's own Manual button `#manualBtn` (next to อ่านข้อมูลด้วย Gemini) stays enabled.** It only follows the Hub switch
  `appFlags.manual`, never the schedule (V42 Q5 said "apply at all times, not only while closed"; flags API deliberately never returns the
  schedule — Q2 "site looks normal until the read").
- Manual = `manualEntry()` opens the edit + table cards with **0 rows** (rows come only from a Gemini read). So after Manual, ดูใบชั่ง shows
  the slip image above an empty table — reproduced locally. This is most likely issue 1: it is the closed schedule, not a broken table.
- Submit is still refused by the server while closed (`submit` → 429 quota, manual:false), so a Manual slip cannot be saved anyway —
  the owner would only find out after typing everything in.
- Also: `readImagesWithRetry()` after 6 failed tries calls `showQuotaLimitModal()` with no argument → popup Manual shown even if closed
  (only reachable on non-quota errors; closed always answers 429 first, so not hit while closed).

- **Owner (2026-12-16): the empty table happens after a successful Gemini read**, so the Manual theory above is not issue 1.
- readlog (weight-ht, read-only check): the last reads 14–15 Dec saved 1–6 rows each, model gemini-3.1-flash-lite; 15 Dec 18:35 read
  dropped one "A015-069…" row (V44 declaration-number filter, correct). No read since — app closed 16 Dec.
- Even with 0 vehicles `populateForm` adds one blank row, so "no rows at all" cannot come from the read itself → look at the screen
  after ดูใบชั่ง (image overlay over the table, iPhone).

- **Owner (2026-12-16, corrected): the page's table is fine — the ดูใบชั่ง popup shows only the top edge of the slip photo**, so the
  slip's own rows cannot be seen. Issue 1 = the slip popup image, not the data.
- Popup code untouched since July (positionSlipModal / autoCropWhiteDocument). Chromium at 375×812 with a synthetic slip: popup 422 px tall,
  whole paper shown — not reproduced. Likely cause: `autoCropWhiteDocument` (vertical crop = longest bright band of row medians) picks a
  short band on a real photo (shadow / dark stripe / hand across the paper splits the paper → only the top piece kept; a band only needs
  > 12% of the height). Needs the actual photo to confirm.

- **Confirmed with the owner's two photos (15 Dec, ชุดที่ 1 + 2):** new-style slips are a short strip (~28% of the photo) on a light wood
  desk. Paper rows: median lum ~185, sat ~35 (bluish); wood above: lum 155–179, sat ~20; wood below ~120. Otsu splits dark/light wood,
  the longest bright band is the wood above → popup shows wood + the red overlay text only. Old full-page slips are not affected.

## Decisions
- **D1 (2026-12-16, Claude — technical, no owner choice) Crop by the printed table grid when the bright band misses it.** `gridBand()`:
  rows ≥ 30 darker than the rows 4 px away on both sides = grid line (wood grain never passes: 0 false lines on both photos); ≥ 3 lines →
  walk out from the first/last line (skip the line's blur) while rows stay within 30 of the paper's brightness, at most 1.5 rows, + ⅓ row
  margin. Used only when the old band does not cover the grid, so slips that cropped well keep their crop. Checked in the browser pane at
  375×812: both photos show the whole slip (date row → last ทะเบียนรถ row); synthetic full-page slip unchanged. `npm test` green.
  Hub's ใบชั่ง has no copy of this crop.
- **Q2 (2026-12-16, owner: "ตามแนะนำ") While closed, Manual turns grey once the sloth popup has shown** (rest of the page visit; a reload
  starts normal again). Before any read the button looks normal (V42 Q2: the page looks normal until used).
- **Q3 (2026-12-16, owner: "ตามแนะนำ")** tapping Manual asks the server first → closed = same sloth popup (ปิด only) + Manual grey, counted as a closed
  attempt (log + Telegram 5/device/day); open = straight in; server unreachable = let it open (submit is refused server-side anyway).
- **Owner (2026-12-16):** the sloth popup's warning cannot be read on old Windows. Found: heading "Free API Quota Limit Reached 🦥" — 🦥 is
  Unicode 12 (2019), missing from Windows 7/8.1's Segoe UI Emoji → box/garbage. The round sloth photo is `sad_sloth.jpg` (self-hosted, fine).
  Same heading in 4 places: weight-report index.html, customshub weight/index.html, customshub src/kadee/KadeePage.jsx,
  Antigravity/Buntuek (Kadee) app/page.js.
- **Q4 (2026-12-16, owner: "ลบออก") Drop 🦥 from the heading in all 4 places**; the sloth photo stays.

## Grill finished 2026-12-16 — build order
1. weight-report: D1 crop (done locally) · Q2/Q3 Manual gate: new `/api/summary` action `manualGate` → `closedNow(req,'manual')`
   (log + Telegram as a closed attempt) → 429 quota/manual:false; page `manualEntry()` asks first, closed → sloth (ปิด only) + Manual grey
   for the visit; network error → open the form. Also the 6-failures path keeps its Manual only while not closed. · Q4 heading.
   Remove `.tmp-v45/` (owner's photos) before commit. `npm test`, check in browser pane, push main (= deploy).
2. customshub: same Manual gate in its ใบชั่ง copy (weight/index.html, members only — admin never closed) + Q4 in weight/index.html and
   src/kadee/KadeePage.jsx → `npm run deploy`.
3. Kadee (Antigravity/Buntuek app/page.js): Q4 heading → its own deploy.
