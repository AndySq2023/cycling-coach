// The header's sync text and the Training tab's order and labels. The header used to pulse
// green whatever happened, so the rule that a failure outranks a success is pinned here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAppFunctions } from './_load-app.mjs';

const { syncSummary, scheduleDisplayOrder, sessionTag } = loadAppFunctions(['syncSummary', 'scheduleDisplayOrder', 'sessionTag']);

test('a failed source is never reported as synced', () => {
  assert.deepEqual(syncSummary({ WHOOP: 'ok', Strava: 'fail' }, '07:12'), { dot: 'fail', text: 'Strava failed' });
  assert.equal(syncSummary({ WHOOP: 'fail', Strava: 'fail' }, '').text, '2 syncs failed');
});

test('synced, syncing and not started', () => {
  assert.deepEqual(syncSummary({ WHOOP: 'ok' }, '07:12'), { dot: 'ok', text: 'Synced 07:12' });
  assert.equal(syncSummary({ WHOOP: 'busy', Strava: 'fail' }, '').dot, 'busy');
  assert.equal(syncSummary({}, '').text, 'Not synced');
});

test('the week is in day order and older weeks go underneath', () => {
  const plan = ['2026-12-27', '2026-12-20', '2026-12-21', '2026-12-18'].map(date => ({ date }));
  const { week, earlier } = scheduleDisplayOrder(plan, '2026-12-21');
  assert.deepEqual(week.map(s => s.date), ['2026-12-21', '2026-12-27']);
  assert.deepEqual(earlier.map(s => s.date), ['2026-12-20', '2026-12-18']);
  assert.equal(plan[0].date, '2026-12-27', 'the plan itself is not reordered');
});

test('session labels', () => {
  const s = { date: '2026-12-25', intensity: 'low' }, today = '2026-12-26';
  assert.equal(sessionTag(s, undefined, today)[1], 'Not logged');
  assert.equal(sessionTag(s, { actual: { duration: 60 } }, today)[1], 'Rate it');
  assert.equal(sessionTag(s, { rpe: 5 }, today)[1], 'Logged');
  assert.equal(sessionTag({ ...s, date: today }, undefined, today)[1], 'Today');
  assert.equal(sessionTag({ ...s, intensity: 'rest' }, undefined, today)[1], '');
});
