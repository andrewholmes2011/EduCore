// Student viewer. Viewers only watch. Nothing here sends input to the teacher's computer.
// Forced full screen is a visible banner the student clicks; it does not block input.

const el = (id) => document.getElementById(id);

const S = {
  code: null,
  ws: null,
  wsRetry: 0,
  wsTimer: null,
  pingTimer: null,
  pc: null,
  media: null,
  publisher: null,
  trackName: null,
  audioTrackName: null,
  force: false,
  soundOn: false,
  resubTimer: null,
};

function setConn(text, kind) {
  el("connBadge").textContent = text;
  el("connBadge").className = `badge ${kind}`;
}

function setLive(text, kind) {
  el("liveBadge").textContent = text;
  el("liveBadge").className = `badge ${kind}`;
}

function showScreen(name) {
  el("waitingView").classList.toggle("hidden", name !== "waiting");
  el("liveView").classList.toggle("hidden", name !== "live");
}

function showNotice(text) {
  el("notice").textContent = text || "";
}

function updateForceBanner() {
  const show = S.force && !document.fullscreenElement;
  el("forceBanner").classList.toggle("hidden", !show);
}

// ---------- joining ----------

async function joinByCode(raw) {
  const code = (raw || "").trim().toUpperCase();
  el("joinError").textContent = "";
  try {
    await api(`/api/classroom/${code}`);
  } catch {
    el("joinError").textContent = "That classroom code was not found. Check with your teacher.";
    return false;
  }
  S.code = code;
  el("classLabel").textContent = `Classroom ${code}`;
  connect();
  return true;
}

el("joinForm").addEventListener("submit", (e) => {
  e.preventDefault();
  joinByCode(el("codeInput").value);
});

// ---------- websocket (state updates; no polling) ----------

function connect() {
  clearTimeout(S.wsTimer);
  clearInterval(S.pingTimer);
  if (S.ws) {
    S.ws.onclose = null;
    S.ws.close();
  }

  const proto = location.protocol === "https:" ? "wss" : "ws";
  setConn("Connecting…", "warn");
  const ws = new WebSocket(`${proto}://${location.host}/api/classroom/${S.code}/ws`);
  S.ws = ws;

  ws.onopen = () => {
    S.wsRetry = 0;
    setConn("Connected", "ok");
    S.pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send("ping");
    }, 25000);
  };

  ws.onmessage = (e) => {
    if (e.data === "pong") return;
    const msg = JSON.parse(e.data);
    if (msg.type === "interact") return; // poll and hands messages are handled by interact-student.js
    if (msg.type !== "state") return; // only broadcast status changes the screen
    handleState(msg);
  };

  ws.onclose = () => {
    clearInterval(S.pingTimer);
    setConn("Reconnecting…", "warn");
    const delay = Math.min(1000 * 2 ** S.wsRetry, 10000);
    S.wsRetry += 1;
    S.wsTimer = setTimeout(connect, delay);
  };
}

function handleState(s) {
  S.force = !!s.forceFullscreen;
  updateForceBanner();

  if (!s.active) {
    if (S.publisher) {
      tearDownPeer();
      S.publisher = null;
      S.trackName = null;
      S.audioTrackName = null;
      showNotice("The teacher has ended the broadcast. You are back on the waiting screen.");
    }
    showScreen("waiting");
    return;
  }

  if (s.sessionId === S.publisher && S.pc && S.pc.connectionState === "connected") return;

  S.publisher = s.sessionId;
  S.trackName = s.trackName;
  S.audioTrackName = s.audioTrackName;
  showNotice("");
  subscribe();
}

// ---------- WebRTC subscribe via Cloudflare Realtime SFU ----------

function tearDownPeer() {
  clearTimeout(S.resubTimer);
  if (S.pc) {
    S.pc.close();
    S.pc = null;
  }
  S.media = null;
  el("video").srcObject = null;
}

function scheduleResubscribe(delayMs) {
  clearTimeout(S.resubTimer);
  S.resubTimer = setTimeout(() => {
    const healthy = S.pc && S.pc.connectionState === "connected";
    if (S.publisher && !healthy) subscribe();
  }, delayMs);
}

