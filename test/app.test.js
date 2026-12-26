const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Database = require("better-sqlite3");
const createCommentary = require("../commentary-templates");

process.env.ADMIN_EMAIL = "admin@example.test";
process.env.ADMIN_PASSWORD = "correct-horse-admin-44";
process.env.GEMINI_API_KEY = "";
process.env.GROQ_API_KEY = "";
const { createApplication } = require("../server");
const WebSocket = require("ws");

let application;
let baseUrl;
let fanToken;
let adminToken;

async function post(path, body, token) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
  return { response, body: await response.json() };
}

before(async () => {
  application = createApplication({ dbPath: ":memory:", startSimulator: false });
  await new Promise(resolve => application.server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${application.server.address().port}`;
});

after(async () => {
  await new Promise(resolve => application.server.close(resolve));
  application.close();
});

test("health and signup enforce server-assigned roles", async () => {
  const health = await fetch(`${baseUrl}/api/health`);
  assert.deepEqual(await health.json(), { status: "ok" });

  const fan = await post("/api/auth/signup", {
    email: "fan@example.test", password: "correct-horse-22", name: "Cricket Fan"
  });
  assert.equal(fan.response.status, 201);
  assert.equal(fan.body.user.role, "fan");
  fanToken = fan.body.token;
  const denied = await post("/api/matches/demo/simulate", {}, fanToken);
  assert.equal(denied.response.status, 403);

  const admin = await post("/api/auth/signup", {
    email: "admin@example.test", password: process.env.ADMIN_PASSWORD, name: "Match Admin"
  });
  assert.equal(admin.body.user.role, "admin");
  adminToken = admin.body.token;
  const simulated = await post("/api/matches/demo/simulate", {}, adminToken);
  assert.equal(simulated.response.status, 201);
  assert.equal(simulated.body.ball.seq, 1);
});

test("the scorecard API snapshots the current cycle and the match-wide replay sequence", async () => {
  const scorecardApplication = createApplication({ dbPath: ":memory:", startSimulator: false });
  try {
    await new Promise(resolve => scorecardApplication.server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${scorecardApplication.server.address().port}`;
    scorecardApplication.deliverBall("demo", "W");
    const response = await fetch(`${url}/api/matches/demo/scorecard`);
    const scorecard = await response.json();
    assert.equal(response.status, 200);
    assert.equal(scorecard.match.runs, 0);
    assert.equal(scorecard.match.wickets, 1);
    assert.equal(scorecard.balls.length, 1);
    assert.equal(scorecard.lastSeq, 1);

    scorecardApplication.db.prepare("UPDATE matches SET cycle = 2, innings = 1 WHERE id = 'demo'").run();
    const nextCycle = await (await fetch(`${url}/api/matches/demo/scorecard`)).json();
    assert.equal(nextCycle.match.cycle, 2);
    assert.equal(nextCycle.balls.length, 0);
    assert.equal(nextCycle.lastSeq, 1);
  } finally {
    if (scorecardApplication.server.listening) {
      await new Promise(resolve => scorecardApplication.server.close(resolve));
    }
    scorecardApplication.close();
  }
});

test("match lists include playing XIs and a user's prediction profile stats", async () => {
  const profileApplication = createApplication({ dbPath: ":memory:", startSimulator: false });
  try {
    await new Promise(resolve => profileApplication.server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${profileApplication.server.address().port}`;
    const signUp = async (email, name) => {
      const response = await fetch(`${url}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name, password: "correct-horse-22" })
      });
      return response.json();
    };
    const [alice, bob] = await Promise.all([
      signUp("alice@example.test", "Alice Fan"),
      signUp("bob@example.test", "Bob Fan")
    ]);
    const matches = await (await fetch(`${url}/api/matches`)).json();
    assert.equal(matches.matches[0].homePlayers.length, 11);
    assert.equal(matches.matches[0].awayPlayers.length, 11);
    assert.equal(matches.matches[0].venue, "Narendra Modi Stadium, Ahmedabad");
    assert.equal(matches.matches[0].oversPerSide, 20);
    assert.deepEqual(matches.matches.map(match => match.venue), [
      "Narendra Modi Stadium, Ahmedabad",
      "Lord's Cricket Ground, London",
      "Eden Park, Auckland",
      "R. Premadasa Stadium, Colombo"
    ]);

    const aliceId = profileApplication.db.prepare("SELECT id FROM users WHERE email = ?")
      .get("alice@example.test").id;
    const bobId = profileApplication.db.prepare("SELECT id FROM users WHERE email = ?")
      .get("bob@example.test").id;
    const insertPrediction = profileApplication.db.prepare(`
      INSERT INTO predictions (match_id, cycle, user_id, innings, over, bucket, points, scored)
      VALUES ('demo', 1, ?, ?, ?, '6-10', ?, 1)
    `);
    insertPrediction.run(aliceId, 1, 1, 10);
    insertPrediction.run(aliceId, 2, 1, 3);
    insertPrediction.run(bobId, 1, 1, 13);

    const response = await fetch(`${url}/api/matches/demo/predictions/mine`, {
      headers: { Authorization: `Bearer ${alice.token}` }
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).stats, { points: 13, exact: 1, rank: 1 });
  } finally {
    if (profileApplication.server.listening) {
      await new Promise(resolve => profileApplication.server.close(resolve));
    }
    profileApplication.close();
  }
});

test("the crease shows active batters and simulator odd runs rotate the strike", async () => {
  const outcomes = [0.4, 0.75, 0.4];
  const creaseApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    random: () => outcomes.shift()
  });
  try {
    await new Promise(resolve => creaseApplication.server.listen(0, "127.0.0.1", resolve));
    const first = creaseApplication.deliverBall("demo");
    const second = creaseApplication.deliverBall("demo");
    const third = creaseApplication.deliverBall("demo");
    assert.deepEqual([first.runs, second.runs], [1, 3]);
    assert.deepEqual([first.batter, second.batter, third.batter], [
      "Rohit Sharma", "Shubman Gill", "Rohit Sharma"
    ]);

    const url = `http://127.0.0.1:${creaseApplication.server.address().port}`;
    creaseApplication.deliverBall("demo", "W");
    creaseApplication.deliverBall("demo", 0);
    creaseApplication.deliverBall("demo", 0);
    const seventhBall = creaseApplication.deliverBall("demo", 0);
    assert.equal(seventhBall.batter, "Rohit Sharma");
    const { match } = await (await fetch(`${url}/api/matches/demo/scorecard`)).json();
    assert.equal(match.striker, "Rohit Sharma");
    assert.equal(match.nonStriker, "Virat Kohli");
  } finally {
    if (creaseApplication.server.listening) {
      await new Promise(resolve => creaseApplication.server.close(resolve));
    }
    creaseApplication.close();
  }
});

