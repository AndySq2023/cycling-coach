// A rotated WHOOP/Strava refresh token that can't be saved must be reported. It used to
// vanish silently, and the provider then refused every later sync.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { saveToken } from '../api/_kv.js';
import whoop from '../api/whoop.js';
import strava from '../api/strava.js';
import { loadAppFunctions } from './_load-app.mjs';

const realFetch = globalThis.fetch, realEnv = { ...process.env }, realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; process.env = { ...realEnv }; console.error = realError; });

// Runs a handler against a fake provider whose token refresh returns `newToken`.
async function call(handler, { kv, newToken }) {
  Object.assign(process.env, {
    APP_PASSWORD: 'pw', VERCEL_ENV: 'production',
    WHOOP_CLIENT_ID: 'i', WHOOP_CLIENT_SECRET: 's', WHOOP_REFRESH_TOKEN: 'old-token',
    STRAVA_CLIENT_ID: 'i', STRAVA_CLIENT_SECRET: 's', STRAVA_REFRESH_TOKEN: 'old-token',
  });
  delete process.env.KV_REST_API_URL;
  if (kv) Object.assign(process.env, { KV_REST_API_URL: 'https://kv.invalid', KV_REST_API_TOKEN: 't' });
  const logs = [];
  console.error = (...a) => logs.push(a.join(' '));
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('kv.invalid')) return Response.json({ error: 'write refused' }, { status: 400 });
    if (u.includes('/token')) return Response.json({ access_token: 'a', refresh_token: newToken });
    return Response.json(u.includes('strava') ? [] : {});
  };
  let body;
  const res = { setHeader() {}, status() { return res; }, json(b) { body = b; return res; }, end() { return res; } };
  await handler({ method: 'GET', headers: { 'x-app-password': 'pw' }, query: { fresh: '1' } }, res);
  return { body, logs: logs.join('\n') };
}

for (const [name, handler] of [['WHOOP', whoop], ['Strava', strava]]) {
  for (const kv of [true, false]) {
    test(`${name}: ${kv ? 'a refused write' : 'no KV store'} reports the lost token`, async () => {
      const { body, logs } = await call(handler, { kv, newToken: 'secret-new-token' });
      assert.equal(body.code, 'TOKEN_NOT_SAVED');
      assert.match(body.error, new RegExp(`^${name} .*couldn’t be saved`));
      assert.match(logs, new RegExp(name));
      assert.doesNotMatch(JSON.stringify(body) + logs, /secret-new-token/);
    });
  }
}

test('Strava: an unchanged token needs no save, so the sync still works', async () => {
  const { body } = await call(strava, { kv: false, newToken: 'old-token' });
  assert.equal(body.error, undefined);
});

test('saveToken: a good write stores the token under its key', async () => {
  const saved = [];
  await saveToken('WHOOP', 'whoop_refresh_token', 'new', async (k, v) => { saved.push([k, v]); });
  assert.deepEqual(saved, [['whoop_refresh_token', 'new']]);
});

test('saveToken: the store’s own error text, which can quote the token, is not passed on', async () => {
  console.error = () => {};
  await assert.rejects(
    saveToken('WHOOP', 'k', 'secret', async () => { throw new Error('bad, command was: ["set","k","secret"]'); }),
    e => e.code === 'TOKEN_NOT_SAVED' && !/secret/.test(e.message + e.stack));
});

test('syncError: only a lost token gets a note for the athlete', () => {
  const { syncError } = loadAppFunctions(['syncError']);
  assert.equal(syncError({ error: 'lost', code: 'TOKEN_NOT_SAVED' }).note, 'lost');
  assert.equal(syncError({ error: 'WHOOP API error (500)' }).note, '');
});