async function subscribe() {
  tearDownPeer();
  const publisherSessionId = S.publisher;
  const trackName = S.trackName;
  const audioTrackName = S.audioTrackName;
  showScreen("live");
  setLive("Connecting to teacher's screen…", "warn");

  const pc = new RTCPeerConnection(RTC_CONFIG);
  S.pc = pc;
  S.media = new MediaStream();
  el("video").srcObject = S.media;
  el("video").muted = !S.soundOn;

  pc.ontrack = (e) => {
    // Play frames as they arrive instead of buffering them to smooth out jitter.
    // Lowest delay; on a poor connection the picture may stutter more.
    if ("jitterBufferTarget" in e.receiver) e.receiver.jitterBufferTarget = 0;
    S.media.addTrack(e.track);
    setLive("Live", "live");
  };

  pc.onconnectionstatechange = () => {
    if (S.pc !== pc) return;
    if (pc.connectionState === "connected") setLive("Live", "live");
    if (pc.connectionState === "failed") {
      setLive("Connection interrupted. Reconnecting…", "warn");
      scheduleResubscribe(2000);
    }
    if (pc.connectionState === "disconnected") {
      setLive("Connection unstable. Reconnecting…", "warn");
      scheduleResubscribe(5000);
    }
  };

  try {
    const sub = await api("/api/sfu/subscribe", {
      method: "POST",
      body: { code: S.code, publisherSessionId, trackName, audioTrackName },
    });
    await pc.setRemoteDescription(sub.sessionDescription);
    await pc.setLocalDescription(await pc.createAnswer());
    await waitForIce(pc);
    await api("/api/sfu/answer", {
      method: "POST",
      body: { code: S.code, sessionId: sub.sessionId, sdp: pc.localDescription.sdp },
    });
  } catch (err) {
    if (S.pc !== pc) return;
    setLive("Could not connect to the broadcast. Retrying…", "warn");
    scheduleResubscribe(3000);
  }
}

// ---------- sound (browsers block audio until the student clicks) ----------

el("soundBtn").addEventListener("click", async () => {
  S.soundOn = !S.soundOn;
  el("video").muted = !S.soundOn;
  el("soundBtn").textContent = S.soundOn ? "Mute" : "Turn on sound";
  if (S.soundOn) el("video").play().catch(() => {});
});

// ---------- full screen (always user-initiated; Escape still exits) ----------

function enterFullScreen() {
  const target = document.documentElement;
  if (!document.fullscreenElement) target.requestFullscreen?.().catch(() => {});
}

el("forceEnterBtn").addEventListener("click", enterFullScreen);

el("fsBtn").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else enterFullScreen();
});

document.addEventListener("fullscreenchange", () => {
  el("fsBtn").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
  updateForceBanner();
});

// ---------- startup ----------
// Students always type the classroom code. Nothing is saved or auto-joined.
setConn("Enter classroom code", "idle");
showScreen("waiting");

// ---- auto-join from /join=CODE ---- (append to end of student.js)
(function () {
  const CODE_RE = /^[A-Z2-9]{6}$/;

  const codeFromUrl = () => {
    const m = location.pathname.match(/^\/join=?\/?([A-Za-z2-9]{6})\/?$/);
    return m ? m[1].toUpperCase() : null;
  };

  // reuse whatever browser id the rest of the app already uses
  const browserId = () => {
    for (const k of ["bid", "browserId", "browser_id", "studentId"]) {
      const v = localStorage.getItem(k);
      if (v && /^[\w-]{8,64}$/.test(v)) return v;
    }
    const id = crypto.randomUUID();
    localStorage.setItem("bid", id);
    return id;
  };

  async function autoJoin() {
    const code = codeFromUrl();
    if (!code || !CODE_RE.test(code)) return;

    history.replaceState({}, "", "/"); // so a refresh doesn't re-join

    const roomRes = await fetch(`/api/classroom/${code}`);
    if (!roomRes.ok) return console.warn("[autojoin] classroom not found:", code);
    const room = await roomRes.json();

    const ws = new WebSocket(
      `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}` +
      `/api/classroom/${code}/ws?bid=${encodeURIComponent(browserId())}`
    );

    const state = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no room state")), 10000);
      ws.addEventListener("message", (e) => {
        let msg; try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.type === "state") { clearTimeout(timer); resolve(msg); }
      });
      ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("socket failed")); });
    });

    if (!state.active) return console.warn("[autojoin] not broadcasting yet:", room.name);

    const video = document.querySelector("#screen, #remoteVideo, #viewerVideo, video");
    const pc = new RTCPeerConnection();
    pc.ontrack = (e) => { if (video && e.streams[0]) video.srcObject = e.streams[0]; };

    const subRes = await fetch("/api/sfu/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        publisherSessionId: state.sessionId,
        trackName: state.trackName,
        audioTrackName: state.audioTrackName,
      }),
    });
    if (!subRes.ok) return console.warn("[autojoin] subscribe failed:", subRes.status);
    const { sessionId, sessionDescription } = await subRes.json();

    await pc.setRemoteDescription(sessionDescription);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    await fetch("/api/sfu/answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, sessionId, sdp: answer.sdp }),
    });

    console.log("[autojoin] joined", room.name);
  }

  autoJoin().catch((err) => console.warn("[autojoin]", err));
})();

