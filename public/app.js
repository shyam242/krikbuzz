(() => {
  const $ = selector => document.querySelector(selector);
  const testLogin = { email: "test@gmail.com", password: "test123456" };
  const api = async (path, options = {}) => {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    const response = await fetch(path, { ...options, headers });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && state.token) clearSession();
      const error = new Error(body.error || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return body;
  };
  const requestedMatchId = new URLSearchParams(window.location.search).get("matchId");
  const state = {
    token: localStorage.getItem("krikbuzz-token") || "",
    user: null,
    socket: null,
    reconnectTimer: null,
    reconnectDelay: 800,
    reconnectAttempt: 0,
    lastSeq: Number(localStorage.getItem("krikbuzz-seq") || 0),
    balls: [],
    feedExpanded: false,
    matches: [],
    match: null,
    matchId: requestedMatchId && /^[a-z0-9-]{1,80}$/i.test(requestedMatchId) ? requestedMatchId : "demo",
    score: { runs: 0, wickets: 0, legalBalls: 0, runRate: 0, innings: 1, cycle: 1 },
    chat: [],
    summaryKeys: new Set(),
    authMode: "login",
    noticeTimer: null,
    simulation: { running: false, intervalMs: 2500 },
    simulationBusy: false,
    adminVerified: false,
    scorecardInnings: 1,
    scoreImpactTimer: null,
    lastAnimatedSeq: 0,
    vapidPublicKey: null,
    serviceWorkerRegistration: null,
    wicketAlertsChanging: false,
    wicketAlertMatchId: null,
    profileStats: null,
    scoringTrendFilter: "all",
    streamUpdateAgeMs: null,
    disconnectTestUntil: 0,
    disconnectTestTimer: null
  };
  let wicketAlertMatchSync = Promise.resolve();

  function showNotice(message, success = false) {
    const notice = $("#notice");
    notice.textContent = message;
    notice.classList.toggle("success", success);
    notice.hidden = false;
    clearTimeout(state.noticeTimer);
    state.noticeTimer = setTimeout(() => { notice.hidden = true; }, 5000);
  }

  function readOfflineMatches() {
    try {
      const matches = JSON.parse(localStorage.getItem("krikbuzz-matches") || "null");
      return Array.isArray(matches) ? matches : null;
    } catch (error) {
      console.warn("Saved match list could not be read:", error.message);
      return null;
    }
  }

  function readOfflineScorecard(matchId) {
    try {
      const scorecard = JSON.parse(localStorage.getItem(`krikbuzz-scorecard:${matchId}`) || "null");
      return scorecard?.match?.id === matchId && Array.isArray(scorecard.balls) ? scorecard : null;
    } catch (error) {
      console.warn("Saved scorecard could not be read:", error.message);
      return null;
    }
  }

  function saveOfflineScorecard() {
    if (!state.match) return;
    const snapshot = {
      match: state.match,
      balls: state.balls.filter(ball => ball.cycle === state.score.cycle),
      lastSeq: state.lastSeq
    };
    try {
      localStorage.setItem(`krikbuzz-scorecard:${state.matchId}`, JSON.stringify(snapshot));
    } catch (error) {
      console.warn("Latest scorecard could not be saved for offline use:", error.message);
    }
    const worker = state.serviceWorkerRegistration?.active || navigator.serviceWorker?.controller;
    worker?.postMessage({
      type: "cache-scorecard",
      matchId: state.matchId,
      scorecard: snapshot
    });
  }

  function setConnection(status, label) {
    const badge = $("#connection");
    badge.className = `connection ${status}`;
    badge.querySelector("span").textContent = label;
    renderStreamDiagnostics();
  }

  function setWicketAlertButton(label, disabled, pressed = false, title = "") {
    const button = $("#notification-button");
    $("#notification-button-label").textContent = label;
    button.disabled = disabled;
    button.setAttribute("aria-label", pressed ? "Disable wicket alerts" : "Enable wicket alerts");
    button.setAttribute("aria-pressed", String(pressed));
    button.title = title || label;
  }

  async function refreshWicketAlertButton() {
    if (!("Notification" in window) || !("PushManager" in window) || !("serviceWorker" in navigator)) {
      setWicketAlertButton("Not supported", true, false, "This browser does not support push notifications.");
      return;
    }
    try {
      const config = await api("/api/push/vapid-public-key");
      if (!config.enabled || !config.publicKey) {
        setWicketAlertButton(
          "Alerts unavailable",
          true,
          false,
          "Configure VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY on the server to enable push alerts."
        );
        return;
      }
      state.vapidPublicKey = config.publicKey;
      const registration = state.serviceWorkerRegistration || await navigator.serviceWorker.ready;
      state.serviceWorkerRegistration = registration;
      const subscription = await registration.pushManager.getSubscription();
      const enabled = Notification.permission === "granted" && Boolean(subscription) &&
        localStorage.getItem("krikbuzz-push-enabled") === "true";
      if (Notification.permission === "denied") {
        setWicketAlertButton("Alerts blocked", true, false, "Allow notifications in your browser settings.");
        return;
      }
      setWicketAlertButton(enabled ? "Alerts on" : "Wicket alerts", false, enabled);
    } catch (error) {
      setWicketAlertButton("Alerts unavailable", true, false, error.message);
      console.warn("Wicket alerts could not be initialized:", error.message);
    }
  }

  function base64UrlToBytes(value) {
    const padded = value + "=".repeat((4 - value.length % 4) % 4);
    const decoded = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(decoded, character => character.charCodeAt(0));
  }

  async function toggleWicketAlerts() {
    const button = $("#notification-button");
    button.disabled = true;
    state.wicketAlertsChanging = true;
    try {
      const registration = state.serviceWorkerRegistration || await navigator.serviceWorker.ready;
      state.serviceWorkerRegistration = registration;
      const existing = await registration.pushManager.getSubscription();
      const currentlyEnabled = Notification.permission === "granted" && existing &&
        localStorage.getItem("krikbuzz-push-enabled") === "true";
      if (currentlyEnabled) {
        await wicketAlertMatchSync.catch(() => {});
        await api("/api/push/subscribe", {
          method: "DELETE",
          body: JSON.stringify({ endpoint: existing.endpoint })
        });
        await existing.unsubscribe();
        localStorage.removeItem("krikbuzz-push-enabled");
        showNotice("Wicket alerts are off.", true);
      } else {
        let permission = Notification.permission;
        if (permission === "default") permission = await Notification.requestPermission();
        if (permission !== "granted") {
          showNotice(permission === "denied"
            ? "Notifications are blocked. Allow them in your browser settings to get wicket alerts."
            : "Notification permission was not granted.");
          return;
        }
        if (!state.vapidPublicKey) {
          const config = await api("/api/push/vapid-public-key");
          if (!config.enabled || !config.publicKey) throw new Error("Push notifications are not configured on this server");
          state.vapidPublicKey = config.publicKey;
        }
        const subscription = existing || await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToBytes(state.vapidPublicKey)
        });
        const subscribedMatchId = state.matchId;
        await api("/api/push/subscribe", {
          method: "POST",
          body: JSON.stringify({ subscription: subscription.toJSON(), matchId: subscribedMatchId })
        });
        localStorage.setItem("krikbuzz-push-enabled", "true");
        state.wicketAlertMatchId = subscribedMatchId;
        showNotice("Wicket alerts are on for this match.", true);
      }
    } catch (error) {
      showApiError(error);
    } finally {
      state.wicketAlertsChanging = false;
      if (localStorage.getItem("krikbuzz-push-enabled") !== "true") {
        state.wicketAlertMatchId = null;
      } else {
        syncWicketAlertMatch(state.matchId)?.catch(showApiError);
      }
      await refreshWicketAlertButton();
    }
  }

  function syncWicketAlertMatch(matchId) {
    if (!("Notification" in window) || !navigator.onLine || state.wicketAlertsChanging ||
        localStorage.getItem("krikbuzz-push-enabled") !== "true" ||
        Notification.permission !== "granted" || state.wicketAlertMatchId === matchId) return;

    wicketAlertMatchSync = wicketAlertMatchSync.catch(() => {}).then(async () => {
      if (!("Notification" in window) || !navigator.onLine || state.wicketAlertsChanging ||
          localStorage.getItem("krikbuzz-push-enabled") !== "true" ||
          Notification.permission !== "granted" || matchId !== state.matchId ||
          state.wicketAlertMatchId === matchId) return;
      const registration = state.serviceWorkerRegistration || await navigator.serviceWorker.ready;
      state.serviceWorkerRegistration = registration;
      const subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        localStorage.removeItem("krikbuzz-push-enabled");
        state.wicketAlertMatchId = null;
        await refreshWicketAlertButton();
        return;
      }
      if (matchId !== state.matchId || state.wicketAlertsChanging) return;
      await api("/api/push/subscribe", {
        method: "POST",
        body: JSON.stringify({ subscription: subscription.toJSON(), matchId })
      });
      state.wicketAlertMatchId = matchId;
    });
    return wicketAlertMatchSync;
  }

  function setSession(user, token) {
    state.user = user;
    state.token = token;
    state.profileStats = null;
    state.adminVerified = false;
    localStorage.setItem("krikbuzz-token", token);
    localStorage.setItem("krikbuzz-user", JSON.stringify(user));
    $("#auth-button").hidden = true;
    $("#signout-button").hidden = false;
    $("#user-name").hidden = false;
    $("#user-name").textContent = user.name;
    renderProfile();
    $("#chat-input").placeholder = "Say something nice…";
    $("#chat-input").disabled = false;
    renderChat();
    updatePredictionAccess();
    renderAdminPanel();
    refreshSimulationStatus();
  }

  function clearSession() {
    state.user = null;
    state.token = "";
    state.profileStats = null;
    localStorage.removeItem("krikbuzz-token");
    localStorage.removeItem("krikbuzz-user");
    $("#auth-button").hidden = false;
    $("#signout-button").hidden = true;
    $("#user-name").hidden = true;
    renderProfile();
    $("#chat-input").placeholder = "Sign in to join the stand…";
    $("#chat-input").disabled = true;
    delete $("#predict-button").dataset.lockedKey;
    state.simulationBusy = false;
    state.adminVerified = false;
    renderChat();
    renderAdminPanel();
    updatePredictionAccess();
  }

  function renderProfile() {
    $("#profile-name").textContent = state.user?.name || "Guest";
    $("#profile-email").textContent = state.user?.email || "Sign in to track your predictions";
    $("#profile-scope").textContent = state.match
      ? `${state.match.title} · Cycle ${state.score.cycle}`
      : "Selected match · current cycle";
    const stats = state.profileStats;
    $("#profile-points").textContent = state.user && stats ? String(stats.points) : "—";
    $("#profile-exact").textContent = state.user && stats ? String(stats.exact) : "—";
    $("#profile-rank").textContent = state.user && stats?.rank ? `#${stats.rank}` : "—";
    $("#profile-message").textContent = !state.user
      ? "Sign in to see your match stats."
      : stats
        ? "Points and exact calls are counted across both innings of this match cycle."
        : "Loading your match stats…";
  }

  function updatePredictionAccess() {
    const signedIn = Boolean(state.user);
    const active = state.match?.status === "live";
    $("#predict-button").disabled = !signedIn || !active || $("#predict-button").dataset.locked === "true";
    $("#prediction-options").disabled = !signedIn || !active || $("#predict-button").dataset.locked === "true";
    if (!active) $("#prediction-message").textContent = "Predictions are available for the live match.";
    else if (!signedIn) $("#prediction-message").textContent = "Sign in to lock your prediction before the over starts.";
  }

  function renderAdminPanel() {
    const panel = $("#admin-simulator");
    const isAdmin = state.adminVerified && state.user?.role === "admin";
    panel.hidden = !isAdmin;
    if (!isAdmin) return;

    $("#admin-match-id").textContent = state.matchId;
    $("#admin-match-title").textContent = state.match?.title || "Loading match…";
    const status = $("#admin-simulation-status");
    status.dataset.state = state.simulation.running ? "running" : "paused";
    status.querySelector("span").textContent = state.simulation.running ? "Running" : "Paused";

    const live = state.match?.status === "live";
    $("#admin-simulation-start").disabled = state.simulationBusy || state.simulation.running;
    $("#admin-simulation-pause").disabled = state.simulationBusy || !state.simulation.running;
    $("#admin-simulation-next").disabled = state.simulationBusy || !live;
    $("#admin-simulation-restart").disabled = state.simulationBusy || !live;
    panel.querySelectorAll("[data-delivery-runs]").forEach(button => {
      button.disabled = state.simulationBusy || !live;
    });
    const interval = $("#admin-simulation-interval");
    const intervalValue = String(state.simulation.intervalMs);
    if (![...interval.options].some(option => option.value === intervalValue)) {
      const option = document.createElement("option");
      option.value = intervalValue;
      option.textContent = `${(state.simulation.intervalMs / 1000).toFixed(1)} seconds per delivery`;
      interval.append(option);
    }
    interval.value = intervalValue;
    interval.disabled = state.simulationBusy;
  }

  async function refreshSimulationStatus() {
    if (state.user?.role !== "admin") return;
    try {
      const simulation = await api(`/api/matches/${encodeURIComponent(state.matchId)}/simulation`);
      state.adminVerified = true;
      state.simulation = { running: simulation.running, intervalMs: simulation.intervalMs };
      renderAdminPanel();
    } catch (error) {
      if (error.message === "Admin role required") {
        state.adminVerified = false;
        $("#admin-simulator").hidden = true;
        return;
      }
      $("#admin-simulation-feedback").textContent = `Could not load simulator controls: ${error.message}`;
    }
  }

  async function controlSimulation(action, intervalMs) {
    if (!state.adminVerified || state.user?.role !== "admin") return;
    state.simulationBusy = true;
    renderAdminPanel();
    const payload = { action };
    if (intervalMs !== undefined) payload.intervalMs = intervalMs;
    try {
      const simulation = await api(`/api/matches/${encodeURIComponent(state.matchId)}/simulation`, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      state.simulation = { running: simulation.running, intervalMs: simulation.intervalMs };
      $("#admin-simulation-feedback").textContent =
        action === "start" ? "Simulation started."
          : action === "pause" ? "Simulation paused."
            : `Delivery interval set to ${(simulation.intervalMs / 1000).toFixed(1)} seconds.`;
    } catch (error) {
      $("#admin-simulation-feedback").textContent = `Simulator control failed: ${error.message}`;
    } finally {
      state.simulationBusy = false;
      renderAdminPanel();
    }
  }

  async function generateAdminDelivery(runs) {
    if (!state.adminVerified || state.user?.role !== "admin") return;
    state.simulationBusy = true;
    renderAdminPanel();
    const payload = runs === undefined ? {} : { runs };
    try {
      const { ball } = await api(`/api/matches/${encodeURIComponent(state.matchId)}/simulate`, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      applyBall(ball);
      $("#admin-simulation-feedback").textContent = runs === undefined
        ? "Next delivery generated."
        : `Delivery generated: ${runs === "W" ? "wicket" : `${runs} run${runs === 1 ? "" : "s"}`}.`;
    } catch (error) {
      $("#admin-simulation-feedback").textContent = `Delivery failed: ${error.message}`;
    } finally {
      state.simulationBusy = false;
      renderAdminPanel();
    }
  }

  async function restartAdminMatch() {
    if (!state.adminVerified || state.user?.role !== "admin") return;
    state.simulationBusy = true;
    renderAdminPanel();
    try {
      const result = await api(`/api/matches/${encodeURIComponent(state.matchId)}/restart`, {
        method: "POST",
        body: JSON.stringify({})
      });
      await loadMatch(state.matchId);
      $("#admin-simulation-feedback").textContent = `Match restarted · cycle ${result.cycle}.`;
    } catch (error) {
      $("#admin-simulation-feedback").textContent = `Restart failed: ${error.message}`;
    } finally {
      state.simulationBusy = false;
      renderAdminPanel();
    }
  }

  function updateTeam(prefix, team) {
    $(`#${prefix}-code`).textContent = team.code;
    $(`#${prefix}-name`).textContent = team.name;
    const initial = $(`#${prefix}-initial`);
    initial.setAttribute("aria-label", `${team.name} team`);
    initial.className = `team-initial team-initial-${prefix}`;
    initial.textContent = team.name.trim().charAt(0).toUpperCase();
  }

  function updateStickyScoreboard() {
    if (!$("#sticky-scoreboard")) return;
    const batting = state.score.innings === 2 ? state.match.awayCode : state.match.homeCode;
    $("#sticky-live-label").textContent = state.match.status === "live" ? "LIVE" : state.match.status.toUpperCase();
    $("#sticky-batting-code").textContent = batting;
    $("#sticky-score").textContent = `${state.score.runs}/${state.score.wickets}`;
    $("#sticky-overs").textContent = `${Math.floor(state.score.legalBalls / 6)}.${state.score.legalBalls % 6} ov`;
    $("#sticky-run-rate").textContent = `CRR ${Number(state.score.runRate || 0).toFixed(2)}`;
    const chase = $("#sticky-chase");
    chase.hidden = state.match.status !== "live" || state.score.innings !== 2;
    chase.textContent = chase.hidden ? "" : `Need ${state.score.runsRequired} · ${state.score.ballsRemaining} balls`;
  }

  function setupStickyScoreboard() {
    const scoreboard = $("#sticky-scoreboard");
    const source = $("#live-match .score-card");
    if (!scoreboard || !source) return;
    const syncVisibility = () => {
      const visible = source.getBoundingClientRect().bottom < 0;
      scoreboard.hidden = !visible;
      scoreboard.setAttribute("aria-hidden", String(!visible));
    };
    window.addEventListener("scroll", syncVisibility, { passive: true });
    window.addEventListener("resize", syncVisibility);
    syncVisibility();
  }

  function animateScoreEvent(ball) {
    const event = ball.isWicket ? "wicket" : ball.runs >= 4 ? "boundary" : null;
    if (!event) return;
    const card = $("#live-match .score-card");
    card.classList.remove("score-impact-wicket", "score-impact-boundary");
    clearTimeout(state.scoreImpactTimer);
    void card.offsetWidth;
    card.classList.add(`score-impact-${event}`);
    state.scoreImpactTimer = setTimeout(() => {
      card.classList.remove(`score-impact-${event}`);
    }, 850);
  }

  function updateScore() {
    if (!state.match) return;
    const home = { name: state.match.homeTeam, code: state.match.homeCode };
    const away = { name: state.match.awayTeam, code: state.match.awayCode };
    const batting = state.score.innings === 2 ? away : home;
    const opponent = state.score.innings === 2 ? home : away;
    updateTeam("batting", batting);
    updateTeam("opponent", opponent);
    const matchStatus = state.match.status === "live" ? "LIVE" : state.match.status.toUpperCase();
    $("#batting-label").textContent = matchStatus;
    $("#batting-context").textContent = `Batting · ${state.score.innings === 2 ? "chasing" : "first innings"}`;
    $("#match-title").textContent = state.match.title;
    $("#match-meta").textContent = `${state.match.venue || "Demo match"} · ${state.match.format}`;
    $("#match-badge-label").textContent = `Match ${String(state.match.demoOrder).padStart(2, "0")} · ${
      state.match.status === "live" ? `Innings ${state.score.innings}` : matchStatus
    }`;
    $("#score").innerHTML = `${state.score.runs}<span>/</span>${state.score.wickets}`;
    $("#overs").textContent = `${Math.floor(state.score.legalBalls / 6)}.${state.score.legalBalls % 6} overs`;
    $("#run-rate").textContent = Number(state.score.runRate || 0).toFixed(2);
    $("#wickets-stat").textContent = `${state.score.wickets} / 10`;
    $("#legal-balls").textContent = String(state.score.legalBalls);
    $("#cycle-label").textContent = `${state.match.title} · ${state.match.format}`;
    $("#score-note-text").textContent = state.match.result || (
      state.match.status === "live" ? "Every ball, as it happens" : `Match ${state.match.status}`
    );
    $("#chase-stat").hidden = state.match.status !== "live" || state.score.innings !== 2;
    $("#runs-required").textContent = state.score.runsRequired === null || state.score.runsRequired === undefined
      ? "—"
      : `Need ${state.score.runsRequired} off ${state.score.ballsRemaining} balls`;
    updateStickyScoreboard();
    if ($("#experience-score")) {
      $("#experience-score-status").textContent = state.match.status === "live" ? "LIVE SCORE" : state.match.status.toUpperCase();
      $("#experience-format").textContent = state.match.format;
      $("#experience-batting").textContent = batting.name;
      $("#experience-score").textContent = `${state.score.runs}/${state.score.wickets}`;
      $("#experience-preview-overs").textContent = `${Math.floor(state.score.legalBalls / 6)}.${state.score.legalBalls % 6} overs`;
      $("#experience-preview-rate").textContent = `CRR ${Number(state.score.runRate || 0).toFixed(2)}`;
    }
    renderBatters();
    renderOver();
    updatePredictionOver();
    updateSelectedMatchScore();
    if ($("#scorecard-dialog").open) renderScorecard();
    try {
      localStorage.setItem("krikbuzz-score", JSON.stringify(state.score));
    } catch {}
  }

  function renderBatters() {
    const totals = new Map();
    for (const ball of state.balls) {
      if (ball.cycle !== state.score.cycle || ball.innings !== state.score.innings) continue;
      const current = totals.get(ball.batter) || { runs: 0, balls: 0 };
      current.runs += ball.runs;
      if (ball.extraType !== "wide") current.balls++;
      totals.set(ball.batter, current);
    }
    const activeBatters = [state.match?.striker, state.match?.nonStriker];
    const strip = $(".player-strip");
    strip.hidden = state.match?.status !== "live" || activeBatters.every(name => !name);
    activeBatters.forEach((name, index) => {
      const position = index === 0 ? "one" : "two";
      const card = $(`#batter-${position}-name`).closest(".player-card");
      card.hidden = !name;
      if (!name) return;
      const score = totals.get(name) || { runs: 0, balls: 0 };
      $(`#batter-${position}-name`).textContent = name;
      $(`#batter-${position}-avatar`).textContent = initials(name);
      $(`#batter-${position}-runs`).innerHTML = `${score.runs} <small>(${score.balls})</small>`;
    });
    $("#striker-mark").hidden = !activeBatters[0];
    $("#batter-one-avatar").className = "player-avatar avatar-blue";
    $("#batter-two-avatar").className = "player-avatar avatar-orange";
    const inningsOne = state.balls.filter(ball => ball.cycle === state.score.cycle && ball.innings === 1);
    if (state.score.innings === 1 || inningsOne.length === 0) {
      $("#opponent-score").textContent = "Yet to bat";
      $("#opponent-overs").textContent = "1st innings";
      $("#opponent-score").className = "yet-to-bat";
    } else {
      const runs = inningsOne.reduce((total, ball) => total + ball.totalRuns, 0);
      const wickets = inningsOne.reduce((total, ball) => total + Number(ball.isWicket), 0);
      const legalBalls = inningsOne.reduce((total, ball) => total + Number(ball.isLegal), 0);
      $("#opponent-score").textContent = `${runs}/${wickets}`;
      $("#opponent-overs").textContent = `${Math.floor(legalBalls / 6)}.${legalBalls % 6} overs`;
      $("#opponent-score").className = "";
    }
  }

  function renderScorecard() {
    if (!state.match) return;
    const cycleBalls = state.balls.filter(ball => ball.cycle === state.score.cycle);
    const hasSecondInnings = state.match.innings === 2 || cycleBalls.some(ball => ball.innings === 2);
    const secondTab = $("#scorecard-tab-2");
    secondTab.disabled = !hasSecondInnings;
    if (!hasSecondInnings && state.scorecardInnings === 2) state.scorecardInnings = 1;

    document.querySelectorAll("[data-scorecard-innings]").forEach(tab => {
      const selected = Number(tab.dataset.scorecardInnings) === state.scorecardInnings;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    const selectedTab = document.querySelector(`[data-scorecard-innings="${state.scorecardInnings}"]`);
    $("#scorecard-pane").setAttribute("aria-labelledby", selectedTab.id);

    const innings = state.scorecardInnings;
    const balls = cycleBalls.filter(ball => ball.innings === innings);
    const totalRuns = balls.reduce((total, ball) => total + ball.totalRuns, 0);
    const wickets = balls.reduce((total, ball) => total + Number(ball.isWicket), 0);
    const legalBalls = balls.reduce((total, ball) => total + Number(ball.isLegal), 0);
    const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
    const runRate = legalBalls ? (totalRuns / (legalBalls / 6)).toFixed(2) : "0.00";
    const battingTeam = innings === 1 ? state.match.homeTeam : state.match.awayTeam;

    $("#scorecard-title").textContent = `${battingTeam} innings`;
    $("#scorecard-match-title").textContent = `${state.match.title} · ${innings === 1 ? "1st" : "2nd"} innings`;
    $("#scorecard-total").textContent = `${totalRuns}/${wickets}`;
    $("#scorecard-overs").textContent = overs;
    $("#scorecard-rate").textContent = runRate;

    const content = $("#scorecard-content");
    content.replaceChildren();
    if (!balls.length) {
      const empty = document.createElement("p");
      empty.className = "scorecard-empty";
      empty.textContent = "No deliveries recorded in this innings yet.";
      content.append(empty);
      return;
    }

    const batters = new Map();
    const bowlers = new Map();
    const oversByBowler = new Map();
    const falls = [];
    let wideRuns = 0;
    let noBallRuns = 0;
    let cumulativeRuns = 0;
    let cumulativeWickets = 0;

    for (const ball of balls) {
      const batter = batters.get(ball.batter) || {
        name: ball.batter, runs: 0, balls: 0, fours: 0, sixes: 0, dismissed: false
      };
      batter.runs += ball.runs;
      if (ball.extraType !== "wide") batter.balls++;
      if (ball.runs === 4) batter.fours++;
      if (ball.runs === 6) batter.sixes++;
      if (ball.isWicket) {
        batter.dismissed = true;
        cumulativeWickets++;
        cumulativeRuns += ball.totalRuns;
        falls.push(`${cumulativeWickets}-${cumulativeRuns} · ${ball.batter} (${ball.overLabel})`);
      } else {
        cumulativeRuns += ball.totalRuns;
      }
      batters.set(ball.batter, batter);

      const bowler = bowlers.get(ball.bowler) || {
        name: ball.bowler, legalBalls: 0, runs: 0, wickets: 0, maidens: 0
      };
      bowler.legalBalls += Number(ball.isLegal);
      bowler.runs += ball.totalRuns;
      bowler.wickets += Number(ball.isWicket);
      bowlers.set(ball.bowler, bowler);

      const overKey = `${ball.bowler}:${ball.over}`;
      const over = oversByBowler.get(overKey) || { bowler: ball.bowler, legalBalls: 0, runs: 0 };
      over.legalBalls += Number(ball.isLegal);
      over.runs += ball.totalRuns;
      oversByBowler.set(overKey, over);

      if (ball.extraType === "wide") wideRuns += ball.extras;
      if (ball.extraType === "no-ball") noBallRuns += ball.extras;
    }
    for (const over of oversByBowler.values()) {
      if (over.legalBalls === 6 && over.runs === 0) bowlers.get(over.bowler).maidens++;
    }

    const section = (title, detail) => {
      const wrapper = document.createElement("section");
      wrapper.className = "scorecard-section";
      const heading = document.createElement("div");
      heading.className = "scorecard-section-heading";
      const label = document.createElement("h3");
      label.textContent = title;
      const note = document.createElement("span");
      note.textContent = detail;
      heading.append(label, note);
      wrapper.append(heading);
      return wrapper;
    };
    const makeTable = (headers, className) => {
      const wrapper = document.createElement("div");
      wrapper.className = "scorecard-table-wrap";
      const table = document.createElement("table");
      table.className = className;
      const head = document.createElement("thead");
      const headerRow = document.createElement("tr");
      headers.forEach((text, index) => {
        const cell = document.createElement("th");
        cell.scope = "col";
        cell.textContent = text;
        if (index > 0) cell.className = "scorecard-number";
        headerRow.append(cell);
      });
      head.append(headerRow);
      table.append(head, document.createElement("tbody"));
      wrapper.append(table);
      return { table, body: table.tBodies[0], wrapper };
    };
    const appendCell = (row, value, className) => {
      const cell = document.createElement("td");
      if (className) cell.className = className;
      cell.textContent = String(value);
      row.append(cell);
      return cell;
    };

    const battingSection = section("Batting", "R · B · 4s · 6s · strike rate");
    const batting = makeTable(["Batter", "R", "B", "4s", "6s", "SR"], "scorecard-table");
    for (const player of batters.values()) {
      const row = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      const playerName = document.createElement("strong");
      playerName.textContent = player.name;
      const dismissal = document.createElement("small");
      dismissal.textContent = player.dismissed ? "out" : "not out";
      name.append(playerName, dismissal);
      row.append(name);
      appendCell(row, player.runs, "scorecard-number scorecard-emphasis");
      appendCell(row, player.balls, "scorecard-number");
      appendCell(row, player.fours, "scorecard-number");
      appendCell(row, player.sixes, "scorecard-number");
      appendCell(row, player.balls ? (player.runs * 100 / player.balls).toFixed(1) : "0.0", "scorecard-number");
      batting.body.append(row);
    }
    const extrasRow = document.createElement("tr");
    const extrasLabel = document.createElement("th");
    extrasLabel.scope = "row";
    extrasLabel.textContent = "Extras";
    extrasRow.append(extrasLabel);
    const extrasCell = appendCell(
      extrasRow,
      `${balls.reduce((total, ball) => total + ball.extras, 0)} (wd ${wideRuns}, nb ${noBallRuns})`
    );
    extrasCell.colSpan = 5;
    batting.body.append(extrasRow);
    const totalRow = document.createElement("tr");
    totalRow.className = "scorecard-total-row";
    const totalLabel = document.createElement("th");
    totalLabel.scope = "row";
    totalLabel.textContent = "Total";
    totalRow.append(totalLabel);
    const totalCell = appendCell(totalRow, `${totalRuns}/${wickets}`, "scorecard-number");
    totalCell.colSpan = 5;
    batting.body.append(totalRow);
    battingSection.append(batting.wrapper);
    content.append(battingSection);

    const bowlingSection = section("Bowling", "O · M · R · W · economy");
    const bowling = makeTable(["Bowler", "O", "M", "R", "W", "Econ"], "scorecard-table");
    for (const bowler of bowlers.values()) {
      const row = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      name.textContent = bowler.name;
      row.append(name);
      appendCell(row, `${Math.floor(bowler.legalBalls / 6)}.${bowler.legalBalls % 6}`, "scorecard-number");
      appendCell(row, bowler.maidens, "scorecard-number");
      appendCell(row, bowler.runs, "scorecard-number");
      appendCell(row, bowler.wickets, "scorecard-number scorecard-emphasis");
      appendCell(
        row,
        bowler.legalBalls ? (bowler.runs / (bowler.legalBalls / 6)).toFixed(2) : "—",
        "scorecard-number"
      );
      bowling.body.append(row);
    }
    bowlingSection.append(bowling.wrapper);
    content.append(bowlingSection);

    const extrasSummary = document.createElement("p");
    extrasSummary.className = "scorecard-extras";
    extrasSummary.textContent = `Extras: ${balls.reduce((total, ball) => total + ball.extras, 0)} · Wides ${wideRuns} · No-balls ${noBallRuns}`;
    content.append(extrasSummary);

    if (falls.length) {
      const fallSection = section("Fall of wickets", `${falls.length} wicket${falls.length === 1 ? "" : "s"}`);
      const fallList = document.createElement("ol");
      fallList.className = "scorecard-falls";
      for (const fall of falls) {
        const item = document.createElement("li");
        item.textContent = fall;
        fallList.append(item);
      }
      fallSection.append(fallList);
      content.append(fallSection);
    }
  }

  const analyticsColors = ["#55d8bb", "#f0bf7a"];
  const svgNamespace = "http://www.w3.org/2000/svg";

  function analyticsSvgElement(name, attributes = {}) {
    const element = document.createElementNS(svgNamespace, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    return element;
  }

  function analyticsSvgText(svg, value, x, y, anchor = "middle") {
    const label = analyticsSvgElement("text", { x, y, "text-anchor": anchor });
    label.textContent = String(value);
    svg.append(label);
    return label;
  }

  function analyticsCard(title, detail) {
    const card = document.createElement("section");
    card.className = "analytics-card";
    const heading = document.createElement("div");
    heading.className = "analytics-card-heading";
    const titleElement = document.createElement("h3");
    titleElement.textContent = title;
    const detailElement = document.createElement("span");
    detailElement.textContent = detail;
    heading.append(titleElement, detailElement);
    card.append(heading);
    return card;
  }

  function analyticsInnings(balls) {
    const deliveries = balls.slice().sort((left, right) => left.seq - right.seq);
    const overs = new Map();
    const stands = [];
    const worm = [{ x: 0, y: 0 }];
    const runRate = [{ x: 0, y: 0 }];
    let runs = 0;
    let legalBalls = 0;
    let wickets = 0;
    let fours = 0;
    let sixes = 0;
    let extras = 0;
    let otherBatterRuns = 0;
    let standRuns = 0;
    let standBalls = 0;

    for (const ball of deliveries) {
      const batterRuns = Number(ball.runs) || 0;
      const extraRuns = Number(ball.extras) || 0;
      const totalRuns = Number(ball.totalRuns) || batterRuns + extraRuns;
      const overNumber = Number(ball.over) || 1;
      const over = overs.get(overNumber) || { number: overNumber, runs: 0, wickets: 0 };
      over.runs += totalRuns;
      over.wickets += Number(Boolean(ball.isWicket));
      overs.set(overNumber, over);

      runs += totalRuns;
      extras += extraRuns;
      if (batterRuns === 4) fours++;
      else if (batterRuns === 6) sixes++;
      else otherBatterRuns += batterRuns;
      standRuns += totalRuns;

      const legal = Number(Boolean(ball.isLegal));
      legalBalls += legal;
      standBalls += legal;
      if (ball.isWicket) {
        wickets++;
        stands.push({
          number: stands.length + 1,
          runs: standRuns,
          legalBalls: standBalls,
          wicket: wickets
        });
        standRuns = 0;
        standBalls = 0;
      }

      worm.push({ x: legalBalls / 6, y: runs });
      runRate.push({ x: legalBalls / 6, y: legalBalls ? runs * 6 / legalBalls : 0 });
    }

    if (standRuns || standBalls || (deliveries.length > 0 && wickets < 10)) {
      stands.push({ number: stands.length + 1, runs: standRuns, legalBalls: standBalls, wicket: null });
    }
    return {
      deliveries,
      overs: [...overs.values()].sort((left, right) => left.number - right.number),
      stands,
      worm,
      runRate,
      runs,
      legalBalls,
      wickets,
      fours,
      sixes,
      extras,
      otherBatterRuns
    };
  }

  function renderAnalyticsLineChart(parent, title, detail, series, yLabel, fixedMaxY = null, controls = null) {
    const card = analyticsCard(title, detail);
    const width = 760;
    const height = 260;
    const margin = { top: 20, right: 20, bottom: 42, left: 48 };
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const allPoints = series.flatMap(item => item.points);
    const maxX = Math.max(1, Math.ceil(Math.max(0, ...allPoints.map(point => point.x))));
    const maxYValue = Math.max(1, ...allPoints.map(point => point.y));
    const maxY = fixedMaxY || Math.max(1, Math.ceil(maxYValue / 5) * 5);
    const svg = analyticsSvgElement("svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": `${title}. ${yLabel} by overs.`
    });
    const titleElement = analyticsSvgElement("title");
    titleElement.textContent = title;
    svg.append(titleElement);

    for (let tick = 0; tick <= 4; tick++) {
      const y = margin.top + plotHeight * tick / 4;
      const value = maxY * (4 - tick) / 4;
      svg.append(analyticsSvgElement("line", {
        x1: margin.left, y1: y, x2: width - margin.right, y2: y, class: "analytics-gridline"
      }));
      analyticsSvgText(svg, Number.isInteger(value) ? value : value.toFixed(1), margin.left - 9, y + 3, "end");
    }
    for (let tick = 0; tick <= 4; tick++) {
      const x = margin.left + plotWidth * tick / 4;
      svg.append(analyticsSvgElement("line", {
        x1: x, y1: margin.top, x2: x, y2: height - margin.bottom, class: "analytics-gridline analytics-gridline-vertical"
      }));
      analyticsSvgText(svg, (maxX * tick / 4).toFixed(tick === 4 || tick === 0 ? 0 : 1), x, height - margin.bottom + 17);
    }
    analyticsSvgText(svg, yLabel, 13, margin.top + plotHeight / 2, "middle").setAttribute(
      "transform",
      `rotate(-90 13 ${margin.top + plotHeight / 2})`
    );
    analyticsSvgText(svg, "Overs", margin.left + plotWidth / 2, height - 7);

    for (const item of series) {
      const path = item.points.map((point, index) => {
        const x = margin.left + point.x / maxX * plotWidth;
        const y = margin.top + plotHeight - point.y / maxY * plotHeight;
        return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(" ");
      const line = analyticsSvgElement("path", {
        d: path, fill: "none", stroke: item.color, class: "analytics-line"
      });
      const description = analyticsSvgElement("title");
      description.textContent = item.name;
      line.append(description);
      svg.append(line);
    }
    if (controls) card.append(controls);
    card.append(svg);
    const legend = document.createElement("div");
    legend.className = "analytics-legend";
    for (const item of series) {
      const label = document.createElement("span");
      label.className = "analytics-legend-item";
      const marker = document.createElement("i");
      marker.style.backgroundColor = item.color;
      marker.setAttribute("aria-hidden", "true");
      label.append(marker, document.createTextNode(item.name));
      legend.append(label);
    }
    card.append(legend);
    parent.append(card);
  }

  function renderManhattanChart(parent, innings, teamName, stats) {
    if (!stats.deliveries.length) {
      const empty = document.createElement("p");
      empty.className = "analytics-empty";
      empty.textContent = "No deliveries have been recorded for this innings yet.";
      parent.append(empty);
      return;
    }
    const card = analyticsCard("Manhattan · runs per over", `${teamName} · ${stats.runs}/${stats.wickets}`);
    const maxOver = Math.max(1, ...stats.overs.map(over => over.number));
    const maxRuns = Math.max(1, ...stats.overs.map(over => over.runs));
    const maxY = Math.max(5, Math.ceil(maxRuns / 5) * 5);
    const width = Math.max(560, maxOver * 38 + 72);
    const height = 220;
    const margin = { top: 22, right: 18, bottom: 36, left: 40 };
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const step = plotWidth / Math.max(6, maxOver);
    const byOver = new Map(stats.overs.map(over => [over.number, over]));
    const svg = analyticsSvgElement("svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": `Manhattan chart for ${teamName}, runs scored in each over`
    });
    svg.style.minWidth = `${width}px`;
    const titleElement = analyticsSvgElement("title");
    titleElement.textContent = `Runs per over · ${teamName}`;
    svg.append(titleElement);

    for (let tick = 0; tick <= 4; tick++) {
      const y = margin.top + plotHeight * tick / 4;
      const value = maxY * (4 - tick) / 4;
      svg.append(analyticsSvgElement("line", {
        x1: margin.left, y1: y, x2: width - margin.right, y2: y, class: "analytics-gridline"
      }));
      analyticsSvgText(svg, Math.round(value), margin.left - 8, y + 3, "end");
    }
    for (let number = 1; number <= maxOver; number++) {
      const over = byOver.get(number);
      const center = margin.left + (number - 0.5) * step;
      if (over) {
        const barHeight = Math.max(2, over.runs / maxY * plotHeight);
        const barWidth = Math.max(8, Math.min(20, step * 0.56));
        const bar = analyticsSvgElement("rect", {
          x: center - barWidth / 2,
          y: margin.top + plotHeight - barHeight,
          width: barWidth,
          height: barHeight,
          rx: 4,
          fill: analyticsColors[(innings - 1) % analyticsColors.length],
          class: "analytics-over-bar"
        });
        const tooltip = analyticsSvgElement("title");
        tooltip.textContent = `Over ${number}: ${over.runs} runs, ${over.wickets} wickets`;
        bar.append(tooltip);
        svg.append(bar);
        if (over.wickets) {
          const marker = analyticsSvgElement("circle", {
            cx: center,
            cy: margin.top + plotHeight - barHeight - 7,
            r: 3.5,
            fill: "#ff898d"
          });
          const markerTitle = analyticsSvgElement("title");
          markerTitle.textContent = `${over.wickets} wicket${over.wickets === 1 ? "" : "s"} in over ${number}`;
          marker.append(markerTitle);
          svg.append(marker);
        }
      }
      analyticsSvgText(svg, number, center, height - 12);
    }
    analyticsSvgText(svg, "Over", margin.left + plotWidth / 2, height - 1);
    const scroll = document.createElement("div");
    scroll.className = "analytics-chart-scroll";
    scroll.append(svg);
    card.append(scroll);
    parent.append(card);
  }

  function renderBoundaryDistribution(parent, teamName, stats) {
    const card = analyticsCard("Boundary & scoring distribution", teamName);
    const items = [
      { label: "Fours", runs: stats.fours * 4, count: `${stats.fours} × 4`, color: "#55d8bb" },
      { label: "Sixes", runs: stats.sixes * 6, count: `${stats.sixes} × 6`, color: "#f0bf7a" },
      { label: "Other batter runs", runs: stats.otherBatterRuns, count: `${stats.otherBatterRuns} runs`, color: "#9b8cff" },
      { label: "Extras", runs: stats.extras, count: `${stats.extras} runs`, color: "#72a8ed" }
    ];
    const maxRuns = Math.max(1, ...items.map(item => item.runs));
    const list = document.createElement("div");
    list.className = "analytics-distribution";
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "analytics-distribution-row";
      const label = document.createElement("span");
      label.className = "analytics-distribution-label";
      label.textContent = item.label;
      const track = document.createElement("div");
      track.className = "analytics-distribution-track";
      const fill = document.createElement("span");
      fill.style.width = `${item.runs / maxRuns * 100}%`;
      fill.style.backgroundColor = item.color;
      fill.setAttribute("aria-hidden", "true");
      track.setAttribute("aria-label", `${item.label}: ${item.runs} runs`);
      track.append(fill);
      const value = document.createElement("strong");
      value.textContent = item.count;
      row.append(label, track, value);
      list.append(row);
    }
    card.append(list);
    parent.append(card);
  }

  function renderPartnerships(parent, teamName, stats, inningsComplete) {
    const card = analyticsCard("Partnerships", `${teamName} · stands between wickets`);
    const highest = Math.max(0, ...stats.stands.map(stand => stand.runs));
    const average = stats.stands.length
      ? (stats.stands.reduce((total, stand) => total + stand.runs, 0) / stats.stands.length).toFixed(1)
      : "0";
    const summary = document.createElement("p");
    summary.className = "analytics-partnership-summary";
    summary.textContent = `Highest stand ${highest} runs · average stand ${average} runs. Player pairs are unavailable in the recorded delivery data.`;
    card.append(summary);
    if (!stats.stands.length) {
      const empty = document.createElement("p");
      empty.className = "analytics-empty";
      empty.textContent = "Partnership data will appear when this innings begins.";
      card.append(empty);
      parent.append(card);
      return;
    }

    const wrapper = document.createElement("div");
    wrapper.className = "analytics-table-wrap";
    const table = document.createElement("table");
    table.className = "analytics-stand-table";
    table.innerHTML = "<thead><tr><th scope=\"col\">Stand</th><th scope=\"col\">Runs</th><th scope=\"col\">Overs</th><th scope=\"col\">Status</th></tr></thead>";
    const body = document.createElement("tbody");
    for (const stand of stats.stands) {
      const row = document.createElement("tr");
      const label = document.createElement("th");
      label.scope = "row";
      label.textContent = `Stand ${stand.number}`;
      const runs = document.createElement("td");
      runs.textContent = String(stand.runs);
      const overs = document.createElement("td");
      overs.textContent = `${Math.floor(stand.legalBalls / 6)}.${stand.legalBalls % 6}`;
      const status = document.createElement("td");
      status.textContent = stand.wicket
        ? `Ended at wicket ${stand.wicket}`
        : inningsComplete ? "Innings ended" : "In progress";
      row.append(label, runs, overs, status);
      body.append(row);
    }
    table.append(body);
    wrapper.append(table);
    card.append(wrapper);
    parent.append(card);
  }

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }

  function renderWinProbability(parent, cycleBalls) {
    const innings = state.score.innings;
    const deliveries = cycleBalls.filter(ball => ball.innings === innings)
      .sort((left, right) => left.seq - right.seq);
    let runs = 0;
    let wickets = 0;
    let legalBalls = 0;
    const ballsLimit = (state.match.oversPerSide || 20) * 6;
    const target = state.score.firstInningsRuns + 1;
    const probability = () => {
      if (innings === 2 && target > 1) {
        const ballsLeft = Math.max(0, ballsLimit - legalBalls);
        const needed = Math.max(0, target - runs);
        if (!needed) return 100;
        if (!ballsLeft || wickets >= 10) return 0;
        const requiredRate = needed * 6 / ballsLeft;
        const wicketsFactor = (10 - wickets - 5) * 1.5;
        const score = (8.5 - requiredRate) * 8 + wicketsFactor;
        return clamp(100 / (1 + Math.exp(-score / 20)), 1, 99);
      }
      const overs = legalBalls / 6;
      const parMargin = runs - overs * 8.2;
      return clamp(50 + parMargin * 1.7 - wickets * 3.5, 5, 95);
    };
    const points = [{ x: 0, y: 50 }];
    for (const ball of deliveries) {
      runs += ball.totalRuns;
      wickets += Number(ball.isWicket);
      legalBalls += Number(ball.isLegal);
      points.push({ x: legalBalls / 6, y: probability() });
    }
    const battingTeam = innings === 1 ? state.match.homeTeam : state.match.awayTeam;
    renderAnalyticsLineChart(parent, "Estimated win probability", "Momentum estimate · heuristic, not official odds", [{
      name: `${battingTeam} · estimated win chance`,
      color: "#e0b779",
      points
    }], "Win chance (%)", 100);
  }

  function renderScoringTrends(parent, cycleBalls) {
    const controls = document.createElement("div");
    controls.className = "scoring-trend-filters";
    for (const [value, label] of [["all", "All"], ["boundaries", "4s & 6s"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.setAttribute("aria-pressed", String(state.scoringTrendFilter === value));
      button.addEventListener("click", () => {
        state.scoringTrendFilter = value;
        renderAnalytics();
      });
      controls.append(button);
    }
    const card = analyticsCard("Run scoring wheel", "Scoring outcomes · current innings");
    card.append(controls);
    const categories = [
      { key: "dot", label: "Dot balls", color: "#9b8cff" },
      { key: "one", label: "Singles", color: "#79a9e8" },
      { key: "two", label: "Twos", color: "#55d8bb" },
      { key: "three", label: "Threes", color: "#f0bf7a" },
      { key: "four", label: "Fours", color: "#ff8c73" },
      { key: "six", label: "Sixes", color: "#e076b6" },
      { key: "extras", label: "Extras", color: "#70c3dc" },
      { key: "other", label: "Other", color: "#bd9d75" }
    ];
    const inningsBalls = cycleBalls.filter(ball => ball.innings === state.score.innings);
    const overNumbers = [...new Set(inningsBalls.map(ball => ball.over))].sort((left, right) => left - right);
    const countsByOver = new Map(overNumbers.map(over => [
      over,
      new Map(categories.map(category => [category.key, 0]))
    ]));
    for (const ball of inningsBalls) {
      const key = ball.runs === 4 ? "four"
        : ball.runs === 6 ? "six"
          : ball.runs === 1 ? "one"
            : ball.runs === 2 ? "two"
              : ball.runs === 3 ? "three"
                : ball.extras ? "extras"
                  : ball.runs === 0 ? "dot" : "other";
      const overCounts = countsByOver.get(ball.over);
      if (overCounts) overCounts.set(key, overCounts.get(key) + 1);
    }
    const selectedCategories = state.scoringTrendFilter === "boundaries"
      ? categories.filter(category => category.key === "four" || category.key === "six")
      : categories;
    const counts = new Map(selectedCategories.map(category => [
      category.key,
      [...countsByOver.values()].reduce((sum, overCounts) => sum + overCounts.get(category.key), 0)
    ]));
    const width = 620;
    const height = 410;
    const cx = 310;
    const cy = 195;
    const radius = 132;
    const maxCount = Math.max(1, ...counts.values());
    const svg = analyticsSvgElement("svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": "Radial run scoring chart showing scoring outcomes for the innings"
    });
    for (const ring of [0.33, 0.66, 1]) {
      svg.append(analyticsSvgElement("circle", {
        cx, cy, r: radius * ring, class: "run-wheel-ring"
      }));
    }
    selectedCategories.forEach(category => {
      const index = categories.indexOf(category);
      const angle = (index * 360 / selectedCategories.length - 90) * Math.PI / 180;
      const axisX = cx + Math.cos(angle) * radius;
      const axisY = cy + Math.sin(angle) * radius;
      svg.append(analyticsSvgElement("line", {
        x1: cx, y1: cy, x2: axisX, y2: axisY, class: "run-wheel-spoke"
      }));
      const count = counts.get(category.key) || 0;
      const pointRadius = radius * (0.18 + count / maxCount * 0.74);
      const pointX = cx + Math.cos(angle) * pointRadius;
      const pointY = cy + Math.sin(angle) * pointRadius;
      const markerLength = 17;
      const marker = analyticsSvgElement("line", {
        x1: pointX - Math.cos(angle) * markerLength / 2,
        y1: pointY - Math.sin(angle) * markerLength / 2,
        x2: pointX + Math.cos(angle) * markerLength / 2,
        y2: pointY + Math.sin(angle) * markerLength / 2,
        stroke: category.color,
        class: "run-wheel-marker"
      });
      const tooltip = analyticsSvgElement("title");
      tooltip.textContent = `${category.label}: ${count} deliveries`;
      marker.append(tooltip);
      svg.append(marker);
      const countText = analyticsSvgText(
        svg,
        String(count),
        pointX + Math.cos(angle) * 15,
        pointY + Math.sin(angle) * 15 + 3,
        "middle"
      );
      countText.setAttribute("class", "run-wheel-count");
      const label = analyticsSvgText(
        svg,
        category.label,
        cx + Math.cos(angle) * (radius + 30),
        cy + Math.sin(angle) * (radius + 30) + 3,
        "middle"
      );
      label.setAttribute("class", "run-wheel-label");
    });
    card.append(svg);
    const legend = document.createElement("div");
    legend.className = "analytics-legend run-wheel-legend";
    for (const category of selectedCategories) {
      const label = document.createElement("span");
      label.className = "analytics-legend-item";
      const marker = document.createElement("i");
      marker.style.backgroundColor = category.color;
      marker.setAttribute("aria-hidden", "true");
      label.append(marker, document.createTextNode(category.label));
      legend.append(label);
    }
    card.append(legend);
    const note = document.createElement("p");
    note.className = "analytics-empty run-wheel-note";
    note.textContent = `${inningsBalls.length} deliveries · line length shows outcome frequency; shot direction is not recorded.`;
    card.append(note);
    parent.append(card);
  }

  function renderStreamDiagnostics() {
    const parent = $("#stream-sidebar-content");
    if (!parent) return;
    parent.replaceChildren();
    const values = [
      ["Connection", $("#connection").textContent.trim() || "Connecting"],
      ["Approx. update age", state.streamUpdateAgeMs === null ? "—" : `${state.streamUpdateAgeMs} ms`],
      ["Replay position", `#${state.lastSeq}`]
    ];
    const grid = document.createElement("div");
    grid.className = "stream-diagnostics-grid";
    for (const [label, value] of values) {
      const metric = document.createElement("div");
      if (label === "Connection") metric.className = "stream-metric-wide";
      const name = document.createElement("span");
      name.textContent = label;
      const result = document.createElement("strong");
      result.textContent = value;
      metric.append(name, result);
      grid.append(metric);
    }
    parent.append(grid);
    if (state.user?.role === "admin") {
      const disconnect = document.createElement("button");
      disconnect.type = "button";
      disconnect.className = "stream-disconnect-test";
      disconnect.id = "stream-disconnect-test";
      disconnect.textContent = state.disconnectTestUntil > Date.now() ? "Disconnect test running…" : "Test 5s disconnect";
      disconnect.disabled = state.disconnectTestUntil > Date.now();
      disconnect.addEventListener("click", startDisconnectTest);
      parent.append(disconnect);
    }
  }

  function renderAnalytics() {
    const content = $("#analytics-content");
    const summary = $("#analytics-summary");
    content.replaceChildren();
    summary.replaceChildren();
    if (!state.match) return;

    const cycleBalls = state.balls.filter(ball => ball.cycle === state.score.cycle);
    const inningsNumbers = [...new Set([
      1,
      ...(state.score.innings === 2 ? [2] : []),
      ...cycleBalls.map(ball => ball.innings)
    ])].sort((left, right) => left - right);
    const inningsStats = inningsNumbers.map(innings => ({
      innings,
      team: innings === 1 ? state.match.homeTeam : state.match.awayTeam,
      stats: analyticsInnings(cycleBalls.filter(ball => ball.innings === innings))
    }));
    const totalRuns = inningsStats.reduce((total, item) => total + item.stats.runs, 0);
    const totalWickets = inningsStats.reduce((total, item) => total + item.stats.wickets, 0);
    const totalFours = inningsStats.reduce((total, item) => total + item.stats.fours, 0);
    const totalSixes = inningsStats.reduce((total, item) => total + item.stats.sixes, 0);
    $("#analytics-match-title").textContent =
      `${state.match.title} · Cycle ${state.score.cycle} · ${state.match.status === "live" ? "LIVE" : "FINAL"}`;

    const overview = [
      ["MATCH RUNS", totalRuns],
      ["WICKETS", totalWickets],
      ["FOURS", totalFours],
      ["SIXES", totalSixes]
    ];
    for (const [labelText, valueText] of overview) {
      const item = document.createElement("div");
      const label = document.createElement("span");
      label.textContent = labelText;
      const value = document.createElement("strong");
      value.textContent = String(valueText);
      item.append(label, value);
      summary.append(item);
    }

    const populated = inningsStats.filter(item => item.stats.deliveries.length);
    if (populated.length) {
      renderAnalyticsLineChart(content, "Worm · cumulative score", "Runs across the innings", populated.map((item, index) => ({
        name: `${item.team} · innings ${item.innings}`,
        color: analyticsColors[index % analyticsColors.length],
        points: item.stats.worm
      })), "Runs");
      renderAnalyticsLineChart(content, "Run-rate progression", "Current run rate after each delivery", populated.map((item, index) => ({
        name: `${item.team} · innings ${item.innings}`,
        color: analyticsColors[index % analyticsColors.length],
        points: item.stats.runRate
      })), "Runs / over");
    } else {
      const empty = document.createElement("p");
      empty.className = "analytics-empty";
      empty.textContent = "Analytics will appear after the first delivery.";
      content.append(empty);
    }

    renderWinProbability(content, cycleBalls);
    renderScoringTrends(content, cycleBalls);

    for (const { innings, team, stats } of inningsStats) {
      const section = document.createElement("section");
      section.className = "analytics-innings";
      const heading = document.createElement("div");
      heading.className = "analytics-innings-heading";
      const title = document.createElement("h3");
      title.textContent = `${innings === 1 ? "1st" : "2nd"} innings · ${team}`;
      const score = document.createElement("span");
      score.textContent = `${stats.runs}/${stats.wickets} · ${Math.floor(stats.legalBalls / 6)}.${stats.legalBalls % 6} overs`;
      heading.append(title, score);
      section.append(heading);
      renderManhattanChart(section, innings, team, stats);
      renderBoundaryDistribution(section, team, stats);
      renderPartnerships(
        section,
        team,
        stats,
        state.match.status === "completed" || state.score.innings > innings
      );
      content.append(section);
    }
  }

  function renderOver() {
    const activeOver = Math.floor(state.score.legalBalls / 6) + 1;
    const current = state.balls.filter(ball =>
      ball.cycle === state.score.cycle && ball.innings === state.score.innings && ball.over === activeOver
    ).slice(-6);
    const container = $("#over-balls");
    container.replaceChildren();
    for (const ball of current) {
      const item = document.createElement("i");
      item.textContent = ball.isWicket ? "W" : ball.extraType ? "Wd" : String(ball.totalRuns);
      if (ball.isWicket) item.className = "wicket";
      else if (ball.runs >= 4) item.className = "boundary";
      container.append(item);
    }
    for (let index = current.length; index < 6; index++) {
      const empty = document.createElement("i");
      empty.className = "over-ball-empty";
      empty.setAttribute("aria-hidden", "true");
      container.append(empty);
    }
  }

  function resultLabel(ball) {
    if (ball.isWicket) return "W";
    if (ball.extraType === "wide") return "WD";
    if (ball.extraType === "no-ball") return "NB";
    if (ball.runs === 0) return "•";
    return ball.runs === 4 ? "4" : ball.runs === 6 ? "6" : String(ball.runs);
  }

  function completedOverSummaries() {
    const inningsGroups = new Map();
    for (const ball of [...state.balls].sort((left, right) => left.seq - right.seq)) {
      const key = `${ball.innings}-${ball.over}`;
      if (!inningsGroups.has(key)) inningsGroups.set(key, { innings: ball.innings, over: ball.over, balls: [] });
      inningsGroups.get(key).balls.push(ball);
    }
    const groups = [...inningsGroups.values()];
    const summaries = new Map();
    for (const group of groups) {
      const laterOverExists = groups.some(next =>
        next.innings > group.innings || (next.innings === group.innings && next.over > group.over)
      );
      const legalBalls = group.balls.filter(ball => ball.isLegal).length;
      const inningsEnded = state.score.innings > group.innings || state.match?.status === "completed";
      const finalOverReached = state.score.innings === group.innings &&
        state.score.legalBalls > 0 && state.score.legalBalls % 6 === 0 &&
        group.over === Math.floor(state.score.legalBalls / 6);
      if (legalBalls < 6 && !laterOverExists && !inningsEnded && !finalOverReached) continue;
      const lastBall = group.balls[group.balls.length - 1];
      if (!lastBall) continue;
      const inningsBalls = state.balls.filter(ball =>
        ball.innings === group.innings && ball.seq <= lastBall.seq
      );
      const totalRuns = group.balls.reduce((sum, ball) => sum + ball.totalRuns, 0);
      const wickets = group.balls.filter(ball => ball.isWicket).length;
      const score = inningsBalls.reduce((sum, ball) => sum + ball.totalRuns, 0);
      const scoreWickets = inningsBalls.filter(ball => ball.isWicket).length;
      summaries.set(lastBall.seq, {
        innings: group.innings,
        over: group.over,
        runs: totalRuns,
        wickets,
        score,
        scoreWickets,
        fours: group.balls.filter(ball => ball.runs === 4).length,
        sixes: group.balls.filter(ball => ball.runs === 6).length,
        extras: group.balls.reduce((sum, ball) => sum + ball.extras, 0)
      });
    }
    return summaries;
  }

  function createOverSummary(summary) {
    const item = document.createElement("li");
    item.className = "over-summary";
    const header = document.createElement("div");
    header.className = "over-summary-header";
    const heading = document.createElement("div");
    heading.className = "over-summary-heading";
    const over = document.createElement("span");
    over.className = "over-summary-over";
    over.textContent = `OVER ${summary.over}`;
    const title = document.createElement("strong");
    title.textContent = "END OF OVER";
    heading.append(over, title);
    const total = document.createElement("div");
    total.className = "over-summary-total";
    const runs = document.createElement("strong");
    runs.textContent = `+${summary.runs}`;
    const runsLabel = document.createElement("span");
    runsLabel.textContent = "RUNS";
    total.append(runs, runsLabel);
    header.append(heading, total);
    const footer = document.createElement("div");
    footer.className = "over-summary-footer";
    const score = document.createElement("strong");
    const team = summary.innings === 1 ? state.match?.homeCode : state.match?.awayCode;
    score.textContent = `${team || "Score"} ${summary.score}/${summary.scoreWickets}`;
    footer.append(score);
    const metrics = document.createElement("div");
    metrics.className = "over-summary-metrics";
    for (const [value, label] of [
      [summary.wickets, "wkts"],
      [summary.fours, "fours"],
      [summary.sixes, "sixes"],
      [summary.extras, "extras"]
    ]) {
      const metric = document.createElement("span");
      const amount = document.createElement("b");
      amount.textContent = String(value);
      metric.append(amount, document.createTextNode(` ${label}`));
      metrics.append(metric);
    }
    footer.append(metrics);
    item.append(header, footer);
    return item;
  }

  function renderFeed() {
    const feed = $("#ball-feed");
    const empty = $("#feed-empty");
    empty.hidden = state.balls.length > 0;
    $("#feed-state").textContent = state.balls.length ? `${state.balls.length} deliveries` : "Waiting for first ball";
    feed.replaceChildren();
    const displayedBalls = state.feedExpanded ? state.balls : state.balls.slice(-10);
    const overSummaries = completedOverSummaries();
    for (const ball of [...displayedBalls].reverse()) {
      const summary = overSummaries.get(ball.seq);
      if (summary) feed.append(createOverSummary(summary));
      const item = document.createElement("li");
      item.className = "ball-row";
      const isFreshDelivery = ball.seq === state.lastSeq && state.lastAnimatedSeq !== ball.seq;
      if (isFreshDelivery) {
        state.lastAnimatedSeq = ball.seq;
        if (ball.isWicket) item.classList.add("ball-row--wicket");
        else if (ball.runs >= 4) item.classList.add("ball-row--boundary");
      }
      const over = document.createElement("span");
      over.className = "ball-over";
      over.textContent = ball.overLabel;
      const result = document.createElement("span");
      result.className = "ball-result";
      if (ball.isWicket) result.classList.add("wicket");
      else if (ball.runs >= 4) result.classList.add("boundary");
      else if (ball.extraType) result.classList.add("extra");
      result.textContent = resultLabel(ball);
      const commentary = document.createElement("span");
      commentary.className = "ball-commentary";
      commentary.textContent = ball.commentary || fallbackBallText(ball);
      item.append(over, result, commentary);
      feed.append(item);
    }
    const feedToggle = $("#feed-toggle");
    feedToggle.hidden = state.balls.length <= 10;
    feedToggle.setAttribute("aria-expanded", String(state.feedExpanded));
    feedToggle.textContent = state.feedExpanded
      ? "Show latest 10 deliveries ↑"
      : `Show all ${state.balls.length} deliveries ↓`;
    const recentFeed = $("#score-recent-feed");
    recentFeed.replaceChildren();
    for (const ball of [...state.balls].reverse().slice(0, 2)) {
      const item = document.createElement("li");
      item.className = "score-recent-item";
      const over = document.createElement("span");
      over.className = "score-recent-over";
      over.textContent = ball.overLabel;
      const result = document.createElement("span");
      result.className = "score-recent-result";
      if (ball.isWicket) result.textContent = "Wicket";
      else if (ball.extraType === "wide") result.textContent = "Wide";
      else if (ball.extraType === "no-ball") result.textContent = "No ball";
      else if (ball.runs === 4) result.textContent = "Four";
      else if (ball.runs === 6) result.textContent = "Six";
      else if (ball.runs === 0) result.textContent = "Dot";
      else result.textContent = `${ball.runs} run${ball.runs === 1 ? "" : "s"}`;
      if (ball.isWicket) result.classList.add("wicket");
      else if (ball.runs >= 4) result.classList.add("boundary");
      const commentary = document.createElement("span");
      commentary.className = "score-recent-commentary";
      commentary.textContent = ball.commentary || fallbackBallText(ball);
      item.append(over, result, commentary);
      recentFeed.append(item);
    }
    renderStories();
  }

  function storyTitle(ball) {
    if (ball.isWicket) return "A wicket falls";
    if (ball.extraType === "wide") return "A wide adds an extra";
    if (ball.extraType === "no-ball") return "A no-ball adds an extra";
    if (ball.runs === 0) return "No runs from this ball";
    return `${ball.runs} run${ball.runs === 1 ? "" : "s"} added`;
  }

  function renderStories() {
    const feed = $("#story-feed");
    const empty = $("#story-empty");
    const wasAtEnd = feed.scrollLeft + feed.clientWidth >= feed.scrollWidth - 8;
    const balls = state.balls.slice(-6);
    empty.hidden = balls.length > 0;
    const existing = new Map([...feed.children].map(card => [Number(card.dataset.seq), card]));
    for (const ball of balls) {
      let card = existing.get(ball.seq);
      if (card) {
        existing.delete(ball.seq);
        const summary = card.querySelector("p");
        const text = ball.commentary || fallbackBallText(ball);
        if (summary.textContent !== text) summary.textContent = text;
        continue;
      }
      card = document.createElement("article");
      card.className = "story-card";
      card.dataset.seq = String(ball.seq);
      const meta = document.createElement("span");
      meta.className = "story-card-meta";
      meta.textContent = `DELIVERY ${ball.overLabel} · ${resultLabel(ball)}`;
      const title = document.createElement("h3");
      title.textContent = storyTitle(ball);
      const summary = document.createElement("p");
      summary.textContent = ball.commentary || fallbackBallText(ball);
      card.append(meta, title, summary);
      feed.append(card);
    }
    existing.forEach(card => card.remove());
    if (wasAtEnd) feed.scrollLeft = feed.scrollWidth;
  }

  function fallbackBallText(ball) {
    if (ball.isWicket) return `Wicket! ${ball.batter} is out.`;
    if (ball.extraType) return `${ball.extraType === "wide" ? "Wide" : "No-ball"}, one extra.`;
    if (ball.runs === 0) return `${ball.batter} keeps it out for no run.`;
    return `${ball.batter} takes ${ball.runs} run${ball.runs === 1 ? "" : "s"}.`;
  }

  function applyBall(ball) {
    if (!Number.isSafeInteger(ball.seq) || ball.seq <= state.lastSeq) return;
    state.lastSeq = ball.seq;
    const createdAtValue = typeof ball.createdAt === "string" && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(ball.createdAt)
      ? `${ball.createdAt.replace(" ", "T")}Z`
      : ball.createdAt;
    const createdAt = Date.parse(createdAtValue);
    state.streamUpdateAgeMs = Number.isFinite(createdAt)
      ? Math.max(0, Math.round(Date.now() - createdAt))
      : null;
    localStorage.setItem("krikbuzz-seq", String(ball.seq));
    state.balls.push(ball);
    if (ball.cycle === state.score.cycle && ball.innings === state.score.innings) {
      state.score.runs += ball.totalRuns;
      state.score.wickets += Number(ball.isWicket);
      state.score.legalBalls += Number(ball.isLegal);
      state.score.runRate = state.score.legalBalls
        ? Number((state.score.runs * 6 / state.score.legalBalls).toFixed(2))
        : 0;
      if (state.score.innings === 1) state.score.firstInningsRuns += ball.totalRuns;
      else state.score.runsRequired = Math.max(0, state.score.firstInningsRuns + 1 - state.score.runs);
      state.score.ballsRemaining = Math.max(0, 120 - state.score.legalBalls);
      state.match.runs = state.score.runs;
      state.match.wickets = state.score.wickets;
      state.match.legalBalls = state.score.legalBalls;
      state.match.overs = `${Math.floor(state.score.legalBalls / 6)}.${state.score.legalBalls % 6}`;
      state.match.striker = ball.striker ?? state.match.striker;
      state.match.nonStriker = ball.nonStriker ?? state.match.nonStriker;
      updateScore();
      animateScoreEvent(ball);
    }
    renderFeed();
    saveOfflineScorecard();
    renderStreamDiagnostics();
    if ($("#analytics-dialog").open) renderAnalytics();
  }

  function renderMatchRail() {
    const rail = $("#match-list");
    if (!rail) return;
    rail.replaceChildren();
    for (const match of state.matches) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = `match-card${match.id === state.matchId ? " selected" : ""}`;
      card.setAttribute("aria-pressed", String(match.id === state.matchId));
      const status = document.createElement("span");
      status.className = `match-card-status ${match.status}`;
      status.textContent = match.status === "live" ? "LIVE NOW" : match.status.toUpperCase();
      const teams = document.createElement("span");
      teams.className = "match-card-teams";
      teams.textContent = `${match.homeCode}  ·  ${match.awayCode}`;
      const score = document.createElement("span");
      score.className = "match-card-score";
      score.textContent = match.status === "upcoming"
        ? "Starts after the live match"
        : match.status === "completed"
          ? match.result || "Match complete"
          : `${match.runs}/${match.wickets} · ${match.overs} ov`;
      card.append(status, teams, score);
      card.addEventListener("click", () => selectMatch(match.id));
      rail.append(card);
    }
  }

  function updateSelectedMatchScore() {
    if (state.match?.status !== "live") return;
    const score = $("#match-list .match-card[aria-pressed='true'] .match-card-score");
    if (score) score.textContent = `${state.match.runs}/${state.match.wickets} · ${state.match.overs} ov`;
  }

  function renderSquad() {
    if (!state.match) return;
    const match = state.match;
    $("#squad-title").textContent = "Playing squads";
    $("#squad-match-title").textContent = match.title;
    $("#squad-home-title").textContent = match.homeTeam;
    $("#squad-away-title").textContent = match.awayTeam;
    $("#squad-home-code").textContent = `${match.homeCode} · Playing XI`;
    $("#squad-away-code").textContent = `${match.awayCode} · Playing XI`;
    for (const [side, players] of [["home", match.homePlayers || []], ["away", match.awayPlayers || []]]) {
      const list = $(`#squad-${side}-list`);
      list.replaceChildren();
      $(`#squad-${side}-count`).textContent = `${players.length} ${players.length === 1 ? "player" : "players"}`;
      for (const [index, player] of players.entries()) {
        const item = document.createElement("li");
        const number = document.createElement("span");
        number.className = "squad-player-number";
        number.textContent = String(index + 1).padStart(2, "0");
        const name = document.createElement("span");
        name.className = "squad-player-name";
        name.textContent = player;
        item.append(number, name);
        list.append(item);
      }
      if (!players.length) {
        const item = document.createElement("li");
        item.className = "squad-empty";
        item.textContent = "Playing XI has not been published.";
        list.append(item);
      }
    }
    const details = $("#squad-match-details");
    details.replaceChildren();
    const values = [
      match.venue || "Venue not listed",
      `${match.format || "T20"} · ${match.oversPerSide || 20} overs per side`,
      match.status === "live" ? "Live match" : match.status === "completed" ? "Match complete" : "Upcoming"
    ];
    for (const value of values) {
      const item = document.createElement("span");
      item.textContent = value;
      details.append(item);
    }
  }

  async function copyCurrentScore() {
    if (!state.match) return showNotice("The current match score is not available.");
    const match = state.match;
    const battingTeam = state.score.innings === 1 ? match.homeTeam : match.awayTeam;
    const overs = `${Math.floor(state.score.legalBalls / 6)}.${state.score.legalBalls % 6}`;
    const currentScore = `${battingTeam} ${state.score.runs}/${state.score.wickets} (${overs} overs)`;
    const url = new URL("https://krikbuzz-i1ul.onrender.com/");
    url.searchParams.set("matchId", state.matchId);
    url.hash = "live-match";
    const scoreLines = [];
    if (state.score.innings === 2) {
      const firstInnings = state.balls.filter(ball => ball.innings === 1);
      const firstRuns = firstInnings.reduce((total, ball) => total + ball.totalRuns, 0);
      const firstWickets = firstInnings.filter(ball => ball.isWicket).length;
      const firstLegalBalls = firstInnings.reduce((total, ball) => total + Number(ball.isLegal), 0);
      scoreLines.push(
        `${match.homeTeam} ${firstRuns}/${firstWickets} (${Math.floor(firstLegalBalls / 6)}.${firstLegalBalls % 6} overs)`
      );
    }
    scoreLines.push(currentScore);
    const chaseLine = state.score.innings === 2 && Number.isFinite(state.score.runsRequired)
      ? `Need ${state.score.runsRequired} runs from ${state.score.ballsRemaining} balls`
      : "";
    const text = [`Krikbuzz Live · ${match.title}`, ...scoreLines, chaseLine, `Follow live: ${url.toString()}`]
      .filter(Boolean).join("\n");
    const copyWithDocumentCommand = () => {
      const field = document.createElement("textarea");
      field.value = text;
      field.setAttribute("readonly", "");
      field.style.position = "fixed";
      field.style.opacity = "0";
      document.body.append(field);
      field.focus();
      field.select();
      const copied = document.execCommand("copy");
      field.remove();
      return copied;
    };
    try {
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text);
        } catch (error) {
          if (!copyWithDocumentCommand()) throw error;
        }
      } else if (!copyWithDocumentCommand()) {
        throw new Error("Clipboard access is unavailable");
      }
      showNotice("Current score and match link copied.", true);
    } catch (error) {
      showApiError(error);
    }
  }

  async function loadMatch(matchId) {
    const offline = !navigator.onLine;
    let matches = offline ? readOfflineMatches() : null;
    let scorecard = offline ? readOfflineScorecard(matchId) : null;
    if (!matches?.length && scorecard) matches = [scorecard.match];
    if (!matches?.length) {
      try {
        ({ matches } = await api("/api/matches"));
      } catch (error) {
        matches = readOfflineMatches();
        if (!matches?.length) throw error;
      }
    }
    if (offline || !navigator.onLine) {
      setConnection("disconnected", "Offline");
      showNotice("Offline — showing the most recently saved scorecard.", true);
    }
    try {
      localStorage.setItem("krikbuzz-matches", JSON.stringify(matches));
    } catch (error) {
      console.warn("Match list could not be saved for offline use:", error.message);
    }
    state.matches = matches;
    const selectedMatch = matches.find(item => item.id === matchId) ||
      scorecard?.match || matches.find(item => item.status === "live") || matches[0];
    if (!selectedMatch) throw new Error("No demo matches are available");
    if (!scorecard || scorecard.match.id !== selectedMatch.id) {
      scorecard = offline ? readOfflineScorecard(selectedMatch.id) : null;
      if (!scorecard) {
        try {
          scorecard = await api(`/api/matches/${encodeURIComponent(selectedMatch.id)}/scorecard`);
        } catch (error) {
          scorecard = readOfflineScorecard(selectedMatch.id);
          if (!scorecard || (error.status && error.status < 500 && error.status !== 408)) throw error;
          setConnection("disconnected", "Offline");
          showNotice("Offline — showing the most recently saved scorecard.", true);
        }
      }
    }
    const localScorecard = readOfflineScorecard(selectedMatch.id);
    if (localScorecard && localScorecard.match.cycle === scorecard.match.cycle &&
        (localScorecard.lastSeq || Math.max(...localScorecard.balls.map(ball => ball.seq), 0)) >
          (scorecard.lastSeq || Math.max(...scorecard.balls.map(ball => ball.seq), 0))) {
      scorecard = localScorecard;
    }
    const { match, balls } = scorecard;
    if (!match || !Array.isArray(balls)) throw new Error("The saved scorecard is incomplete");
    state.matches = matches.some(item => item.id === match.id)
      ? matches.map(item => item.id === match.id ? match : item)
      : [...matches, match];
    const roundChanged = state.matchId !== match.id || state.score.cycle !== match.cycle;
    if (roundChanged) state.profileStats = null;
    state.matchId = match.id;
    state.match = match;
    renderSquad();
    renderProfile();
    syncWicketAlertMatch(match.id)?.catch(showApiError);
    delete $("#predict-button").dataset.lockedKey;
    $("#predict-button").dataset.locked = "false";
    state.score = {
      runs: match.runs, wickets: match.wickets, legalBalls: match.legalBalls,
      runRate: match.runRate, innings: match.innings, cycle: match.cycle,
      firstInningsRuns: match.firstInningsRuns, runsRequired: match.runsRequired,
      ballsRemaining: match.ballsRemaining
    };
    if (roundChanged) clearRoundData();
    state.balls = balls.filter(ball => ball.cycle === match.cycle);
    state.feedExpanded = false;
    state.lastSeq = Number.isSafeInteger(scorecard.lastSeq)
      ? scorecard.lastSeq
      : Math.max(...balls.map(ball => ball.seq), 0);
    state.lastAnimatedSeq = state.lastSeq;
    localStorage.setItem("krikbuzz-seq", String(state.lastSeq));
    saveOfflineScorecard();
    updateScore();
    renderMatchRail();
    renderFeed();
    if ($("#analytics-dialog").open) renderAnalytics();
    if (match.status === "completed") {
      loadSummary(match.id, match.cycle, "innings", 1);
      loadSummary(match.id, match.cycle, "match");
    } else if (match.innings > 1) {
      loadSummary(match.id, match.cycle, "innings", 1);
    }
    if (navigator.onLine) await Promise.all([loadLeaderboard(), loadChat()]);
    if (state.user && navigator.onLine) await loadMyPrediction().catch(error => {
      if (state.token) showApiError(error);
    });
    renderStreamDiagnostics();
    updatePredictionAccess();
    renderAdminPanel();
    refreshSimulationStatus();
  }

  async function selectMatch(matchId, force = false) {
    if (matchId === state.matchId && !force) return;
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    const previousSocket = state.socket;
    state.socket = null;
    if (previousSocket) previousSocket.close();
    try {
      await loadMatch(matchId);
      connectSocket();
    } catch (error) {
      showApiError(error);
    }
  }

  async function loadMyPrediction() {
    const matchId = state.matchId;
    const cycle = state.score.cycle;
    const { predictions, stats } = await api(`/api/matches/${encodeURIComponent(matchId)}/predictions/mine`);
    if (matchId !== state.matchId || cycle !== state.score.cycle) return;
    state.profileStats = stats;
    renderProfile();
    const completed = Math.floor(state.score.legalBalls / 6);
    const activeOver = completed + 1;
    const hasStarted = state.balls.some(ball =>
      ball.cycle === state.score.cycle && ball.innings === state.score.innings && ball.over === activeOver
    );
    const nextOver = activeOver + Number(hasStarted);
    const mine = predictions.find(prediction => prediction.over === nextOver && !prediction.scored);
    if (mine) {
      $("#predict-button").dataset.lockedKey = `${state.score.cycle}-${state.score.innings}-${mine.over}`;
      $("#prediction-message").textContent = `Your ${mine.bucket} call is locked in. Good luck!`;
    }
    updatePredictionOver();
  }

  async function loadLeaderboard() {
    const matchId = state.matchId;
    const { cycle, leaderboard } = await api(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
    if (matchId !== state.matchId || cycle !== state.score.cycle) return;
    const list = $("#leaderboard");
    list.replaceChildren();
    $("#leaderboard-empty").hidden = leaderboard.length > 0;
    const topScore = Math.max(0, ...leaderboard.map(player => Number(player.points) || 0));
    for (const [index, player] of leaderboard.slice(0, 5).entries()) {
      const item = document.createElement("li");
      item.className = `leaderboard-row leaderboard-row--${index + 1}`;
      item.setAttribute("aria-label", `Rank ${index + 1}: ${player.name}, ${player.points} points`);
      const rank = document.createElement("span");
      rank.className = `rank ${["first", "second", "third"][index] || ""}`;
      rank.textContent = String(index + 1).padStart(2, "0");
      const avatar = document.createElement("span");
      avatar.className = "fan-avatar";
      avatar.textContent = initials(player.name);
      const name = document.createElement("span");
      name.className = "fan-name";
      name.textContent = player.name;
      const points = document.createElement("span");
      points.className = "fan-points";
      points.textContent = String(player.points);
      points.setAttribute("aria-label", `${player.points} points`);
      const unit = document.createElement("small");
      unit.textContent = " pts";
      points.append(unit);
      const progress = document.createElement("span");
      progress.className = "leaderboard-progress";
      progress.setAttribute("aria-hidden", "true");
      const fill = document.createElement("i");
      const score = Math.max(0, Number(player.points) || 0);
      fill.style.width = `${topScore ? Math.min(100, score / topScore * 100) : 0}%`;
      progress.append(fill);
      item.append(rank, avatar, name, points, progress);
      list.append(item);
    }
  }

  async function loadChat() {
    const matchId = state.matchId;
    const { cycle, messages } = await api(`/api/matches/${encodeURIComponent(matchId)}/chat`);
    if (matchId !== state.matchId || cycle !== state.score.cycle) return;
    state.chat = messages;
    renderChat();
  }

  function clearRoundData() {
    state.chat = [];
    renderChat();
    $("#leaderboard").replaceChildren();
    $("#leaderboard-empty").hidden = false;
    $("#match-summary-feed").replaceChildren();
    $("#match-summaries").hidden = true;
    state.summaryKeys.clear();
  }

  async function deleteChatMessage(messageId, button) {
    button.disabled = true;
    try {
      await api(`/api/matches/${encodeURIComponent(state.matchId)}/chat/${encodeURIComponent(messageId)}`, {
        method: "DELETE"
      });
      state.chat = state.chat.filter(message => String(message.id) !== String(messageId));
      renderChat();
    } catch (error) {
      button.disabled = false;
      showNotice(`Could not delete comment: ${error.message}`);
    }
  }

  async function loadSummary(matchId, cycle, type, innings) {
    const key = `${matchId}-${cycle}-${type}-${innings || ""}`;
    if (state.summaryKeys.has(key)) return;
    state.summaryKeys.add(key);

    const section = $("#match-summaries");
    const feed = $("#match-summary-feed");
    for (const existing of feed.querySelectorAll(".match-summary-card")) {
      if (existing.dataset.summaryKind !== type) continue;
      state.summaryKeys.delete(existing.dataset.summaryKey);
      existing.remove();
    }
    const card = document.createElement("article");
    card.className = "match-summary-card";
    card.dataset.summaryKey = key;
    card.dataset.summaryKind = type;
    const header = document.createElement("div");
    header.className = "match-summary-header";
    const title = document.createElement("h2");
    title.textContent = "Preparing match summary…";
    const badge = document.createElement("span");
    badge.className = "match-summary-badge";
    badge.textContent = "THREE KEY MOMENTS";
    header.append(title, badge);
    const points = document.createElement("ol");
    points.className = "match-summary-points";
    points.setAttribute("aria-live", "polite");
    for (let index = 0; index < 3; index++) {
      const point = document.createElement("li");
      point.textContent = "Building a summary from the scorecard…";
      points.append(point);
    }
    card.append(header, points);
    feed.prepend(card);
    section.hidden = false;

    const query = new URLSearchParams({ cycle: String(cycle), type });
    if (innings) query.set("innings", String(innings));
    try {
      const summary = await api(
        `/api/matches/${encodeURIComponent(matchId)}/summary?${query.toString()}`
      );
      title.textContent = summary.title;
      badge.textContent = summary.source === "gemini" ? "AI SUMMARY" : "SCORECARD SUMMARY";
      points.replaceChildren(...summary.points.map(text => {
        const point = document.createElement("li");
        point.textContent = text;
        return point;
      }));
    } catch (error) {
      points.replaceChildren();
      const point = document.createElement("li");
      point.textContent = `Summary unavailable: ${error.message}`;
      points.append(point);
    }

  }

  function initials(name) {
    return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  }

  function renderChat() {
    const container = $("#chat-messages");
    const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 24;
    container.replaceChildren();
    if (state.chat.length === 0) {
      const empty = document.createElement("div");
      empty.className = "chat-empty";
      const icon = document.createElement("span");
      icon.className = "chat-empty-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = "◉";
      const title = document.createElement("strong");
      title.textContent = "The stand is yours";
      const detail = document.createElement("span");
      detail.textContent = "Drop the first cheer for your team.";
      empty.append(icon, title, detail);
      container.append(empty);
      return;
    }
    for (const message of state.chat.slice(-30)) {
      const item = document.createElement("article");
      item.className = `chat-message${state.user && String(message.userId) === String(state.user.id) ? " chat-message-own" : ""}`;
      const avatar = document.createElement("span");
      avatar.className = "chat-avatar";
      avatar.textContent = initials(message.name);
      let avatarHue = 0;
      for (const character of message.name) avatarHue = (avatarHue * 31 + character.charCodeAt(0)) % 360;
      avatar.style.setProperty("--avatar-hue", avatarHue);
      const content = document.createElement("div");
      content.className = "chat-content";
      const heading = document.createElement("div");
      heading.className = "chat-name";
      const name = document.createElement("span");
      name.textContent = message.name;
      const time = document.createElement("time");
      time.className = "chat-time";
      const stamp = new Date(message.createdAt);
      time.textContent = Number.isNaN(stamp.valueOf()) ? "" : stamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      heading.append(name, time);
      if (state.user?.role === "admin") {
        const remove = document.createElement("button");
        remove.className = "chat-delete";
        remove.type = "button";
        remove.setAttribute("aria-label", `Delete comment by ${message.name}`);
        remove.title = "Delete comment";
        remove.textContent = "×";
        remove.addEventListener("click", () => deleteChatMessage(message.id, remove));
        heading.append(remove);
      }
      const text = document.createElement("p");
      text.className = "chat-text";
      text.textContent = message.text;
      content.append(heading, text);
      item.append(avatar, content);
      container.append(item);
    }
    if (atBottom) container.scrollTop = container.scrollHeight;
  }

  function updatePredictionOver() {
    if (state.match?.status !== "live") {
      $("#prediction-over").textContent = "MATCH NOT LIVE";
      $("#prediction-countdown").textContent = "Predictions unavailable";
      $("#predict-button").dataset.locked = "false";
      $("#predict-button").disabled = true;
      $("#prediction-options").querySelectorAll("input").forEach(input => { input.disabled = true; });
      $("#predict-button").textContent = "Predictions unavailable";
      return;
    }
    const completed = Math.floor(state.score.legalBalls / 6);
    const activeOver = completed + 1;
    const hasStarted = state.balls.some(ball =>
      ball.cycle === state.score.cycle && ball.innings === state.score.innings && ball.over === activeOver
    );
    const nextOver = activeOver + Number(hasStarted);
    $("#prediction-over").textContent = `OVER ${nextOver}`;
    const key = `${state.score.cycle}-${state.score.innings}-${nextOver}`;
    const locked = Boolean($("#predict-button").dataset.lockedKey === key);
    const ballsUntilLock = hasStarted ? 6 - (state.score.legalBalls % 6) + 1 : 1;
    $("#prediction-countdown").textContent = locked
      ? "Your call is locked"
      : `Locks in ${ballsUntilLock} ${ballsUntilLock === 1 ? "ball" : "balls"}`;
    $("#predict-button").dataset.locked = String(locked);
    $("#predict-button").textContent = locked ? "Prediction locked ✓" : "Lock my prediction ↗";
    $("#prediction-options").querySelectorAll("input").forEach(input => { input.disabled = locked || !state.user; });
    $("#predict-button").disabled = locked || !state.user;
    if (locked) $("#prediction-message").textContent = "Your call is locked in. Good luck!";
    else if (state.user) $("#prediction-message").textContent = "Get 10 points for an exact call, 3 for a nearby one.";
  }

  function connectSocket() {
    if (state.socket && state.socket.readyState < WebSocket.CLOSING) return;
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${protocol}//${location.host}/ws?matchId=${encodeURIComponent(state.matchId)}&since=${state.lastSeq}`);
    state.socket = socket;
    socket.addEventListener("open", () => {
      state.reconnectAttempt = 0;
      state.reconnectDelay = 800;
      setConnection("connected", "Live");
      if ($("#analytics-dialog").open) renderAnalytics();
    });
    socket.addEventListener("message", event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === "ball") applyBall(message);
      else if (message.type === "commentary") {
        const ball = state.balls.find(item => item.seq === message.seq);
        if (ball) {
          ball.commentary = message.text;
          renderFeed();
        }
      } else if (message.type === "chat") {
        if (message.message?.cycle !== state.score.cycle) return;
        state.chat.push(message.message);
        if (state.chat.length > 100) state.chat.shift();
        renderChat();
      } else if (message.type === "chat-delete") {
        if (message.cycle !== state.score.cycle) return;
        state.chat = state.chat.filter(item => String(item.id) !== String(message.messageId));
        renderChat();
      } else if (message.type === "leaderboard") {
        loadLeaderboard().catch(showApiError);
        if (state.user) loadMyPrediction().catch(showApiError);
        showNotice(`Over ${message.over} prediction scored — ${message.runs} runs (${message.actual})`, true);
      } else if (message.type === "innings") {
        loadSummary(state.matchId, message.cycle, "innings", 1);
        loadMatch(state.matchId).catch(showApiError);
      } else if (message.type === "match-transition") {
        if (Number.isSafeInteger(message.completedCycle)) {
          loadSummary(message.completedMatchId, message.completedCycle, "innings", 1);
          loadSummary(message.completedMatchId, message.completedCycle, "match");
        }
        state.matches = [];
        if (message.matchId) selectMatch(message.matchId, true);
        else if (state.matchId === message.completedMatchId) loadMatch(message.completedMatchId).catch(showApiError);
        else loadMatch(state.matchId).catch(showApiError);
      } else if (message.type === "match-reset") {
        if (message.matchId === state.matchId) loadMatch(state.matchId).catch(showApiError);
      } else if (message.type === "simulation-status") {
        if (state.adminVerified && state.user?.role === "admin") {
          state.simulation = { running: message.running, intervalMs: message.intervalMs };
          renderAdminPanel();
        }
      }
    });
    socket.addEventListener("close", () => {
      if (state.socket !== socket) return;
      setConnection("disconnected", navigator.onLine ? "Reconnecting" : "Offline");
      if ($("#analytics-dialog").open) renderAnalytics();
      scheduleReconnect();
    });
    socket.addEventListener("error", () => {
      setConnection("disconnected", navigator.onLine ? "Connection issue" : "Offline");
      if ($("#analytics-dialog").open) renderAnalytics();
      socket.close();
    });
  }

  function startDisconnectTest() {
    if (state.user?.role !== "admin" || state.disconnectTestUntil > Date.now()) return;
    state.disconnectTestUntil = Date.now() + 5000;
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    if (state.socket && state.socket.readyState < WebSocket.CLOSING) {
      state.socket.close(4000, "Admin five-second disconnect test");
    } else {
      scheduleReconnect();
    }
    state.disconnectTestTimer = setTimeout(() => {
      state.disconnectTestUntil = 0;
      if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
      if (!state.socket || state.socket.readyState >= WebSocket.CLOSING) connectSocket();
      renderStreamDiagnostics();
      if ($("#analytics-dialog").open) renderAnalytics();
    }, 5000);
    renderStreamDiagnostics();
    if ($("#analytics-dialog").open) renderAnalytics();
  }

  function scheduleReconnect() {
    if (state.reconnectTimer) return;
    const waitForTest = state.disconnectTestUntil - Date.now();
    if (waitForTest > 0) {
      state.reconnectTimer = setTimeout(() => {
        state.reconnectTimer = null;
        scheduleReconnect();
      }, waitForTest + 25);
      return;
    }
    const jitter = Math.random() * 350;
    const delay = Math.min(15000, state.reconnectDelay) + jitter;
    state.reconnectAttempt++;
    state.reconnectDelay = Math.min(15000, state.reconnectDelay * 1.8);
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      connectSocket();
    }, delay);
  }

  function showApiError(error) {
    showNotice(error.message || "Something went wrong. Please try again.");
  }

  function openAuth(mode = "login") {
    state.authMode = mode;
    updateAuthDialog();
    $("#auth-dialog").showModal();
  }

  function updateAuthDialog() {
    const signup = state.authMode === "signup";
    $("#auth-title").textContent = signup ? "Create your account" : "Sign in to Krikbuzz";
    $("#auth-description").textContent = signup
      ? "Join the conversation and make your call for the next over."
      : "Welcome back. Your place in the stand is waiting.";
    $("#name-field").hidden = !signup;
    $("#auth-name").required = signup;
    $("#auth-password").autocomplete = signup ? "new-password" : "current-password";
    $("#auth-submit").textContent = signup ? "Create account" : "Sign in";
    $("#test-login").hidden = signup;
    $("#auth-switch-copy").textContent = signup ? "Already in the stand?" : "New to the stand?";
    $("#auth-switch").textContent = signup ? "Sign in" : "Create an account";
    $("#auth-error").textContent = "";
  }

  const navToggle = $("#nav-toggle");
  const mainNav = $("#main-nav");
  function closeNavigation(restoreFocus = false) {
    if (mainNav.hidden) return;
    mainNav.hidden = true;
    navToggle.setAttribute("aria-expanded", "false");
    navToggle.setAttribute("aria-label", "Open navigation menu");
    if (restoreFocus) navToggle.focus();
  }

  navToggle.addEventListener("click", () => {
    const expanded = navToggle.getAttribute("aria-expanded") === "true";
    mainNav.hidden = expanded;
    navToggle.setAttribute("aria-expanded", String(!expanded));
    navToggle.setAttribute("aria-label", expanded ? "Open navigation menu" : "Close navigation menu");
  });
  mainNav.addEventListener("click", event => {
    if (event.target.closest("a")) closeNavigation();
  });
  document.addEventListener("click", event => {
    if (!mainNav.hidden && !mainNav.contains(event.target) && !navToggle.contains(event.target)) {
      closeNavigation();
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeNavigation(true);
  });

  $("#auth-button").addEventListener("click", () => openAuth());
  $("#user-name").addEventListener("click", () => {
    if (!state.user) return openAuth();
    renderProfile();
    $("#profile-dialog").showModal();
    loadMyPrediction().catch(error => {
      $("#profile-message").textContent = error.message || "Your stats could not be loaded.";
      showApiError(error);
    });
  });
  $("#profile-close").addEventListener("click", () => $("#profile-dialog").close());
  $("#profile-dialog").addEventListener("click", event => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
  $("#share-score").addEventListener("click", copyCurrentScore);
  $("#notification-button").addEventListener("click", toggleWicketAlerts);
  $("#story-previous").addEventListener("click", () => {
    $("#story-feed").scrollBy({ left: -$("#story-feed").clientWidth * 0.8, behavior: "smooth" });
  });
  $("#story-next").addEventListener("click", () => {
    $("#story-feed").scrollBy({ left: $("#story-feed").clientWidth * 0.8, behavior: "smooth" });
  });
  $("#feed-toggle").addEventListener("click", () => {
    state.feedExpanded = !state.feedExpanded;
    renderFeed();
  });
  $("#signout-button").addEventListener("click", () => {
    clearSession();
    showNotice("You have signed out.", true);
  });
  $("#scorecard-open").addEventListener("click", () => {
    state.scorecardInnings = state.score.innings === 2 ? 2 : 1;
    renderScorecard();
    $("#scorecard-dialog").showModal();
  });
  $("#scorecard-close").addEventListener("click", () => $("#scorecard-dialog").close());
  $("#scorecard-dialog").addEventListener("click", event => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
  $("#squad-open").addEventListener("click", () => {
    renderSquad();
    $("#squad-dialog").showModal();
  });
  $("#squad-close").addEventListener("click", () => $("#squad-dialog").close());
  $("#squad-dialog").addEventListener("click", event => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
  $("#analytics-open").addEventListener("click", () => {
    renderAnalytics();
    $("#analytics-dialog").showModal();
  });
  $("#analytics-close").addEventListener("click", () => $("#analytics-dialog").close());
  $("#analytics-dialog").addEventListener("click", event => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
  document.querySelectorAll("[data-scorecard-innings]").forEach(tab => {
    tab.addEventListener("click", () => {
      if (tab.disabled) return;
      state.scorecardInnings = Number(tab.dataset.scorecardInnings);
      renderScorecard();
    });
    tab.addEventListener("keydown", event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const nextTab = document.querySelector(
        `[data-scorecard-innings="${Number(tab.dataset.scorecardInnings) === 1 ? 2 : 1}"]`
      );
      if (nextTab.disabled) return;
      event.preventDefault();
      nextTab.focus();
      nextTab.click();
    });
  });
  $("#admin-simulation-start").addEventListener("click", () => controlSimulation("start"));
  $("#admin-simulation-pause").addEventListener("click", () => controlSimulation("pause"));
  $("#admin-simulation-next").addEventListener("click", () => generateAdminDelivery());
  $("#admin-simulation-restart").addEventListener("click", restartAdminMatch);
  $("#admin-simulation-interval").addEventListener("change", event => {
    controlSimulation("interval", Number(event.currentTarget.value));
  });
  document.querySelectorAll("[data-delivery-runs]").forEach(button => {
    button.addEventListener("click", () => {
      const value = button.dataset.deliveryRuns;
      generateAdminDelivery(value === "W" ? "W" : Number(value));
    });
  });
  $("#auth-switch").addEventListener("click", () => {
    state.authMode = state.authMode === "login" ? "signup" : "login";
    updateAuthDialog();
  });
  $("#test-login").addEventListener("click", () => {
    $("#auth-email").value = testLogin.email;
    $("#auth-password").value = testLogin.password;
    $("#auth-form").requestSubmit();
  });
  $("#auth-form").addEventListener("submit", async event => {
    event.preventDefault();
    const signup = state.authMode === "signup";
    const payload = {
      email: $("#auth-email").value.trim(),
      password: $("#auth-password").value
    };
    if (signup) payload.name = $("#auth-name").value.trim();
    try {
      const result = await api(signup ? "/api/auth/signup" : "/api/auth/login", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      setSession(result.user, result.token);
      $("#auth-dialog").close();
      showNotice(`Welcome${result.user.name ? `, ${result.user.name}` : ""}! You're in the stand.`, true);
      loadMyPrediction().catch(showApiError);
    } catch (error) {
      $("#auth-error").textContent = error.message;
    }
  });

  $("#predict-button").addEventListener("click", async () => {
    if (!state.user) return openAuth();
    const bucket = document.querySelector('input[name="bucket"]:checked')?.value;
    const over = Number($("#prediction-over").textContent.replace(/\D/g, ""));
    try {
      await api(`/api/matches/${encodeURIComponent(state.matchId)}/predictions`, {
        method: "POST",
        body: JSON.stringify({ innings: state.score.innings, over, bucket })
      });
      $("#predict-button").dataset.lockedKey = `${state.score.cycle}-${state.score.innings}-${over}`;
      updatePredictionOver();
      loadMyPrediction().catch(showApiError);
    } catch (error) {
      $("#prediction-message").textContent = error.message;
      if (error.message.includes("not currently open")) updatePredictionOver();
    }
  });

  $("#chat-input").disabled = true;
  $("#chat-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!state.user) return openAuth();
    const input = $("#chat-input");
    const text = input.value.trim();
    if (!text) return;
    const button = $("#chat-form button");
    button.disabled = true;
    try {
      const { message } = await api(`/api/matches/${encodeURIComponent(state.matchId)}/chat`, {
        method: "POST",
        body: JSON.stringify({ text })
      });
      if (!state.chat.some(item => item.id === message.id)) {
        state.chat.push(message);
        renderChat();
      }
      input.value = "";
    } catch (error) {
      showNotice(error.message);
    } finally {
      button.disabled = false;
    }
  });

  $("#ask-form").addEventListener("submit", async event => {
    event.preventDefault();
    const input = $("#question");
    const question = input.value.trim();
    if (!question) return;
    const answer = $("#ask-answer");
    answer.hidden = false;
    answer.classList.add("loading");
    answer.textContent = "Reading the scorecard and ball log…";
    try {
      const result = await api(`/api/matches/${encodeURIComponent(state.matchId)}/ask`, {
        method: "POST",
        body: JSON.stringify({ question })
      });
      answer.textContent = result.answer;
      answer.classList.remove("loading");
    } catch (error) {
      answer.textContent = error.message;
      answer.classList.remove("loading");
    }
  });

  document.querySelectorAll("[data-question]").forEach(button => {
    button.addEventListener("click", () => {
      $("#question").value = button.dataset.question;
      $("#ask-form").requestSubmit();
    });
  });

  $("#voice-button").addEventListener("click", () => {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return showNotice("Voice input is not supported in this browser.");
    const recognition = new Recognition();
    recognition.lang = "en-IN";
    recognition.interimResults = false;
    recognition.onresult = event => {
      $("#question").value = event.results[0][0].transcript;
      $("#ask-form").requestSubmit();
    };
    recognition.onerror = () => showNotice("Voice input could not be captured. Try typing your question.");
    recognition.start();
  });

  async function start() {
    try {
      const savedUser = JSON.parse(localStorage.getItem("krikbuzz-user") || "null");
      if (state.token && savedUser) setSession(savedUser, state.token);
      else clearSession();
      await loadMatch(state.matchId);
      if (!navigator.onLine) {
        setConnection("disconnected", "Offline");
        showNotice("You are offline. Showing the most recently saved scorecard.", true);
      }
      connectSocket();
    } catch (error) {
      const cachedScore = localStorage.getItem("krikbuzz-score");
      if (cachedScore) {
        try {
          state.score = JSON.parse(cachedScore);
          updateScore();
        } catch {}
      }
      setConnection("disconnected", "Offline");
      showNotice(`Couldn't load live data: ${error.message}`);
      scheduleReconnect();
    }
  }

  if ("serviceWorker" in navigator) {
    const registerServiceWorker = () => navigator.serviceWorker.register("/sw.js?v=100").then(registration => {
      state.serviceWorkerRegistration = registration;
      refreshWicketAlertButton();
      return registration;
    }).catch(error => {
      console.warn("Offline support could not be registered:", error.message);
      setWicketAlertButton("Alerts unavailable", true, false, "Service worker registration failed.");
    });
    if (document.readyState === "complete") registerServiceWorker();
    else window.addEventListener("load", registerServiceWorker, { once: true });
  } else {
    setWicketAlertButton("Not supported", true, false, "This browser does not support service workers.");
  }
  setupStickyScoreboard();
  window.addEventListener("offline", () => {
    setConnection("disconnected", "Offline");
    showNotice("You are offline. The last saved scorecard is available.", true);
  });
  window.addEventListener("online", () => {
    showNotice("Back online. Refreshing live match data.", true);
    selectMatch(state.matchId, true);
  });
  start();
})();