test("push subscriptions are validated and wickets are sent without blocking the simulator", async () => {
  let staleSubscription = false;
  const deliveries = [];
  const vapidDetails = [];
  const fakeWebPush = {
    setVapidDetails: (...details) => vapidDetails.push(details),
    sendNotification: (subscription, payload) => {
      deliveries.push({ subscription, payload: JSON.parse(payload) });
      return staleSubscription
        ? Promise.reject(Object.assign(new Error("Subscription expired"), { statusCode: 410 }))
        : Promise.resolve();
    }
  };
  const pushApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    vapidPublicKey: "test-public-key",
    vapidPrivateKey: "test-private-key",
    webPush: fakeWebPush
  });
  try {
    await new Promise(resolve => pushApplication.server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${pushApplication.server.address().port}`;
    const keyResponse = await fetch(`${url}/api/push/vapid-public-key`);
    assert.deepEqual(await keyResponse.json(), { enabled: true, publicKey: "test-public-key" });
    assert.equal(vapidDetails.length, 1);

    const subscription = {
      endpoint: "https://fcm.googleapis.com/fcm/send/test-endpoint",
      keys: { p256dh: "p".repeat(80), auth: "a".repeat(20) }
    };
    const invalid = await fetch(`${url}/api/push/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: { ...subscription, endpoint: "https://example.invalid/push" } })
    });
    assert.equal(invalid.status, 400);

    const subscribed = await fetch(`${url}/api/push/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription, matchId: "demo" })
    });
    assert.equal(subscribed.status, 201);
    pushApplication.db.prepare("UPDATE matches SET status = 'live' WHERE id = 'demo-eng-sa'").run();
    pushApplication.deliverBall("demo-eng-sa", "W");
    assert.equal(deliveries.length, 0);

    assert.equal(pushApplication.deliverBall("demo", "W").isWicket, true);
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].payload.matchId, "demo");
    assert.match(deliveries[0].payload.body, /Rohit Sharma dismissed · 0\/1/);

    const switched = await fetch(`${url}/api/push/subscribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription, matchId: "demo-eng-sa" })
    });
    assert.equal(switched.status, 201);
    pushApplication.deliverBall("demo", "W");
    assert.equal(deliveries.length, 1);
    pushApplication.deliverBall("demo-eng-sa", "W");
    assert.equal(deliveries.length, 2);
    assert.equal(deliveries[1].payload.matchId, "demo-eng-sa");

    staleSubscription = true;
    pushApplication.deliverBall("demo-eng-sa", "W");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pushApplication.db.prepare("SELECT COUNT(*) AS count FROM push_subscriptions").get().count, 0);

    const removed = await fetch(`${url}/api/push/subscribe`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: subscription.endpoint })
    });
    assert.equal(removed.status, 200);
  } finally {
    if (pushApplication.server.listening) {
      await new Promise(resolve => pushApplication.server.close(resolve));
    }
    pushApplication.close();
  }
});

test("existing push subscriptions migrate without receiving every match", () => {
  const dbPath = path.join(os.tmpdir(), `krikbuzz-push-migration-${process.pid}.db`);
  const legacyDb = new Database(dbPath);
  legacyDb.exec(`
    CREATE TABLE push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      subscription_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO push_subscriptions (endpoint, subscription_json)
    VALUES ('https://fcm.googleapis.com/fcm/send/legacy', '{}');
  `);
  legacyDb.close();

  const migratedApplication = createApplication({ dbPath, startSimulator: false });
  try {
    const subscription = migratedApplication.db.prepare(
      "SELECT match_id FROM push_subscriptions WHERE endpoint = ?"
    ).get("https://fcm.googleapis.com/fcm/send/legacy");
    assert.deepEqual(subscription, { match_id: null });
  } finally {
    migratedApplication.close();
    for (const suffix of ["", "-shm", "-wal"]) fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
});

test("admin simulation controls manage the live match while fans are denied", async () => {
  const controlApplication = createApplication({ dbPath: ":memory:", startSimulator: false });
  try {
    await new Promise(resolve => controlApplication.server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${controlApplication.server.address().port}`;
    const request = async (method, path, body, token) => {
      const headers = {};
      if (body !== undefined) headers["Content-Type"] = "application/json";
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(`${url}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { response, body: await response.json() };
    };
    const createUser = (email, password, name) =>
      request("POST", "/api/auth/signup", { email, password, name });
    const fan = await createUser("control-fan@example.test", "fan-password-33", "Control Fan");
    const admin = await createUser("admin@example.test", process.env.ADMIN_PASSWORD, "Control Admin");
    const fanToken = fan.body.token;
    const adminToken = admin.body.token;

    const unauthenticated = await request("GET", "/api/matches/demo/simulation");
    assert.equal(unauthenticated.response.status, 401);
    const fanStatus = await request("GET", "/api/matches/demo/simulation", undefined, fanToken);
    assert.equal(fanStatus.response.status, 403);
    const fanControl = await request("POST", "/api/matches/demo/simulation", { action: "start" }, fanToken);
    assert.equal(fanControl.response.status, 403);
    const fanRestart = await request("POST", "/api/matches/demo/restart", {}, fanToken);
    assert.equal(fanRestart.response.status, 403);

    const initial = await request("GET", "/api/matches/demo/simulation", undefined, adminToken);
    assert.equal(initial.response.status, 200);
    assert.equal(initial.body.running, false);
    assert.equal(initial.body.matchStatus, "live");

    const interval = await request("POST", "/api/matches/demo/simulation", {
      action: "interval", intervalMs: 3000
    }, adminToken);
    assert.equal(interval.response.status, 200);
    assert.equal(interval.body.intervalMs, 3000);
    const invalidInterval = await request("POST", "/api/matches/demo/simulation", {
      action: "interval", intervalMs: 999
    }, adminToken);
    assert.equal(invalidInterval.response.status, 400);

    const started = await request("POST", "/api/matches/demo/simulation", { action: "start" }, adminToken);
    assert.equal(started.body.running, true);
    const paused = await request("POST", "/api/matches/demo/simulation", { action: "pause" }, adminToken);
    assert.equal(paused.body.running, false);

    const six = await request("POST", "/api/matches/demo/simulate", { runs: 6 }, adminToken);
    assert.equal(six.response.status, 201);
    assert.equal(six.body.ball.runs, 6);
    const wicket = await request("POST", "/api/matches/demo/simulate", { runs: "W" }, adminToken);
    assert.equal(wicket.response.status, 201);
    assert.equal(wicket.body.ball.isWicket, true);
    const invalidDelivery = await request("POST", "/api/matches/demo/simulate", { runs: 5 }, adminToken);
    assert.equal(invalidDelivery.response.status, 400);

    const restarted = await request("POST", "/api/matches/demo/restart", {}, adminToken);
    assert.equal(restarted.response.status, 200);
    assert.equal(restarted.body.cycle, 2);
    const currentMatch = controlApplication.db.prepare(
      "SELECT innings, cycle, status FROM matches WHERE id = 'demo'"
    ).get();
    assert.deepEqual(currentMatch, { innings: 1, cycle: 2, status: "live" });
    const currentCycleBalls = controlApplication.db.prepare(
      "SELECT COUNT(*) AS count FROM balls WHERE match_id = 'demo' AND cycle = 2"
    ).get().count;
    assert.equal(currentCycleBalls, 0);
  } finally {
    if (controlApplication.server.listening) {
      await new Promise(resolve => controlApplication.server.close(resolve));
    }
    controlApplication.close();
  }
});

test("configured admin credentials grant admin access only as a matching pair", async () => {
  const authApplication = createApplication({ dbPath: ":memory:", startSimulator: false });
  try {
    await new Promise(resolve => authApplication.server.listen(0, "127.0.0.1", resolve));
    const authUrl = `http://127.0.0.1:${authApplication.server.address().port}`;
    const request = async (path, body, token) => {
      const headers = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(`${authUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      });
      return { response, body: await response.json() };
    };

    const mismatchedSignup = await request("/api/auth/signup", {
      email: "admin@example.test", password: "not-the-admin-password", name: "Registered Fan"
    });
    assert.equal(mismatchedSignup.body.user.role, "fan");
    const denied = await request("/api/matches/demo/simulate", {}, mismatchedSignup.body.token);
    assert.equal(denied.response.status, 403);

    const adminLogin = await request("/api/auth/login", {
      email: "ADMIN@example.test", password: process.env.ADMIN_PASSWORD
    });
    assert.equal(adminLogin.body.user.role, "admin");
    assert.equal(adminLogin.body.user.name, "Registered Fan");
    const simulated = await request("/api/matches/demo/simulate", {}, adminLogin.body.token);
    assert.equal(simulated.response.status, 201);

    const oldPassword = await request("/api/auth/login", {
      email: "admin@example.test", password: "not-the-admin-password"
    });
    assert.equal(oldPassword.response.status, 401);
  } finally {
    if (authApplication.server.listening) {
      await new Promise(resolve => authApplication.server.close(resolve));
    }
    authApplication.close();
  }
});

test("test login provisions one shared fan account only for the exact credentials", async () => {
  const testLoginApplication = createApplication({ dbPath: ":memory:", startSimulator: false });
  try {
    await new Promise(resolve => testLoginApplication.server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${testLoginApplication.server.address().port}/api/auth/login`;
    const login = async password => {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "test@gmail.com", password })
      });
      return { response, body: await response.json() };
    };
    const incorrect = await login("wrong-password");
    assert.equal(incorrect.response.status, 401);
    assert.equal(
      testLoginApplication.db.prepare("SELECT COUNT(*) AS count FROM users").get().count,
      0
    );

    const firstLogin = await login("test123456");
    assert.equal(firstLogin.response.status, 200);
    assert.equal(firstLogin.body.user.email, "test@gmail.com");
    assert.equal(firstLogin.body.user.role, "fan");
    const secondLogin = await login("test123456");
    assert.equal(secondLogin.response.status, 200);
    assert.equal(secondLogin.body.user.id, firstLogin.body.user.id);
    assert.equal(
      testLoginApplication.db.prepare("SELECT COUNT(*) AS count FROM users").get().count,
      1
    );
  } finally {
    if (testLoginApplication.server.listening) {
      await new Promise(resolve => testLoginApplication.server.close(resolve));
    }
    testLoginApplication.close();
  }
});

