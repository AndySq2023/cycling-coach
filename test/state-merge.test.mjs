// PUT /api/state must never lose ratings or check-ins, whatever an out-of-date tab sends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

process.env.VERCEL_ENV = 'production';
process.env.APP_PASSWORD = 'test-only';
process.env.KV_REST_API_URL = 'http://kv.test';

// @vercel/kv only exists on Vercel; point the import at an in-memory stand-in.
const db = globalThis.__testKv = new Map();
const fake = 'data:text/javascript,' + encodeURIComponent(
  'export const kv = { get: async k => structuredClone(globalThis.__testKv.get(k) ?? null), set: async (k, v) => { globalThis.__testKv.set(k, structuredClone(v)); } };');
register('data:text/javascript,' + encodeURIComponent(
  `export async function resolve(s, c, next) { return s === '@vercel/kv' ? { url: ${JSON.stringify(fake)}, shortCircuit: true } : next(s, c); }`));

const { default: handler } = await import('../api/state.js');

const put = body => new Promise((resolve, reject) => {
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, b }); }, end() { resolve({ code: this.code }); } };
  Promise.resolve(handler({ method: 'PUT', headers: { 'x-app-password': 'test-only' }, body }, res)).catch(reject);
});

test('an older bundle that omits the fields does not erase them', async () => {
  db.set('coach_state', { feedbackLog: [{ date: '2026-12-01', type: 'Tempo', rpe: 7, at: 1 }], checkins: [{ date: '2026-12-01', legs: 2, energy: 3, at: 1 }] });
  const r = await put({ plan: [] });
  assert.equal(r.code, 200);
  const s = db.get('coach_state');
  assert.equal(s.feedbackLog.length, 1);
  assert.equal(s.checkins.length, 1);
});

test('a stale tab adds to the record rather than replacing it', async () => {
  await put({ plan: [], feedbackLog: [{ date: '2026-12-02', type: 'Hills', rpe: 8, at: 2 }], checkins: [{ date: '2026-12-01', legs: 4, energy: 4, at: 9 }] });
  const s = db.get('coach_state');
  assert.deepEqual(s.feedbackLog.map(e => e.type), ['Tempo', 'Hills']);
  assert.deepEqual(s.checkins.map(c => c.legs), [4]);
});
