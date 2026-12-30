// What the coach is told about targets, check-ins and earlier weeks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../shared/muscle-core.js';
import '../shared/day-core.js';
import { loadAppFunctions } from './_load-app.mjs';

const { buildTargetsText, buildPastFeedbackText, pickAllowed, GOAL, COACH_DATA_ALLOWLIST: A } = loadAppFunctions(
  ['buildTargetsText', 'buildPastFeedbackText', 'pickAllowed'], ['GOAL', 'COACH_WINDOW_DAYS', 'RIDE_FIELDS', 'MUSCLE_FIELDS', 'COACH_DATA_ALLOWLIST']);

test('the coach is told every target the charts use', () => {
  const t = buildTargetsText(GOAL, { rides: 2, minutes: 120 });
  for (const v of [`${GOAL.ridesPerWeek} rides a week`, `${GOAL.ftpTarget}W`, `${GOAL.weightTargetKg}kg`, GOAL.skiDate, '2 rides, 120min']) assert.ok(t.includes(v), v);
});

test('an unknown ride count is left out, not reported as zero', () => {
  assert.ok(!buildTargetsText(GOAL, null).includes('So far this week'));
});

test('earlier ratings reach the prompt through the allowlist', () => {
  const log = [{ date: '2026-12-10', type: 'Hills', rpe: 8, feel: ['Legs heavy'], notes: 'windy', at: 5, secret: 1 }];
  const seen = pickAllowed(A.pastFeedback, log, '2026-12-26');
  assert.ok(!('secret' in seen[0]) && !('at' in seen[0]));
  assert.match(buildPastFeedbackText(seen), /2026-12-10 Hills: RPE 8\/10 felt Legs heavy "windy"/);
});
