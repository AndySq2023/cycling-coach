// The lasting feedback log and the check-ins: what survives a replaced week, and that
// merging between devices always settles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../shared/day-core.js';
const D = globalThis.DayCore;

const plan = [
  { id: 's1', date: '2026-12-21', type: 'Zone 2', duration: 60, intensity: 'low' },
  { id: 's2', date: '2026-12-22', type: 'Threshold', duration: 60, intensity: 'high' },
];
const fb = { s1: { rpe: 4, feel: ['Strong'], notes: 'easy', timestamp: 100 }, s2: { actual: { duration: 58 }, timestamp: 200 } };

test('feedback survives the week being replaced', () => {
  const log = D.archiveFeedback([], plan, fb);
  const after = D.archiveFeedback(log, [{ id: 's1', date: '2026-12-28', type: 'Rest Day' }], {});
  assert.equal(after.length, 1);
  assert.equal(after[0].rpe, 4);
  assert.equal(after[0].notes, 'easy');
  assert.equal(after[0].date, '2026-12-21');
});

test('a Strava-only actual is not feedback', () => {
  assert.equal(D.archiveFeedback([], plan, { s2: fb.s2 }).length, 0);
});

test('re-rating a session updates it, renaming it does not duplicate it', () => {
  let log = D.archiveFeedback([], plan, fb);
  log = D.archiveFeedback(log, plan, { s1: { ...fb.s1, rpe: 7, timestamp: 300 } });
  assert.deepEqual(log.map(e => e.rpe), [7]);
  log = D.archiveFeedback(log, [{ ...plan[0], type: 'Tempo' }], { s1: { ...fb.s1, rpe: 7, timestamp: 300 } });
  assert.deepEqual(log.map(e => e.type), ['Tempo']);
});

test('a Strava actual arriving later is added without a new timestamp', () => {
  let log = D.archiveFeedback([], plan, { s1: fb.s1 });
  log = D.archiveFeedback(log, plan, { s1: { ...fb.s1, actual: { duration: 62, source: 'strava' } } });
  assert.equal(log.length, 1);
  assert.deepEqual(log[0].actual, { duration: 62 });
});

test('merges settle: idempotent and order-independent', () => {
  const a = D.archiveFeedback([], plan, fb);
  const b = [{ ...a[0], rpe: 8, at: 100 }, { date: '2026-12-01', type: 'Old', rpe: 5, at: 1 }];
  const ab = D.mergeFeedbackLog(a, b), ba = D.mergeFeedbackLog(b, a);
  assert.deepEqual(ab, ba);
  assert.deepEqual(D.mergeFeedbackLog(ab, ab), ab);
  assert.equal(JSON.stringify(D.mergeFeedbackLog(JSON.parse(JSON.stringify(ab)))), JSON.stringify(ab));
  const c = D.mergeCheckins([{ date: '2026-12-26', legs: 1, energy: null, at: 5 }], [{ date: '2026-12-26', legs: 3, energy: 2, at: 9 }]);
  assert.deepEqual(c, [{ date: '2026-12-26', legs: 3, energy: 2, at: 9 }]);
  assert.equal(JSON.stringify(D.mergeCheckins(JSON.parse(JSON.stringify(c)))), JSON.stringify(c));
});

test('bad input is dropped and lists are bounded', () => {
  assert.deepEqual(D.mergeFeedbackLog([null, { date: 'x', rpe: 5 }, { date: '2026-01-01', rpe: 99 }], 'nope'), []);
  assert.deepEqual(D.mergeCheckins([{ date: '2026-01-01', legs: 9 }, { date: '2026-01-02' }]), []);
  const many = Array.from({ length: 500 }, (_, i) => ({ date: '2026-01-01', type: 't' + i, rpe: 5 }));
  assert.equal(D.mergeFeedbackLog(many).length, D.FEEDBACK_MAX);
});

test('check-in fields are set one tap at a time', () => {
  let c = D.setCheckin([], '2026-12-26', 'legs', 1, 10);
  c = D.setCheckin(c, '2026-12-26', 'energy', 3, 20);
  assert.deepEqual(c, [{ date: '2026-12-26', legs: 1, energy: 3, at: 20 }]);
  assert.equal(D.legsWord(1), 'Heavy');
  assert.equal(D.energyWord(null), null);
});

test('past feedback leaves out what the current plan already shows', () => {
  const log = D.archiveFeedback([{ date: '2026-12-10', type: 'Hills', rpe: 8, at: 1 }], plan, fb);
  assert.deepEqual(D.pastFeedback(log, plan).map(e => e.type), ['Hills']);
});

test('ride sessions are told apart from rest and strength', () => {
  const r = (type, intensity = 'low') => D.isRideSession({ type, intensity });
  assert.ok(r('Zone 2 Endurance') && r('Threshold Intervals', 'high') && r('Recovery Spin'));
  assert.ok(!r('Rest Day', 'rest') && !r('Upper Body Strength') && !r('Resistance bands') && !r('Rest + Pull A'));
});

test('a removed rating stays removed after syncing, until it is rated again', () => {
  const log = D.archiveFeedback([], plan, fb);
  const gone = D.removeFeedback(log, '2026-12-21', 'Zone 2', 500);
  assert.deepEqual(D.pastFeedback(D.mergeFeedbackLog(gone, log), []), []);
  const again = D.archiveFeedback(gone, plan, { s1: { ...fb.s1, timestamp: 600 } });
  assert.deepEqual(D.pastFeedback(again, []).map(e => e.rpe), [4]);
});