test("protected requests reject tokens for users no longer in the database", async () => {
  const staleSessionApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    geminiApiKey: ""
  });
  try {
    await new Promise(resolve => staleSessionApplication.server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${staleSessionApplication.server.address().port}`;
    const signupResponse = await fetch(`${url}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "stale-session@example.test",
        password: "stale-session-password",
        name: "Stale Session"
      })
    });
    const { token, user } = await signupResponse.json();
    assert.equal(signupResponse.status, 201);
    staleSessionApplication.db.prepare("DELETE FROM users WHERE id = ?").run(user.id);

    const chatResponse = await fetch(`${url}/api/matches/demo/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ text: "Hello from an old session" })
    });
    assert.equal(chatResponse.status, 401);
    assert.deepEqual(await chatResponse.json(), {
      error: "Account no longer exists. Please sign in again."
    });
    assert.equal(
      staleSessionApplication.db.prepare("SELECT COUNT(*) AS count FROM chat_messages").get().count,
      0
    );
  } finally {
    if (staleSessionApplication.server.listening) {
      await new Promise(resolve => staleSessionApplication.server.close(resolve));
    }
    staleSessionApplication.close();
  }
});

test("the cinematic story serves its local animation modules and source clip", async () => {
  const paths = [
    "/cinematic-intro.js",
    "/cinematic-config.js",
    "/scroll-video.js",
    "/glass-fracture.js",
    "/dashboard-reveal.js",
    "/vendor/three/three.module.js",
    "/vendor/three/three.core.js",
    "/vendor/gsap/index.js",
    "/vendor/gsap/ScrollTrigger.js",
    "/videos/cricket-intro.mp4",
    "/videos/cricket-intro-desktop.mp4",
    "/videos/cricket-intro-mobile.mp4",
    "/videos/cinematic-poster.webp",
    "/cinematic-audio.js",
    "/videos/cricket-intro-audio.mp3"
  ];
  const responses = await Promise.all(paths.map(asset => fetch(`${baseUrl}${asset}`, {
    method: asset.endsWith(".mp4") ? "HEAD" : "GET"
  })));
  assert.deepEqual(responses.map(response => response.status), Array(paths.length).fill(200));
  assert.match(responses[5].headers.get("content-type"), /javascript/);
  assert.match(responses[7].headers.get("content-type"), /javascript/);
  assert.match(responses[9].headers.get("content-type"), /video\/mp4/);
  assert.match(responses[10].headers.get("content-type"), /video\/mp4/);
  assert.match(responses[11].headers.get("content-type"), /video\/mp4/);
  assert.match(responses[12].headers.get("content-type"), /image\/webp/);
  assert.match(responses[14].headers.get("content-type"), /audio\/mpeg/);
  const threeModule = await responses[5].text();
  assert.match(threeModule, /three\.core\.js/);
  const html = await (await fetch(baseUrl)).text();
  assert.match(html, /styles\.css\?v=76/);
  assert.match(html, /cinematic-intro\.js\?v=19/);
  assert.match(html, /app\.js\?v=45/);
  assert.match(html, /id="share-score"/);
  assert.match(html, /id="squad-dialog"/);
  assert.match(html, /id="profile-dialog"/);
  assert.match(html, /id="stream-sidebar-content"/);
  assert.doesNotMatch(html, /Did you know\?/);
  assert.ok(html.indexOf('id="striker-mark"') < html.indexOf('id="batter-one-name"'));
  assert.match(html, /<video id="cinematic-video"[^>]*preload="auto"/);
  assert.match(html, /src="\/videos\/cricket-intro\.mp4"/);
  assert.match(html, /src="\/videos\/cricket-intro-audio\.mp3"/);
  assert.match(html, /class="cinematic-title"/);
  assert.match(html, /class="cinematic-title-word">(?:<span class="cinematic-title-letter">[A-Z]<\/span>){8}<\/span>/);
  assert.doesNotMatch(html, /cinematic-title-mark/);
  const cinematicIntro = await responses[0].text();
  const appScript = await (await fetch(`${baseUrl}/app.js?v=45`)).text();
  assert.match(appScript, /https:\/\/krikbuzz-i1ul\.onrender\.com/);
  assert.match(appScript, /Run scoring wheel/);
  assert.match(appScript, /Radial run scoring chart/);
  assert.match(appScript, /class: "run-wheel-marker"/);
  assert.match(appScript, /scoring-trend-filters/);
  assert.doesNotMatch(appScript, /function renderLiveMetrics/);
  assert.match(cinematicIntro, /updateTitleLetters\(\)/);
  assert.match(cinematicIntro, /cinematic-config\.js\?v=19/);
  assert.match(cinematicIntro, /glassLoadProgress/);
  assert.match(cinematicIntro, /glassActivationProgress/);
  assert.match(cinematicIntro, /glass-fracture\.js\?v=19/);
  assert.match(cinematicIntro, /scrub: 0\.2/);
  assert.match(html, /class="cinematic-beat"/);
  assert.match(html, /id="intro-sound"[^>]*aria-pressed="false"/);
  assert.doesNotMatch(html, /<video[^>]*\bautoplay\b/);
  assert.match(await responses[13].text(), /class CinematicAudio/);
  assert.match(await responses[2].text(), /video\.seeking/);
  const layout = fs.readFileSync(path.join(__dirname, "..", "app", "layout.jsx"), "utf8");
  assert.match(layout, /cinematic-poster\.webp/);
  assert.match(layout, /cinematic-intro\.js\?v=19/);
  const styles = await (await fetch(`${baseUrl}/styles.css`)).text();
  assert.match(styles, /font: "Mona Sans Variable"/);
  assert.match(styles, /\.cinematic-title-letter\s*\{[^}]*-webkit-background-clip:\s*text/);
  assert.match(styles, /\.strike-indicator:not\(\[hidden\]\)\s*\{[^}]*position:\s*static/);
});

test("the service worker does not cache the Next.js homepage as a legacy static shell", async () => {
  const serviceWorker = await (await fetch(`${baseUrl}/sw.js`)).text();
  assert.doesNotMatch(serviceWorker, /const STATIC_ASSETS = \[\s*["']\/["']/);
  assert.match(serviceWorker, /request\.mode === "navigate"/);
  assert.match(serviceWorker, /SCORECARD_CACHE/);
  assert.match(serviceWorker, /addEventListener\("push"/);
  assert.match(serviceWorker, /!url\.search \? await caches\.match\(url\.pathname\)/);
  const manifest = await (await fetch(`${baseUrl}/manifest.webmanifest`)).json();
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.scope, "/");
  assert.ok(manifest.icons.some(icon => icon.sizes === "any" && icon.type === "image/svg+xml"));
  for (const size of ["192x192", "512x512"]) {
    const icon = manifest.icons.find(item => item.sizes === size && item.type === "image/png");
    assert.ok(icon, `manifest includes a ${size} PNG icon`);
    assert.equal((await fetch(new URL(icon.src, baseUrl))).status, 200);
  }

  const html = await (await fetch(baseUrl)).text();
  assert.match(html, /id="analytics-open"[^>]*>Advanced analytics/);
  assert.match(html, /<dialog id="analytics-dialog"/);
  assert.match(html, /id="sticky-scoreboard"/);
  assert.match(html, /id="prediction-countdown"/);
  const appScript = await (await fetch(`${baseUrl}/app.js`)).text();
  assert.match(appScript, /svg\.append\(label\);\s*return label;/);
  assert.match(appScript, /function setupStickyScoreboard\(\)/);
  assert.match(appScript, /function animateScoreEvent\(ball\)/);
  assert.match(appScript, /ball-row--wicket/);
  assert.match(appScript, /serviceWorker\.register\("\/sw\.js\?v=100"\)/);
  assert.match(html, /poster="\/videos\/cinematic-poster\.webp"/);
  assert.match(html, /src="\/videos\/cricket-intro-mobile\.mp4" media=/);
  assert.match(html, /src="\/videos\/cricket-intro-desktop\.mp4"/);
  const introAssets = await Promise.all([
    fetch(`${baseUrl}/videos/cinematic-poster.webp`),
    fetch(`${baseUrl}/videos/cricket-intro-mobile.mp4`, { method: "HEAD" }),
    fetch(`${baseUrl}/videos/cricket-intro-desktop.mp4`, { method: "HEAD" })
  ]);
  assert.deepEqual(introAssets.map(response => response.status), [200, 200, 200]);
  const introModule = await (await fetch(`${baseUrl}/cinematic-intro.js`)).text();
  assert.match(introModule, /scrub:\s*0\.2/);
  assert.match(introModule, /glassActivationProgress/);
  assert.match((await (await fetch(`${baseUrl}/scroll-video.js`)).text()), /seekInFlight/);
  const styles = await (await fetch(`${baseUrl}/styles.css`)).text();
  assert.match(styles, /\.side-column\s*\{\s*position:\s*sticky;/);
  assert.match(styles, /score-impact-boundary/);
  assert.match(styles, /wicket-badge-impact/);
  assert.match(styles, /boundary-badge-impact/);
  assert.match(styles, /prefers-reduced-motion:\s*reduce/);
  for (const chart of ["Manhattan", "Worm", "Run-rate progression", "Boundary & scoring distribution", "Partnerships"]) {
    assert.ok(appScript.includes(chart), `analytics includes ${chart}`);
  }
});

test("demo fixtures transition to the next match only after a chase is won", async () => {
  const fixtureApplication = createApplication({ dbPath: ":memory:", startSimulator: false });
  let socket;
  try {
    await new Promise(resolve => fixtureApplication.server.listen(0, "127.0.0.1", resolve));
    const port = fixtureApplication.server.address().port;
    const matchesResponse = await fetch(`http://127.0.0.1:${port}/api/matches`);
    const { matches } = await matchesResponse.json();
    assert.deepEqual(matches.map(match => match.status), ["live", "upcoming", "upcoming", "upcoming"]);
    assert.deepEqual(matches.map(match => match.demoOrder), [1, 2, 3, 4]);
    assert.throws(() => fixtureApplication.deliverBall("demo-eng-sa"), /not live/i);

    fixtureApplication.db.prepare("UPDATE matches SET innings = 2 WHERE id = 'demo'").run();
    fixtureApplication.db.prepare(`
      INSERT INTO balls
        (match_id, cycle, innings, over, ball, batter, bowler, runs, extras, is_wicket,
         is_legal, commentary)
      VALUES ('demo', 1, 2, 1, 1, 'David Warner', 'Jasprit Bumrah', 6, 0, 0, 1, 'Six runs')
    `).run();

    const socketUrl = `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`;
    socket = new WebSocket(socketUrl);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Fixture WebSocket did not become ready")), 1500);
      socket.on("message", data => {
        if (JSON.parse(data.toString()).type === "ready") {
          clearTimeout(timeout);
          resolve();
        }
      });
      socket.on("error", reject);
    });
    const transition = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Match transition was not broadcast")), 1500);
      socket.on("message", data => {
        const message = JSON.parse(data.toString());
        if (message.type === "match-transition") {
          clearTimeout(timeout);
          resolve(message);
        }
      });
    });
    fixtureApplication.deliverBall("demo");
    const message = await transition;
    assert.equal(message.completedMatchId, "demo");
    assert.equal(message.matchId, "demo-eng-sa");
    assert.match(message.result, /^Australia win by \d+ wickets$/);
    const statuses = fixtureApplication.db.prepare(`
      SELECT id, status FROM matches ORDER BY demo_order
    `).all();
    assert.deepEqual(statuses, [
      { id: "demo", status: "live" },
      { id: "demo-eng-sa", status: "live" },
      { id: "demo-nz-pak", status: "upcoming" },
      { id: "demo-sl-ban", status: "upcoming" }
    ]);
    assert.equal(fixtureApplication.db.prepare("SELECT cycle FROM matches WHERE id = 'demo'").get().cycle, 2);
  } finally {
    if (socket) socket.close();
    if (fixtureApplication.server.listening) {
      await new Promise(resolve => fixtureApplication.server.close(resolve));
    }
    fixtureApplication.close();
  }
});

