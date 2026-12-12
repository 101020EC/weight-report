# V44 — plate reading errors found in the AI read log (grill started 2026-12-12)

Source: weight-ht `readlog` (12 slips, 19 real truck rows, 9–11 Dec 2026), compared with `records` (88 slips). Read only.
Hub's own log (customshub team/main/readlog) was not read.

## Findings
- **F1 — the silent plate fix was put back every time (0 of 4 kept).** 81-8846→71-8846, 72-0428→72-0458, 70-2325→70-2324,
  72-4779→72-4579; each was saved as Gemini read it. The page itself saves the fixed plate (tried locally with mock data), so a person put it back.
  Only 8846 had a matching empty weight in `records` (12,370 on 18 Sep), so that fix may have been right. 72-4779 weighed 13,600 vs 13,050: likely another truck.
  `records` already holds 15+ pairs of plates one character apart, so "one character off" is weak evidence.
- **F2 — phantom last row (7 of 12 slips).** Gemini returns the declaration number as a plate (A011-06912-10324, A009, 72-16169 …); a person deletes the row.
- ~~F3 — 700-8492 looked impossible.~~ It is a real plate form (owner 2026-12-12).
- No plate was retyped to something new by a person in these 12 slips.

## Decisions
- **Q1 (owner 2026-12-12): no silent plate change.** Keep the plate as Gemini read it; a "!" in the plate cell, tap → "ใช้ 71-8846 · เคยชั่งรถเปล่า 12,370 ตรงกัน",
  tap the line to use it. Only when the empty weight matches (same slip weight, or within ±100 kg of a scale weighing → "ใกล้เคียงกัน").
  **A similar plate with another weight gets no "!"** (owner, after seeing the screenshots; first answer was to warn in both cases). Same in customshub.
- **Q2 (owner 2026-12-12): drop the row silently when its plate starts with "A" and it has no gross weight** (นน.ชั่งได้ empty or 0; the empty
  weight may hold declaration digits). No toast, no question; the dropped row still goes in the read log. Plus a prompt line: the declaration
  number under the table is not a truck. Catches 5 of the 7 logged rows; left: `72-16169` (no weights) and `A009 / 6912 / 7911` (see Q3).
- **Q3: no format warning** — plates may start with 700 (owner 2026-12-12). `700-8492` added to the prompt's examples.

## LIVE 2026-12-12 (96fa672, with customshub f9f7257 / Pages abe0e0a6)
- index.html (copy of customshub plates.js / bridge.js, D139): `checkRow` returns `suggest` instead of changing the plate; "!" in the plate cell only
  for rows Gemini read, gone once someone types in that plate. `splitDeclRows` drops the rows before the form is filled.
- Read log: `fixes` now = suggestions a person tapped; `dropped` = the rows left out. api/gemini.js: prompt lines.
- Tests 30; customshub 544 (its test compares the inline copy here with plates.js). Both pages tried at 375 px with mock data; not with a real slip or Gemini.
- Seen, not changed: at 375 px this page cuts plates ("71-77…") in desktop Chromium; customshub fixed the same table on 2026-11-09 (skin.css, ≤480 px).
- Fixed while taking screenshots (both apps): the "!" box under the last row was cut by the table (`overflow:hidden`) → `:has(.pl-pop)` opens it. The empty-weight box had the same fault.
