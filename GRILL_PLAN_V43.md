# V43 — Lock zoom on mobile (grill started 2026-12-11)

**Status: LIVE 2026-12-11** — owner confirmed on iPhone same day

## Owner's ask
"ในมือถือหน้ารายงานซูมได้หรอ มีหน้าไหนซูมได้อีกบ้าง"

## Found (2026-12-11)
- Every page pinch-zooms: viewport (index.html:5) is only `width=device-width, initial-scale=1.0`. Double-tap zoom is already off on
  buttons/nav (`touch-action: manipulation`, line ~237) but not on plain text/space.
- รายงาน page zooms by itself on tap: `.tm-f input` (สินค้า / กระสอบ per declaration, line 545) is **15px**; iOS auto-zooms inputs < 16px.
  Every other input is already 16px. `resetZoom()` only re-runs `applyFontScale()`, it does not zoom back out.
- Intended zoom: slip popup `#slipModalImg` has its own pinch/pan (max 5×, `initSlipZoom`).
- Generated report preview `#resultImg` (page ชั่งน้ำหนัก, "รายงานพร้อมแล้ว") is shown in-page; saved via share sheet / download.
- iOS Safari ignores `user-scalable=no` / `maximum-scale` for pinch since iOS 10 → also need `gesturestart` preventDefault
  (+ guard against 2-finger touchmove) to really lock it.

## Decisions
- **Q1 (2026-12-11) Lock zoom in the whole app**, except the slip popup's own pinch-zoom. Also raise `.tm-f input` to 16px so tapping
  สินค้า/กระสอบ no longer zooms.
- **Q2 (2026-12-11) Report preview `#resultImg` does not zoom** — it is only a check before save/share; zoom it in Photos/LINE afterwards.

## Notes (Claude, no owner decision needed)
- Text stays readable without zoom: `applyFontScale()` already sets root font 20px on phones (< 500px).
- Same lock customshub uses (viewport `maximum-scale=1, user-scalable=no` + JS). weight-report also runs inside customshub/customsgate
  iframes; the lock lives in weight-report's own document, so it holds there too.

## Plan
1. viewport → `width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no`.
2. JS: `gesturestart/gesturechange` preventDefault; `touchmove` with ≥2 touches preventDefault (passive:false) unless the target is
   `#slipModalImg`; block double-tap zoom on the page (`touch-action: manipulation` on `html`), slip image keeps `touch-action:none`.
3. `.tm-f input` font-size 15px → 16px.
4. Test: `npm test`; in the browser pane (mobile preset) check no console errors, slip pinch still works (code path untouched).
   Real iPhone check is the owner's.
5. Commit + push main (= deploy).