test("secondary fixture rotation resets scores without ending the permanent demo match", async () => {
  const fixtureApplication = createApplication({ dbPath: ":memory:", startSimulator: false });
  let socket;
  try {
    await new Promise(resolve => fixtureApplication.server.listen(0, "127.0.0.1", resolve));
    const port = fixtureApplication.server.address().port;
    fixtureApplication.db.prepare(`
      UPDATE matches
      SET status = CASE WHEN demo_order IN (1, 4) THEN 'live' ELSE 'completed' END,
          innings = CASE WHEN demo_order = 4 THEN 2 ELSE 1 END
      WHERE demo_order IS NOT NULL
    `).run();
    const insertBall = fixtureApplication.db.prepare(`
      INSERT INTO balls
        (match_id, cycle, innings, over, ball, batter, bowler, runs, extras,
         is_wicket, is_legal, commentary)
      VALUES ('demo-sl-ban', 1, ?, ?, ?, 'Demo batter', 'Demo bowler', ?, 0, 0, 1, 'Test delivery')
    `);
    insertBall.run(1, 1, 1, 1);
    for (let index = 0; index < 119; index++) {
      insertBall.run(2, Math.floor(index / 6) + 1, (index % 6) + 1, 0);
    }

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo-sl-ban&since=0`);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Fixture WebSocket did not become ready")), 1500);
      socket.on("message", data => {
        if (JSON.parse(data.toString()).type === "ready") {
          clearTimeout(timeout);
          resolve();
        }
      });
      socket.on("error", reject);
    });
    const transition = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Fixture rotation was not broadcast")), 1500);
      socket.on("message", data => {
        const message = JSON.parse(data.toString());
        if (message.type === "match-transition") {
          clearTimeout(timeout);
          resolve(message);
        }
      });
    });

    for (let attempt = 0; attempt < 20; attempt++) {
      fixtureApplication.deliverBall("demo-sl-ban");
      const lastFixture = fixtureApplication.db.prepare(
        "SELECT cycle, status FROM matches WHERE id = 'demo-sl-ban'"
      ).get();
      if (lastFixture.cycle === 2 && lastFixture.status === "upcoming") break;
    }
    const message = await transition;
    assert.equal(message.completedMatchId, "demo-sl-ban");
    assert.equal(message.matchId, "demo-eng-sa");

    const { matches } = await (await fetch(`http://127.0.0.1:${port}/api/matches`)).json();
    assert.deepEqual(matches.map(match => match.status), ["live", "live", "upcoming", "upcoming"]);
    assert.deepEqual(matches.map(match => match.cycle), [1, 2, 2, 2]);
    assert.deepEqual(matches.map(match => [match.runs, match.wickets, match.legalBalls]), [
      [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]
    ]);
  } finally {
    if (socket) socket.close();
    if (fixtureApplication.server.listening) {
      await new Promise(resolve => fixtureApplication.server.close(resolve));
    }
    fixtureApplication.close();
  }
});

