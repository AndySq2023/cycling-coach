# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Running the app

Open `app/cycling-coach.html` directly in a browser — no build step, no bundler. `~/Desktop/cycling-coach.html` is a symlink to the same file.

The Strava proxy runs as a persistent launchd service and should already be up:
```
launchctl list | grep stravaproxy        # check status (PID in first column = running)
curl http://localhost:3002/api/health    # quick liveness check
```

If the service is down, reload it:
```
launchctl unload ~/Library/LaunchAgents/com.cyclingcoach.stravaproxy.plist
launchctl load   ~/Library/LaunchAgents/com.cyclingcoach.stravaproxy.plist
```

Proxy logs: `proxy/proxy.log` and `proxy/proxy.error.log` (gitignored, created at runtime).

## Architecture

Two independent pieces that never import each other:

**`app/cycling-coach.html`** — the entire front-end in one file (HTML + CSS + JS, ~2500 lines). No framework, no build. All state lives in `localStorage` and in three JS globals: `athleteData`, `trainingPlan`, `sessionFeedback`. The app calls three localhost endpoints at runtime:

| Endpoint | Port | Provider |
|---|---|---|
| `/api/chat` | 3001 | Claude Desktop bridge |
| `/api/whoop` | 3001 | Claude Desktop bridge → `~/whoop-mcp` |
| `/api/strava` | 3002 | `proxy/server.js` |
| `/api/route` | — | `api/route.js` → GraphHopper Directions + Geocoding APIs (`GRAPHHOPPER_URL`), hosted-only, no local-dev equivalent |
| `/api/bodycomp` | — | `api/bodycomp.js` → Google Sheets API, reading the "Hume body composition" Sheet as a service account (`GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY`, `HUME_SHEET_ID`), hosted-only. Shaping in `shared/bodycomp-core.js`; columns are matched by header text, so the Sheet's column order can change. Rows are added by a scheduled task that transcribes Hume report screenshots — the app never writes to the Sheet. Hume is the source of truth for body comp. |

Claude Desktop must be running for chat and WHOOP. Strava is independent (launchd service).

