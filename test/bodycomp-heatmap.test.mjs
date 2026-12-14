// bodyHeatmap() shapes the Body tab's "every metric, every report" grid: the change
// WITHIN each Hume report (end − start), one column per calendar month, with a gap
// column for a month that has no report and shade relative to each row's biggest move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAppFunctions } from './_load-app.mjs';

const { bodyHeatmap } = loadAppFunctions(['bodyHeatmap']);

const METRICS = [['weight_kg', 'Weight', 1], ['visceral_fat_index', 'Visceral index', 0], ['bone_mass_kg', 'Bone', 1]];
const rep = (month, w, v) => ({ month, metrics: { weight_kg: { start: w[0], end: w[1] }, visceral_fat_index: { start: v[0], end: v[1] } } });

test('no reports gives an empty grid', () => {
  assert.deepEqual(bodyHeatmap([], METRICS), { columns: [], rows: [] });
  assert.deepEqual(bodyHeatmap(null, METRICS), { columns: [], rows: [] });
});

test('one column per month, with a gap for a missing report, in date order', () => {
  const hm = bodyHeatmap([rep('2026-11', [98.5, 99.5], [9, 7]), rep('2026-08', [102.4, 101.6], [9, 9]), rep('2026-09', [101.5, 100.6], [7, 9])], METRICS);
  assert.deepEqual(hm.columns, [
    { month: '2026-08', gap: false }, { month: '2026-09', gap: false },
    { month: '2026-10', gap: true }, { month: '2026-11', gap: false },
  ]);
  const weight = hm.rows.find(r => r.key === 'weight_kg');
  assert.deepEqual(weight.cells.map(c => c.delta), [-0.8, -0.9, null, 1]);
});

test('deltas round to the metric precision and shade is relative to the row max', () => {
  const hm = bodyHeatmap([rep('2025-12', [121.3, 121.5], [15, 15]), rep('2026-01', [124.2, 118.2], [15, 14])], METRICS);
  const weight = hm.rows.find(r => r.key === 'weight_kg');
  assert.deepEqual(weight.cells.map(c => c.delta), [0.2, -6]);
  assert.equal(weight.cells[1].shade, 1);
  assert.ok(Math.abs(weight.cells[0].shade - 0.2 / 6) < 1e-9);
  const visceral = hm.rows.find(r => r.key === 'visceral_fat_index');
  assert.deepEqual(visceral.cells.map(c => [c.delta, c.shade]), [[0, 0], [-1, 1]]);
});

test('a metric no report carries is left out; a crossing of the year boundary keeps months right', () => {
  const hm = bodyHeatmap([rep('2025-11', [126.8, 122.2], [17, 15]), rep('2026-01', [124.2, 118.2], [15, 14])], METRICS);
  assert.deepEqual(hm.rows.map(r => r.key), ['weight_kg', 'visceral_fat_index']);
  assert.deepEqual(hm.columns.map(c => c.month), ['2025-11', '2025-12', '2026-01']);
  assert.equal(hm.columns[1].gap, true);
});

test('a report missing one side of a metric gives a blank cell, not a zero', () => {
  const r = rep('2026-02', [119.9, 114.9], [14, 13]);
  r.metrics.weight_kg.start = null;
  const hm = bodyHeatmap([rep('2026-01', [124.2, 118.2], [15, 14]), r], METRICS);
  const weight = hm.rows.find(x => x.key === 'weight_kg');
  assert.equal(weight.cells[1].delta, null);
  assert.equal(weight.cells[1].shade, 0);
});

test('total runs from the first report start to the latest end, not the sum of the cells', () => {
  // Reports that don't join up: Dec ends 121.5, Jan starts 124.2.
  const hm = bodyHeatmap([rep('2025-11', [126.8, 122.2], [17, 15]), rep('2025-12', [121.3, 121.5], [15, 15]), rep('2026-01', [124.2, 118.2], [15, 14])], METRICS);
  const weight = hm.rows.find(r => r.key === 'weight_kg');
  assert.equal(weight.total, -8.6);
  assert.notEqual(weight.total, weight.cells.reduce((s, c) => s + c.delta, 0));
  assert.equal(hm.rows.find(r => r.key === 'visceral_fat_index').total, -3);
});

test('total falls back to the first end, and skips a latest report without the metric', () => {
  const a = rep('2026-01', [124.2, 118.2], [15, 14]); a.metrics.weight_kg.start = null;
  const c = rep('2026-03', [113.6, 111.1], [13, 12]); delete c.metrics.weight_kg;
  const hm = bodyHeatmap([a, rep('2026-02', [119.9, 114.9], [14, 13]), c], METRICS);
  assert.equal(hm.rows.find(r => r.key === 'weight_kg').total, -3.3);
});