test("commentary selects among long templates and interpolates names", () => {
  const ball = {
    batter: "Virat Kohli",
    bowler: "Mitchell Starc",
    runs: 6,
    isWicket: false,
    extraType: null,
    extras: 0
  };
  assert.equal(
    createCommentary(ball, () => 0),
    "Six runs for Virat Kohli from Mitchell Starc's delivery, adding six to the batting side's total."
  );
  assert.equal(
    createCommentary(ball, () => 0.99),
    "Virat Kohli scores six off Mitchell Starc; the batting side's total moves up by six on this ball."
  );
  assert.equal(
    createCommentary({ ...ball, runs: 2 }, () => 0),
    "Virat Kohli adds two runs off Mitchell Starc's delivery, moving the batting side's total up by two."
  );
  assert.equal(
    createCommentary({ ...ball, runs: 0, extraType: "no-ball", extras: 1 }, () => 0),
    "No-ball from Mitchell Starc; 1 extra run is added to the batting side's total while Virat Kohli faces the delivery."
  );
  assert.equal(
    createCommentary({ ...ball, runs: 0, isWicket: true }, () => 0),
    "A wicket falls as Virat Kohli is out on a delivery from Mitchell Starc; the innings loses one wicket."
  );
  for (const runs of [0, 1, 2, 3, 4, 5, 6]) {
    for (const choice of [0, 0.99]) {
      const line = createCommentary({ ...ball, runs }, () => choice);
      assert.ok(line.length >= 80, `Commentary for ${runs} runs should be detailed`);
      assert.ok(line.length <= 180, `Commentary for ${runs} runs should stay concise`);
    }
  }
});

test("balls are persisted and replayed over WebSocket in sequence", async () => {
  const response = await fetch(`${baseUrl}/api/matches/demo/balls?since=0`);
  const { balls } = await response.json();
  assert.equal(balls.length, 1);
  assert.equal(balls[0].seq, 1);
  assert.equal(balls[0].type, "ball");

  const socketUrl = baseUrl.replace("http:", "ws:");
  const replayed = await new Promise((resolve, reject) => {
    const socket = new WebSocket(`${socketUrl}/ws?matchId=demo&since=0`);
    const messages = [];
    const timeout = setTimeout(() => reject(new Error("WebSocket replay timed out")), 1500);
    socket.on("message", data => {
      const message = JSON.parse(data.toString());
      messages.push(message);
      if (message.type === "ready") {
        clearTimeout(timeout);
        socket.close();
        resolve(messages);
      }
    });
    socket.on("error", reject);
  });
  assert.deepEqual(replayed.map(message => message.type), ["ball", "ready"]);
  assert.equal(replayed[0].seq, 1);
});

