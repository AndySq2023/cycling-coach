// Environment-scoped key. Vercel preview deployments share the production KV database,
// so anything a preview WRITES must live under its own namespace or the preview's
// pushState() would overwrite the athlete's real plan and chat. Production keeps the
// bare historical names. NEVER wrap the provider refresh tokens (strava_refresh_token,
// whoop_refresh_token) in this: they rotate on every use, so two copies would let one
// environment invalidate the other's and silently break production sync.
export function envKey(key, env = process.env.VERCEL_ENV) {
  return env === 'production' ? key : `preview:${key}`;
}
export const isProductionEnv = (env = process.env.VERCEL_ENV) => env === 'production';

// Shared Vercel KV (Upstash Redis) helpers. Every store-backed function imports these
// so there is one place that knows how to talk to KV and how to degrade when it is not
// configured (KV_REST_API_URL unset → reads return null, writes are silent no-ops).
export async function kvGet(key) {
  if (!process.env.KV_REST_API_URL) return null;
  try { const { kv } = await import('@vercel/kv'); return await kv.get(key); }
  catch { return null; }
}

// opts is passed through to @vercel/kv, e.g. { ex: 600 } for a 10-minute TTL.
export async function kvSet(key, value, opts) {
  if (!process.env.KV_REST_API_URL) return;
  try { const { kv } = await import('@vercel/kv'); await kv.set(key, value, opts); }
  catch { /* non-fatal: value just won't persist this time */ }
}

// Like kvSet, but a failed write throws instead of vanishing. For the shared coach_state
// blob, where reporting "saved" for a write that never landed lets a device believe it's
// synced — and then adopt an older server copy over its own newer chat.
export async function kvSetStrict(key, value, opts) {
  if (!process.env.KV_REST_API_URL) return;
  const { kv } = await import('@vercel/kv');
  await kv.set(key, value, opts);
}

// Save a rotated provider refresh token. The provider has usually killed the old token by
// now, so a lost write breaks every later sync: it must be reported, never swallowed. KV
// being unconfigured counts as a failure too (kvSetStrict alone would treat it as fine).
// The KV client's error text can quote the whole command, token included, so nothing from
// it is logged or passed on.
export const TOKEN_NOT_SAVED = 'TOKEN_NOT_SAVED';
export async function saveToken(provider, key, token, set = kvSetStrict) {
  try {
    if (set === kvSetStrict && !process.env.KV_REST_API_URL) throw new Error('KV not configured');
    await set(key, token);
  } catch {
    console.error(`${provider}: rotated refresh token could not be saved to KV`);
    const err = new Error(`${provider} sent a new sign-in token but it couldn’t be saved. If the next sync fails too, ${provider} needs reconnecting.`);
    err.code = TOKEN_NOT_SAVED;
    throw err;
  }
}

// Read-through cache for expensive upstream fetches (WHOOP/Strava summaries). Without
// this, every app load, every sync tap and every morning briefing re-runs the full
// provider fan-out — for Strava that's up to 3 pages of 90-day history plus a ride-detail
// call, per request. TTLs are short (minutes), so data still feels live.
//
// Never caches a failure or an { error } payload: a transient upstream blip must not be
// served for the rest of the TTL. `force` bypasses the read for an explicit refresh.
// Degrades to a plain call when KV is unconfigured (kvGet returns null, kvSet no-ops).
export async function cached(key, ttlSeconds, fn, force = false) {
  if (!force) {
    const hit = await kvGet(key);
    if (hit != null) return hit;
  }
  const value = await fn();
  if (value && !value.error) await kvSet(key, value, { ex: ttlSeconds });
  return value;
}