**Cost/perf guards on the hosted API** (`api/chat.js`, `api/strava.js`, `api/whoop.js`): `api/chat.js` rejects an oversized `system` (>60k chars) or `messages` (>400k chars / >400 entries) BEFORE spending a token. `getStravaSummary()`/`getWhoopSummary()` are cached server-side (`api/_kv.js`'s `cached()` helper — 3min Strava, 5min WHOOP) so routine loads/polls don't re-run the full provider fan-out (90-day Strava history + ride detail, or the 3-call WHOOP fetch); an explicit "⚡ Sync" tap passes `?fresh=1` to bypass it.

**`proxy/server.js`** — dependency-free Node (ESM) HTTP server. Single responsibility: resolve the athlete's Strava credentials (refresh-token flow, `~/.strava-proxy/auth.json`, outside this repo) and hand them to `shared/*-core.js`, which does the actual API call and shaping. Weather needs no credentials (Open-Meteo is keyless). Routes: `GET /api/strava`, `GET /api/weather`, `GET /api/health`.

**`shared/strava-core.js`** / **`shared/weather-core.js`** — the Strava/weather response shaping, imported by BOTH `proxy/server.js` (local) and `api/strava.js`/`api/weather.js` (hosted). Used to be ~250 lines of byte-identical duplication between the two backends; now each piece of logic lives once. Each backend owns only its own credential lookup (weather needs none — Open-Meteo is keyless) and passes an access token in where relevant. **If you change the shape the app consumes ride or weather data in, change it here** — not in `api/` or `proxy/`.

**`test/`** — `npm test` (node:test, zero dependencies). Covers the highest-consequence pure logic: the fenced-block parsers that write to the training plan/memory/routes (`parsers.test.mjs`), the plan-date repair guards (`dates.test.mjs`), the route polyline codec (`route-codec.test.mjs`), the shared Strava shaping (`strava-core.test.mjs`), the proposal validator/apply/undo/dismissals (`proposal-core.test.mjs`), the coach data allowlist (`allowlist.test.mjs`), hard sets (`muscle-core.test.mjs`), ratings and check-ins (`day-core.test.mjs`, `state-merge.test.mjs`), what the prompt says about targets (`coach-context.test.mjs`), preview KV isolation (`env-key.test.mjs`), and source-level guards that init-time globals are declared above `init()` (a TDZ error there blanks the app) (`init-order.test.mjs`). Shared modules (`shared/proposal-core.js`, `shared/muscle-core.js`, `shared/muscle-figure.js`, `shared/day-core.js`) load in the app as classic `<script src="../shared/…">` tags attaching to `globalThis` (works from `file://`) and in tests as side-effect imports. `app/cycling-coach.html` has no build step and can't be `import`ed, so `test/_load-app.mjs` extracts named top-level functions from the `<script>` block by brace-matching and evaluates them standalone — it only works for pure functions (no DOM), which is exactly the set worth pinning down. If you add a new fenced-block type or a new date/geometry guard, add it here.

## Key functions in cycling-coach.html

- **`buildSystemPrompt()`** — assembles the Claude system prompt. Editing the coaching behaviour starts here. It reads athlete data **only through `coachDataView()`**, which applies `COACH_DATA_ALLOWLIST` via the pure `pickAllowed()`: every field is named, nothing is spread, ride/HR history is capped at `COACH_WINDOW_DAYS` (84 = 12 weeks), the strength log at the last 6. Categories: WHOOP (recovery, HRV, RHR, sleep), Strava/intervals.icu rides, weather, weight, Hume body-comp trend, strength log, hard sets, coach notes, dismissed proposals. The "What the coach sees" list in My Data (`renderCoachSees()`) is rendered from the same allowlist by `describeAllowlist()`, so the two can't drift. **To give the coach a new field, add it to the allowlist** — reading `athleteData` directly in the prompt bypasses it. `test/allowlist.test.mjs` pins this.
- **`generateSchedule()`** — sends a one-shot Claude call to produce a 7-day plan as JSON. The plan is stored in `trainingPlan[]` and `localStorage`. It's an explicit athlete action, so it applies directly — but snapshots first, so Undo covers it.
- **`adaptPlan()`** — a quiet review. Gives Claude the logged feedback and recovery as *evidence* and asks for either a `plan_proposal` (≤5 changes) or `{"nochange":true,"reading":"…"}`. A no-change result sets a one-line status (`setReview()`) — no card, nothing to act on. Called automatically every 2 logged sessions (with RPE). It never changes the plan itself; see **Coach proposals** below.
- **`syncStrava()`** — `GET localhost:3002/api/strava`, populates `athleteData.strava` and the data panel, then calls `autoLogRidesFromStrava()`.
- **`autoLogRidesFromStrava()`** — matches completed Strava rides to plan sessions by date and fills their `actual` fields, so the schedule logs itself. Several rides in a day aggregate (durations and distances sum, hardest max HR, duration-weighted avg HR). Manual entries win: a previous auto-log (`actual.source === 'strava'`) is refreshed on every sync, but a hand-typed actual only has its blank numeric fields filled — `saveEditModal()` rebuilds the object without `source`, so editing a session freezes it from further rewrites. RPE/feel/notes are never touched (Strava can't say how a ride felt, and `adaptPlan()` keys off those — which is why its every-2-sessions counter counts only entries *with* an RPE). Rides on rest days or outside the plan window are reported in the sync toast, never turned into sessions.
- **`syncWHOOP()`** — `GET localhost:3001/api/whoop`, populates `athleteData.whoop`.
- **Coach memory** (`coachNotes`, `applyCoachNotes()`, `extractCoachNotes()`, `maybeRollHistory()`) — two-tier memory replacing the old flat "keep the last 120 turns, forget the rest" behaviour, which was both expensive (120 turns resent every message) and forgetful. **Tier 1:** `coachNotes`, an array of durable one-line facts (injuries, constraints, event dates, what works), capped at `NOTES_MAX` 40 × `NOTE_MAX_CHARS` 220, injected into every prompt and never expiring. The coach writes them itself via a ```` ```coach_notes ```` block (`{"add":[…],"remove":[…]}`) — same fenced-block convention as `schedule_update`; adds are deduped case-insensitively and `remove` matches on exact trimmed text. Stored in localStorage `cyclingCoachNotes` **and** synced via `coach_state` (`api/state.js` bounds them server-side too), so memory follows the athlete across devices — `pullState()` only adopts a non-empty server list so an unsynced device can't wipe it. Editable by the athlete in the My Data panel (delete ✕ / manual add); rendered through `escapeHtml`. **Tier 2:** the raw chat window. Once `conversationHistory` passes `HISTORY_ROLL_AT` (60 entries), `maybeRollHistory()` runs in the background after a reply is already on screen, asks Claude to extract durable facts from everything older than the last `HISTORY_WINDOW` (40), applies them, and only then drops those turns. Any failure (bad JSON, network) leaves history intact and retries next message — it never forgets without first having remembered.
- **`maybeMorningBriefing()`** / **`generateMorningBriefing()`** — the morning briefing, shown as a card at the top of the Today tab. Runs once on the first open of each day, chained off `Promise.allSettled([syncWHOOP, syncStrava, syncWeather])` in `init()` so it is never written against blank data. Cached in localStorage under `cyclingCoachBriefing` (`{date, text}`) so reopening the app doesn't re-spend a Claude call; `cyclingCoachBriefingDismissed` holds the date the athlete dismissed it. A failure leaves the day unmarked so the next open retries. It reuses the app's own `buildSystemPrompt()` and the same proposal pipeline as chat, so it can *propose* adapting today's session (a card on Today, never a silent change) or report a quiet no-change reading — but it strips `route_request`/`home_set` instead of executing them. The exchange is appended to `conversationHistory` (as a short `(automated) ☀️ Morning briefing` marker, not the full ask) so the coach remembers what it told you. Replaced the old Telegram cron (`api/briefing.js`).
- **Routes tab** — successful `route_request`s are saved to localStorage (`cyclingCoachRoutes`, capped at 30, coords rounded to 5dp) and listed with a Leaflet/OSM map (lazy-loaded from the unpkg CDN — the app's only third-party dependency) plus GPX re-download. Per-device only: route points are deliberately NOT pushed into the `coach_state` KV blob (they'd bloat every sync), so saved routes don't yet follow you between devices.
- **`handleRouteRequest()`** / **`extractRouteRequest()`** — the chat equivalent of the schedule_update mechanism, but for routes: the coach emits a `route_request` fenced block (only when the athlete asks for a route — never volunteered, and never a route/distance itself, it has no map data), the app strips it, calls `/api/route` with the athlete's home location, shows the real miles/ft-ascent/duration with a ⬇ GPX button (`pointsToGPX()`), and records the result in `conversationHistory` so the coach remembers it next turn. Units protocol is imperial (`paceMph` in, `distance_mi`/`ascent_ft` out). Destinations and `home_set` places are geocoded server-side (GraphHopper Geocoding, LLM coords as fallback). The morning briefing deliberately never plans a route — its ask forbids the block, and `generateMorningBriefing()` strips any stray `route_request`/`home_set` rather than executing it. Requires `GRAPHHOPPER_URL`; see DEPLOY.md.

## Today, themes, check-in and lasting feedback

- **Theme** — dark by default, light (the original warm-paper colours) from the header button. `html[data-theme]` is set by a small `<head>` script before first paint; per device in localStorage `cyclingCoachTheme`, never synced. Everything is token-driven: use `var(--…)`, not hex, and if a shade must differ by theme add a token to both `:root` and `[data-theme="dark"]`. Text on an accent fill is `--on-acc` (dark text in dark theme).
- **Today** (`renderDashboard()`) — a card grid (`.td-*`): recovery hero, rides this week against `GOAL.ridesPerWeek`, session, check-in, muscles, plan, stats, fitness, weight, coach. It runs during `init()`, so everything it reads must be a `function` or be declared above `init()`; `GOAL`, `CTL_TIME_CONSTANT`, `DC` and `MF` live up there for that reason.
- **Tabs** — one `<nav class="tab-bar">`. On desktop it is a row of all seven at the top; at ≤720px it becomes a bottom bar of five (Today, Training, Chat, Insights, More) and Routes, Strength and Body (`.tab-sub`) move into the `#moreSheet` dialog. Clear chat lives in Chat only.
- **Sync status** (`setSync()`, `syncState`, `syncSummary()`) — every sync reports `busy`/`ok`/`fail`. The header dot and text show the real result (a failure outranks a success), and a failed source gets a "didn't sync / Try again" card on Today. Tapping the header status opens `#syncSheet`, every source with its own sync button. Body comp isn't included; its own tab reports it. A new source must call `setSync()` in all three places.
- **Training** (`renderSchedule()`) — the plan in day order as cards, one open at a time (`_openSession`, null = today's). Sessions dated before this Monday go under "Earlier". `sessionTag()` and `scheduleDisplayOrder()` are pure and tested in `test/training-view.test.mjs`. A pending proposal also renders here.
- **Check-in** (`checkins`, `tapCheckin()`) — legs and energy, 1–4, one entry per date. The coach sees the last 7 days. Heavy legs or low energy on a medium/hard day offers "Ask coach to ease today"; it never calls Claude by itself.
- **Lasting feedback** (`feedbackLog`) — `sessionFeedback` is keyed to plan session ids and is cleared when a week is replaced, so `savePlan()` archives every rated session by date first (`archiveCurrentFeedback()`). The coach gets the last 10 that aren't in the current plan. Both lists live in `shared/day-core.js` (pure, `globalThis.DayCore`, tested), sync through `coach_state`, and **merge** on both client and server (newest `at` wins) — nothing deletes from them. Removing a rating (`removeRating()`) leaves a `removed` marker for that reason.
- **Targets in the prompt** (`buildTargetsText()`) — rides a week, load per ride, weight/ski date and FTP from `GOAL`, plus rides so far this week. `ridesThisWeek()` returns null, not 0, until Strava has loaded.

## Strength / resistance programme

The Resistance ("Strength") tab is built around the athlete's actual kit, and the constraint is the design: **five 208cm loop bands and nothing else** — no tube bands, handles, ankle straps, door anchor or pull-up bar. `BAND_INVENTORY` in `app/cycling-coach.html` holds the five with their manufacturer weight guides (yellow 2–7kg through green 22–56kg); a prescription names a band id, never an adjective. An unrecognised band falls back to the *lightest*, not the middle — guessing heavy on a detrained shoulder costs weeks.

`BAND_ANCHORS` enumerates where a band can be rigged. The Peloton is the only fixed anchor, and `peloton-high` (handlebars raised, band over the stem, athlete kneeling) is what makes overhead pulling possible — without it there is no lat work available at all. Frame, stem and stabiliser bars only.

Two data structures, deliberately separate:
- **`resistanceLib`** — what to do. Coach-authored sessions, exercise-level (`band`, `choke`, `anchor`, `rir`, `tempo`, `cue`, `muscles:{primary,secondary}`). Changed only through a `replace-resistance-library` proposal (see **Coach proposals**), which replaces the whole library; the legacy `resistance_set` block is converted into one.
- **`strengthLog`** — what actually happened. Per-set reps achieved (plus optional per-exercise RIR), session RPE, duration, notes. This is the only thing that makes progression real rather than guessed, so `buildSystemPrompt()` feeds the last six entries back to the coach and tells it to progress from those numbers, not from what it last prescribed. Bounded at `STRENGTH_MAX` 200 (~2 years at two sessions a week) and synced through `coach_state`.

`strengthLoad()` is Foster's session-RPE method (RPE × minutes, arbitrary units) — the same shape as a ride's training load so the two can eventually be summed into one fatigue picture. Volume load (band kg × reps) would be the better hypertrophy signal but needs each band's force measured at its working length, which hasn't been done.

The coach picks the two session days itself (rules in `buildSystemPrompt()`): non-ride days, never before the long ride, ≥48h apart, preferring the day *after* a hard ride — the work is upper-body and core only, so tired legs are irrelevant.

**Hard sets per muscle** (`shared/muscle-core.js`, `globalThis.MuscleCore`, tested in `test/muscle-core.test.mjs`) — the early signal for keeping muscle; the monthly Hume scan is the lagging one. Muscle names normalise to 18 (`MUSCLES`; the 11 upper-body/core ones are `TRACKED`). Each `resistanceLib` exercise carries `muscles` (the coach's tags, normalised, else inferred from the name by `musclesForExercise()`). A set is hard at RIR ≤ 3, or with no RIR at session RPE ≥ 7; primary muscles count 1, secondary ½. `weeklyHardSets()` gives this week + a 4-week average — averages and the "neglected" list (tracked muscle averaging < 2/week and < 2 this week) only appear once there are ≥ 5 rated sets. Shown in the Strength tab (`renderHardSets()`) and fed to the prompt right after the Hume lean-mass trend (`buildHardSetText()`). **No estimated 1RM, deliberately**: band force isn't measured, so it would be invented.

**Muscle map** (`renderMuscleMap()`, figure in `shared/muscle-figure.js`, `globalThis.MuscleFigure`) — the same hard sets drawn on an original front/back figure, small on Today and full on the Strength tab with one figure per day. Orange is counted (hard sets). Blue is an **estimate** from ride time (`RIDE_SHARE`) and must stay labelled that way. Sets with no RIR or session RPE don't count, and the map says so. `MuscleCore.coverage()` picks "next".

**Exercise library** — `shared/exercise-lib.json` (+ `.js` wrapper for `file://`) is generated by `node scripts/build-exercise-lib.mjs <clone of hasaneyldrm/exercises-dataset>`: the band exercises plus body-weight ones that need no kit (no pull-up bar, etc.). Text only, MIT, attributed in README; **never add its images/GIFs** (© Gym visual). The prompt gets a compact list of names by target (`buildExerciseIdeasText()`) as ideas — the five-loop-band / Peloton-anchor rules above still win.

The three category buttons (`selectBandCategory()`) are a separate, older path: a standalone prompt with no athlete context, so it can only produce a generic session. It gets the kit constraints injected so its output is at least always performable, but the chat route is the one with the full picture.

## Body tab

`renderBody()` draws design E from `design/body-tab/Split.dc.html` out of `athleteData.bodycomp`: 1 · the year (weight/fat/muscle sparklines, end of each report, missing months shaded), 2 · the latest report vs the previous one (fat and muscle cards, the muscle-per-kg-fat gauge, every metric as % change coloured toward/against the goal), then the "every metric, every report" grid from experiment C (`bodyHeatmap()`, pure, `test/bodycomp-heatmap.test.mjs`: end − start within each report, a gap column for a missing month, shade relative to each row's biggest move, plus a Total column = first report's start → latest end, the same span as `change_since_first`, deliberately not the sum of the cells since reports don't join up; label and Total columns are sticky so the months scroll between them), 3 · into the plan (what the coach reads, the muscle rule, and the real `pendingProposal` card when there is one). The muscle numbers come from the same `bodyCompReading()` the prompt uses. Hosted-only data, so locally the tab shows an empty state.

## Coach proposals (how the coach changes the plan)

**The coach never changes the plan or the resistance library directly.** It proposes; a validator checks; Andy approves; every apply is undoable. Prompt wording is not the safety mechanism — `shared/proposal-core.js` (pure, `globalThis.ProposalCore`, tested in `test/proposal-core.test.mjs`) is.

The coach emits a fenced block:
~~~
```plan_proposal
{"summary":"…","changes":[{"type":"set-duration","target":{"sessionId":"s3"},"after":{"duration":45},"why":"HRV 18% below 7-day baseline, recovery 31%"}]}
```
~~~
**Change types** (a fixed list — anything else is rejected): `move-session` · `swap-session` (type) · `set-duration` (0–600 min) · `set-intensity` (low/medium/high/rest) · `set-target` (TSS / interval target) · `add-rest-day` · `add-session` · `remove-session` · `replace-week` · `replace-resistance-library` (band ids must be in `BAND_INVENTORY`, anchors in `BAND_ANCHORS`). Each change is `{id, type, target:{sessionId|date}, before, after, why}`; `why` must name evidence (8–300 chars). Dates must sit in the plan window (yesterday → +28 days); ≤8 changes; `replace-week` can't be mixed with per-session edits.

**Flow** (`sendMessage()`, `adaptPlan()` and the morning briefing all go through `handleCoachProposal()`):
1. `proposalFromBlocks()` turns `plan_proposal` — and, for backward compatibility, the legacy `schedule_set`/`schedule_update`/`schedule_add`/`resistance_set` blocks — into typed changes. The legacy parsers are unchanged (`parsers.test.mjs`); their output just no longer gets applied directly. A legacy block has no `why`, so it fails validation and goes to repair, which asks for evidence.
2. `prepareProposal()` fills `before` from current state; `validateProposal()` returns `{ok, errors, changes}` with a `stale` flag per change (`before` no longer matches the plan — or the session is gone, or the week/library signature moved).
3. `resolveProposal()` gives a failing proposal **exactly one repair round** (`requestProposalRepair()` sends the errors back to Claude). Still failing → a clean ⚠️ message, nothing applied.
4. A valid proposal becomes `pendingProposal` and renders as a card (`proposalCardHtml()`) in chat and on the Today tab: before → after + why per change, a tick box each, **Apply selected** / **Dismiss**, 48px targets for a phone.
5. `applyPendingProposal()` re-checks staleness at apply time (stale changes are never applied), pushes a snapshot of plan + resistance library (`pushSnapshot()`, last 10, `cyclingCoachSnapshots` + `coach_state.snapshots`), applies via `applyChanges()`, and logs a `(app) ✅` note into `conversationHistory`. **Undo last coach change** (`undoLastCoachChange()`) pops the newest snapshot.
6. Dismissed changes — the whole card, or the ones left unticked on apply — are recorded (`recordDismissals()`: type + target + after, last 30) and fed into the prompt's DISMISSED PROPOSALS section with "don't propose this again without new evidence". A re-proposal that `matchesDismissal()` is flagged on the card.

**Quiet reviews:** `adaptPlan()` and the briefing may return `{"nochange":true,"reading":"…"}` (`parseNoChange()`). That shows one status line (`coachStatusHtml()`), no card. A body-weight or body-comp trend moving against the goal is a note, not a plan change. This is the rule any future push alert should follow too. **One exception, muscle only:** `bodyCompReading()` compares skeletal muscle lost per kg of fat lost in the latest Hume report (vs the report before it) with the same ratio since the first report; worse than that → `buildBodyCompText()` marks the MUSCLE RULE as TRIGGERED and the coach may propose a strength change. Needs ≥0.3 kg of fat lost for a ratio. Pinned in `test/bodycomp-prompt.test.mjs`.

Other fenced blocks are unchanged and still act directly, stripped from the reply in `sendMessage()`: `coach_notes` (long-term memory) · `home_set` (home location) · `route_request` (plan a real route). The morning briefing strips `home_set`/`route_request` instead of executing them. `applyScheduleSet()`/`applyScheduleUpdates()` still exist but no coach path calls them.

## Hosted surface (Vercel)

On a real domain the app talks to same-origin `api/` serverless functions instead of the localhost servers (auto-detected via `IS_LOCAL`).

**Single athlete.** The `x-app-password` header must match the `APP_PASSWORD` env var (`api/_auth.js` `requireAuth`); every hosted function is behind it. State lives at KV `coach_state`, provider refresh tokens at `strava_refresh_token` / `whoop_refresh_token`, saved routes at `routes:master`. A team edition (roster, per-member OAuth, team report) was built and removed in September 2026 — see the `remove-team` commit if it's ever wanted back.

Beyond the chat/strava/whoop/weather ports, the hosted build adds **shared server-side state** so the app follows you across devices:
**Preview isolation.** Vercel preview deployments share production's KV database, so every key the app writes goes through `envKey(key)` in `api/_kv.js`: unchanged when `VERCEL_ENV === 'production'`, `preview:${key}` otherwise. That covers `coach_state`, `routes:master`, the route/geocode caches and the `*_sum` summary caches. **`strava_refresh_token` and `whoop_refresh_token` are deliberately NOT prefixed** — they rotate on use, and two copies would invalidate each other and break production sync. When `preview:coach_state` is empty, `readState()` copies production's `coach_state` into it once (a read of production, never a write). `GET /api/state` returns `env`; anything but `production` shows the **PREVIEW** badge and titles the page "Coach (Preview)" (`markEnvironment()`). Pinned by `test/env-key.test.mjs`. If production ever shows the badge, `VERCEL_ENV` isn't reaching the functions.

- **`api/state.js`** (+ `api/_state.js`, `api/_kv.js`) — single KV blob `coach_state` (plan, feedback, goal, home, conversationHistory, plus `pendingProposal`, `snapshots`, `dismissals`, `review` — each size-bounded in the PUT handler). The app `pushState()`s on every `savePlan`/`saveChat`/goal/home change and `pullState()`s on load + tab focus (plus a 15s poll while visible). `_suppressPush` guards the pull from echoing back. Chat turns push immediately (the user's message is saved before the reply arrives), and a pending debounced push is flushed on `visibilitychange→hidden`/`pagehide`. localStorage `cyclingCoachUnsynced` marks changes the server hasn't confirmed (`{ok:true}` — `_state.js` uses `kvSetStrict`, so a failed KV write returns `{error}` instead of a fake success); it only wins while the server's `updatedAt` still equals `cyclingCoachSyncBase` (the version this device last adopted/pushed) — if the server has moved on, the server wins. No push leaves before the page's first successful pull (`_initialPullDone`; earlier saves are deferred and re-sent after adoption): load-time saves (Strava auto-log, WHOOP weight, date repair, briefing) once let a device opened after weeks away overwrite the shared plan and chat with its stale localStorage. Adoption guards: a server plan whose newest session date is older than ours is never adopted (`newestPlanDate()` — plans only move forward), and local chat that strictly extends the server's is kept (`historyExtends()`); either pushes ours back. Before adopting a different chat, the previous one is saved to `cyclingCoachChatBackup`.

**There is exactly ONE coach "brain": `buildSystemPrompt()` in `app/cycling-coach.html`.** Keep it that way. There used to be a second, hand-maintained copy server-side (`api/_prompt.js`) so a Telegram bot and a cron briefing could run the coach without a browser — the two drifted (the app was showing weather in °C/kph while the server copy showed °F/mph). Telegram and the cron briefing were removed in favour of the in-app briefing below, and the mirror was deleted with them. `api/_dates.js` is the only surviving fragment: just the plan-date repair helpers `api/state.js` needs. **If a future feature needs the coach server-side, extract a single shared module both sides import — do not re-create a mirror.**

## Credentials

Strava credentials live at `~/.strava-proxy/auth.json` (chmod 600, never committed):
```json
{ "client_id": "...", "client_secret": "...", "refresh_token": "..." }
```
The refresh token is rotated by Strava on each use; `server.js` writes the new token back automatically. The file is outside this repo intentionally — `.gitignore` also blocks `auth.json` and `.env` as a fallback.

## Preview (Claude Code browser preview)

`.claude/launch.json` serves the **repo root** on port 8743 via `python3 -m http.server` (root, not `app/`, because the page loads `../shared/*.js`). Use `preview_start("cycling-coach")` and open `http://localhost:8743/app/cycling-coach.html`. No rebuild needed — edits to the HTML are live on next reload.
