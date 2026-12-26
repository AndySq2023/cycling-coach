// The muscle map: a front and back figure whose regions use MuscleCore's muscle names.
//
// Original artwork — half a body, mirrored — so there is nothing to license. Two inputs
// colour it, and they are different kinds of number:
//   strength  hard sets per muscle, counted from the strength log (MuscleCore)
//   ride      0–1 per leg muscle, ESTIMATED from ride time. Nothing measures which
//             muscles a ride used; RIDE_SHARE is a plain cycling-anatomy weighting.
// Strength wins where a muscle has both, because it is the counted one.
//
// Pure. Colours are CSS variables so both themes work. Exposes globalThis.MuscleFigure.
(function (root) {
  'use strict';

  const BASE = 'M0 50L10 50C11 62 16 68 30 72C44 75 52 84 53 98C55 115 58 128 62 142C67 160 71 178 74 198C78 206 79 216 74 224C70 228 66 222 65 214C63 204 62 200 61 198C54 180 49 164 45 148C42 138 40 130 38 122C37 140 33 152 31 166C31 180 37 192 39 208C42 236 39 262 34 286C36 304 37 322 32 344C29 362 26 380 25 398C27 408 31 414 29 419L14 419C12 408 13 398 13 390C11 368 7 346 9 322C10 306 9 296 8 284C6 262 4 240 2 222L0 216Z';
  const ARM='M41 114C46 118 50 116 52 114C56 128 57 138 56 146C52 150 48 148 46 144C42 134 40 124 41 114Z',
    FORE='M47 150C52 153 57 152 60 148C65 162 68 178 71 195L63 197C56 182 50 168 47 150Z',
    DELT='M31 75C45 76 52 86 52 102C52 108 50 113 47 115C45 102 40 92 30 84Z';
  const FRONT=[['traps','M9 58C11 66 17 70 28 73L10 75Z'],
    ['delts',DELT],
    ['chest','M2 80C12 75 24 77 30 86C38 94 41 104 38 112C30 122 14 122 2 115Z'],
    ['biceps',ARM],
    ['forearms',FORE],
    ['abs','M2 124L14 126L14 139L2 139ZM2 142L14 142L14 156L2 156ZM2 159L14 159L14 174L2 174ZM2 177L14 177C13 192 8 204 2 210Z'],
    ['obliques','M18 125C26 126 33 122 36 120C35 140 30 152 29 166C29 176 31 184 32 190C24 186 19 182 17 178Z'],
    ['hip flexors','M17 184C23 189 29 192 34 195L35 204C27 202 18 198 14 192Z'],
    ['adductors','M4 218C10 220 14 228 16 240C16 252 14 262 11 270C8 254 5 236 4 218Z'],
    ['quads','M30 207C36 206 38 214 39 224C40 246 37 264 33 280C28 276 26 262 26 248C26 232 27 218 30 207ZM12 202C18 204 24 206 27 208C24 224 23 250 24 268C20 262 19 246 18 236C17 222 14 212 12 202ZM18 252C21 264 24 274 23 284C18 290 12 286 11 278C13 270 16 262 18 252Z'],
    ['calves','M30 304C35 314 34 330 29 346C27 334 27 316 30 304ZM12 304C17 318 17 334 14 348C9 336 9 318 12 304Z']];
  const BACK=[['traps','M0 52L9 56C11 66 18 71 30 74C22 80 14 86 11 96C8 110 4 122 0 130Z'],
    ['delts',DELT],
    ['upper back','M14 92C18 84 26 80 31 86C37 93 40 100 38 109C28 109 18 107 11 104Z'],
    ['lats','M10 108C20 111 30 112 38 112C37 130 33 144 29 154C20 152 10 144 4 134C7 126 9 116 10 108Z'],
    ['triceps',ARM],
    ['forearms',FORE],
    ['lower back','M2 138C8 146 16 154 27 158L28 170C18 171 8 175 2 182Z'],
    ['abductors','M30 171C35 180 38 190 39 202C36 194 32 184 28 177Z'],
    ['glutes','M2 186C12 176 28 176 35 192C40 208 36 222 26 226C16 228 6 226 2 218Z'],
    ['hamstrings','M20 230C28 230 35 226 38 218C40 244 36 264 31 282C25 276 21 254 20 230ZM5 226C10 229 14 230 17 230C18 250 18 268 14 284C9 270 6 248 5 226Z'],
    ['calves','M21 296C28 292 35 304 34 320C32 334 28 344 23 348C20 332 20 312 21 296ZM18 296C11 294 8 306 9 320C10 334 14 344 19 348Z']];

  const RIDE_SHARE = { quads: 1, glutes: 0.8, hamstrings: 0.6, calves: 0.6, 'hip flexors': 0.4 };
  const FULL_SETS = 6; // hard sets at which a muscle is drawn at full brightness

  // Leg shading for `minutes` of riding, where `refMinutes` is a full dose.
  function rideLevels(minutes, refMinutes) {
    const dose = Math.min(1, (minutes || 0) / (refMinutes || 1));
    const out = {};
    if (dose > 0) Object.keys(RIDE_SHARE).forEach(m => { out[m] = Math.round(RIDE_SHARE[m] * dose * 100) / 100; });
    return out;
  }

  function fillFor(m, strength, ride) {
    const mix = (v, t) => `color-mix(in srgb, var(${v}) ${Math.round(t * 100)}%, var(--mu-idle))`;
    const s = (strength && strength[m]) || 0, r = (ride && ride[m]) || 0;
    if (s > 0) return mix('--lift', 0.4 + 0.6 * Math.min(1, s / FULL_SETS));
    if (r > 0) return mix('--ride', 0.3 + 0.7 * Math.min(1, r));
    return 'var(--mu-idle)';
  }

  // Which side shows the work better: the one with more strength on muscles only it has.
  function bestView(strength) {
    const names = v => v.map(p => p[0]);
    const only = (a, b) => names(a).filter(m => !names(b).includes(m)).reduce((n, m) => n + ((strength && strength[m]) || 0), 0);
    return only(BACK, FRONT) > only(FRONT, BACK) ? 'back' : 'front';
  }

  const attr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

  function svg({ view = 'front', strength = {}, ride = {}, label = '', selected = null } = {}) {
    const half = `<path class="mu-base" d="${BASE}"/>` + (view === 'back' ? BACK : FRONT).map(([m, d]) =>
      `<path class="mu${m === selected ? ' sel' : ''}" data-muscle="${m}" d="${d}" style="fill:${fillFor(m, strength, ride)}"/>`).join('');
    return `<svg class="mu-fig" viewBox="-84 2 168 422" role="img" aria-label="${attr(label)}">`
      + `<ellipse class="mu-base" cx="0" cy="29" rx="16" ry="22"/><g>${half}</g><g transform="scale(-1 1)">${half}</g></svg>`;
  }

  root.MuscleFigure = { FRONT, BACK, RIDE_SHARE, FULL_SETS, rideLevels, fillFor, bestView, svg };
})(typeof globalThis !== 'undefined' ? globalThis : this);