test("reconnect replays every missed ball in order before live deliveries", async () => {
  const replayApplication = createApplication({ dbPath: ":memory:", startSimulator: false });
  let socket;
  try {
    await new Promise(resolve => replayApplication.server.listen(0, "127.0.0.1", resolve));
    const port = replayApplication.server.address().port;
    const insertBall = replayApplication.db.prepare(`
      INSERT INTO balls
        (match_id, cycle, innings, over, ball, batter, bowler, runs, extras,
         is_wicket, is_legal, commentary)
      VALUES ('demo', 1, 1, ?, ?, 'Batter', 'Bowler', 0, 0, 0, 1, 'Dot ball')
    `);
    for (let index = 1; index <= 110; index++) {
      insertBall.run(Math.floor((index - 1) / 6) + 1, (index - 1) % 6 + 1);
    }

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=105`);
    const replayed = [];
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Missed ball replay timed out")), 1500);
      socket.on("message", data => {
        const message = JSON.parse(data.toString());
        replayed.push(message);
        if (message.type === "ready") {
          clearTimeout(timeout);
          resolve();
        }
      });
      socket.on("error", reject);
    });
    assert.deepEqual(replayed.filter(message => message.type === "ball").map(message => message.seq), [
      106, 107, 108, 109, 110
    ]);
    assert.equal(replayed.at(-1).lastSeq, 110);

    const liveBall = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Live delivery did not follow replay")), 1000);
      socket.on("message", data => {
        const message = JSON.parse(data.toString());
        if (message.type === "ball" && message.seq === 111) {
          clearTimeout(timeout);
          resolve(message);
        }
      });
    });
    replayApplication.deliverBall("demo");
    assert.equal((await liveBall).seq, 111);
  } finally {
    if (socket) socket.close();
    if (replayApplication.server.listening) {
      await new Promise(resolve => replayApplication.server.close(resolve));
    }
    replayApplication.close();
  }
});

test("50 connected fans receive an admin-simulated ball within one second", async () => {
  const socketUrl = baseUrl.replace("http:", "ws:");
  const clients = await Promise.all(Array.from({ length: 50 }, () => new Promise((resolve, reject) => {
    const socket = new WebSocket(`${socketUrl}/ws?matchId=demo&since=1`);
    const timeout = setTimeout(() => reject(new Error("WebSocket did not become ready")), 1500);
    socket.on("message", data => {
      if (JSON.parse(data.toString()).type === "ready") {
        clearTimeout(timeout);
        resolve(socket);
      }
    });
    socket.on("error", reject);
  })));
  const deliveries = clients.map(socket => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Fan missed the live ball")), 1200);
    socket.on("message", data => {
      const message = JSON.parse(data.toString());
      if (message.type === "ball" && message.seq > 1) {
        clearTimeout(timeout);
        resolve(message);
      }
    });
  }));
  const started = Date.now();
  const result = await post("/api/matches/demo/simulate", {}, adminToken);
  assert.equal(result.response.status, 201);
  const messages = await Promise.all(deliveries);
  assert.ok(Date.now() - started < 1000);
  assert.ok(messages.every(message => message.seq === result.body.ball.seq));
  clients.forEach(socket => socket.close());
});

test("predictions lock per over and chat enforces moderation and rate limits", async () => {
  const [{ matches }, { balls }] = await Promise.all([
    fetch(`${baseUrl}/api/matches`).then(response => response.json()),
    fetch(`${baseUrl}/api/matches/demo/balls?since=0`).then(response => response.json())
  ]);
  const current = matches.find(match => match.id === "demo");
  const activeOver = Math.floor(current.legalBalls / 6) + 1;
  const overStarted = balls.some(ball =>
    ball.cycle === current.cycle && ball.innings === current.innings && ball.over === activeOver
  );
  const targetOver = activeOver + Number(overStarted);
  const invalidOver = await post("/api/matches/demo/predictions", {
    innings: current.innings, over: targetOver === 1 ? 2 : targetOver - 1, bucket: "6-10"
  }, fanToken);
  assert.equal(invalidOver.response.status, 409);

  const prediction = await post("/api/matches/demo/predictions", {
    innings: current.innings, over: targetOver, bucket: "6-10"
  }, fanToken);
  assert.equal(prediction.response.status, 201, JSON.stringify(prediction.body));
  const duplicate = await post("/api/matches/demo/predictions", {
    innings: current.innings, over: targetOver, bucket: "0-5"
  }, fanToken);
  assert.equal(duplicate.response.status, 409);

  const abuse = await post("/api/matches/demo/chat", { text: "you are an idiot" }, fanToken);
  assert.equal(abuse.response.status, 422);
  for (let index = 0; index < 5; index++) {
    const message = await post("/api/matches/demo/chat", { text: `Good innings ${index}` }, fanToken);
    assert.equal(message.response.status, 201);
  }
  const limited = await post("/api/matches/demo/chat", { text: "One more message" }, fanToken);
  assert.equal(limited.response.status, 429);
});

test("admin comment deletion is protected and chat and leaderboard reset per fixture cycle", async () => {
  const roundApplication = createApplication({ dbPath: ":memory:", startSimulator: false });
  try {
    await new Promise(resolve => roundApplication.server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${roundApplication.server.address().port}`;
    const request = async (method, path, body, token) => {
      const headers = {};
      if (body !== undefined) headers["Content-Type"] = "application/json";
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(`${url}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { response, body: await response.json() };
    };
    const fan = await request("POST", "/api/auth/signup", {
      email: "round-fan@example.test", password: "fan-password-33", name: "Round Fan"
    });
    const admin = await request("POST", "/api/auth/signup", {
      email: "admin@example.test", password: process.env.ADMIN_PASSWORD, name: "Round Admin"
    });
    assert.equal(fan.body.user.role, "fan");
    assert.equal(admin.body.user.role, "admin");

    const socket = new WebSocket(url.replace(/^http/, "ws") + "/ws?matchId=demo&since=0");
    try {
      await new Promise((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      const nextSocketMessage = (type, messageId) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.off("message", receive);
          reject(new Error(`Timed out waiting for ${type} WebSocket event`));
        }, 3000);
        const receive = data => {
          const message = JSON.parse(data.toString());
          if (message.type !== type || (messageId && message.messageId !== messageId)) return;
          clearTimeout(timer);
          socket.off("message", receive);
          resolve(message);
        };
        socket.on("message", receive);
      });

      roundApplication.db.prepare(`
        INSERT INTO predictions (match_id, cycle, user_id, innings, over, bucket, points, scored)
        VALUES ('demo', 1, ?, 1, 1, '0-5', 10, 1)
      `).run(fan.body.user.id);
      const firstChatEvent = nextSocketMessage("chat");
      const firstComment = await request(
        "POST", "/api/matches/demo/chat", { text: "First round cheer" }, fan.body.token
      );
      assert.equal((await firstChatEvent).message.text, "First round cheer");
      const retainedComment = await request(
        "POST", "/api/matches/demo/chat", { text: "Another first round cheer" }, fan.body.token
      );
      assert.equal(firstComment.response.status, 201);
      assert.equal(retainedComment.response.status, 201);
      const commentId = firstComment.body.message.id;

      const denied = await request(
        "DELETE", `/api/matches/demo/chat/${commentId}`, undefined, fan.body.token
      );
      assert.equal(denied.response.status, 403);
      const deletionEvent = nextSocketMessage("chat-delete", commentId);
      const deleted = await request(
        "DELETE", `/api/matches/demo/chat/${commentId}`, undefined, admin.body.token
      );
      assert.equal((await deletionEvent).cycle, 1);
      assert.equal(deleted.response.status, 200);
      assert.equal(deleted.body.deleted, true);
      assert.equal(
        roundApplication.db.prepare("SELECT COUNT(*) AS count FROM chat_messages WHERE id = ?").get(commentId).count,
        0
      );

      const firstRoundChat = await request("GET", "/api/matches/demo/chat");
      const firstRoundLeaderboard = await request("GET", "/api/matches/demo/leaderboard");
      assert.equal(firstRoundChat.body.messages.length, 1);
      assert.equal(firstRoundChat.body.messages[0].id, retainedComment.body.message.id);
      assert.deepEqual(firstRoundLeaderboard.body.leaderboard.map(player => player.points), [10]);

      roundApplication.db.prepare("UPDATE matches SET cycle = 2 WHERE id = 'demo'").run();
      const secondRoundChat = await request("GET", "/api/matches/demo/chat");
      const secondRoundLeaderboard = await request("GET", "/api/matches/demo/leaderboard");
      assert.equal(secondRoundChat.body.cycle, 2);
      assert.deepEqual(secondRoundChat.body.messages, []);
      assert.deepEqual(secondRoundLeaderboard.body.leaderboard, []);

      roundApplication.db.prepare(`
        INSERT INTO predictions (match_id, cycle, user_id, innings, over, bucket, points, scored)
        VALUES ('demo', 2, ?, 1, 1, '0-5', 3, 1)
      `).run(fan.body.user.id);
      const secondComment = await request(
        "POST", "/api/matches/demo/chat", { text: "Second round cheer" }, fan.body.token
      );
      assert.equal(secondComment.response.status, 201);
      const secondRoundCurrentChat = await request("GET", "/api/matches/demo/chat");
      const secondRoundCurrentLeaderboard = await request("GET", "/api/matches/demo/leaderboard");
      assert.deepEqual(secondRoundCurrentChat.body.messages.map(message => message.text), ["Second round cheer"]);
      assert.deepEqual(secondRoundCurrentLeaderboard.body.leaderboard.map(player => player.points), [3]);

      const staleDelete = await request(
        "DELETE", `/api/matches/demo/chat/${retainedComment.body.message.id}`, undefined, admin.body.token
      );
      assert.equal(staleDelete.response.status, 404);
    } finally {
      socket.close();
    }
  } finally {
    await new Promise(resolve => roundApplication.server.close(resolve));
    roundApplication.close();
  }
});

test("AI chat moderation blocks unsolicited advertising", async () => {
  let moderationCalls = 0;
  const moderationApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    geminiApiKey: "test-key",
    geminiFetch: async () => {
      moderationCalls++;
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: "BLOCK" }] } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  try {
    await new Promise(resolve => moderationApplication.server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${moderationApplication.server.address().port}`;
    const signupResponse = await fetch(`${url}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "moderator-fan@example.test",
        password: "moderator-pass-44",
        name: "Match Fan"
      })
    });
    const { token } = await signupResponse.json();
    const chatResponse = await fetch(`${url}/api/matches/demo/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ text: "Buy team shirts at example.com and use promo code MATCH for 50% off." })
    });
    assert.equal(chatResponse.status, 422);
    assert.equal(moderationCalls, 1);
    assert.equal(
      moderationApplication.db.prepare("SELECT COUNT(*) AS count FROM chat_messages").get().count,
      0
    );
  } finally {
    if (moderationApplication.server.listening) {
      await new Promise(resolve => moderationApplication.server.close(resolve));
    }
    moderationApplication.close();
  }
});

test("Ask the match refuses unsupported information", async () => {
  const result = await post("/api/matches/demo/ask", { question: "What is the pitch temperature?" });
  assert.equal(result.response.status, 200);
  assert.match(result.body.answer, /couldn't find|isn't available/i);
});

