// The muscle map must be able to draw every muscle the log can count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../shared/muscle-core.js';
import '../shared/muscle-figure.js';
const F = globalThis.MuscleFigure, MC = globalThis.MuscleCore;

test('every muscle is drawn somewhere, and nothing unknown is', () => {
  const drawn = new Set([...F.FRONT, ...F.BACK].map(p => p[0]));
  assert.deepEqual([...drawn].sort(), [...MC.MUSCLES].sort());
});

test('strength is orange, riding is blue, untouched stays idle', () => {
  assert.match(F.fillFor('chest', { chest: 3 }, {}), /--lift/);
  assert.match(F.fillFor('quads', {}, { quads: 1 }), /--ride/);
  assert.match(F.fillFor('quads', { quads: 2 }, { quads: 1 }), /--lift/);
  assert.equal(F.fillFor('chest', { chest: 0 }, {}), 'var(--mu-idle)');
});

test('ride shading scales with time, caps, and only touches legs', () => {
  assert.deepEqual(F.rideLevels(0, 240), {});
  assert.equal(F.rideLevels(120, 240).quads, 0.5);
  assert.equal(F.rideLevels(900, 240).quads, 1);
  assert.ok(!('chest' in F.rideLevels(240, 240)));
});

test('the daily figure turns to face the work', () => {
  assert.equal(F.bestView({ lats: 5, 'upper back': 5, biceps: 2 }), 'back');
  assert.equal(F.bestView({ chest: 5, triceps: 2 }), 'front');
  assert.equal(F.bestView({}), 'front');
});

test('labels are escaped', () => {
  assert.ok(!F.svg({ label: '"><script>' }).includes('<script>'));
});
