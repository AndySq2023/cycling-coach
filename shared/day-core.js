// The athlete's own record, kept by DATE rather than by plan session id.
//
// sessionFeedback is keyed to the current plan's ids and is cleared whenever a week is
// replaced or regenerated, so every RPE and note used to vanish with it. feedbackLog is
// the lasting copy: savePlan() archives into it on every save, so by the time a week is
// replaced its feedback is already here. checkins is the ten-second legs/energy tap.
//
// Pure, and loaded the same ways as proposal-core.js: a classic <script> in the app, and
// a side-effect import in api/state.js and the tests. Exposes globalThis.DayCore.
//
// normalize* and merge* must stay idempotent and order-independent: the app pushes back
// whenever its merged copy differs from the server's, so a merge that never settles would
// push on every poll.
(function (root) {
  'use strict';

  const FEEDBACK_MAX = 300;
  const CHECKIN_MAX = 400; // a bit over a year of daily taps
  const LEGS = ['Heavy', 'Okay', 'Good', 'Fresh'];
  const ENERGY = ['Low', 'Okay', 'Good', 'High'];

  const isDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const inRange = (v, lo, hi) => (v != null && v !== '' && Number.isFinite(+v) && +v >= lo && +v <= hi ? Math.round(+v * 10) / 10 : null);

  // ── feedback log ──────────────────────────────────────────
  const ACTUAL_FIELDS = { duration: 1440, distance_mi: 500, avg_hr: 250, max_hr: 250, avg_watts: 2000 };

  function cleanFeedback(e) {
    if (!e || !isDate(e.date)) return null;
    const out = { date: e.date, type: str(e.type, 80) || 'Session', at: Number.isFinite(+e.at) ? +e.at : 0 };
    // A removed rating stays as a marker. Merging only ever adds, so deleting the entry
    // here would just let the next sync bring it back.
    if (e.removed === true) return { ...out, removed: true };
    const rpe = inRange(e.rpe, 1, 10);
    if (rpe != null) out.rpe = rpe;
    const feel = (Array.isArray(e.feel) ? e.feel : []).map(f => str(f, 40)).filter(Boolean).slice(0, 8);
    if (feel.length) out.feel = feel;
    const notes = str(e.notes, 400);
    if (notes) out.notes = notes;
    // Actuals alone are Strava's to keep. An entry earns its place by saying how it felt.
    if (out.rpe == null && !out.feel && !out.notes) return null;
    const duration = inRange(e.duration, 1, 1440);
    if (duration != null) out.duration = duration;
    if (['low', 'medium', 'high', 'rest'].includes(e.intensity)) out.intensity = e.intensity;
    if (e.actual && typeof e.actual === 'object') {
      const a = {};
      Object.keys(ACTUAL_FIELDS).forEach(k => { const v = inRange(e.actual[k], 0.1, ACTUAL_FIELDS[k]); if (v != null) a[k] = v; });
      if (Object.keys(a).length) out.actual = a;
    }
    return out;
  }

  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.type < b.type ? -1 : a.type > b.type ? 1 : 0);
  // Deterministic winner: newest edit, and on a tie the larger serialisation, so two
  // devices merging the same pair in either order agree.
  const newer = (a, b) => (a.at !== b.at ? (a.at > b.at ? a : b) : (JSON.stringify(a) >= JSON.stringify(b) ? a : b));

  // The same session is the same date and type, or the same date and save time (it was
  // renamed after being rated).
  function mergeFeedbackLog(...lists) {
    const all = lists.flatMap(l => (Array.isArray(l) ? l : [])).map(cleanFeedback).filter(Boolean);
    const byType = new Map();
    all.forEach(e => { const k = e.date + '|' + e.type; byType.set(k, byType.has(k) ? newer(byType.get(k), e) : e); });
    return [...byType.values()].sort(byDate).slice(-FEEDBACK_MAX);
  }

  function archiveFeedback(log, plan, feedback) {
    const fresh = [];
    (Array.isArray(plan) ? plan : []).forEach(s => {
      const f = s && feedback && feedback[s.id];
      if (!f) return;
      const e = cleanFeedback({ date: s.date, type: s.type, duration: s.duration, intensity: s.intensity,
        rpe: f.rpe, feel: f.feel, notes: f.notes, actual: f.actual, at: f.timestamp });
      if (e) fresh.push(e);
    });
    const kept = (Array.isArray(log) ? log : []).filter(o => !fresh.some(e =>
      o.date === e.date && (o.type === e.type ? e.at >= (o.at || 0) : (e.at > 0 && o.at === e.at))));
    return mergeFeedbackLog(kept, fresh);
  }

  function removeFeedback(log, date, type, at) {
    return mergeFeedbackLog((Array.isArray(log) ? log : []).filter(e => !(e.date === date && e.type === type)), [{ date, type, at, removed: true }]);
  }

  // Rated sessions that are not in the current plan — what a replaced week left behind.
  function pastFeedback(log, plan) {
    const live = new Set((Array.isArray(plan) ? plan : []).map(s => s.date + '|' + s.type));
    return (Array.isArray(log) ? log : []).filter(e => !e.removed && !live.has(e.date + '|' + e.type));
  }

  // ── check-ins ─────────────────────────────────────────────
  function cleanCheckin(c) {
    if (!c || !isDate(c.date)) return null;
    const pick = v => (Number.isInteger(v) && v >= 1 && v <= 4 ? v : null);
    const legs = pick(c.legs), energy = pick(c.energy);
    if (legs == null && energy == null) return null;
    return { date: c.date, legs, energy, at: Number.isFinite(+c.at) ? +c.at : 0 };
  }
  function mergeCheckins(...lists) {
    const m = new Map();
    lists.flatMap(l => (Array.isArray(l) ? l : [])).map(cleanCheckin).filter(Boolean)
      .forEach(c => m.set(c.date, m.has(c.date) ? newer(m.get(c.date), c) : c));
    return [...m.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-CHECKIN_MAX);
  }
  function setCheckin(list, date, field, value, at) {
    const prev = (Array.isArray(list) ? list : []).find(c => c.date === date) || { date, legs: null, energy: null };
    return mergeCheckins((list || []).filter(c => c.date !== date), [{ ...prev, [field]: value, at }]);
  }
  const legsWord = v => LEGS[v - 1] || null;
  const energyWord = v => ENERGY[v - 1] || null;

  // ── what kind of session is this? ─────────────────────────
  // Anything that isn't rest or off-bike work counts as a planned ride.
  function isRideSession(s) {
    if (!s || s.intensity === 'rest') return false;
    return !/\b(strength|bands?|resistance|yoga|mobility|stretch\w*|walk\w*|run|running|swim\w*|gym|ski\w*|rest)\b/i.test(s.type || '');
  }

  root.DayCore = {
    FEEDBACK_MAX, CHECKIN_MAX, LEGS, ENERGY,
    mergeFeedbackLog, archiveFeedback, removeFeedback, pastFeedback,
    mergeCheckins, setCheckin, legsWord, energyWord, isRideSession,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