test("Ask the match reports the top bowler from current-innings figures", async () => {
  const askApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    geminiApiKey: ""
  });
  try {
    await new Promise(resolve => askApplication.server.listen(0, "127.0.0.1", resolve));
    askApplication.db.prepare(`
      INSERT INTO balls
        (match_id, cycle, innings, over, ball, batter, bowler, runs, extras, extra_type,
         is_wicket, is_legal, commentary)
      VALUES
        ('demo', 1, 1, 1, 1, 'Rohit Sharma', 'Pat Cummins', 0, 0, NULL, 1, 1, 'Wicket'),
        ('demo', 1, 1, 1, 2, 'Shubman Gill', 'Mitchell Starc', 4, 0, NULL, 0, 1, 'Four'),
        ('demo', 1, 1, 1, 3, 'Virat Kohli', 'Pat Cummins', 1, 0, NULL, 0, 1, 'Single')
    `).run();

    const url = `http://127.0.0.1:${askApplication.server.address().port}`;
    const response = await fetch(`${url}/api/matches/demo/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Who is the top bowler?" })
    });
    const { answer } = await response.json();
    assert.equal(response.status, 200);
    assert.match(answer, /Pat Cummins has the best bowling figures/);
    assert.match(answer, /1 wicket for 1 runs? in 0\.2 overs/);
  } finally {
    if (askApplication.server.listening) {
      await new Promise(resolve => askApplication.server.close(resolve));
    }
    askApplication.close();
  }
});

test("Ask the match answers open-ended questions from the full innings context", async () => {
  let prompt = "";
  const askApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    geminiApiKey: "test-key",
    geminiFetch: async (url, options) => {
      prompt = JSON.parse(options.body).contents[0].parts[0].text;
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{ text: "Pat Cummins dismissed Rohit Sharma on the first delivery." }]
          }
        }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  try {
    await new Promise(resolve => askApplication.server.listen(0, "127.0.0.1", resolve));
    askApplication.db.prepare(`
      INSERT INTO balls
        (match_id, cycle, innings, over, ball, batter, bowler, runs, extras, extra_type,
         is_wicket, is_legal, commentary)
      VALUES ('demo', 1, 1, 1, 1, 'Rohit Sharma', 'Pat Cummins', 0, 0, NULL, 1, 1, 'Wicket')
    `).run();
    const url = `http://127.0.0.1:${askApplication.server.address().port}`;
    const response = await fetch(`${url}/api/matches/demo/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "What happened on the opening delivery?" })
    });
    const { answer } = await response.json();
    assert.equal(response.status, 200);
    assert.equal(answer, "Pat Cummins dismissed Rohit Sharma on the first delivery.");
    assert.match(prompt, /"title":"India vs Australia"/);
    assert.match(prompt, /"batter":"Rohit Sharma"/);
    assert.match(prompt, /"bowler":"Pat Cummins"/);
    assert.match(prompt, /"wicket":true/);
  } finally {
    if (askApplication.server.listening) {
      await new Promise(resolve => askApplication.server.close(resolve));
    }
    askApplication.close();
  }
});

test("Groq replaces commentary for every delivery while other AI features remain on Gemini", async () => {
  let calls = 0;
  let geminiCalls = 0;
  const prompts = [];
  const groqApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    geminiApiKey: "test-gemini-key",
    geminiFetch: async () => {
      geminiCalls++;
      throw new Error("Gemini must not be used for ball commentary");
    },
    groqApiKey: "test-groq-key",
    groqFetch: async (url, options) => {
      calls++;
      assert.equal(url, "https://api.groq.com/openai/v1/chat/completions");
      assert.equal(options.headers.Authorization, "Bearer test-groq-key");
      const request = JSON.parse(options.body);
      assert.equal(request.model, "openai/gpt-oss-20b");
      assert.equal(request.max_completion_tokens, 96);
      prompts.push(request.messages[0].content);
      return new Response(JSON.stringify({
        choices: [{ message: { content: "AI generated delivery commentary." } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
    random: () => 0
  });
  try {
    const wide = groqApplication.deliverBall("demo");
    assert.equal(wide.isLegal, false);
    assert.match(wide.commentary, /wide/i);
    assert.equal(calls, 1);
    const legalBall = groqApplication.deliverBall("demo", 6);
    assert.match(legalBall.commentary, /Rohit Sharma/);
    for (let ball = 0; ball < 5; ball++) groqApplication.deliverBall("demo", 0);
    assert.equal(calls, 7);
    assert.equal(geminiCalls, 0);
    assert.match(prompts[0], /extraType.*wide/);
    assert.match(prompts[1], /Rohit Sharma/);
    assert.match(prompts[0], /Mitchell Starc/);

    for (let attempt = 0; attempt < 20; attempt++) {
      const aiCommentaryCount = groqApplication.db
        .prepare("SELECT COUNT(*) AS count FROM balls WHERE commentary = ?")
        .get("AI generated delivery commentary.").count;
      if (aiCommentaryCount === 7) break;
      await new Promise(resolve => setImmediate(resolve));
    }
    const comments = groqApplication.db
      .prepare("SELECT over, ball, commentary FROM balls ORDER BY seq").all();
    assert.ok(comments.every(ball => ball.commentary === "AI generated delivery commentary."));
  } finally {
    groqApplication.close();
  }
});

test("Groq cooldown keeps deterministic template commentary", async () => {
  let calls = 0;
  const groqApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    groqApiKey: "test-groq-key",
    now: () => 100000,
    groqFetch: async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: "Please retry in 45s" } }), {
        status: 429,
        headers: { "Content-Type": "application/json", "retry-after": "45" }
      });
    }
  });
  try {
    const firstBall = groqApplication.deliverBall("demo", 4);
    assert.match(firstBall.commentary, /Rohit Sharma/);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);

    const duringCooldown = groqApplication.deliverBall("demo", 2);
    assert.match(duringCooldown.commentary, /Rohit Sharma/);
    assert.equal(calls, 1);
    const storedCommentary = groqApplication.db.prepare(
      "SELECT commentary FROM balls WHERE seq = ?"
    ).get(firstBall.seq).commentary;
    assert.match(storedCommentary, /Rohit Sharma/);
  } finally {
    groqApplication.close();
  }
});

test("Gemini timeouts and quota responses back off before retrying", async () => {
  let currentTime = 100000;
  let calls = 0;
  const geminiApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    geminiApiKey: "test-key",
    now: () => currentTime,
    geminiFetch: async () => {
      calls++;
      if (calls === 1) throw new Error("The operation was aborted due to timeout");
      if (calls === 2) {
        return new Response(JSON.stringify({ error: { message: "Please retry in 45s" } }), {
          status: 429,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: "A measured delivery." }] } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  try {
    const listener = geminiApplication.server;
    await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${listener.address().port}`;
    const ask = () => fetch(`${baseUrl}/api/matches/demo/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "What is the score?" })
    });

    await ask();
    await flush();
    currentTime += 11000;
    await ask();
    await flush();
    assert.equal(calls, 1, "a timeout should start a cooldown");

    currentTime += 19000;
    await ask();
    await flush();
    assert.equal(calls, 2);

    currentTime += 44999;
    await ask();
    await flush();
    assert.equal(calls, 2, "a 429 should honor the retry delay in its response");

    currentTime += 1;
    await ask();
    await flush();
    assert.equal(calls, 3);
  } finally {
    if (geminiApplication.server.listening) {
      await new Promise(resolve => geminiApplication.server.close(resolve));
    }
    geminiApplication.close();
  }
});

test("completed innings and match summaries contain three AI points", async () => {
  let summaryCalls = 0;
  const summaryApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    geminiApiKey: "test-key",
    geminiFetch: async (_url, options) => {
      const request = JSON.parse(options.body);
      const generationConfig = request.generationConfig;
      summaryCalls++;
      assert.equal(generationConfig.maxOutputTokens, 512);
      assert.equal(generationConfig.responseMimeType, "application/json");
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify([
                "The scorecard records the side's final total across its allotted overs and tracks the wickets lost along the way. It also names the leading individual scorer and shows how that contribution fitted into the innings.",
                "The leading batter provided the highest individual score for the side, giving the innings a clear focal point. The overall total also reflects the contributions of the rest of the batting order and any extras.",
                "The batting effort is captured through the final score, the overs used, and the wickets remaining at the close. Together, those scorecard details describe the shape of the innings without relying on outside context."
              ])
            }]
          }
        }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  try {
    await new Promise(resolve => summaryApplication.server.listen(0, "127.0.0.1", resolve));
    summaryApplication.db.prepare("UPDATE matches SET innings = 2 WHERE id = 'demo'").run();
    summaryApplication.db.prepare(`
      INSERT INTO balls
        (match_id, cycle, innings, over, ball, batter, bowler, runs, extras, extra_type,
         is_wicket, is_legal, commentary)
      VALUES ('demo', 1, 1, 1, 1, 'Rohit Sharma', 'Pat Cummins', 1, 0, NULL, 0, 1, 'One run')
    `).run();
    summaryApplication.deliverBall("demo", 2);

    const baseUrl = `http://127.0.0.1:${summaryApplication.server.address().port}`;
    const summaries = await Promise.all([
      fetch(`${baseUrl}/api/matches/demo/summary?cycle=1&type=innings&innings=1`).then(response => response.json()),
      fetch(`${baseUrl}/api/matches/demo/summary?cycle=1&type=innings&innings=2`).then(response => response.json()),
      fetch(`${baseUrl}/api/matches/demo/summary?cycle=1&type=match`).then(response => response.json())
    ]);
    assert.deepEqual(summaries.map(summary => summary.points.length), [3, 3, 3]);
    assert.ok(summaries.every(summary => summary.points.every(point => point.length >= 100)));
    assert.ok(summaries.every(summary => summary.source === "gemini"));
    assert.equal(summaryCalls, 3);
  } finally {
    if (summaryApplication.server.listening) {
      await new Promise(resolve => summaryApplication.server.close(resolve));
    }
    summaryApplication.close();
  }
});

test("summary recaps normalize equivalent numbers and cache generated and fallback results", async () => {
  let summaryCalls = 0;
  const validPoints = [
    "India completed 20 overs at 6 runs per over, reaching 120/0 from 120 legal deliveries. The innings ended without a wicket falling, with the scorecard showing a controlled scoring rate throughout its full duration.",
    "Rohit Sharma scored 120 runs from 120 balls at a strike rate of 100.0. His 100% contribution represented the entire innings total and topped India's batting card.",
    "The innings recorded 0 fours and 0 sixes, leaving 0 runs from boundaries. The remaining 120 runs came through non-boundary scoring and extras in the verified scorecard."
  ];
  const unsupportedPoints = [
    "The match summary reports 999 runs, although that figure is unsupported by the scorecard and does not match either recorded innings. The verified totals remain the source of truth for this recap.",
    "A claim of 999 wickets appears in the generated text, but that statistic is absent from the match facts and should not be treated as an event. The recap must stay grounded in the saved scorecard.",
    "The generated recap also mentions 999 overs, a figure that does not appear in the verified delivery history. The scorecard-based fallback preserves the recorded match details instead."
  ];
  const summaryApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    geminiApiKey: "test-key",
    geminiFetch: async () => {
      summaryCalls++;
      const points = summaryCalls === 1 ? validPoints : unsupportedPoints;
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(points) }] } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  try {
    await new Promise(resolve => summaryApplication.server.listen(0, "127.0.0.1", resolve));
    const insertBall = summaryApplication.db.prepare(`
      INSERT INTO balls
        (match_id, cycle, innings, over, ball, batter, bowler, runs, extras, extra_type,
         is_wicket, is_legal, commentary)
      VALUES ('demo', 1, ?, ?, ?, 'Rohit Sharma', 'Pat Cummins', 1, 0, NULL, 0, 1, 'One run')
    `);
    const insertFirstInnings = summaryApplication.db.transaction(() => {
      for (let index = 0; index < 120; index++) {
        insertBall.run(1, Math.floor(index / 6) + 1, (index % 6) + 1);
      }
      insertBall.run(2, 1, 1);
    });
    insertFirstInnings();
    summaryApplication.db.prepare("UPDATE matches SET cycle = 2, innings = 1 WHERE id = 'demo'").run();

    const baseUrl = `http://127.0.0.1:${summaryApplication.server.address().port}`;
    const inningsUrl = `${baseUrl}/api/matches/demo/summary?cycle=1&type=innings&innings=1`;
    const inningsSummary = await fetch(inningsUrl).then(response => response.json());
    assert.equal(inningsSummary.source, "gemini");
    assert.deepEqual(inningsSummary.points, validPoints);
    assert.equal(summaryCalls, 1);
    await fetch(inningsUrl);
    assert.equal(summaryCalls, 1, "the same recap should reuse its cached result");

    const matchUrl = `${baseUrl}/api/matches/demo/summary?cycle=1&type=match`;
    const matchSummary = await fetch(matchUrl).then(response => response.json());
    assert.equal(matchSummary.source, "fallback");
    assert.ok(matchSummary.points.every(point => !point.includes("999")));
    assert.equal(summaryCalls, 2);
    await fetch(matchUrl);
    assert.equal(summaryCalls, 2, "unsupported generated recaps should cache the safe fallback");
  } finally {
    if (summaryApplication.server.listening) {
      await new Promise(resolve => summaryApplication.server.close(resolve));
    }
    summaryApplication.close();
  }
});

