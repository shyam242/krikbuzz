# Krikbuzz Live

A responsive, desktop-first cricket match centre built with a Next.js App Router frontend, Tailwind CSS utilities, and a Node.js/Express custom server. Express continues to host the REST API and WebSocket feed while forwarding page requests to Next.js. The experience includes a scroll-driven cricket film with an original vector batter illustration, a deterministic Three.js glass fracture, a premium glass scoreboard, a horizontal fixture rail and live score story. The supplied clip is scrubbed by scroll with seeks coalesced to the latest frame and capped at the source's 24 fps; its soundtrack and milestone effects are opt-in. The film resolves into the live dashboard, with a lightweight transition when WebGL is unavailable. The live match's full scorecard presents each innings' batting and bowling figures, extras, and fall of wickets, and refreshes as deliveries arrive. Mona Sans Variable is used throughout. Four demo T20 fixtures are simulated sequentially: the next stays upcoming until the live match is complete. Balls are sequenced, stored before being broadcast, and replayed over HTTP and WebSocket after a reconnect.

## Run locally

Requires Node.js 20.9 or newer.

```powershell
npm install
# Copy .env.example to .env, then set GEMINI_API_KEY and a strong JWT_SECRET.
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). For production, run `npm run build` and then `npm start`; both modes use the Express custom server to provide the Next.js frontend and existing API/WebSocket services. The active fixture produces a delivery every 2.5 seconds; use `SIMULATOR_INTERVAL_MS` to change the interval (maximum 3000 ms). A T20 match ends when its chase succeeds, the batting side is all out, or 20 overs are complete, then the next ordered fixture goes live. SQLite is stored in `data/krikbuzz.db`; set `DATABASE_PATH` to use another file. Environment variables are loaded from `.env` using dotenv and can also be supplied by the shell.

## PWA, offline scores, and wicket alerts

Krikbuzz can be installed from a supported browser. After the site has loaded online and its service worker is active, it caches the app shell and the latest scorecard for each match; those saved scores remain available when the network is unavailable. Wicket alerts are optional: use **Wicket alerts** in the page to request browser permission and subscribe this device. Alerts are sent only for the match currently selected on that device. Notifications require browser support and permission, and remote push requires HTTPS (localhost is suitable for development).

To enable remote wicket push, generate a VAPID key pair:

```powershell
npx web-push generate-vapid-keys
```

Copy the generated public and private keys into `.env` as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, and set `VAPID_SUBJECT` to a contact mailto or website URL. Keep the private key secret and out of source control. Without a configured key pair the app still runs, but remote push subscriptions are unavailable.

The scroll-driven intro uses responsive 1080p desktop and portrait mobile video encodes with frequent keyframes for seeking; its poster loads first, and the Three.js glass effect loads near the impact beat. The intro respects reduced-motion preferences.

## Advanced match analytics

Open **Advanced analytics** to view the current fixture's Manhattan chart, cumulative-score worm, run-rate progression, a radial scoring chart with colored line markers and a legend, partnership stands, and an explicitly heuristic win-probability estimate (not official odds). Run outcomes use recorded batter runs and extras; the feed does not include shot direction. Stream diagnostics are in the sidebar and show connection state, approximate update age, and the replay cursor; the five-second disconnect test is only shown to admins. Charts update with deliveries and are calculated from the selected match cycle.

## Live match experience

The compact live scoreboard stays at the top after the full scorecard scrolls out of view. Use **Share** to copy the selected match's score and a match-specific link, or **Squads** to view both fixture lineups and available match details. Completed overs receive a summary card in commentary. The profile button shows points, exact calls, and rank for the selected match cycle. On desktop, the leaderboard and fan chat stay in a scrollable sticky sidebar. The prediction panel counts down deliveries until the next-over call locks, while incoming wickets and boundaries animate on the scoreboard and delivery feed; those effects respect the device's reduced-motion preference.

## Cinematic intro tuning

The scroll and glass settings live in `public/cinematic-config.js`. `scrollDistanceVh` controls the pinned travel; `seekFrameRate` caps video seeks; `videoEndProgress`, `approachEndProgress`, `impactStartProgress`, `impactEndProgress`, and `explosionEndProgress` set the clip, approach, impact, and release points. After the glass impact, the text-only KRIKBUZZ wordmark grows toward the viewer and fades away; `storyBeats` and the logo progress values sequence the film's chapter cards and wordmark. `impactPoint` is normalized to the source video frame. `fragmentCount`, `explosionStrength`, `cursorStartProgress`, `cursorRepulsionRadius`, `springStiffness`, and `springDamping` tune the deterministic glass and pointer response. `soundCues` defines distinct synthesized accents at scroll milestones; the intro starts muted and the visitor can enable the supplied clip's soundtrack and sound effects with the Sound button. Cursor position steers cue panning and pitch. `mobileFragmentCount` and the pixel-ratio limits cap mobile rendering cost. The original 3840 × 2160 clip remains as a fallback; desktop and mobile use responsive encodes with a keyframe every 0.25 seconds. Scrubbing keeps at most one video seek in flight so rapid scrolling does not queue stale frames.

In a same-viewport Chrome comparison at 1365 × 768, the optimized desktop clip reduced transfer from 9.76 MB to 2.74 MB (72% smaller), p95 seek latency from 508 ms to 85 ms, and p95 animation-frame intervals from 33.3 ms to 16.9 ms. A 390 × 844 mobile run measured 16.9 ms p95 frame intervals and 38 ms p95 seek latency. These are device- and browser-specific profiling results, not guaranteed frame rates.

The KRIKBUZZ intro wordmark stays on one line. Only the letter under the cursor moves, tilts, and glows; it returns to its original position when the cursor leaves. Pointer updates are frame-limited, and the effect is disabled when reduced motion is requested.

Sign-up creates a fan account unless the email and password exactly match `ADMIN_EMAIL` and `ADMIN_PASSWORD`; those credentials can also sign in directly and will create or promote the configured admin account. Set both values in `.env` and use a strong, unique admin password. Signup never accepts a role from the request. Admins see a Match Simulation control room on the match page; every control remains protected by server-side role checks. It can start/pause automatic deliveries, set the interval, manually generate a delivery (0, 1, 2, 3, 4, 6, or wicket), generate a random next ball, and restart the live match. Restart advances the match cycle so old balls remain in history without affecting the new score. The `demo` match ID stays live across completed innings and match cycles.

## Gemini

Set a valid `GEMINI_API_KEY` in `.env` to enable Gemini chat moderation, three-point innings and match summaries, and optional “Ask the match” rephrasing. Optionally set `GEMINI_MODEL` (defaults to `gemini-3.1-flash-lite`). Shell environment variables take precedence over `.env`; remove a conflicting shell key before starting the app to use the file value.

Ball-by-ball commentary always uses the deterministic templates in `commentary-templates.js`; Gemini is not called for individual deliveries. Chat messages pass the local blocklist and, when configured, Gemini moderation before they can be broadcast. Chat is rejected with HTTP 503 if configured AI moderation is unavailable; it is never broadcast unchecked. At the end of each innings and match, the app requests exactly three grounded, expanded summary points from Gemini. If Gemini is not configured, cooling down, or returns an invalid summary, three detailed scorecard-based points are shown instead. The match page keeps the first-batting team's innings recap and that match's overall wrap for the selected fixture.

“Ask the match” sends Gemini the verified match state, both innings' scorecards, player batting and bowling figures, lineups, and ball-by-ball events, so it can answer natural-language questions about the match. Numeric claims not present in the scorecard context are rejected. Without an API key or while Gemini is cooling down, common scorecard questions are answered locally; details not in the stored match data are identified as unavailable rather than guessed.

## API

| Method | Path | Access |
| --- | --- | --- |
| `GET` | `/api/health` | Public |
| `POST` | `/api/auth/signup` | Public; `{ "email", "password", "name" }` |
| `POST` | `/api/auth/login` | Public; `{ "email", "password" }` |
| `GET` | `/api/matches` | Public |
| `GET` | `/api/matches/:id/balls?since=0` | Public; ordered balls after the sequence |
| `GET` | `/api/matches/:id/scorecard` | Public; latest scorecard snapshot for offline caching |
| `GET` | `/api/push/vapid-public-key` | Public; returns the configured public key or indicates push is unavailable |
| `POST` | `/api/push/subscribe` | Public; `{ "subscription", "matchId" }` from the browser Push API and selected match |
| `DELETE` | `/api/push/subscribe` | Public; `{ "endpoint" }` to remove this browser subscription |
| `GET` | `/api/matches/:id/summary?cycle=1&type=innings&innings=1` | Public; three-point completed-innings summary (`type=match` for the match recap) |
| `WS` | `/ws?matchId=demo&since=0` | Public; replay followed by live `ball` messages |
| `POST` | `/api/matches/:id/predictions` | Bearer token; `{ "innings", "over", "bucket" }` |
| `GET` | `/api/matches/:id/leaderboard` | Public |
| `GET` | `/api/matches/:id/chat` | Public |
| `POST` | `/api/matches/:id/chat` | Bearer token; `{ "text" }` |
| `DELETE` | `/api/matches/:id/chat/:messageId` | Admin bearer token; removes a comment from the active fixture cycle and broadcasts the deletion |
| `POST` | `/api/matches/:id/ask` | Public; `{ "question" }` |
| `GET` | `/api/matches/:id/simulation` | Admin bearer token; simulator status |
| `POST` | `/api/matches/:id/simulation` | Admin bearer token; `{ "action": "start" \| "pause" }` or `{ "action": "interval", "intervalMs": 1000 \| 1500 \| 2000 \| 2500 \| 3000 }` |
| `POST` | `/api/matches/:id/simulate` | Admin bearer token; optional `{ "runs": 0 \| 1 \| 2 \| 3 \| 4 \| 6 \| "W" }` |
| `POST` | `/api/matches/:id/restart` | Admin bearer token; restarts the live match |

Every WebSocket ball has `type: "ball"` and an increasing `seq`. A socket joins its match room before synchronous replay; persisted rows after `since` are sent in sequence order before the event loop can dispatch another simulator tick. Subsequent balls are broadcast to the room. Clients deduplicate by `seq` and reconnect with the last sequence they applied; for example, reconnecting after sequence 105 replays the match's later stored balls before live delivery resumes. Slow consumers with more than 1 MiB buffered are skipped so a broken connection cannot stall fan-out.

Admin control changes broadcast `type: "simulation-status"` to connected match rooms; a restart broadcasts `type: "match-reset"` to the restarted match room. The simulator tracks the two active batters, rotates strike after odd credited runs and at the end of each over, and sends the next randomized delivery to the striker. The crease panel shows only those active batters, with their current individual figures.

Predictions are unique per user, match, cycle, innings and over. Chat and leaderboard reads are scoped to the current fixture cycle, so they start fresh when that fixture returns in a later round. The first delivery of an over (including an extra) locks predictions; completed overs score 10 for the exact bucket, 3 for an adjacent bucket, otherwise 0. Chat limits are five messages per user in a ten-second window and abuse is rejected before persistence or fan-out. A small local blocklist remains active when Gemini moderation is not configured.

## Data and scale notes

SQLite is used to keep the project easy to run and persistent without external services. It is suitable for the single-process demo; high fan counts should move ball/chat/prediction data to PostgreSQL, use a Redis pub/sub channel to fan out across WebSocket instances, and shard connections behind a load balancer. Add bounded per-client queues, backpressure metrics, reconnect jitter, and a single simulator lease. Redis pub/sub is not the replay source: durable sequence rows remain authoritative.

At 100,000 fans, persistent connection memory, network egress per event, event-loop fan-out and reconnect storms are likely to become bottlenecks before the small simulator. Gemini is not called per delivery; AI requests are limited to chat moderation, completed-innings and match summaries, and optional “Ask the match” answer formatting. For production, move AI requests to a worker queue and instrument delivery-to-client latency, queue depth, socket buffer size, and dropped/slow consumers.

The client also registers a service worker to cache its app shell and last match/ball API responses, and offers browser speech recognition where supported.

## Tests

```powershell
npm test
```
