# Krikbuzz Live

Krikbuzz Live is a real-time cricket match centre built around an always-running T20 simulation. It brings live scores, ball-by-ball commentary, over predictions, a fan leaderboard, chat and match Q&A into a single match page. The focus is on delivering each ball quickly and recovering missed deliveries when a fan reconnects.

**Live demo:** [krikbuzz-i1ul.onrender.com](https://krikbuzz-i1ul.onrender.com/)

**Try the demo:** Click **Sign in → Test login**, or log in with email `test@gmail.com` and password `test123456`. This is a shared fan account for reviewing the demo.

**Health check:** [`/api/health`](https://krikbuzz-i1ul.onrender.com/api/health)

The matches are simulated, not sourced from a commercial live cricket data provider.

## Screenshots

### Landing page

![Krikbuzz desktop landing page with interactive wordmark](docs/screenshots/landing.webp)

### Cinematic introduction

![Scroll-driven cricket film at the moment of bat and ball contact](docs/screenshots/cinematic-intro.webp)

### Live match centre

![Live scoreboard with match fixtures, recent deliveries and active batters](docs/screenshots/live-match.webp)

### Advanced analytics

![Match analytics showing the Manhattan chart and scoring distribution](docs/screenshots/analytics.webp)

### Ball-by-ball commentary

![Delivery commentary and end-of-over summary cards](docs/screenshots/ball-by-ball.webp)

### Mobile experience and wicket alerts

| Mobile landing page | Wicket push notifications |
| :---: | :---: |
| <img src="docs/screenshots/mobile.webp" alt="Krikbuzz mobile landing page" height="440" /> | <img src="docs/screenshots/wicket-alerts.webp" alt="Android notifications for wickets in the simulated India versus Australia match" height="440" /> |

## Features

### Match centre

- Four T20 demo fixtures rotate through upcoming, live and completed states. The simulator produces a delivery every 2.5 seconds by default.
- Live score, wickets, legal overs, current run rate, active batters and chase information update with each delivery.
- Full batting and bowling scorecards for both innings, including extras and fall of wickets.
- Ball-by-ball commentary, completed innings recaps and match summaries.
- Match analytics: Manhattan chart, score progression (worm), run-rate progression, scoring distribution and partnership stands.

### Real-time delivery

- A WebSocket room for each match broadcasts deliveries to connected fans.
- Each delivery has an increasing sequence number and is persisted before broadcast.
- Reconnecting clients provide the last applied sequence number and replay missing deliveries in order before receiving the live stream.
- HTTP replay is also available through the balls endpoint.

### Fan experience

- Fan and admin accounts with bearer-token authentication and server-side authorization.
- Predictions for the next over in three run buckets: `0-5`, `6-10` and `11+`.
- Predictions lock on the first delivery of an over, including an illegal delivery. Only one prediction per fan, match cycle, innings and over is accepted.
- Scoring: 10 points for an exact bucket, 3 for an adjacent bucket and 0 otherwise. The leaderboard reflects settled predictions.
- Match-specific live chat with a limit of five messages per user per ten seconds, local abuse filtering and Gemini moderation when configured.
- Ask the Match answers questions using stored match statistics. Browser speech recognition is available on supported devices.

### Admin controls

Admins can start or pause the simulator, change its interval, generate a specific or random delivery, restart the active fixture and remove chat messages. Simulation and moderation permissions are checked on the server.

### Interface and bonus features

- Scroll-controlled cricket film and a Three.js glass fracture with pointer interaction, with a lighter fallback for unsupported WebGL devices.
- Sticky live score, boundary and wicket animations, optional sound effects and reduced-motion support.
- Installable PWA with cached app shell and last available scorecard for offline viewing.
- Optional wicket push notifications with configured VAPID keys, browser permission and HTTPS.
- Gemini-generated three-point innings and match summaries with a scorecard-based fallback.

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js App Router, React, Tailwind CSS |
| Server | Node.js, Express custom server |
| Real-time | WebSocket (`/ws`) |
| Storage | SQLite |
| Authentication | JWT bearer tokens |
| AI | Groq for ball commentary, Google Gemini for other AI features, and local commentary templates as fallback |
| Animation | Three.js, scroll-driven video |
| Offline and notifications | Service worker, Web Push, VAPID |
| Hosting | Render |

## Local setup

Requires Node.js 20.9 or later and npm.

```bash
git clone https://github.com/shyam242/krikbuzz.git
cd krikbuzz
npm install
cp .env.example .env
```

On Windows PowerShell, use `Copy-Item .env.example .env` instead of `cp` if needed.

Fill in the environment variables in `.env` and start the development server:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). For a production build:

```bash
npm run build
npm start
```

The Express custom server runs the Next.js frontend, REST API, simulator and WebSocket hub together. SQLite uses `data/krikbuzz.db` by default.

### Environment variables

Use the checked-in `.env.example` as the source of truth. The values below describe the documented configuration; do not commit your populated `.env` file.

| Variable | Purpose |
| --- | --- |
| `JWT_SECRET` | Strong signing secret for authentication tokens |
| `ADMIN_EMAIL` | Configured admin login email |
| `ADMIN_PASSWORD` | Configured admin password |
| `GEMINI_API_KEY` | Enables Gemini-backed moderation, summaries and Q&A |
| `GEMINI_MODEL` | Optional Gemini model override |
| `GROQ_API_KEY` | Enables Groq-generated ball commentary |
| `GROQ_MODEL` | Optional Groq model override (default `openai/gpt-oss-20b`) |
| `DATABASE_PATH` | Optional SQLite database path |
| `SIMULATOR_INTERVAL_MS` | Delivery interval (default 2500; maximum 3000 ms) |
| `VAPID_PUBLIC_KEY` | Public key for Web Push |
| `VAPID_PRIVATE_KEY` | Private key for Web Push; keep secret |
| `VAPID_SUBJECT` | Web Push contact URI |

To enable push notifications, generate a VAPID key pair locally:

```bash
npx web-push generate-vapid-keys
```

Push requires HTTPS or localhost, a supported browser and notification permission. It is optional for local development.

### Test logins

| Role | How to log in |
| --- | --- |
| Fan (public demo) | Open **Sign in** and click **Test login**, or enter email `test@gmail.com` and password `test123456`, then click **Sign in**. The Test login button creates the shared fan account on first use. |
| Admin (local) | Use the `ADMIN_EMAIL` and `ADMIN_PASSWORD` configured in your local `.env`. |
| Admin (deployed demo) | Add the dedicated reviewer account credentials before submission, using a restricted demo environment. Never publish personal or production credentials. |

<p align="center">
  <img src="docs/screenshots/test-login.webp" alt="Krikbuzz sign-in dialog showing the Test login button" width="420" />
</p>

The server determines the account role; signup does not accept a client-supplied role.

## API reference

Base URL (deployed): `https://krikbuzz-i1ul.onrender.com`

JSON requests use `Content-Type: application/json`. Protected routes require `Authorization: Bearer <token>`.

### Required endpoints

| Method | Endpoint | Access | Request / purpose |
| --- | --- | --- | --- |
| GET | `/api/health` | Public | Service health |
| POST | `/api/auth/signup` | Public | `{email, password, name}` |
| POST | `/api/auth/login` | Public | `{email, password}` |
| GET | `/api/matches` | Public | List current fixtures |
| GET | `/api/matches/:id/balls?since=<seq>` | Public | All stored balls after `seq`, in order |
| POST | `/api/matches/:id/predictions` | Authenticated | `{innings, over, bucket}` |
| GET | `/api/matches/:id/leaderboard` | Public | Prediction leaderboard |
| POST | `/api/matches/:id/chat` | Authenticated | `{text}` |
| POST | `/api/matches/:id/ask` | Public | `{question}` |
| POST | `/api/matches/:id/simulate` | Admin | Trigger a delivery; optional `{runs}` |
| WS | `/ws?matchId=<id>&since=<seq>` | Public | Replay and live ball events |

### Additional endpoints

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/matches/:id/scorecard` | Public | Current scorecard snapshot |
| GET | `/api/matches/:id/chat` | Public | Current match-cycle chat history |
| DELETE | `/api/matches/:id/chat/:messageId` | Admin | Remove a chat message and broadcast deletion |
| GET | `/api/matches/:id/summary?cycle=1&type=innings&innings=1` | Public | Three-point innings recap (`type=match` for match recap) |
| GET | `/api/matches/:id/simulation` | Admin | Simulator status |
| POST | `/api/matches/:id/simulation` | Admin | Start, pause or change delivery interval |
| POST | `/api/matches/:id/restart` | Admin | Restart the active match |
| GET | `/api/push/vapid-public-key` | Public | Read configured public push key |
| POST | `/api/push/subscribe` | Public | Register `{subscription}` |
| DELETE | `/api/push/subscribe` | Public | Remove `{endpoint}` subscription |

### Request and response examples

Health check:

```http
GET /api/health
```

```json
{"status":"ok"}
```

Signup:

```http
POST /api/auth/signup
Content-Type: application/json
```

```json
{"email":"fan@example.com","password":"your-test-password","name":"Test Fan"}
```

Login accepts `email` and `password`. Both authentication endpoints return a token and user object (illustrative):

```json
{"token":"<jwt>","user":{"name":"Test Fan","email":"fan@example.com","role":"fan"}}
```

Prediction:

```http
POST /api/matches/demo/predictions
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{"innings":1,"over":2,"bucket":"6-10"}
```

Use an open over in the active innings. The example over may already be locked by the live simulator.

Chat request:

```json
{"text":"That was a great boundary!"}
```

Abusive messages are rejected before persistence or broadcast (HTTP 422); configured AI moderation that is unavailable fails closed with HTTP 503. The message rate limit is five per ten seconds.

Ask the Match:

```http
POST /api/matches/demo/ask
Content-Type: application/json
```

```json
{"question":"Who is the top scorer?"}
```

Response contract:

```json
{"answer":"<answer based on the current stored match data>"}
```

Admin simulation accepts an optional `runs` value of `0`, `1`, `2`, `3`, `4`, `6` or `"W"`. Simulator settings accept `{"action":"start"}`, `{"action":"pause"}` or `{"action":"interval","intervalMs":2500}`.

## WebSocket and missed-ball replay

Connect to the demo match:

```js
const socket = new WebSocket(
  'wss://krikbuzz-i1ul.onrender.com/ws?matchId=demo&since=0'
);
socket.onmessage = ({ data }) => {
  const event = JSON.parse(data);
  if (event.type === 'ball') {
    console.log(event.seq, event);
  }
};
```

1. The simulator assigns the next sequence number and stores the ball in SQLite.
2. The WebSocket hub broadcasts the persisted ball to the match room.
3. The client tracks the last sequence number it applied and ignores duplicate deliveries.
4. After reconnecting, the client sends that sequence number in the `since` query parameter.
5. The server registers the socket in the room and synchronously replays persisted rows in sequence order before the next simulator tick can be dispatched.

HTTP replay uses `GET /api/matches/demo/balls?since=105` and returns `{"balls":[...]}` for deliveries after sequence 105. Ball WebSocket messages carry `type: "ball"` and an increasing integer `seq`. Simulator changes and match restarts also broadcast `simulation-status` and `match-reset` events.

## AI usage and grounding

The application separates the authoritative match state from language generation. The scoreboard, individual statistics, over outcomes and prediction points come from the stored deliveries, not from an LLM.

| Task | Implementation |
| --- | --- |
| Ball commentary | Groq generates commentary for every delivery when configured; deterministic templates remain the immediate fallback during Groq cooldown or failure. |
| Match questions | Verified scorecards, lineups, player figures and delivery history are used as context. Numeric claims outside that context are rejected. Unsupported questions receive an unavailable-data response. |
| Chat moderation | Local filtering, followed by Gemini when configured; unchecked messages are not broadcast if configured AI moderation fails. |
| Innings and match summaries | Gemini produces three highlights; scorecard-derived summaries are used if the model is unavailable or returns invalid output. |
| Landing page film | AI-assisted video creation, with scroll timing and Three.js effects integrated into the frontend. |

Local responses cover common scorecard questions when Gemini is unavailable. The simulator and live ball streaming do not wait for AI. Groq commentary uses only verified delivery facts; the template is broadcast immediately and remains if Groq is unavailable, cooling down, or produces invalid output. Gemini continues to handle chat moderation, summaries and Q&A.

### Development AI usage log

- **GitHub Copilot:** Used during development to assist with repetitive coding tasks, generate boilerplate and reduce manual effort, improving development efficiency.
- **ChatGPT:** Used for project research, competitor analysis, exploring feature and architecture ideas, and preparing technical documentation.

These development tools are separate from Groq and Gemini, which power the application's AI features at runtime.

## Feature status

The status below reflects the documented implementation. It is not an independent end-to-end test certification.

| Requirement | Status |
| --- | --- |
| M1 — Authentication and server-enforced fan/admin roles | Implemented |
| M2 — Persistent sequenced deliveries and live scorecard | Implemented |
| M3 — WebSocket fan-out and ordered reconnection replay | Implemented; 50-client benchmark reported below |
| M4 — Prediction locking, scoring and leaderboard | Implemented |
| M5 — Real-time chat, rate limit and AI moderation | Implemented; requires valid Gemini configuration for AI moderation |
| M6 — AI match Q&A and ball commentary | Grounded Gemini Q&A and Groq commentary for every delivery; template fallback during Groq cooldown |
| M7 — Responsive UI and product quality | Responsive UI and reduced-motion support; verify loading, error and accessibility states before submission |
| G1 — Redis pub/sub across two WebSocket instances | Not implemented; proposed scale-out path |
| G2 — AI innings summary | Implemented with grounded fallback |
| Bonus — Offline PWA scorecard | Implemented; requires initial online visit |
| Bonus — Wicket push notifications | Implemented; requires VAPID configuration and permission |
| Bonus — Voice Ask the Match | Implemented on browsers with speech recognition support |

## Tests and performance

Run the repository's test suite:

```bash
npm test
```

A 50-client WebSocket test reported the following result:

| Metric | Result |
| --- | ---: |
| Connected test clients | 50 |
| Clients receiving the simulated ball | 50 / 50 |
| Reported delivery time | ~152 ms |
| Required delivery time | Under 1,000 ms |

The WebSocket test currently relies on the preceding authentication/setup test; running it alone without that setup returned HTTP 401. Run the full suite until authentication setup is made independent.

## Architecture and scaling

```mermaid
flowchart LR
    Client[Next.js client] <-->|REST API| Server[Express server]
    Client <-->|WebSocket| Hub[Match rooms]
    Simulator[Ball simulator] --> Server
    Server <-->|Persist and query| DB[(SQLite)]
    Server --> Hub
    Server <-->|Grounded requests| Gemini[Gemini API]
    Client <-->|App shell and scorecard| SW[Service worker]
```

SQLite keeps the demo simple to run without a separate database service. Match cycles preserve historical deliveries while keeping the active scorecard, chat and predictions scoped to the current round.

This is a single-process design. At 100,000 concurrent fans, connection memory, outgoing bandwidth, broadcast work and reconnect spikes become the main concerns. A production deployment would use PostgreSQL for durable events, Redis pub/sub for broadcasting across WebSocket instances, a single elected simulator, a load balancer and bounded per-client queues. Redis would distribute live events, not replace durable database replay. AI work should be isolated from the delivery path with worker queues and monitored timeouts.

Slow WebSocket consumers with more than 1 MiB buffered are skipped; a production implementation should explicitly recover or disconnect those consumers so they can resume from their last applied sequence.

For the submission, maintain a separate `ARCHITECTURE.md` with the detailed data model, sequence flow and design trade-offs.

## Repository structure

```text
krikbuzz/
├── app/                     # Next.js frontend
├── public/                  # Static assets and client configuration
├── test/                    # Test suite
├── commentary-templates.js  # Ball commentary templates
├── server.js               # Express, API, simulation and WebSocket server
├── next.config.js
├── package.json
├── .env.example
└── README.md
```

## Deployment notes

The live demo runs on Render. Free hosting may introduce cold starts; allow the service time to wake up. SQLite requires a persistent disk or external database if data must survive service redeploys. Do not assume a free instance's local filesystem provides long-term persistence.

## Author

Shyam Kumar — [GitHub](https://github.com/shyam242)