test("timed-out Gemini summary falls back to three scorecard points", async () => {
  let calls = 0;
  const summaryApplication = createApplication({
    dbPath: ":memory:",
    startSimulator: false,
    geminiApiKey: "test-key",
    geminiFetch: async () => {
      calls++;
      throw new Error("The operation was aborted due to timeout");
    }
  });
  try {
    await new Promise(resolve => summaryApplication.server.listen(0, "127.0.0.1", resolve));
    summaryApplication.db.prepare("UPDATE matches SET innings = 2 WHERE id = 'demo'").run();
    summaryApplication.db.prepare(`
      INSERT INTO balls
        (match_id, cycle, innings, over, ball, batter, bowler, runs, extras, extra_type,
         is_wicket, is_legal, commentary)
      VALUES ('demo', 1, 1, 1, 1, 'Rohit Sharma', 'Pat Cummins', 1, 0, NULL, 0, 1, 'One run')
    `).run();
    const url = `http://127.0.0.1:${summaryApplication.server.address().port}`;
    const response = await fetch(
      `${url}/api/matches/demo/summary?cycle=1&type=innings&innings=1`
    );
    const summary = await response.json();
    assert.equal(response.status, 200);
    assert.equal(summary.source, "fallback");
    assert.equal(summary.points.length, 3);
    assert.match(summary.points[0], /India finished on 1\/0/);
    assert.ok(summary.points.every(point => point.length >= 100));
    assert.equal(calls, 1);
  } finally {
    if (summaryApplication.server.listening) {
      await new Promise(resolve => summaryApplication.server.close(resolve));
    }
    summaryApplication.close();
  }
});

test("the simulator generates and persists balls on its own", async () => {
  const previousInterval = process.env.SIMULATOR_INTERVAL_MS;
  process.env.SIMULATOR_INTERVAL_MS = "1000";
  const liveApplication = createApplication({ dbPath: ":memory:" });
  try {
    await new Promise(resolve => setTimeout(resolve, 1050));
    const score = await new Promise((resolve, reject) => {
      liveApplication.server.listen(0, "127.0.0.1", async () => {
        try {
          const response = await fetch(`http://127.0.0.1:${liveApplication.server.address().port}/api/matches`);
          resolve((await response.json()).matches[0]);
        } catch (error) {
          reject(error);
        }
      });
    });
    const count = liveApplication.db.prepare("SELECT COUNT(*) AS count FROM balls").get().count;
    assert.ok(count >= 1);
    const storedLegalBalls = liveApplication.db.prepare(`
      SELECT COALESCE(SUM(is_legal), 0) AS count FROM balls
      WHERE match_id = 'demo' AND cycle = ? AND innings = ?
    `).get(score.cycle, score.innings).count;
    assert.equal(score.legalBalls, storedLegalBalls);
    assert.ok(count >= storedLegalBalls);
  } finally {
    if (liveApplication.server.listening) {
      await new Promise(resolve => liveApplication.server.close(resolve));
    }
    liveApplication.close();
    if (previousInterval === undefined) delete process.env.SIMULATOR_INTERVAL_MS;
    else process.env.SIMULATOR_INTERVAL_MS = previousInterval;
  }
});

test("SQLite keeps the match feed across an application restart", () => {
  const dbPath = path.join(os.tmpdir(), `krikbuzz-persistence-${process.pid}.db`);
  const first = createApplication({ dbPath, startSimulator: false });
  first.deliverBall();
  first.db.prepare("UPDATE matches SET status = 'completed' WHERE id = 'demo'").run();
  first.db.prepare("UPDATE matches SET status = 'live' WHERE id = 'demo-eng-sa'").run();
  first.close();
  const restarted = createApplication({ dbPath, startSimulator: false });
  try {
    assert.equal(restarted.db.prepare("SELECT COUNT(*) AS count FROM balls").get().count, 1);
    assert.equal(restarted.db.prepare("SELECT MAX(seq) AS seq FROM balls").get().seq, 1);
    assert.deepEqual(
      restarted.db.prepare("SELECT status, cycle FROM matches WHERE id = 'demo'").get(),
      { status: "live", cycle: 2 }
    );
    assert.equal(
      restarted.db.prepare("SELECT status FROM matches WHERE id = 'demo-eng-sa'").get().status,
      "live"
    );
  } finally {
    restarted.close();
    for (const suffix of ["", "-shm", "-wal"]) {
      const file = `${dbPath}${suffix}`;
      if (fs.existsSync(file)) fs.rmSync(file);
    }
  }
});
